# WorldBox Live — Master Plan

## 1. Product Vision & Stream Format

- **Target Format:** Single **9:16 Vertical YouTube Live (`1080×1920` @ 30 FPS)** designed for YouTube Shorts feed discovery.
- **Core Concept:** **"Chat Plays God" (Viewer-Driven Chaos)**
  - Viewers spawn themselves into a living WorldBox world as named, favorited heroes.
  - Every 2–3 minutes, chat votes on the next world-changing event (`1` Meteor, `2` Zombie Plague, `3` World War, `4` Spawn Dragon, etc.).
  - An autonomous Director keeps the camera glued to newly spawned viewers and active battles so the screen is never static.
- **Scale Path:** Start with **1 rock-solid live stream** on a single Mac. Once stable for 24 hours hands-free, the exact same `worldbox-live` stack can be cloned onto dedicated mini PCs/VMs to run multiple simultaneous streams.

---

## 2. How Players See & Track Themselves

WorldBox units are tiny on a full map, so viewer visibility is treated as a first-class feature across 5 layers:

| Layer | Mechanism | `worldbox-mcp` Tools Used |
|---|---|---|
| **1. Floating Nametags** | Transparent OBS Browser Source renders a live username pill + mini HP bar + kill count pinned directly above every visible viewer unit. | `get_unit` + `screen_point` *(batch endpoint in M3)* |
| **2. In-Game Marker** | Viewer units are marked **Favorite** (golden star visible even when zoomed out) and optionally granted a visual trait (`blessed` / `giant` / shield). | `spawn_unit`, `edit_unit` |
| **3. Spawn Spotlight** | Newly spawned viewers enter a fair FIFO spotlight queue; camera glides to them for 3–5 seconds while the overlay flashes an entrance card. | `camera_follow`, `camera_goto` |
| **4. Persistent HUD** | Top 5 Viewer Heroes leaderboard (by kills/age) + Live Event & Kill Feed (`⚔️ @Alex slew Orc`, `👑 @Maya became King`). | `get_unit`, `list_kingdoms`, `recent_events` |
| **5. Death → Respawn Loop** | When a viewer unit dies, a **Fallen Hero** card shows final stats (Age, Kills, Cause) and invites them to `!spawn` again after cooldown. | Diffed in `worldbox-live` state tracker |

---

## 3. Chat Commands & Safety Rules

### MVP Chat Commands
- `!spawn` / `!spawn <race>` — Spawn a hero with the viewer's YouTube username (1 living hero per viewer; 60s respawn cooldown after death).
- `!join <kingdom|color>` — Spawn inside a specific kingdom or faction.
- `!vote <1|2|3|4>` — Vote in the active 2-minute disaster/event poll (1 vote per user per poll).
- `!me` — Display/reply with the viewer's hero status (Alive/Dead, Age, Kills, HP, Kingdom).
- `!cam` — Queue the camera to check in on the viewer's hero for 5 seconds (per-user cooldown, e.g., 3 minutes).

### Moderation & Stability Guardrails
- **Username sanitization:** Strip special characters, clamp length (max 16 chars), and run a profanity/blocklist filter before placing any username on a unit or overlay (fallback: `Hero #123`).
- **Rate limits:** Per-user command cooldowns + global spawn queue cap (e.g., max 1 spotlight every 4s) so chat bursts never freeze the game or overlay.
- **Population cap:** Director monitors total world population and caps/thins NPCs (or triggers a dramatic Age of Chaos / World Reset) if population exceeds threshold (default `800`) to maintain smooth 30 FPS.

---

## 4. Technical Architecture

### Core Principle: Direct TCP, No LLM in the Fast Loop
`worldbox-live` connects directly to the `worldbox-mcp` C# mod over loopback TCP (`127.0.0.1:47017`, newline-delimited JSON)—bypassing stdio MCP and AI clients for sub-10ms latency and zero token cost on the core loop.

### Components
1. **`src/wb-client.ts` — WorldBox TCP Client**
   - Persistent auto-reconnecting TCP client for `127.0.0.1:47017`.
   - Typed wrappers for `spawn_unit`, `edit_unit`, `get_unit`, `screen_point`, `camera_follow`, `find_action`, `use_power`, `trigger_disaster`, `list_kingdoms`, `world_summary`.
2. **`src/state.ts` — Viewer & World State Store**
   - Maps `youtubeUserId -> { username, unitId, spawnedAt, lastKills, alive, cooldownUntil }`.
   - Diffs unit stats every tick to emit `spawn`, `kill`, `king`, and `death` events.
3. **`src/director.ts` — Autonomous Director Loop**
   - **Fast Tick (100–200ms):** Updates screen coordinates for visible viewer units and broadcasts to OBS overlay.
   - **Medium Tick (2–3s):** Updates leaderboard, kingdom stats, and checks if the camera spotlight has expired; if idle, calls `find_action` to move to an active battle.
   - **Poll Cycle (120–180s):** Opens a 4-option disaster/event poll, tallies chat votes, executes the winning power/disaster, and resets the timer.
   - **Anti-Stagnation:** If no wars are active for too long or one empire dominates >90% of the map, triggers a rebellion or dramatic World Reset countdown.
4. **`src/chat/` — Pluggable Chat Adapters**
   - `mock.ts`: Local HTTP/WebSocket control panel (`mock-chat.html`) to simulate viewers and test everything offline.
   - `youtube.ts`: Live YouTube Chat reader (quota-safe polling / listener) feeding the exact same command router.
5. **`src/server.ts` & `overlay/` — OBS Overlay Server**
   - Serves `overlay/index.html` (transparent `1080×1920` HUD) and `overlay/mock-chat.html`.
   - Broadcasts state snapshots and transient alerts (`spawn`, `death`, `poll_win`) over WebSocket.

---

## 5. Milestones

### Milestone 1 — Local Sandbox MVP
- [x] Implement `wb-client.ts` (TCP client to `127.0.0.1:47017` with reconnect)
- [x] Implement `state.ts` (viewer-to-unit registry, kill/death diffing, cooldowns)
- [x] Implement `director.ts` (spawn spotlight queue, auto-battle camera via `find_action`, 2-minute disaster poll)
- [x] Build `overlay/index.html` (`1080×1920` transparent OBS Browser Source: floating nametags, Top 5 leaderboard, poll bar, spawn/death banners)
- [x] Build `overlay/mock-chat.html` to simulate `!spawn`, `!vote`, `!me`, `!cam` locally
- [x] Verify end-to-end in OBS Studio capturing WorldBox at `1080×1920`

### Milestone 2 — Live YouTube Test
- [x] Add YouTube Live Chat adapter (`src/chat/youtube.ts`) + optional OAuth replier (`src/chat/youtube-reply.ts` & `npm run auth:youtube`)
- [x] Add username sanitization + profanity blocklist
- [x] Tune camera pacing, font sizes, and safe zones for YouTube Shorts/Vertical Live UI (avoiding YouTube's bottom title/chat overlay overlap)
- [ ] Run a 1–2 hour unlisted vertical test stream and verify latency, FPS, and chat responsiveness

### Milestone 3 — 24/7 Production Hardening
- [ ] Add a batch `tracked_units_screen_state` tool to `worldbox-mcp` so 20–50 floating nametags update smoothly in a single TCP call
- [ ] Add `Application.runInBackground` check/support if multitasking on macOS
- [ ] Add population cap & automatic World Reset cycle (New Era countdown)
- [ ] Add crash watchdog (monitors WorldBox + OBS + TCP heartbeat and recovers cleanly)
- [ ] Add loopable copyright-free background music + optional event-triggered AI/TTS announcements
