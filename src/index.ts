import { config } from "./config.js";
import { LiveDirector } from "./director.js";
import { OverlayServer } from "./server.js";
import { LiveState } from "./state.js";
import { WorldBoxClient } from "./wb-client.js";

const wb = new WorldBoxClient(config.worldboxHost, config.worldboxPort);
const state = new LiveState();

let director: LiveDirector;

const server = new OverlayServer({
  onChatCommand: (msg) => director.handleChat(msg),
  onAction: async (action) => {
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
      case "world_overview":
        return director.showWorldOverview(6);
      case "spawn_burst": {
        const names = ["Alex", "Maya", "Kai", "Luna", "Sam"];
        const replies: string[] = [];
        for (const n of names) {
          const r = await director.handleChat({
            userId: `bot_${n.toLowerCase()}_${Date.now()}`,
            username: n,
            text: "!spawn",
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
  onChatReply: (username, text) => server.broadcastChatReply(username, text),
});

async function main() {
  await server.listen(config.overlayPort);
  console.log(`\n🚀 WorldBox Live running!`);
  console.log(`   OBS Overlay (1080×1920): http://localhost:${config.overlayPort}/overlay`);
  console.log(`   Mock Chat Control Panel: http://localhost:${config.overlayPort}/mock\n`);
  await director.start();
}

process.on("SIGINT", () => {
  console.log("\nShutting down WorldBox Live...");
  director.stop();
  server.close();
  process.exit(0);
});

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
