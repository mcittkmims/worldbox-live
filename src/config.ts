import fs from "node:fs";
import path from "node:path";

/** Lightweight .env loader (no extra dependency required). */
function loadDotEnv(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

const num = (key: string, fallback: number): number => {
  const v = Number(process.env[key]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const config = {
  worldboxHost: process.env.WORLDBOX_HOST || "127.0.0.1",
  worldboxPort: num("WORLDBOX_PORT", 47017),
  overlayPort: num("OVERLAY_PORT", 3000),
  pollIntervalSeconds: num("POLL_INTERVAL_SECONDS", 120),
  spawnSpotlightSeconds: num("SPAWN_SPOTLIGHT_SECONDS", 4),
  camSpotlightSeconds: num("CAM_SPOTLIGHT_SECONDS", 5),
  respawnCooldownSeconds: num("RESPAWN_COOLDOWN_SECONDS", 60),
  camCooldownSeconds: num("CAM_COOLDOWN_SECONDS", 120),
  populationCap: num("POPULATION_CAP", 800),
  chatMode: (process.env.CHAT_MODE || "mock") as "mock" | "youtube",
  youtubeLiveUrl: process.env.YOUTUBE_LIVE_URL || "",
  youtubeClientId: process.env.YOUTUBE_CLIENT_ID || "",
  youtubeClientSecret: process.env.YOUTUBE_CLIENT_SECRET || "",
  youtubeRefreshToken: process.env.YOUTUBE_REFRESH_TOKEN || "",
};
