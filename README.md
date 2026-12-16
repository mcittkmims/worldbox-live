<div align="center">

# WorldBox Live

**24/7 interactive YouTube Live engine for WorldBox — Chat Plays God with live floating nametags, viewer-spawned heroes, polls, and an auto-camera director.**

[![Status: MVP Setup](https://img.shields.io/badge/Status-MVP_Setup-6366f1)](docs/PLAN.md)
[![Format: 9:16 Vertical Live](https://img.shields.io/badge/Format-9%3A16_Vertical_Live-e11d48)](docs/PLAN.md)
[![Stack: TypeScript · OBS · WebSocket](https://img.shields.io/badge/Stack-TypeScript_%C2%B7_OBS_%C2%B7_WebSocket-334155)](#architecture)
[![License: MIT](https://img.shields.io/badge/License-MIT-0ea5e9)](LICENSE)

[Overview](#overview) · [How Viewers See Themselves](#how-viewers-see-themselves) · [Architecture](#architecture) · [Quick Start](#quick-start) · [Roadmap](docs/PLAN.md)

</div>

---

## Overview

**WorldBox Live** turns a running copy of **WorldBox** (powered by [worldbox-mcp](https://github.com/mcittkmims/worldbox-mcp)) into an autonomous, chat-driven **YouTube Vertical Live (`1080×1920`)** stream.

Instead of manually playing on camera or using an LLM in a slow loop, a lightweight TypeScript **Director Daemon** talks directly to the `worldbox-mcp` in-game C# mod over loopback TCP (`127.0.0.1:47017`), reads live unit/kingdom state, runs chat-voted disasters, steers the camera to the action, and feeds a transparent **OBS Browser Source** overlay over WebSocket.

## How Viewers See Themselves

In WorldBox, individual units are tiny pixels on a large map. WorldBox Live solves viewer visibility with a 5-layer HUD and camera system:

1. **Live Floating Nametags** — Uses `worldbox-mcp`'s `screen_point` projection to pin a live username pill, mini HP bar, and kill badge directly above every visible viewer unit in OBS (plus WorldBox's in-game Favorite star).
2. **Guaranteed Spawn Spotlight** — Typing `!spawn` puts the viewer's new hero into a camera spotlight queue (`camera_follow` for 3–5s) with a pop-up entrance banner.
3. **Top 5 Viewer Heroes & Live Kill Feed** — Persistent on-screen leaderboard and event ticker (`⚔️ @Alex slew Orc Warrior`, `👑 @Maya became King`).
4. **On-Demand Tracking (`!me` / `!cam`)** — Viewers can check their hero's live stats or queue a camera check-in.
5. **Death Card → Respawn Loop** — When a viewer's hero dies, a dramatic Fallen Hero card displays their final stats (Age, Kills, Cause of Death) and prompts them to reincarnate after a cooldown.

## Architecture

```mermaid
flowchart LR
    YT["YouTube Live Chat<br/>(or Local Mock Chat)"] --> Dir["Live Director Daemon<br/>src/ (TypeScript · Node 20+)"]
    Dir <-->|"Newline JSON<br/>TCP 127.0.0.1:47017"| Mod["WorldBox MCP Mod<br/>(C# / Unity)"]
    Mod <--> Game["WorldBox<br/>(1080×1920)"]
    Dir -->|"WebSocket<br/>HUD + Screen Coords"| Overlay["OBS Browser Source<br/>overlay/ (HTML/CSS/JS)"]
    Game -->|"Window Capture"| OBS["OBS Studio<br/>(1080×1920 RTMP)"]
    Overlay -->|"Transparent Layer"| OBS
    OBS --> Stream["YouTube Vertical Live"]
```

## Project Structure

```text
worldbox-live/
├── docs/
│   └── PLAN.md           # Full architecture, commands, safety rules & 3-milestone plan
├── src/                  # Director daemon, WorldBox TCP client, chat adapters, WS server
│   └── index.ts
├── overlay/              # Transparent 1080×1920 OBS Browser Source HUD
│   └── index.html
├── .env.example          # Environment configuration template
├── package.json
└── tsconfig.json
```

## Requirements

- **macOS 15+** (or any OS running WorldBox with the `worldbox-mcp` C# mod enabled)
- **WorldBox** on Steam with [worldbox-mcp](https://github.com/mcittkmims/worldbox-mcp) installed (`WorldBoxMcp.dll` listening on `127.0.0.1:47017`)
- **Node.js 20+**
- **OBS Studio** (configured with a `1080×1920` 30fps canvas for YouTube Vertical Live)

## Quick Start

> **Note:** This repository is currently at the initial setup & planning stage. See [docs/PLAN.md](docs/PLAN.md) for the Milestone 1–3 build plan.

```bash
git clone https://github.com/mcittkmims/worldbox-live.git
cd worldbox-live
cp .env.example .env
npm install
npm run dev
```

### OBS Studio Setup (2 Layers)

1. Set OBS Canvas & Output resolution to **`1080×1920`** at **30 FPS**.
2. **Bottom Layer:** Add a **Window Capture** source targeting the WorldBox window (sized to `1080×1920`).
3. **Top Layer:** Add a **Browser Source** pointed at `http://localhost:3000/overlay` (`1080×1920`, transparent background).

## Roadmap

See [docs/PLAN.md](docs/PLAN.md) for full details:

- **Milestone 1 — Local Sandbox MVP:** Direct TCP client to `worldbox-mcp`, viewer registry, floating nametags overlay, spawn spotlight queue, disaster polls, and local `mock-chat` tester.
- **Milestone 2 — Live YouTube Test:** Real YouTube Live Chat ingestion, rate limiting & profanity filter, auto-camera battle director, anti-stagnation loop, and unlisted vertical test stream.
- **Milestone 3 — 24/7 Production Hardening:** Population caps, crash watchdog, batch screen-coordinate mod endpoint for 20+ smooth nametags, background music, and optional TTS announcements.

## License

[MIT](LICENSE)
