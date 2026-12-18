import { YouTubeChatReplier } from "./chat/youtube-reply.js";
import { YouTubeChatReader } from "./chat/youtube.js";
import { config } from "./config.js";
import { LiveDirector } from "./director.js";
import { OverlayServer } from "./server.js";
import { LiveState } from "./state.js";
import { EventTtsService } from "./tts.js";
import { StreamWatchdog } from "./watchdog.js";
import { WorldBoxClient } from "./wb-client.js";

const wb = new WorldBoxClient(config.worldboxHost, config.worldboxPort);
const state = new LiveState();
const ytReplier = new YouTubeChatReplier();
const tts = new EventTtsService();
const watchdog = new StreamWatchdog(wb);

let director: LiveDirector;
let server: OverlayServer;

const ytReader = new YouTubeChatReader(
  (msg) => {
    void director.handleChat(msg);
  },
  (status) => {
    server?.broadcastYouTubeStatus({
      ...status,
      replyConfigured: ytReplier.isConfigured(),
      replyReady: ytReplier.isReady(),
    });
    if (status.connected && status.liveId && ytReplier.isConfigured() && !ytReplier.isReady()) {
      void ytReplier.bindToLiveVideo(status.liveId).then(() => {
        server?.broadcastYouTubeStatus({
          ...ytReader.getStatus(),
          replyConfigured: ytReplier.isConfigured(),
          replyReady: ytReplier.isReady(),
        });
      });
    }
  },
);

function getYouTubeStatus() {
  return {
    ...ytReader.getStatus(),
    replyConfigured: ytReplier.isConfigured(),
    replyReady: ytReplier.isReady(),
  };
}

const traitIconCache = new Map<string, Buffer>();

server = new OverlayServer({
  onChatCommand: (msg) => director.handleChat(msg),
  getYouTubeStatus,
  getHealthStatus: () => watchdog.getHealth(),
  getTtsClip: (clipId) => tts.getClip(clipId),
  getTraitIconPng: async (traitId) => {
    const cached = traitIconCache.get(traitId);
    if (cached) return cached;
    const res = await wb.callTool<{ png_base64?: string }>("get_trait_icon", { id: traitId }, 2500);
    if (!res.png_base64) return null;
    const buf = Buffer.from(res.png_base64, "base64");
    traitIconCache.set(traitId, buf);
    return buf;
  },
  getUnitSpritePng: async (unitId) => {
    const res = await wb.callTool<{ png_base64?: string }>("get_unit_sprite", { unit_id: unitId }, 2500);
    if (!res.png_base64) return null;
    return Buffer.from(res.png_base64, "base64");
  },
  onAction: async (action, payload) => {
    switch (action) {
      case "trigger_poll":
        return director.triggerPollNow();
      case "prep_window":
        await director.prepVerticalWindow(true);
        return { message: "WorldBox resized to 1080x1920 vertical & HUD hidden." };
      case "show_hud":
        await wb.uiSet(true);
        return { message: "WorldBox HUD restored." };
      case "seed_kingdoms":
        return director.seedKingdoms(12);
      case "new_era":
        return director.startNewEra(payload?.template ? String(payload.template) : undefined);
      case "world_overview":
        return director.showWorldOverview(6);
      case "youtube_connect": {
        const target = String(payload?.target || config.youtubeLiveUrl || "").trim();
        const st = await ytReader.connect(target);
        if (st.liveId && ytReplier.isConfigured()) {
          await ytReplier.bindToLiveVideo(st.liveId);
        }
        return getYouTubeStatus();
      }
      case "youtube_disconnect":
        ytReader.disconnect();
        ytReplier.clearBinding();
        return getYouTubeStatus();
      case "spawn_burst": {
        const names = ["Alex", "Maya", "Kai", "Luna", "Sam"];
        const replies: string[] = [];
        for (const n of names) {
          const r = await director.handleChat({
            userId: `bot_${n.toLowerCase()}_${Date.now()}`,
            username: n,
            text: "join",
          });
          if (r) replies.push(r);
        }
        return { spawned: replies.length };
      }
      default:
        throw new Error(`Unknown action: ${action}`);
    }
  },
});

director = new LiveDirector(wb, state, {
  onState: (snapshot) => server.broadcastState(snapshot),
  onAlert: (alert) => server.broadcastAlert(alert),
  onChatReply: (username, text) => {
    server.broadcastChatReply(username, text);
    ytReplier.enqueueReply(text);
  },
  onSpeak: (text) => {
    void tts.synthesizeSequence(text).then((urls) => {
      if (urls && urls.length > 0) server.broadcastTts(urls);
    });
  },
});

const CHAT_REMINDERS = [
  "⚔️ Want to play? Type join in chat to enter the world, or join 1 (Humans), join 2 (Elves), join 3 (Orcs), join 4 (Dwarves)!",
  "🌋 Vote for the next world disaster by typing 1, 2, 3, or 4 in chat! Last surviving species wins the Era!",
  "🎥 Already in the world? Type me to check your hero's stats & kills, or cam to put the camera on your hero!",
  "👑 New here? Type join in chat right now — your own hero will appear on screen with your name above their head!",
];
let reminderIndex = 0;
let reminderTimer: NodeJS.Timeout | null = null;
let lastReminderMessagesCount = -1;
let lastReminderSentAt = 0;

function sendChatReminder() {
  if (!ytReplier.isReady()) return;
  const st = ytReader.getStatus();
  const now = Date.now();
  // Avoid stacking bot messages when chat is silent: only post if a viewer chatted OR 45+ min elapsed
  if (lastReminderMessagesCount >= 0 && st.messagesReceived <= lastReminderMessagesCount && now - lastReminderSentAt < 45 * 60_000) {
    return;
  }
  const text = CHAT_REMINDERS[reminderIndex % CHAT_REMINDERS.length];
  reminderIndex++;
  lastReminderMessagesCount = st.messagesReceived + 1;
  lastReminderSentAt = now;
  server.broadcastChatReply("WorldBoxBot", text);
  ytReplier.enqueueReply(text);
}

function startChatReminders() {
  if (reminderTimer) return;
  const intervalSec = Math.max(300, Number(process.env.CHAT_REMINDER_SECONDS ?? 1500));
  reminderTimer = setInterval(() => sendChatReminder(), intervalSec * 1000);
}

function stopChatReminders() {
  if (reminderTimer) {
    clearInterval(reminderTimer);
    reminderTimer = null;
  }
}

async function main() {
  await server.listen(config.overlayPort);
  console.log(`\n🚀 WorldBox Live running!`);
  console.log(`   OBS Overlay (1080×1920): http://localhost:${config.overlayPort}/overlay`);
  console.log(`   Control & Chat Panel:    http://localhost:${config.overlayPort}/mock\n`);
  await director.start();
  watchdog.start();
  startChatReminders();
  tts.warmUpWorker();

  if (config.youtubeLiveUrl) {
    console.log(`[YouTubeChat] Auto-connecting to ${config.youtubeLiveUrl}...`);
    ytReader.connect(config.youtubeLiveUrl).catch((err) => {
      console.warn(`[YouTubeChat] Auto-connect failed: ${err instanceof Error ? err.message : err}`);
    });
  }
}

process.on("unhandledRejection", (err) => {
  console.warn("[WorldBoxLive] Unhandled rejection (kept alive):", err instanceof Error ? err.message : err);
});

process.on("SIGINT", () => {
  console.log("\nShutting down WorldBox Live...");
  stopChatReminders();
  tts.stop();
  watchdog.stop();
  ytReader.disconnect();
  director.stop();
  server.close();
  process.exit(0);
});

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
