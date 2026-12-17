import { config } from "../config.js";

/**
 * Posts bot replies (such as !me stats) back into YouTube Live Chat
 * via YouTube Data API v3 (`liveChatMessages.insert`) using OAuth 2.0 refresh token.
 * Completely optional — if OAuth env vars are not set, replies simply stay local.
 */
export class YouTubeChatReplier {
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;
  private activeLiveChatId: string | null = null;
  private queue: string[] = [];
  private sending = false;

  isConfigured(): boolean {
    return Boolean(config.youtubeClientId && config.youtubeClientSecret && config.youtubeRefreshToken);
  }

  isReady(): boolean {
    return this.isConfigured() && Boolean(this.activeLiveChatId);
  }

  /** Resolve the YouTube Data API `activeLiveChatId` for a given YouTube Live video ID. */
  async bindToLiveVideo(liveId: string): Promise<boolean> {
    this.activeLiveChatId = null;
    if (!this.isConfigured() || !liveId) return false;

    try {
      const token = await this.getAccessToken();
      const url = `https://www.googleapis.com/youtube/v3/videos?part=liveStreamingDetails&id=${encodeURIComponent(liveId)}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        console.warn(`[YouTubeReply] Failed to resolve liveChatId (${res.status}): ${await res.text()}`);
        return false;
      }
      const data = (await res.json()) as {
        items?: Array<{ liveStreamingDetails?: { activeLiveChatId?: string } }>;
      };
      const chatId = data.items?.[0]?.liveStreamingDetails?.activeLiveChatId;
      if (!chatId) {
        console.warn(`[YouTubeReply] Video ${liveId} has no activeLiveChatId yet.`);
        return false;
      }
      this.activeLiveChatId = chatId;
      console.log(`[YouTubeReply] Bound to YouTube Live Chat ID for posting replies.`);
      return true;
    } catch (err) {
      console.warn("[YouTubeReply] Bind error:", err instanceof Error ? err.message : err);
      return false;
    }
  }

  clearBinding(): void {
    this.activeLiveChatId = null;
    this.queue = [];
  }

  /** Enqueue a message to post into YouTube Live Chat (rate-limited to 1 msg / 2s). */
  enqueueReply(text: string): void {
    if (!this.isReady()) return;
    const trimmed = text.trim().slice(0, 195);
    if (!trimmed) return;
    if (this.queue.length >= 8) this.queue.shift();
    this.queue.push(trimmed);
    if (!this.sending) void this.drainQueue();
  }

  private async drainQueue(): Promise<void> {
    this.sending = true;
    try {
      while (this.queue.length > 0 && this.activeLiveChatId) {
        const msg = this.queue.shift()!;
        try {
          await this.postMessage(msg);
        } catch (err) {
          console.warn("[YouTubeReply] Failed to post reply:", err instanceof Error ? err.message : err);
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
    } finally {
      this.sending = false;
    }
  }

  private async postMessage(messageText: string): Promise<void> {
    if (!this.activeLiveChatId) return;
    const token = await this.getAccessToken();
    const res = await fetch("https://www.googleapis.com/youtube/v3/liveChat/messages?part=snippet", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        snippet: {
          liveChatId: this.activeLiveChatId,
          type: "textMessageEvent",
          textMessageDetails: { messageText },
        },
      }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60_000) {
      return this.accessToken;
    }
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.youtubeClientId,
        client_secret: config.youtubeClientSecret,
        refresh_token: config.youtubeRefreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) {
      throw new Error(`OAuth token refresh failed (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as { access_token: string; expires_in: number };
    this.accessToken = data.access_token;
    this.tokenExpiresAt = Date.now() + data.expires_in * 1000;
    return this.accessToken;
  }
}
