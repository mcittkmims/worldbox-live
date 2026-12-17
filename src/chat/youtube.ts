import { LiveChat } from "youtube-chat";
import type { ChatItem, YoutubeId } from "youtube-chat/dist/types/data.js";
import type { ChatCommandMessage } from "../types.js";

export interface YouTubeChatStatus {
  connected: boolean;
  target: string;
  liveId: string | null;
  messagesReceived: number;
  lastError: string | null;
}

/** Parse a YouTube Live URL, 11-char video ID, @handle, or UC... channel ID. */
export function parseYouTubeTarget(input: string): YoutubeId {
  const raw = input.trim();
  if (!raw) throw new Error("YouTube URL, Video ID, or @handle is required.");

  if (raw.startsWith("@")) {
    return { handle: raw };
  }
  if (/^UC[a-zA-Z0-9_-]{20,}$/.test(raw)) {
    return { channelId: raw };
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) {
    return { liveId: raw };
  }

  try {
    const url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    const v = url.searchParams.get("v");
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return { liveId: v };

    const liveMatch = url.pathname.match(/\/live\/([a-zA-Z0-9_-]{11})/);
    if (liveMatch) return { liveId: liveMatch[1] };

    const shortMatch = url.hostname.includes("youtu.be") && url.pathname.match(/^\/([a-zA-Z0-9_-]{11})/);
    if (shortMatch) return { liveId: shortMatch[1] };

    const handleMatch = url.pathname.match(/\/(@[^/]+)/);
    if (handleMatch) return { handle: handleMatch[1] };

    const channelMatch = url.pathname.match(/\/channel\/(UC[a-zA-Z0-9_-]+)/);
    if (channelMatch) return { channelId: channelMatch[1] };
  } catch {
    // Fall through
  }

  throw new Error(`Could not parse YouTube Live target: "${raw}". Pass a Live URL, Video ID, or @handle.`);
}

export class YouTubeChatReader {
  private chat: LiveChat | null = null;
  private seenIds = new Set<string>();
  private startedAt = 0;
  private status: YouTubeChatStatus = {
    connected: false,
    target: "",
    liveId: null,
    messagesReceived: 0,
    lastError: null,
  };

  private onMessage: (msg: ChatCommandMessage) => void;
  private onStatusChange?: (status: YouTubeChatStatus) => void;

  constructor(
    onMessage: (msg: ChatCommandMessage) => void,
    onStatusChange?: (status: YouTubeChatStatus) => void,
  ) {
    this.onMessage = onMessage;
    this.onStatusChange = onStatusChange;
  }

  getStatus(): YouTubeChatStatus {
    return { ...this.status };
  }

  async connect(targetInput: string): Promise<YouTubeChatStatus> {
    this.disconnect();
    const id = parseYouTubeTarget(targetInput);
    this.startedAt = Date.now();
    this.seenIds.clear();

    const liveChat = new LiveChat(id, 1500);
    this.chat = liveChat;
    this.status = {
      connected: false,
      target: targetInput.trim(),
      liveId: "liveId" in id ? id.liveId : null,
      messagesReceived: 0,
      lastError: null,
    };

    liveChat.on("start", (liveId: string) => {
      this.status.connected = true;
      this.status.liveId = liveId;
      this.status.lastError = null;
      console.log(`[YouTubeChat] Connected to live stream: ${liveId}`);
      this.onStatusChange?.(this.getStatus());
    });

    liveChat.on("chat", (item: ChatItem) => {
      if (this.seenIds.has(item.id)) return;
      this.seenIds.add(item.id);
      if (this.seenIds.size > 1000) {
        const first = this.seenIds.values().next().value;
        if (first) this.seenIds.delete(first);
      }

      // Skip backlog messages from before we connected (5s grace window)
      if (item.timestamp && item.timestamp.getTime() < this.startedAt - 5000) return;

      const text = item.message
        .map((part) => ("text" in part ? part.text : part.emojiText ?? ""))
        .join("")
        .trim();

      if (!text) return;
      this.status.messagesReceived++;
      this.onMessage({
        userId: item.author.channelId || item.author.name.toLowerCase(),
        username: item.author.name,
        text,
      });
    });

    liveChat.on("error", (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.status.lastError = msg;
      console.warn(`[YouTubeChat] Error: ${msg}`);
      this.onStatusChange?.(this.getStatus());
    });

    liveChat.on("end", (reason?: string) => {
      this.status.connected = false;
      if (reason) this.status.lastError = reason;
      console.log(`[YouTubeChat] Disconnected${reason ? `: ${reason}` : ""}`);
      this.onStatusChange?.(this.getStatus());
    });

    const ok = await liveChat.start();
    if (!ok) {
      this.status.connected = false;
      this.status.lastError =
        this.status.lastError || "Could not connect — verify the stream is currently LIVE (or Unlisted & started).";
      this.onStatusChange?.(this.getStatus());
      throw new Error(this.status.lastError);
    }

    this.status.connected = true;
    this.status.liveId = liveChat.liveId ?? this.status.liveId;
    this.onStatusChange?.(this.getStatus());
    return this.getStatus();
  }

  disconnect(): void {
    if (this.chat) {
      try {
        this.chat.stop("User disconnected");
      } catch {
        // Ignore
      }
      this.chat = null;
    }
    this.status.connected = false;
    this.onStatusChange?.(this.getStatus());
  }
}
