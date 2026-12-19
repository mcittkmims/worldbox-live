import { config } from "./config.js";
import { loadPersistedStats, recordHallOfFame, savePersistedStats, type PersistedStats } from "./persistence.js";
import { LiveState, sanitizeUsername } from "./state.js";
import { paintWorldLive, wipeMapCompletely } from "./world-painter.js";
import type {
  ChatCommandMessage,
  OverlayAlert,
  OverlayStateSnapshot,
  PollOption,
  ViewerHero,
  WbCity,
} from "./types.js";
import { WorldBoxClient } from "./wb-client.js";

const PLAYABLE_SPECIES: Record<string, string> = {
  human: "human",
  elf: "elf",
  orc: "orc",
  dwarf: "dwarf",
  skeleton: "skeleton",
  demon: "demon",
  cold_one: "cold_one",
  wolf: "wolf",
  bear: "bear",
};

const DEFAULT_SPECIES = ["human", "elf", "orc", "dwarf"] as const;
const SPECIES_LABELS: Record<string, string> = {
  human: "Humans",
  elf: "Elves",
  orc: "Orcs",
  dwarf: "Dwarves",
};
const ERA_GENERATORS: Array<{ template: string; label: string }> = [
  { template: "four_continents", label: "Four Continents" },
  { template: "ring_world", label: "Ring World" },
  { template: "twin_continents", label: "Twin Continents" },
  { template: "grand_pangaea", label: "Grand Pangaea" },
  { template: "crossroads", label: "Crossroads" },
  { template: "archipelago", label: "Archipelago" },
  { template: "north_south", label: "North vs South" },
  { template: "crescent", label: "Crescent Bay" },
];

const HERO_TRAITS = ["agile", "fast", "lucky", "eagle_eyed", "savage", "ambitious"];
const HERO_CORE_TRAITS = [
  "immortal",
  "immune",
  "blessed",
  "giant",
  "tough",
  "strong",
  "regeneration",
  "fire_proof",
  "freeze_proof",
  "veteran",
];
const STARTER_WEAPON_TYPES = ["sword", "bow", "axe", "spear", "hammer"];
const STARTER_TIERS = ["steel", "silver", "mythril", "adamantine"];
const KILL_STREAK_MILESTONES = [3, 5, 10, 20, 35, 50];

function rollStarterKit(): string[] {
  const pick = <T>(arr: T[]): T => arr[Math.floor(Math.random() * arr.length)];
  const wType = pick(STARTER_WEAPON_TYPES);
  const kit = [
    `${wType}_${pick(STARTER_TIERS)}`,
    `armor_${pick(STARTER_TIERS)}`,
    `helmet_${pick(STARTER_TIERS)}`,
    `boots_${pick(STARTER_TIERS)}`,
  ];
  if (Math.random() < 0.65) kit.push(`ring_${pick(STARTER_TIERS)}`);
  if (Math.random() < 0.5) kit.push(`amulet_${pick(STARTER_TIERS)}`);
  return kit;
}

const AMBIENT_CHAMPIONS = [
  "Kael", "Lyra", "Grom", "Thorin", "Vex", "Aria", "Drax", "Mira",
  "Orin", "Sora", "Bram", "Zara", "Talia", "Ronan", "Nyx", "Cyrus",
  "Freya", "Korg", "Alaric", "Sylvi",
];

function formatKingdom(raw?: string): string {
  if (!raw || raw.startsWith("nomads_")) return "Wilderness";
  return raw;
}

export interface DirectorHooks {
  onState: (snapshot: OverlayStateSnapshot) => void;
  onAlert: (alert: OverlayAlert) => void;
  onChatReply: (username: string, text: string) => void;
  onSpeak?: (text: string) => void;
}

export class LiveDirector {
  private wb: WorldBoxClient;
  private state: LiveState;
  private hooks: DirectorHooks;

  private fastTimer: NodeJS.Timeout | null = null;
  private mediumTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;

  private fastBusy = false;
  private mediumBusy = false;
  private pollBusy = false;
  private lastBattleFocusAt = 0;
  private lastWorldOverviewAt = Date.now();
  private lastWindowCheckAt = 0;
  private overviewUntil = 0;
  private kingdomTourIndex = 0;
  private heroTourIndex = 0;
  private lastHeroRotateAt = 0;
  private lastAmbientSpawnAt = 0;
  private lastWarCheckAt = 0;
  private lastCommentatorAt = 0;
  private lastReinforceAt = 0;
  private commentatorIndex = 0;
  private lastCountdownRoundSpoken = -1;
  private powerCooldowns = new Map<string, number>();
  private trackedTopHeroId: string | null = null;
  private batchSupported = true;
  private kingdomSpeciesCache = new Map<string, string>();
  private speciesPopulations = new Map<string, number>();
  private lastSpeciesReviveAt = new Map<string, number>();
  private knownKingdomIds = new Set<string>();
  private kingdomShieldUntil = new Map<string, number>();
  private attackerCooldownUntil = new Map<string, number>();
  private trackedWars = new Map<string, { attackers: string[]; defenders: string[] }>();
  private persisted: PersistedStats;
  private speciesWins = new Map<string, number>();
  private eraNumber = 1;
  private eraMapLabel = "Four Continents";
  private eraStartedAt = Date.now();
  private eraHadMultipleSpecies = false;
  private eraResetting = false;
  private rulesApplied = false;
  private initialScanDone = false;

  constructor(wb: WorldBoxClient, state: LiveState, hooks: DirectorHooks) {
    this.wb = wb;
    this.state = state;
    this.hooks = hooks;
    this.persisted = loadPersistedStats();
    this.eraNumber = this.persisted.eraNumber;
    this.eraMapLabel = this.persisted.eraMapLabel;
    for (const [sp, wins] of Object.entries(this.persisted.speciesWins)) {
      this.speciesWins.set(sp, wins);
    }
  }

  async start(): Promise<void> {
    const up = await this.wb.ping();
    console.log(
      up
        ? `[WorldBox] Connected to mod on ${config.worldboxHost}:${config.worldboxPort}`
        : `[WorldBox] Waiting for WorldBox mod on ${config.worldboxHost}:${config.worldboxPort}...`,
    );

    this.fastTimer = setInterval(() => void this.fastTick(), 16);
    this.mediumTimer = setInterval(() => void this.mediumTick(), 2500);
    this.pollTimer = setInterval(() => void this.pollTick(), 1000);
    this.emitState();
  }

  stop(): void {
    if (this.fastTimer) clearInterval(this.fastTimer);
    if (this.mediumTimer) clearInterval(this.mediumTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  /** Handle an incoming chat message from YouTube or the local mock panel. */
  async handleChat(msg: ChatCommandMessage): Promise<string | null> {
    const text = msg.text.trim();
    if (!text) return null;

    const username = sanitizeUsername(msg.username);
    const userId = msg.userId || username.toLowerCase();
    const lower = text.toLowerCase();

    // Quick vote: "1" | "2" | "3" | "4" or "vote 1" / "!vote 1"
    const voteMatch = lower.match(/^(?:!?vote\s+)?([1-4])$/);
    if (voteMatch) {
      const choice = voteMatch[1] as "1" | "2" | "3" | "4";
      const opt = this.state.castVote(userId, choice);
      if (opt) {
        this.emitState();
        return `${username} voted for ${opt.emoji} ${opt.label}!`;
      }
      return null;
    }

    // Zero-symbol mobile-friendly join: "join", "join 1-4", "!join", "!join 1-4", or direct species word ("human", "elf", "orc", "dwarf")
    const joinMatch = lower.match(/^!?join(?:\s+(.+))?$/);
    if (joinMatch) {
      const arg = (joinMatch[1] ?? "").trim();
      return this.handleSpawnCommand(userId, username, "join", arg);
    }

    if (PLAYABLE_SPECIES[lower]) {
      return this.handleSpawnCommand(userId, username, "join", lower);
    }

    if (lower === "me" || lower === "!me" || lower === "stats" || lower === "!stats") {
      return this.handleMeCommand(userId, username);
    }

    if (lower === "cam" || lower === "!cam" || lower === "find" || lower === "!find") {
      return this.handleCamCommand(userId, username);
    }

    // Distinct Instant Chat God Powers (15s per-user cooldown, different from 1-4 disaster votes): nuke | ufo | boss | bandits | freeze
    const powerMatch = lower.match(/^!?(nuke|ufo|alien|boss|demon|bandits?|freeze|ice)$/);
    if (powerMatch) {
      const raw = powerMatch[1];
      const normalized: "nuke" | "ufo" | "boss" | "bandits" | "freeze" =
        raw === "alien" ? "ufo" : raw === "demon" ? "boss" : raw.startsWith("bandit") ? "bandits" : raw === "ice" ? "freeze" : (raw as "nuke" | "ufo" | "boss" | "freeze");
      return this.handleChatPowerCommand(userId, username, normalized);
    }

    return null;
  }

  private async handleSpawnCommand(
    userId: string,
    username: string,
    mode: "spawn" | "join",
    arg: string,
  ): Promise<string> {
    const existing = this.state.getViewerByUserId(userId);
    if (existing?.alive) {
      const reply = `@${username} your hero is already alive (Age ${existing.age}, ${existing.kills} kills)! Type cam to find them.`;
      this.hooks.onChatReply(username, reply);
      return reply;
    }

    const cooldownUntil = this.state.respawnCooldowns.get(userId) ?? 0;
    if (Date.now() < cooldownUntil) {
      const secs = Math.ceil((cooldownUntil - Date.now()) / 1000);
      const reply = `@${username} respawn cooldown: ${secs}s remaining.`;
      this.hooks.onChatReply(username, reply);
      return reply;
    }

    if (!this.wb.connected && !(await this.wb.ping())) {
      const reply = `WorldBox is not connected yet — launch WorldBox with Experimental mode enabled.`;
      this.hooks.onChatReply(username, reply);
      return reply;
    }

    let requestedSpecies: string | undefined;
    let targetKingdom: string | undefined;

    if (arg) {
      const key = arg.toLowerCase().replace(/\s+/g, "_");
      if (PLAYABLE_SPECIES[key]) {
        requestedSpecies = PLAYABLE_SPECIES[key];
        targetKingdom = requestedSpecies;
      } else {
        targetKingdom = arg;
      }
    }

    const loc = await this.pickSpawnLocation(targetKingdom);
    const species = requestedSpecies ?? loc.species ?? DEFAULT_SPECIES[Math.floor(Math.random() * DEFAULT_SPECIES.length)];
    // Fire TTS early in parallel with WorldBox spawn RPCs so voice arrives right on beat
    this.hooks.onSpeak?.(`${username} joined as a ${species}!`);
    const spawned = await this.wb.spawnUnit(species, loc.x, loc.y, 1);
    const unitId = spawned.unit_ids?.[0];
    if (!unitId) {
      const reply = `@${username} couldn't spawn right now — try again in a moment!`;
      this.hooks.onChatReply(username, reply);
      return reply;
    }

    const trait = HERO_TRAITS[Math.floor(Math.random() * HERO_TRAITS.length)];
    await this.wb
      .editUnit(unitId, {
        name: username,
        favorite: false,
        add_traits: [...HERO_CORE_TRAITS, trait],
        remove_traits: ["pacifist", "weak", "tiny", "unlucky"],
        full_health: true,
      })
      .catch((err) => console.warn("[Director] editUnit warning:", err instanceof Error ? err.message : err));
    // Equip full high-tier starter kit, wait 150ms for WorldBox to recalculate new 600-900 max HP, THEN top off to 100%!
    await this.wb.callTool("edit_items", { unit_id: unitId, give: rollStarterKit() }, 1500).catch(() => {});
    await this.wb.usePower("powerup", loc.x, loc.y, { radius: 2, duration: 0.5 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 180));
    await this.wb.editUnit(unitId, { full_health: true }).catch(() => {});

    let detail = null;
    try {
      detail = await this.wb.getUnit(unitId);
    } catch {
      // Fallback to defaults if unit detail isn't ready yet
    }

    const hero: ViewerHero = {
      userId,
      username,
      unitId,
      species,
      trait,
      alive: true,
      spawnedAt: Date.now(),
      x: detail?.x ?? loc.x,
      y: detail?.y ?? loc.y,
      age: detail?.age ?? 0,
      level: detail?.level ?? 1,
      kills: detail?.kills ?? 0,
      health: detail?.health ?? 100,
      healthMax: detail?.health_max ?? 100,
      kingdom: formatKingdom(detail?.kingdom ?? loc.kingdom),
      king: Boolean(detail?.king),
      doing: detail?.doing ?? "Exploring",
      traits: detail?.traits ?? [trait],
      statuses: detail?.statuses ?? [],
    };

    this.state.registerHero(hero);
    this.state.enqueueSpotlight({
      userId,
      username,
      unitId,
      reason: "spawn",
      durationSeconds: config.spawnSpotlightSeconds,
    });

    this.hooks.onAlert(
      this.state.makeAlert(
        "spawn",
        `⚔️ ${username} Joined the World!`,
        `${species.toUpperCase()} · ${hero.kingdom} · Trait: ${trait}`,
        "#22c55e",
        4000,
      ),
    );

    const reply = `@${username} spawned as a ${trait} ${species} in ${hero.kingdom}!`;
    this.hooks.onChatReply(username, reply);
    this.emitState();
    return reply;
  }

  private handleMeCommand(userId: string, username: string): string | null {
    const cd = this.state.meCooldowns.get(userId) ?? 0;
    if (Date.now() < cd) return null;
    this.state.meCooldowns.set(userId, Date.now() + 15_000);

    const hero = this.state.getViewerByUserId(userId);
    if (!hero) {
      const reply = `@${username} you don't have a hero yet! Type join or join 1-4 to enter the world.`;
      this.hooks.onChatReply(username, reply);
      return reply;
    }
    const killsText = hero.kills === 1 ? "1 kill" : `${hero.kills} kills`;
    const status = hero.alive
      ? `Alive (Age ${hero.age}) | ${killsText} | HP ${hero.health}/${hero.healthMax} | ${hero.kingdom}`
      : `Fallen (Age ${hero.age}, ${killsText}) — type !spawn to reincarnate`;
    const reply = `@${username}: ${status}`;
    this.hooks.onChatReply(username, reply);
    return reply;
  }

  private handleCamCommand(userId: string, username: string): string {
    const hero = this.state.getViewerByUserId(userId);
    if (!hero || !hero.alive) {
      const reply = `@${username} you need a living hero first! Type !spawn.`;
      this.hooks.onChatReply(username, reply);
      return reply;
    }
    const cd = this.state.camCooldowns.get(userId) ?? 0;
    if (Date.now() < cd) {
      const secs = Math.ceil((cd - Date.now()) / 1000);
      const reply = `@${username} !cam cooldown: ${secs}s remaining.`;
      this.hooks.onChatReply(username, reply);
      return reply;
    }
    this.state.camCooldowns.set(userId, Date.now() + config.camCooldownSeconds * 1000);
    this.state.enqueueSpotlight({
      userId,
      username,
      unitId: hero.unitId,
      reason: "cam",
      durationSeconds: config.camSpotlightSeconds,
    });
    const reply = `@${username} camera spotlight queued for your hero!`;
    this.hooks.onChatReply(username, reply);
    return reply;
  }

  /** Fast loop (~30 FPS): batch-fetch living viewer units + exact float screen coords for instant nametags. */
  private async fastTick(): Promise<void> {
    if (this.fastBusy) return;
    this.fastBusy = true;
    try {
      if (!this.wb.connected) {
        this.emitState();
        return;
      }

      const living = this.state.getLivingViewers();
      this.state.pruneGravestones();
      if (living.length === 0 && this.state.gravestones.length === 0) {
        return;
      }

      if (this.batchSupported && living.length > 0) {
        try {
          const batch = await this.wb.unitsScreenState(living.map((h) => h.unitId));
          const byId = new Map(batch.units.map((u) => [u.id, u]));

          for (const hero of living) {
            const u = byId.get(hero.unitId);
            if (!u || !u.alive) {
              await this.handleHeroDeath(hero);
              continue;
            }

            const prevKills = hero.kills;
            const wasKing = hero.king;

            hero.x = u.x ?? hero.x;
            hero.y = u.y ?? hero.y;
            hero.age = u.age ?? hero.age;
            hero.level = u.level ?? hero.level;
            hero.kills = u.kills ?? 0;
            hero.health = u.health ?? hero.health;
            hero.healthMax = u.health_max ?? hero.healthMax;
            hero.kingdom = formatKingdom(u.kingdom);
            hero.king = Boolean(u.king);

            if (hero.kills > prevKills) {
              const kt = hero.kills === 1 ? "1 kill" : `${hero.kills} kills`;
              this.state.addFeed("kill", `${hero.username} reached ${kt}!`);
              const milestone = KILL_STREAK_MILESTONES.find((m) => prevKills < m && hero.kills >= m);
              if (milestone) {
                this.hooks.onSpeak?.(`${hero.username} is on an unstoppable kill streak!`);
                this.hooks.onAlert(
                  this.state.makeAlert(
                    "info",
                    `🔥 ${hero.username.toUpperCase()} — ${milestone} KILL STREAK!`,
                    `Unstoppable ${hero.species} warrior of ${hero.kingdom}!`,
                    "#f4c542",
                    4200,
                  ),
                );
              }
            }
            if (!wasKing && hero.king) {
              this.state.addFeed("king", `${hero.username} became King of ${hero.kingdom}!`);
              this.hooks.onSpeak?.(`All hail King ${hero.username}!`);
              this.hooks.onAlert(
                this.state.makeAlert(
                  "info",
                  `ALL HAIL KING ${hero.username.toUpperCase()}!`,
                  `Crowned ruler of ${hero.kingdom}`,
                  "#f4c542",
                  5000,
                ),
              );
            }

            hero.screen = {
              nx: batch.screen_width > 0 && u.px !== undefined ? u.px / batch.screen_width : -1,
              ny: batch.screen_height > 0 && u.py !== undefined ? u.py / batch.screen_height : -1,
              onScreen: Boolean(u.on_screen),
            };
          }

          await this.updateGravestonePositions();
          this.emitState();
          return;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg.includes("unknown tool") || msg.includes("not found")) {
            this.batchSupported = false;
            console.warn("[Director] Mod does not have units_screen_state yet; falling back to per-unit polling.");
          } else {
            return;
          }
        }
      }

      if (living.length === 0) {
        await this.updateGravestonePositions();
        this.emitState();
        return;
      }

      // Fallback when running an older WorldBoxMcp.dll
      for (const hero of living) {
        try {
          const detail = await this.wb.getUnit(hero.unitId);
          hero.x = detail.x;
          hero.y = detail.y;
          hero.age = detail.age;
          hero.kills = detail.kills ?? 0;
          hero.health = detail.health ?? hero.health;
          hero.healthMax = detail.health_max ?? hero.healthMax;
          hero.kingdom = formatKingdom(detail.kingdom);
          hero.king = Boolean(detail.king);

          const pt = await this.wb.screenPoint(hero.x, hero.y);
          hero.screen = {
            nx: pt.screen_width > 0 ? pt.px / pt.screen_width : -1,
            ny: pt.screen_height > 0 ? pt.py / pt.screen_height : -1,
            onScreen: pt.on_screen,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg.includes("no living unit")) {
            await this.handleHeroDeath(hero);
          } else {
            break;
          }
        }
      }

      await this.updateGravestonePositions();
      this.emitState();
    } finally {
      this.fastBusy = false;
    }
  }

  /** Medium loop (2.5s): maintain connection, update kingdoms, run camera spotlight / battle director. */
  private async mediumTick(): Promise<void> {
    if (this.mediumBusy || this.eraResetting) return;
    this.mediumBusy = true;
    try {
      if (!this.wb.connected) {
        const ok = await this.wb.ping();
        if (!ok) return;
        console.log("[WorldBox] Reconnected to mod.");
      }

      if (!this.rulesApplied) {
        await this.applyEternalWorldRules();
      }

      // Periodically ensure WorldBox stays in 9:16 vertical windowed mode (never stuck in landscape fullscreen)
      if (Date.now() - this.lastWindowCheckAt > 30_000) {
        this.lastWindowCheckAt = Date.now();
        await this.ensureVerticalWindow();
      }

      try {
        this.state.kingdoms = await this.wb.listKingdoms();
        const nowTs = Date.now();
        for (const k of this.state.kingdoms) {
          if (!this.knownKingdomIds.has(k.id)) {
            this.knownKingdomIds.add(k.id);
            // Newly founded kingdoms (after initial startup scan) get a 40s defensive shield
            if (this.initialScanDone) {
              this.kingdomShieldUntil.set(k.id, nowTs + 40_000);
            }
          }
          if (!this.kingdomSpeciesCache.has(k.id) && k.capital_x !== undefined && k.capital_y !== undefined) {
            const sp = await this.detectSpeciesAt(k.capital_x, k.capital_y);
            if (sp) this.kingdomSpeciesCache.set(k.id, sp);
          }
          const detectedSp = this.kingdomSpeciesCache.get(k.id);
          const targetName = detectedSp ? SPECIES_LABELS[detectedSp] : undefined;
          if (targetName && k.name !== targetName) {
            try {
              await this.wb.callTool("edit_meta", { kind: "kingdom", id: k.id, name: targetName }, 1200);
              k.name = targetName;
            } catch {
              // Non-fatal
            }
          }
        }
        await this.enforceWarRules();
        await this.enforceSingleKingdomPerSpecies();
        if (this.initialScanDone) {
          await this.checkEraVictory();
        } else {
          this.initialScanDone = true;
        }
      } catch {
        // Non-fatal
      }

      const now = Date.now();

      // Clear expired spotlight
      if (this.state.activeSpotlight && now >= this.state.activeSpotlight.endsAt) {
        this.state.activeSpotlight = null;
      }

      // End active World Map Overview cleanly
      if (this.overviewUntil > 0 && now >= this.overviewUntil) {
        this.overviewUntil = 0;
        try {
          await this.wb.callTool("set_map_mode", { mode: "none" });
          await this.wb.callTool("ui_set", { nameplates: false });
        } catch {
          // Non-fatal
        }
        this.lastBattleFocusAt = 0; // immediately zoom back into action
      }

      // Refresh full traits/statuses/doing for whichever hero is currently spotlighted
      const focusedHeroId = this.state.activeSpotlight?.unitId ?? this.trackedTopHeroId;
      if (focusedHeroId) {
        const focusedHero = this.state.getLivingViewers().find((h) => h.unitId === focusedHeroId);
        if (focusedHero) {
          try {
            const full = await this.wb.getUnit(focusedHero.unitId);
            focusedHero.traits = full.traits ?? focusedHero.traits;
            focusedHero.statuses = full.statuses ?? focusedHero.statuses;
            focusedHero.doing = full.doing ?? focusedHero.doing;
          } catch {
            // Non-fatal
          }
        }
      }

      // Start next queued spotlight if none active
      if (!this.state.activeSpotlight && this.state.spotlightQueue.length > 0) {
        if (this.overviewUntil > 0) {
          this.overviewUntil = 0;
          try {
            await this.wb.callTool("set_map_mode", { mode: "none" });
            await this.wb.callTool("ui_set", { nameplates: false });
          } catch {}
        }
        const next = this.state.spotlightQueue.shift()!;
        const hero = this.state.getViewerByUserId(next.userId);
        if (hero?.alive) {
          try {
            await this.wb.cameraFollow(hero.unitId, 28);
            this.trackedTopHeroId = null;
            this.state.activeSpotlight = {
              ...next,
              endsAt: now + next.durationSeconds * 1000,
            };
            this.state.cameraFocusLabel =
              next.reason === "spawn"
                ? `Spotlight · New Hero ${hero.username}`
                : `Cam Request · ${hero.username}`;
          } catch {
            // Unit died before camera reached it
          }
        }
      }

      // Every 50s (when no spotlight is active), zoom out for 6s to show whole-world territory borders
      if (!this.state.activeSpotlight && this.overviewUntil === 0 && now - this.lastWorldOverviewAt > 50_000) {
        this.trackedTopHeroId = null;
        await this.showWorldOverview(6);
      }

      // If no spotlight or overview active, hunt active battles every 7s or rotate through active heroes
      if (!this.state.activeSpotlight && this.overviewUntil === 0 && now - this.lastBattleFocusAt > 7_000) {
        this.lastBattleFocusAt = now;
        try {
          const action = await this.wb.findAction();
          const battle = action.battles?.[0];
          if (battle) {
            this.trackedTopHeroId = null;
            await this.wb.cameraFollow();
            await this.wb.cameraGoto(battle.x, battle.y, 34, 1.1);
            this.state.cameraFocusLabel = battle.near_city
              ? `LIVE BATTLE · ${battle.near_city}`
              : `LIVE BATTLE (${battle.deaths} FALLEN)`;
          } else {
            const allLiving = this.state
              .getLivingViewers()
              .sort((a, b) => b.kills - a.kills || b.age - a.age);
            // Prefer heroes who aren't sleeping so the camera stays on active units!
            const awake = allLiving.filter((h) => !/sleep/i.test(h.doing || ""));
            const living = awake.length > 0 ? awake : allLiving;
            if (living.length > 0) {
              const currentStillAlive = living.some((h) => h.unitId === this.trackedTopHeroId);
              if (!currentStillAlive || now - this.lastHeroRotateAt >= 14_000) {
                const idx = this.heroTourIndex % living.length;
                const hero = living[idx];
                this.heroTourIndex++;
                this.lastHeroRotateAt = now;
                this.trackedTopHeroId = hero.unitId;
                await this.wb.cameraFollow(hero.unitId, 28);
                this.state.cameraFocusLabel =
                  idx === 0
                    ? `Tracking #1 Hero · ${hero.username}`
                    : `Following Hero · ${hero.username}`;
              }
            } else {
              // No viewer heroes alive: smoothly slide close-up through living kingdoms & NPC towns!
              this.trackedTopHeroId = null;
              const tourKingdoms = this.state.kingdoms.filter(
                (k) => k.capital_x !== undefined && k.capital_y !== undefined,
              );
              if (tourKingdoms.length > 0) {
                const k = tourKingdoms[this.kingdomTourIndex % tourKingdoms.length];
                this.kingdomTourIndex++;
                const sp = this.kingdomSpeciesCache.get(k.id);
                const spLabel = sp ? (SPECIES_LABELS[sp] ?? k.name) : k.name;
                await this.wb.cameraFollow();
                await this.wb.cameraGoto(k.capital_x!, k.capital_y!, 34, 2.0);
                this.state.cameraFocusLabel = `Kingdom Tour · ${spLabel} (${k.population})`;
              }
            }
          }
        } catch {
          // Non-fatal
        }
      }

      // Live Play-by-Play Commentator: speaks an energetic 0ms saved line every ~22s so the stream NEVER feels dead!
      if (!this.eraResetting && now - this.lastCommentatorAt >= 22_000) {
        this.lastCommentatorAt = now;
        this.speakLiveCommentary();
      }

      // Fast Population Growth Pulse: keep living kingdoms beefy (50-150+ pop) despite 30s disasters (never revives dead kingdoms!)
      if (!this.eraResetting && now - this.lastReinforceAt >= 35_000) {
        this.lastReinforceAt = now;
        for (const k of this.state.kingdoms) {
          const sp = this.kingdomSpeciesCache.get(k.id);
          if (sp && k.population > 0 && k.population < 45 && k.capital_x !== undefined && k.capital_y !== undefined) {
            await this.wb.spawnUnit(sp, k.capital_x, k.capital_y, 6).catch(() => {});
            await this.wb.usePower("blessing", k.capital_x, k.capital_y, { radius: 8 }).catch(() => {});
          }
        }
      }

      // Keep the world lively with in-game AI Champions when fewer than 3 heroes are alive (never posts to YouTube chat)
      if (
        !this.eraResetting &&
        this.state.kingdoms.length > 0 &&
        this.state.getLivingViewers().length < 3 &&
        now - this.lastAmbientSpawnAt >= 32_000
      ) {
        this.lastAmbientSpawnAt = now;
        await this.spawnAmbientChampion();
      }

      // Fetch live equipment for the single currently-spotlighted hero (1 lightweight call every 2.5s)
      const focusedId = this.state.activeSpotlight?.unitId ?? this.trackedTopHeroId;
      if (focusedId) {
        const focusedHero = this.state.getLivingViewers().find((h) => h.unitId === focusedId);
        if (focusedHero) {
          try {
            const eqRes = await this.wb.callTool<{ equipment?: Array<{ item: string; name: string }> }>(
              "edit_items",
              { unit_id: focusedHero.unitId },
              1200,
            );
            focusedHero.equipment = (eqRes.equipment ?? []).slice(0, 6);
          } catch {
            // Non-fatal
          }
        }
      }

      this.emitState();
    } finally {
      this.mediumBusy = false;
    }
  }

  /** Poll loop (1s): check if active disaster poll finished and execute winner. */
  private async pollTick(): Promise<void> {
    if (this.pollBusy || this.eraResetting) return;
    const poll = this.state.getPollState();
    if (
      poll.remainingSeconds <= 10 &&
      poll.remainingSeconds >= 8 &&
      this.lastCountdownRoundSpoken !== poll.round &&
      poll.round % 2 === 1
    ) {
      this.lastCountdownRoundSpoken = poll.round;
      this.lastCommentatorAt = Date.now();
      this.hooks.onSpeak?.("Ten seconds until the next disaster! Type 1, 2, 3, or 4 to vote!");
    }
    if (!this.state.isPollExpired()) return;
    this.pollBusy = true;
    try {
      await this.executePollWinner();
    } finally {
      this.pollBusy = false;
    }
  }

  async triggerPollNow(): Promise<PollOption> {
    return this.executePollWinner();
  }

  private async executePollWinner(): Promise<PollOption> {
    const winner = this.state.pickPollWinner();
    this.state.startNewPoll();

    this.state.addFeed("disaster", `${winner.emoji} Chat voted: ${winner.label}!`);
    this.hooks.onAlert(
      this.state.makeAlert(
        "poll_win",
        `${winner.emoji} ${winner.label.toUpperCase()}!`,
        winner.votes > 0 ? `Chat Poll Winner (${winner.votes} votes)` : "Random World Event!",
        "#f97316",
        5000,
      ),
    );
    this.hooks.onSpeak?.(
      winner.votes > 0
        ? `Chat voted for ${winner.label}!`
        : `Disaster incoming! ${winner.label}!`,
    );

    if (this.wb.connected) {
      try {
        // Always exit World Borders Overview before zooming in on a disaster!
        if (this.overviewUntil > 0) {
          this.overviewUntil = 0;
        }
        await this.wb.callTool("set_map_mode", { mode: "none" });
        await this.wb.callTool("ui_set", { nameplates: false });

        const target = await this.pickSpawnLocation();
        this.state.lastDisaster = {
          id: winner.id,
          label: winner.label,
          x: target.x,
          y: target.y,
          at: Date.now(),
        };
        this.trackedTopHeroId = null;
        this.lastBattleFocusAt = Date.now();
        await this.wb.cameraFollow();
        await this.wb.cameraGoto(target.x, target.y, 38, 0.8);
        this.state.cameraFocusLabel = `Event: ${winner.label}`;

        switch (winner.id) {
          case "meteorite":
            for (let m = 0; m < 2; m++) {
              const mx = Math.max(12, Math.min(244, target.x + Math.round((Math.random() - 0.5) * 20)));
              const my = Math.max(12, Math.min(244, target.y + Math.round((Math.random() - 0.5) * 20)));
              await this.wb.usePower("meteorite", mx, my);
              await new Promise((r) => setTimeout(r, 340));
            }
            break;
          case "tornado":
            await this.wb.usePower("tornado", target.x, target.y);
            break;
          case "mad_thoughts":
            await this.wb.usePower("madness", target.x, target.y, { radius: 8 });
            break;
          case "dragon_attack":
            await this.wb.spawnUnit("dragon", target.x, target.y, 1);
            break;
          case "zombie_plague":
            // Localized 5-zombie raid so kingdoms can fight back and heroes rack up kills!
            await this.wb.spawnUnit("zombie", target.x, target.y, 5);
            break;
          case "lightning_storm":
            await this.wb.usePower("lightning", target.x, target.y, { radius: 10, spacing: 4, duration: 1.5 });
            break;
          case "earthquake":
            await this.wb.usePower("earthquake", target.x, target.y);
            break;
          case "blessing_rain":
            await this.wb.usePower("cloud_magic", target.x, target.y, { radius: 10, spacing: 4 });
            await this.wb.usePower("blessing", target.x, target.y, { radius: 14, spacing: 3, duration: 1.6 });
            await this.wb.usePower("powerup", target.x, target.y, { radius: 12, spacing: 4, duration: 1.2 });
            break;
        }
      } catch (err) {
        console.warn("[Director] Failed to execute poll event:", err instanceof Error ? err.message : err);
      }
    }

    this.emitState();
    return winner;
  }

  /** Zoom out to show the whole world with clean kingdom borders (no walking army/unit icons). */
  async showWorldOverview(seconds = 6): Promise<{ message: string }> {
    if (!this.wb.connected && !(await this.wb.ping())) {
      throw new Error("WorldBox is not connected.");
    }
    const now = Date.now();
    this.lastWorldOverviewAt = now;
    this.overviewUntil = now + seconds * 1000;

    let cx = 128;
    let cy = 92;
    let zoom = 180;
    try {
      const cam = await this.wb.callTool<{ zoom_max?: number }>("camera_get");
      if (cam.zoom_max) zoom = Math.round(cam.zoom_max * 0.88);
      const summary = await this.wb.worldSummary();
      const ms = summary.map_size as { width?: number; height?: number } | string | undefined;
      if (typeof ms === "object" && ms?.width && ms?.height) {
        cx = Math.round(ms.width / 2);
        // Shift camera center down (~0.36h) so the whole map sits cleanly in the upper-middle viewport above the bottom dock
        cy = Math.round(ms.height * 0.36);
      } else if (typeof ms === "string" && ms.includes("x")) {
        const [w, h] = ms.split("x").map(Number);
        if (w && h) {
          cx = Math.round(w / 2);
          cy = Math.round(h * 0.36);
        }
      }
    } catch {
      // Use defaults
    }

    await this.wb.cameraFollow();
    // Hide walking army/boat/king icons so only crisp kingdom territory borders are shown
    try {
      await this.wb.callTool("toggle_power", { id: "marks_armies", on: false });
      await this.wb.callTool("toggle_power", { id: "marks_boats", on: false });
      await this.wb.callTool("toggle_power", { id: "map_kings_leaders", on: false });
    } catch {
      // Non-fatal
    }
    await this.wb.callTool("set_map_mode", { mode: "kingdom", state: 0 });
    await this.wb.callTool("ui_set", { nameplates: true });
    await this.wb.cameraGoto(cx, cy, zoom, 1.0);
    this.state.cameraFocusLabel = `ERA #${this.eraNumber} · WORLD BORDERS`;
    this.emitState();
    return { message: `Showing world borders overview for ${seconds}s` };
  }

  /** Auto-heal: close any stray in-game popups (e.g. Welcome Back), unpause, and enforce 9:16 vertical windowed mode. */
  private async ensureVerticalWindow(): Promise<void> {
    try {
      await this.wb.callTool("close_windows", {});
      const win = await this.wb.callTool<{ width?: number; height?: number; fullscreen?: boolean }>("get_window");
      if (win.fullscreen || ((win.width ?? 0) > (win.height ?? 0))) {
        console.log("[Director] WorldBox was not vertical; enforcing 9:16 vertical windowed mode...");
        await this.wb.setWindow("vertical");
        await this.wb.uiSet(false);
      }
    } catch {
      // Non-fatal
    }
  }

  /** Helper: close popups, resize WorldBox to 1080x1920 vertical, and hide in-game HUD. */
  async prepVerticalWindow(hideHud = true): Promise<void> {
    if (!this.wb.connected && !(await this.wb.ping())) {
      throw new Error("WorldBox is not connected.");
    }
    await this.wb.callTool("close_windows", {}).catch(() => {});
    await this.wb.setWindow("vertical");
    await this.wb.uiSet(!hideHud);
    await this.wb.pause(false);
  }

  /** Enforce eternal 4-species rules: allow wars & conquest, prevent splinter rebellions, 100 pop cap per city. */
  async applyEternalWorldRules(): Promise<void> {
    try {
      await this.wb.callTool("close_windows", {}).catch(() => {});
      await this.wb.callTool("set_world_law", { id: "world_law_rebellions", enabled: false });
      await this.wb.callTool("set_world_law", { id: "world_law_border_stealing", enabled: true });
      await this.wb.callTool("set_world_law", { id: "world_law_kingdom_expansion", enabled: true });
      await this.wb.callTool("set_world_law", { id: "world_law_civ_limit_population_100", enabled: false });
      await this.wb.callTool("set_world_law", { id: "world_law_hunger", enabled: false });
      await this.wb.callTool("set_world_law", { id: "world_law_old_age", enabled: false });
      await this.wb.callTool("set_world_law", { id: "world_law_diplomacy", enabled: true });
      await this.wb.callTool("set_world_law", { id: "world_law_disasters_nature", enabled: false });
      await this.wb.callTool("set_world_law", { id: "world_law_disasters_other", enabled: false });
      await this.wb.callTool("set_age", { age: "age_hope", playing: false });
      await this.wb.callTool("set_speed", { id: "x4" });
      this.rulesApplied = true;
      console.log("[Director] Applied Eternal 4-Species world laws (x4 action speed, Age of Hope locked).");
    } catch (err) {
      console.warn("[Director] Could not apply world laws:", err instanceof Error ? err.message : err);
    }
  }

  /**
   * Enforce two anti-snowball war rules:
   * 1. New Kingdom Shield (120s): newly founded kingdoms cannot be attacked (can still attack if they want).
   * 2. Attacker Cooldown (180s): after a war ends, its attackers cannot declare a new war for 3 minutes
   *    (but can still be attacked by others).
   */
  private async enforceWarRules(): Promise<void> {
    try {
      const wars = await this.wb.callTool<
        Array<{ id: string; name: string; attackers?: string[]; defenders?: string[] }>
      >("list_wars");
      const now = Date.now();
      const nameToId = new Map(this.state.kingdoms.map((k) => [k.name, k.id]));
      const currentIds = new Set<string>();

      for (const war of wars ?? []) {
        currentIds.add(war.id);
        const isBrandNewWar = !this.trackedWars.has(war.id);
        const attackers = war.attackers ?? [];
        const defenders = war.defenders ?? [];
        this.trackedWars.set(war.id, { attackers, defenders });

        // Check if any defender is under New Kingdom Shield OR any attacker is on Attacker Cooldown
        const shieldedDefender = defenders.find((name) => {
          const id = nameToId.get(name);
          return id ? (this.kingdomShieldUntil.get(id) ?? 0) > now : false;
        });

        const coolingAttacker = attackers.find((name) => {
          const id = nameToId.get(name);
          return id ? (this.attackerCooldownUntil.get(id) ?? 0) > now : false;
        });

        if (shieldedDefender || coolingAttacker) {
          const atkId = nameToId.get(attackers[0] ?? "");
          const defId = nameToId.get(defenders[0] ?? "");
          if (atkId && defId) {
            try {
              await this.wb.callTool("diplomacy", {
                action: "end_war",
                kingdom: atkId,
                other: defId,
              });
              console.log(
                `[Director] Cancelled war "${war.name}" (${shieldedDefender ? `shielded defender: ${shieldedDefender}` : `attacker cooldown: ${coolingAttacker}`})`,
              );
            } catch {
              // Non-fatal
            }
          }
        } else if (isBrandNewWar && this.initialScanDone && !this.eraResetting && attackers[0] && defenders[0]) {
          // Dramatic War Announcement: big crimson banner + saved 0ms voiceover + camera zoom to the frontline!
          const atkSp = SPECIES_LABELS[this.kingdomSpeciesCache.get(nameToId.get(attackers[0]) ?? "") ?? ""] ?? attackers[0];
          const defSp = SPECIES_LABELS[this.kingdomSpeciesCache.get(nameToId.get(defenders[0]) ?? "") ?? ""] ?? defenders[0];
          this.state.addFeed("disaster", `WAR DECLARED: ${atkSp} vs ${defSp}!`);
          this.hooks.onSpeak?.("War has been declared!");
          this.hooks.onAlert(
            this.state.makeAlert(
              "death",
              `WAR DECLARED: ${atkSp.toUpperCase()} VS ${defSp.toUpperCase()}!`,
              `${attackers[0]} marches against ${defenders[0]}!`,
              "#d93b3b",
              4800,
            ),
          );
          const defK = this.state.kingdoms.find((k) => k.name === defenders[0]);
          if (defK?.capital_x !== undefined && defK?.capital_y !== undefined && !this.state.activeSpotlight) {
            this.trackedTopHeroId = null;
            this.lastBattleFocusAt = now;
            await this.wb.cameraFollow().catch(() => {});
            await this.wb.cameraGoto(defK.capital_x, defK.capital_y, 38, 1.0).catch(() => {});
            this.state.cameraFocusLabel = `WAR: ${atkSp.toUpperCase()} VS ${defSp.toUpperCase()}`;
          }
        }
      }

      // Any war that just ended puts its attackers on a 180s attack cooldown
      for (const [warId, info] of this.trackedWars.entries()) {
        if (!currentIds.has(warId)) {
          this.trackedWars.delete(warId);
          for (const atkName of info.attackers) {
            const id = nameToId.get(atkName);
            if (id) {
              this.attackerCooldownUntil.set(id, now + 45_000);
            }
          }
        }
      }

      // Non-stop War Guarantee: if 0 active wars exist for > 20s and 2+ kingdoms are unshielded, spark a war!
      if (currentIds.size === 0 && !this.eraResetting && now - this.lastWarCheckAt >= 22_000) {
        this.lastWarCheckAt = now;
        const eligible = this.state.kingdoms
          .filter((k) => (this.kingdomShieldUntil.get(k.id) ?? 0) <= now && k.population >= 10)
          .sort((a, b) => b.population - a.population);
        if (eligible.length >= 2) {
          const a = eligible[0];
          const b = eligible[Math.min(eligible.length - 1, 1 + Math.floor(Math.random() * (eligible.length - 1)))];
          try {
            await this.wb.callTool("diplomacy", { action: "start_war", kingdom: a.id, other: b.id });
            this.state.addFeed("disaster", `⚔️ WAR DECLARED: ${a.name} vs ${b.name}!`);
            console.log(`[Director] Auto-sparked war: ${a.name} vs ${b.name}`);
          } catch {
            // Non-fatal
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  /** Strictly enforce at most 1 kingdom per species: remove any smaller splinter kingdom of the same race. */
  private async enforceSingleKingdomPerSpecies(): Promise<void> {
    if (this.eraResetting) return;
    const bySpecies = new Map<string, typeof this.state.kingdoms>();
    for (const k of this.state.kingdoms) {
      const sp = this.kingdomSpeciesCache.get(k.id);
      if (!sp || !(DEFAULT_SPECIES as readonly string[]).includes(sp)) continue;
      const list = bySpecies.get(sp) ?? [];
      list.push(k);
      bySpecies.set(sp, list);
    }

    for (const [sp, list] of bySpecies.entries()) {
      if (list.length <= 1) continue;
      // Keep the largest kingdom; eliminate any smaller splinter kingdom of the same species
      list.sort((a, b) => b.population - a.population);
      const mainK = list[0];
      for (const splinter of list.slice(1)) {
        if (splinter.capital_x === undefined || splinter.capital_y === undefined) continue;
        try {
          console.log(`[Director] Removing duplicate ${sp} kingdom "${splinter.name}" (keeping "${mainK.name}").`);
          await this.wb.usePower("life_eraser", splinter.capital_x, splinter.capital_y, { brush: "circ_15" });
          await this.wb.usePower("demolish", splinter.capital_x, splinter.capital_y, { brush: "circ_15" });
          // Compensate the main kingdom with a few citizens so the species isn't punished
          if (mainK.capital_x !== undefined && mainK.capital_y !== undefined) {
            await this.wb.spawnUnit(sp, mainK.capital_x, mainK.capital_y, Math.min(8, Math.max(2, Math.floor(splinter.population / 4))));
          }
        } catch {
          // Non-fatal
        }
      }
    }
  }

  /** Detect when 1 species has conquered all others; celebrate victory and launch a fresh Era world. */
  private async checkEraVictory(): Promise<void> {
    if (this.eraResetting) return;
    const activeSpecies = new Set<string>();
    for (const k of this.state.kingdoms) {
      if ((k.cities ?? 0) <= 0 || (k.population ?? 0) <= 0) continue;
      const sp = this.kingdomSpeciesCache.get(k.id);
      if (sp && (DEFAULT_SPECIES as readonly string[]).includes(sp)) {
        activeSpecies.add(sp);
      }
    }

    if (activeSpecies.size >= 2) {
      this.eraHadMultipleSpecies = true;
      return;
    }

    // Trigger reset on Total Extinction (0 kingdoms left after 90s) OR single surviving winner (>= 45s, or >= 60s even after a restart)
    const elapsed = Date.now() - this.eraStartedAt;
    const isTotalExtinction = activeSpecies.size === 0 && elapsed >= 90_000;
    const isSingleWinner =
      activeSpecies.size === 1 &&
      ((this.eraHadMultipleSpecies && elapsed >= 45_000) || elapsed >= 60_000);
    if (isTotalExtinction || isSingleWinner) {
      this.eraResetting = true;

      if (activeSpecies.size === 1) {
        const winnerSp = [...activeSpecies][0];
        const winnerLabel = SPECIES_LABELS[winnerSp] ?? winnerSp;
        const newWins = (this.speciesWins.get(winnerSp) ?? 0) + 1;
        this.speciesWins.set(winnerSp, newWins);
        this.persisted.speciesWins[winnerSp] = newWins;
        savePersistedStats(this.persisted);

        this.state.addFeed("king", `ERA #${this.eraNumber} WINNER: ${winnerLabel.toUpperCase()} (${newWins}W)!`);
        this.hooks.onSpeak?.(`The era is over! ${winnerLabel} have conquered the world!`);
        this.hooks.onAlert(
          this.state.makeAlert(
            "info",
            `ERA #${this.eraNumber} WINNER: ${winnerLabel.toUpperCase()}!`,
            `${winnerLabel} survived & won Era #${this.eraNumber}! Apocalypse in 10s...`,
            "#f4c542",
            9500,
          ),
        );
      } else {
        this.state.addFeed("death", `ERA #${this.eraNumber}: TOTAL EXTINCTION — NO SURVIVORS!`);
        this.hooks.onAlert(
          this.state.makeAlert(
            "death",
            `ERA #${this.eraNumber}: TOTAL EXTINCTION!`,
            "Every species perished! Forging a brand-new world in 10s...",
            "#d93b3b",
            9500,
          ),
        );
        this.hooks.onSpeak?.("Total extinction! Every species has perished! Forging a brand new world!");
      }

      await this.showWorldOverview(10);
      setTimeout(() => {
        void this.startNewEra().finally(() => {
          this.eraResetting = false;
        });
      }, 10_000);
    }
  }

  /**
   * Dramatic End-of-Era Apocalypse + Live-Drawn World Rebuild ON THE SAME MAP:
   * Never calls generate_world (so 9:16 vertical window never resets and there's zero loading screen!).
   * 1. Runs an intense ~18s multi-stage apocalypse wiping out the entire world & population to 0.
   * 2. Sinks the ruins into a clean deep-blue ocean canvas.
   * 3. Draws a brand-new sculpted world LIVE on camera (islands, biomes, forests, ores).
   * 4. Drops 12 blessed founders per species on 4 well-separated homelands with a 120s defensive shield.
   */
  async startNewEra(templateOverride?: string): Promise<{ era: number; template: string; label: string }> {
    if (!this.wb.connected && !(await this.wb.ping())) {
      throw new Error("WorldBox is not connected.");
    }
    this.eraResetting = true;
    try {
      return await this.runNewEraSequence(templateOverride);
    } finally {
      this.eraResetting = false;
      this.lastBattleFocusAt = Date.now();
      this.lastWorldOverviewAt = Date.now();
    }
  }

  private async runNewEraSequence(templateOverride?: string): Promise<{ era: number; template: string; label: string }> {

    const picked = templateOverride
      ? ERA_GENERATORS.find((g) => g.template === templateOverride) ?? {
          template: templateOverride,
          label: templateOverride,
        }
      : ERA_GENERATORS[this.eraNumber % ERA_GENERATORS.length];

    const endingEra = this.eraNumber;
    this.eraNumber++;
    this.eraMapLabel = picked.label;
    this.persisted.eraNumber = this.eraNumber;
    this.persisted.eraMapLabel = picked.label;
    savePersistedStats(this.persisted);
    this.eraStartedAt = Date.now();
    this.eraHadMultipleSpecies = false;

    // Reset per-era caches & viewer heroes cleanly so chat can immediately !join 1-4
    this.kingdomSpeciesCache.clear();
    this.knownKingdomIds.clear();
    this.kingdomShieldUntil.clear();
    this.attackerCooldownUntil.clear();
    this.trackedWars.clear();
    this.trackedTopHeroId = null;
    this.state.viewers.clear();
    this.state.respawnCooldowns.clear();
    this.state.spotlightQueue = [];
    this.state.activeSpotlight = null;
    this.state.gravestones = [];
    this.overviewUntil = 0;

    // Keep 9:16 vertical window & clean full-world view
    await this.ensureVerticalWindow();
    await this.wb.cameraFollow();
    await this.wb.callTool("set_map_mode", { mode: "none" });
    await this.wb.callTool("ui_set", { visible: false });
    await this.wb.cameraGoto(128, 92, 210, 0.8);

    // STAGE A: Intense ~18s Multi-Stage Apocalypse wiping out the whole world & population
    this.state.cameraFocusLabel = `APOCALYPSE · ENDING ERA #${endingEra}`;
    this.hooks.onSpeak?.("The apocalypse begins! The world is being wiped from existence!");
    this.hooks.onAlert(
      this.state.makeAlert(
        "death",
        `THE END OF ERA #${endingEra}!`,
        "Total Apocalypse unleashed — the entire world will be wiped out!",
        "#d93b3b",
        6500,
      ),
    );
    this.emitState();
    await this.runApocalypseFinale();

    // STAGE B: Live-Drawn World Generation right on the same map!
    this.state.cameraFocusLabel = `DRAWING ERA #${this.eraNumber} · ${picked.label.toUpperCase()}`;
    this.hooks.onSpeak?.(`A new era begins! Drawing ${picked.label}! Type join 1 to 4 to enter!`);
    this.hooks.onAlert(
      this.state.makeAlert(
        "info",
        `CREATING ERA #${this.eraNumber}: ${picked.label.toUpperCase()}`,
        "Watch the new world rise from the ocean — get ready to !join 1-4!",
        "#f4c542",
        6000,
      ),
    );
    this.emitState();

    const { homelands } = await paintWorldLive(this.wb, picked.template);

    // Re-apply Eternal 4-Species laws & speed
    this.rulesApplied = false;
    await this.applyEternalWorldRules();
    await this.wb.callTool("set_speed", { id: "x4" });
    await this.wb.pause(false);

    // STAGE C: Strong 4-Kingdom Founding on 4 well-separated lush homelands
    for (let i = 0; i < DEFAULT_SPECIES.length; i++) {
      const sp = DEFAULT_SPECIES[i];
      const spot = homelands[i];
      if (!spot) continue;
      const label = SPECIES_LABELS[sp] ?? sp;
      this.state.cameraFocusLabel = `FOUNDING · ${label.toUpperCase()}`;
      this.emitState();
      await this.wb.cameraGoto(spot.x, spot.y, 44, 0.7);
      // Drop 2 founders first so they light ONE bonfire, then add 18 blessed citizens (20 total!) so empires grow huge
      await this.wb.spawnUnit(sp, spot.x, spot.y, 2);
      await new Promise((r) => setTimeout(r, 1300));
      await this.wb.spawnUnit(sp, spot.x, spot.y, sp === "elf" ? 20 : 18);
      try {
        await this.wb.usePower("blessing", spot.x, spot.y, { radius: 8 });
      } catch {
        // Non-fatal
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    await this.ensureVerticalWindow();
    this.eraStartedAt = Date.now();
    this.eraHadMultipleSpecies = false;
    this.state.addFeed("world", `Era #${this.eraNumber} (${picked.label}) began! Type join or join 1-4!`);
    await this.showWorldOverview(6);
    return { era: this.eraNumber, template: picked.template, label: picked.label };
  }

  /**
   * 4 rotating, dramatic ~18s multi-stage world-ending apocalypses:
   *   1) Lava & Meteor Armageddon
   *   2) Nuclear & Antimatter Obliteration
   *   3) Dragon Swarm & Hellfire
   *   4) Tornado & Crab Bomb Cataclysm
   * Every finale ends with Stage 4 (The Great Flood) wiping 100% of population & ruins to clean ocean.
   */
  private async runApocalypseFinale(): Promise<void> {
    const finales = ["lava_armageddon", "nuclear_obliteration", "dragon_hellfire", "tornado_cataclysm"] as const;
    const chosen = finales[this.eraNumber % finales.length];
    try {
      await this.wb.callTool("set_speed", { id: "x2" });
      await this.wb.pause(false);

      if (chosen === "lava_armageddon") {
        this.state.addFeed("disaster", "APOCALYPSE: Lava & Meteor Armageddon!");
        await this.wb.usePower("lightning", 64, 175, { x2: 192, y2: 175, spacing: 24, duration: 0.7 });
        await this.wb.usePower("earthquake", 88, 128);
        await this.wb.usePower("earthquake", 168, 128);
        for (const [mx, my] of [[72, 184], [184, 184], [72, 72], [184, 72], [128, 160], [128, 96], [128, 128]]) {
          await this.wb.usePower("meteorite", mx, my);
          await new Promise((r) => setTimeout(r, 340));
        }
        await this.wb.usePower("lava", 40, 40, { x2: 216, y2: 216, brush: "circ_15", duration: 1.8 });
        await this.wb.usePower("lava", 216, 40, { x2: 40, y2: 216, brush: "circ_15", duration: 1.6 });
        for (const [bx, by] of [[72, 184], [184, 184], [72, 72], [184, 72]]) {
          await this.wb.usePower("czar_bomba", bx, by);
          await new Promise((r) => setTimeout(r, 500));
        }
        await new Promise((r) => setTimeout(r, 1400));
      } else if (chosen === "nuclear_obliteration") {
        this.state.addFeed("disaster", "APOCALYPSE: Nuclear & Antimatter Obliteration!");
        await this.wb.usePower("napalm_bomb", 56, 184, { x2: 200, y2: 184, spacing: 28, duration: 1.0 });
        await this.wb.usePower("napalm_bomb", 56, 72, { x2: 200, y2: 72, spacing: 28, duration: 1.0 });
        for (const [bx, by] of [[72, 184], [184, 184], [184, 72], [72, 72], [128, 128]]) {
          await this.wb.usePower("czar_bomba", bx, by);
          await new Promise((r) => setTimeout(r, 550));
        }
        for (const [ax, ay] of [[92, 164], [164, 164], [92, 92], [164, 92]]) {
          await this.wb.usePower("antimatter_bomb", ax, ay);
          await new Promise((r) => setTimeout(r, 450));
        }
        await new Promise((r) => setTimeout(r, 1500));
      } else if (chosen === "dragon_hellfire") {
        this.state.addFeed("disaster", "APOCALYPSE: Dragon Swarm & Hellfire!");
        for (const [dx, dy] of [[72, 184], [184, 184], [72, 72], [184, 72]]) {
          await this.wb.spawnUnit("dragon", dx, dy, 2);
          await new Promise((r) => setTimeout(r, 350));
        }
        await this.wb.usePower("earthquake", 128, 180);
        await this.wb.usePower("earthquake", 128, 76);
        await new Promise((r) => setTimeout(r, 2500));
        for (const [cx, cy] of [[80, 176], [176, 176], [80, 80], [176, 80], [128, 128]]) {
          await this.wb.usePower("crab_bomb", cx, cy);
          await new Promise((r) => setTimeout(r, 400));
        }
        await this.wb.usePower("antimatter_bomb", 128, 128);
        await new Promise((r) => setTimeout(r, 1800));
      } else {
        this.state.addFeed("disaster", "APOCALYPSE: Tornado & Crab Bomb Cataclysm!");
        for (const [tx, ty] of [[80, 176], [176, 176], [80, 80], [176, 80]]) {
          await this.wb.usePower("tornado", tx, ty);
          await new Promise((r) => setTimeout(r, 350));
        }
        await this.wb.usePower("lightning", 48, 128, { x2: 208, y2: 128, spacing: 20, duration: 1.2 });
        for (const [mx, my] of [[72, 184], [184, 184], [72, 72], [184, 72], [128, 128]]) {
          await this.wb.usePower("crab_bomb", mx, my);
          await this.wb.usePower("meteorite", mx, my);
          await new Promise((r) => setTimeout(r, 420));
        }
        await this.wb.usePower("czar_bomba", 128, 128);
        await new Promise((r) => setTimeout(r, 1800));
      }

      // Final Stage: The Great Flood — wipe out 100% of remaining population, fires, tornadoes & sink map to deep ocean
      this.state.addFeed("disaster", "THE GREAT FLOOD: World Wiped Clean!");
      await wipeMapCompletely(this.wb);
    } catch (err) {
      console.warn("[Director] Apocalypse finale warning:", err instanceof Error ? err.message : err);
    }
  }

  /**
   * Draw a brand-new sculpted world LIVE on the ocean canvas using animated brush strokes.
   * Returns the 4 guaranteed dry, lush homeland coordinates for Humans, Elves, Orcs, Dwarves.
   */
  private async drawWorldLive(layout: string): Promise<Array<{ x: number; y: number }>> {
    const biomes = ["seeds_grass", "seeds_enchanted", "seeds_savanna", "seeds_maple"];
    let homelands: Array<{ x: number; y: number }> = [
      { x: 74, y: 182 },
      { x: 182, y: 182 },
      { x: 74, y: 74 },
      { x: 182, y: 74 },
    ];

    try {
      if (layout === "ring_world") {
        homelands = [
          { x: 128, y: 196 },
          { x: 196, y: 128 },
          { x: 128, y: 60 },
          { x: 60, y: 128 },
        ];
        // Draw circular ring of shallow water -> sand -> lush soil in 12 segments
        const ringPts: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2;
          ringPts.push({
            x: Math.round(128 + Math.cos(a) * 68),
            y: Math.round(128 + Math.sin(a) * 68),
          });
        }
        for (const p of ringPts) {
          await this.wb.usePower("tile_shallow_waters", p.x, p.y, { brush: "circ_30" });
          await new Promise((r) => setTimeout(r, 90));
        }
        for (const p of ringPts) {
          await this.wb.usePower("tile_sand", p.x, p.y, { brush: "circ_20" });
          await new Promise((r) => setTimeout(r, 80));
        }
        for (const p of ringPts) {
          await this.wb.usePower("tile_soil", p.x, p.y, { brush: "circ_15" });
          await new Promise((r) => setTimeout(r, 80));
        }
        // Central jewel mountain island
        await this.wb.usePower("tile_sand", 128, 128, { brush: "circ_15" });
        await this.wb.usePower("tile_mountains", 128, 128, { brush: "circ_8" });
      } else if (layout === "twin_continents") {
        homelands = [
          { x: 68, y: 176 },
          { x: 188, y: 176 },
          { x: 68, y: 80 },
          { x: 188, y: 80 },
        ];
        // Draw West Continent & East Continent top-to-bottom
        await this.wb.usePower("tile_shallow_waters", 68, 200, { x2: 68, y2: 56, brush: "circ_30", spacing: 20, duration: 1.0 });
        await this.wb.usePower("tile_shallow_waters", 188, 200, { x2: 188, y2: 56, brush: "circ_30", spacing: 20, duration: 1.0 });
        await this.wb.usePower("tile_sand", 68, 196, { x2: 68, y2: 60, brush: "circ_30", spacing: 18, duration: 0.9 });
        await this.wb.usePower("tile_sand", 188, 196, { x2: 188, y2: 60, brush: "circ_30", spacing: 18, duration: 0.9 });
        await this.wb.usePower("tile_soil", 68, 192, { x2: 68, y2: 64, brush: "circ_20", spacing: 16, duration: 0.9 });
        await this.wb.usePower("tile_soil", 188, 192, { x2: 188, y2: 64, brush: "circ_20", spacing: 16, duration: 0.9 });
        await this.wb.usePower("tile_hills", 68, 128, { brush: "circ_10" });
        await this.wb.usePower("tile_hills", 188, 128, { brush: "circ_10" });
      } else if (layout === "grand_pangaea") {
        homelands = [
          { x: 78, y: 178 },
          { x: 178, y: 178 },
          { x: 78, y: 78 },
          { x: 178, y: 78 },
        ];
        // Sculpt giant central supercontinent
        await this.wb.usePower("tile_shallow_waters", 128, 128, { brush: "circ_70" });
        await new Promise((r) => setTimeout(r, 350));
        for (const [lx, ly] of [
          [82, 174],
          [174, 174],
          [82, 82],
          [174, 82],
          [128, 128],
        ]) {
          await this.wb.usePower("tile_sand", lx, ly, { brush: "circ_30" });
          await new Promise((r) => setTimeout(r, 220));
        }
        for (const [lx, ly] of [
          [82, 174],
          [174, 174],
          [82, 82],
          [174, 82],
          [128, 128],
        ]) {
          await this.wb.usePower("tile_soil", lx, ly, { brush: "circ_30" });
          await new Promise((r) => setTimeout(r, 220));
        }
        await this.wb.usePower("tile_high_soil", 128, 128, { brush: "circ_20" });
        await this.wb.usePower("tile_mountains", 104, 104, { x2: 152, y2: 152, brush: "circ_6", spacing: 8, duration: 0.9 });
      } else {
        // Default: Four Continents (4 sculpted islands + shallow-water crossings)
        homelands = [
          { x: 74, y: 182 },
          { x: 182, y: 182 },
          { x: 74, y: 74 },
          { x: 182, y: 74 },
        ];
        for (const h of homelands) {
          await this.wb.usePower("tile_shallow_waters", h.x, h.y, { brush: "circ_30" });
          await new Promise((r) => setTimeout(r, 220));
        }
        for (const h of homelands) {
          await this.wb.usePower("tile_sand", h.x, h.y, { brush: "circ_30" });
          await new Promise((r) => setTimeout(r, 220));
        }
        for (const h of homelands) {
          await this.wb.usePower("tile_soil", h.x, h.y, { brush: "circ_20" });
          await this.wb.usePower("tile_high_soil", h.x, h.y, { brush: "circ_12" });
          await new Promise((r) => setTimeout(r, 240));
        }
        // Tiny central battle island
        await this.wb.usePower("tile_sand", 128, 128, { brush: "circ_15" });
        await this.wb.usePower("tile_soil", 128, 128, { brush: "circ_10" });
      }

      // Paint 4 distinct lush biomes + forests + stone/gold resources on each homeland
      for (let i = 0; i < homelands.length; i++) {
        const h = homelands[i];
        await this.wb.usePower(biomes[i % biomes.length], h.x, h.y, { brush: "circ_20" });
        await this.wb.usePower("fertilizer_trees", h.x, h.y, { brush: "circ_15" });
        await this.wb.usePower("stone", h.x + 6, h.y + 4, { brush: "circ_4" });
        await this.wb.usePower("gold", h.x - 6, h.y - 4, { brush: "circ_3" });
        await new Promise((r) => setTimeout(r, 260));
      }
      // Refreshing rain over the new world
      await this.wb.usePower("rain", 60, 128, { x2: 196, y2: 128, brush: "circ_20", duration: 0.9 });
      await new Promise((r) => setTimeout(r, 500));
    } catch (err) {
      console.warn("[Director] Live world drawing warning:", err instanceof Error ? err.message : err);
    }

    return homelands;
  }

  /** Find 4 separated dry buildable soil spots across the 4 map quadrants for fresh Era founding. */
  private async findBuildableQuadrants(): Promise<Array<{ x: number; y: number }>> {
    const raw = await this.findLandQuadrants();
    const out: Array<{ x: number; y: number }> = [];
    for (const pt of raw) {
      const dry = await this.findDryTile(pt.x, pt.y, true);
      out.push(dry ?? pt);
    }
    return out;
  }

  /** Guarantee each of the 4 core species always has a living kingdom; if conquered/wiped out, spawn founders on free land (or carve from biggest empire). */
  private async ensureAllSpeciesSurvive(): Promise<void> {
    const now = Date.now();

    for (let i = 0; i < DEFAULT_SPECIES.length; i++) {
      const sp = DEFAULT_SPECIES[i];
      try {
        const res = await this.wb.callTool<{ matched?: number }>(
          "find_units",
          { species: sp, limit: 1 },
          1500,
        );
        const count = res.matched ?? 0;
        this.speciesPopulations.set(sp, count);

        const hasKingdom = this.state.kingdoms.some((k) => this.kingdomSpeciesCache.get(k.id) === sp);
        if (count === 0 || !hasKingdom) {
          const lastRevive = this.lastSpeciesReviveAt.get(sp) ?? 0;
          if (now - lastRevive > 90_000) {
            const spot = await this.findRevivalSpot();
            if (!spot) continue;
            this.lastSpeciesReviveAt.set(sp, now);
            const founders = 10;
            await this.wb.spawnUnit(sp, spot.x, spot.y, founders);
            this.speciesPopulations.set(sp, count + founders);
            const label = SPECIES_LABELS[sp] ?? sp;
            const msg = spot.carvedFrom
              ? `${label} carved new land from ${spot.carvedFrom} to rebuild!`
              : `${label} conquered! New founders landed to rebuild!`;
            this.state.addFeed("world", msg);
          }
        }
      } catch {
        // Non-fatal
      }
    }
  }

  /** Verify a tile is dry, walkable, buildable land (not water, mountain, or lava); optionally require unowned (no city/kingdom). */
  private async findDryTile(
    cx: number,
    cy: number,
    requireUnowned = false,
  ): Promise<{ x: number; y: number } | null> {
    const offsets: Array<[number, number]> = [[0, 0]];
    for (let r = 1; r <= 6; r++) {
      offsets.push([r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]);
    }
    for (const [dx, dy] of offsets) {
      const tx = Math.max(2, Math.round(cx + dx));
      const ty = Math.max(2, Math.round(cy + dy));
      try {
        const t = await this.wb.callTool<{
          type?: string;
          water?: boolean;
          mountain?: boolean;
          lava?: boolean;
          city?: string;
          kingdom?: string;
        }>("tile_info", { x: tx, y: ty }, 800);
        if (t.water || t.mountain || t.lava) continue;
        if (requireUnowned) {
          if (t.city || t.kingdom) continue;
          // Civilizations can only found a kingdom on buildable soil (not sand/snow/stone)
          if (t.type !== "soil_low" && t.type !== "soil_high") continue;
        }
        return { x: tx, y: ty };
      } catch {
        // Out of bounds or transient error; try next offset
      }
    }
    return null;
  }

  /**
   * Find an unowned dry land tile farthest from all existing cities so founders
   * never walk into an existing empire. If no unowned land remains, collapse an
   * outer city of the biggest empire to free real unclaimed territory.
   */
  private async findRevivalSpot(): Promise<{ x: number; y: number; carvedFrom?: string } | null> {
    try {
      const [grid, cities] = await Promise.all([
        this.wb.callTool<{
          rows?: string[];
          tiles_per_cell?: number;
          legend?: Record<string, string>;
        }>("map_grid", { layer: "owners" }),
        this.wb.listCities().catch(() => [] as WbCity[]),
      ]);

      const rows = grid.rows ?? [];
      const cellSize = grid.tiles_per_cell ?? 8;
      if (rows.length > 0) {
        const numRows = rows.length;
        const numCols = rows[0].length;
        const unclaimed: Array<{ x: number; y: number; minCityDist: number }> = [];

        for (let r = 1; r < numRows - 1; r++) {
          for (let c = 1; c < numCols - 1; c++) {
            if (rows[r][c] === ".") {
              const x = c * cellSize + Math.floor(cellSize / 2);
              const y = (numRows - 1 - r) * cellSize + Math.floor(cellSize / 2);
              let minCityDist = 9999;
              for (const city of cities) {
                if (typeof city.x === "number" && typeof city.y === "number") {
                  const d = Math.hypot(x - city.x, y - city.y);
                  if (d < minCityDist) minCityDist = d;
                }
              }
              unclaimed.push({ x, y, minCityDist });
            }
          }
        }

        // Sort unclaimed cells farthest from every existing city so founders don't join an existing empire
        unclaimed.sort((a, b) => b.minCityDist - a.minCityDist);
        for (const cand of unclaimed.slice(0, 14)) {
          if (cand.minCityDist < 16) break;
          const dry = await this.findDryTile(cand.x, cand.y, true);
          if (dry) return dry;
        }

        // No spacious unowned land far from cities — collapse an outermost non-capital city of the biggest empire
        const biggest = [...this.state.kingdoms].sort((a, b) => b.population - a.population)[0];
        if (biggest) {
          const empireCities = cities.filter(
            (c) => c.kingdom === biggest.name && typeof c.x === "number" && typeof c.y === "number",
          );
          const nonCapitals = empireCities.filter((c) => !c.capital);
          const candidates = nonCapitals.length > 0 ? nonCapitals : empireCities;
          if (candidates.length > 0) {
            const capX = biggest.capital_x ?? 64;
            const capY = biggest.capital_y ?? 64;
            candidates.sort(
              (a, b) =>
                Math.hypot((b.x ?? 0) - capX, (b.y ?? 0) - capY) -
                Math.hypot((a.x ?? 0) - capX, (a.y ?? 0) - capY),
            );
            const targetCity = candidates[0];
            const tx = Math.round(targetCity.x!);
            const ty = Math.round(targetCity.y!);
            try {
              // Erase the outer city's population & buildings so WorldBox unclaims its entire zone
              await this.wb.usePower("life_eraser", tx, ty, { radius: 22 });
              await this.wb.usePower("demolish", tx, ty, { radius: 22 });
            } catch {
              // Non-fatal
            }
            const dry = await this.findDryTile(tx, ty, false);
            const sp = this.kingdomSpeciesCache.get(biggest.id);
            return {
              x: dry?.x ?? tx,
              y: dry?.y ?? ty,
              carvedFrom: sp ? (SPECIES_LABELS[sp] ?? biggest.name) : biggest.name,
            };
          }
        }
      }
    } catch {
      // Fallback
    }
    return null;
  }

  /** Seed 4 distinct NPC civilizations (Human, Elf, Orc, Dwarf) on land tiles across the map. */
  async seedKingdoms(npcsPerRace = 12): Promise<{ spawnedRaces: string[] }> {
    if (!this.wb.connected && !(await this.wb.ping())) {
      throw new Error("WorldBox is not connected.");
    }
    const races = ["human", "elf", "orc", "dwarf"];
    const landSpots = await this.findLandQuadrants();
    const spawnedRaces: string[] = [];

    for (let i = 0; i < races.length; i++) {
      const spot = landSpots[i];
      if (!spot) continue;
      await this.wb.spawnUnit(races[i], spot.x, spot.y, npcsPerRace);
      spawnedRaces.push(`${races[i]} (${npcsPerRace} at ${spot.x},${spot.y})`);
    }

    this.state.addFeed("world", `New civilizations seeded: Humans, Elves, Orcs & Dwarves!`);
    this.hooks.onAlert(
      this.state.makeAlert(
        "info",
        "4 NEW KINGDOMS RISING!",
        "Humans, Elves, Orcs & Dwarves entered the world — type !join 1-4!",
        "#f4c542",
        4500,
      ),
    );
    return { spawnedRaces };
  }

  private async findLandQuadrants(): Promise<Array<{ x: number; y: number }>> {
    try {
      const grid = await this.wb.callTool<{ rows?: string[]; width?: number; height?: number }>("map_grid", {
        layer: "terrain",
      });
      const rows = grid.rows ?? [];
      if (rows.length > 0) {
        const numRows = rows.length;
        const numCols = rows[0].length;
        const landChars = new Set(["g", "G", "f", "F", "s", "S", "p", "P", "j", "J", "c", "C", "d", "D", "."]);
        const quads: Array<Array<{ x: number; y: number }>> = [[], [], [], []];

        for (let r = 1; r < numRows - 1; r++) {
          for (let c = 1; c < numCols - 1; c++) {
            const ch = rows[r][c];
            if (!landChars.has(ch)) continue;
            // map_grid row 0 is top of map (highest y); each cell is 8x8 tiles
            const tx = c * 8 + 4;
            const ty = (numRows - 1 - r) * 8 + 4;
            const q = (r < numRows / 2 ? 0 : 2) + (c < numCols / 2 ? 0 : 1);
            quads[q].push({ x: tx, y: ty });
          }
        }

        const picked: Array<{ x: number; y: number }> = [];
        for (const list of quads) {
          if (list.length > 0) {
            picked.push(list[Math.floor(list.length / 2)]);
          }
        }
        if (picked.length > 0) {
          while (picked.length < 4) {
            const all = quads.flat();
            if (all.length === 0) break;
            picked.push(all[Math.floor(Math.random() * all.length)]);
          }
          return picked;
        }
      }
    } catch {
      // Fallback below
    }
    return [
      { x: 40, y: 40 },
      { x: 88, y: 40 },
      { x: 40, y: 88 },
      { x: 88, y: 88 },
    ];
  }

  private async detectSpeciesAt(x: number, y: number): Promise<string | undefined> {
    try {
      const res = await this.wb.callTool<{
        by_species?: Record<string, number>;
        units?: Array<{ species?: string }>;
      }>("find_units", { x, y, radius: 14, sort: "nearest", limit: 15 }, 1200);
      if (res.by_species) {
        let best: string | undefined;
        let bestCount = 0;
        for (const [sp, count] of Object.entries(res.by_species)) {
          if (PLAYABLE_SPECIES[sp] && count > bestCount) {
            best = sp;
            bestCount = count;
          }
        }
        if (best) return best;
      }
      for (const u of res.units ?? []) {
        if (u.species && PLAYABLE_SPECIES[u.species]) return u.species;
      }
    } catch {
      // Non-fatal
    }
    return undefined;
  }

  /** Instant viewer-triggered God Power (nuke, ufo, boss, bandits, freeze) — distinct from 1-4 disaster votes! */
  private async handleChatPowerCommand(
    userId: string,
    username: string,
    power: "nuke" | "ufo" | "boss" | "bandits" | "freeze",
  ): Promise<string | null> {
    if (this.eraResetting) return null;
    const now = Date.now();
    const cd = this.powerCooldowns.get(userId) ?? 0;
    if (now < cd) return null;
    this.powerCooldowns.set(userId, now + 15_000);

    if (!this.wb.connected && !(await this.wb.ping())) return null;
    try {
      const target = await this.pickSpawnLocation();
      if (this.overviewUntil > 0) this.overviewUntil = 0;
      await this.wb.callTool("set_map_mode", { mode: "none" });
      await this.wb.callTool("ui_set", { nameplates: false });
      await this.wb.cameraFollow();
      await this.wb.cameraGoto(target.x, target.y, 34, 0.7);
      this.trackedTopHeroId = null;
      this.lastBattleFocusAt = now;

      const labelMap = {
        nuke: "NUKE STRIKE",
        ufo: "ALIEN UFO",
        boss: "DEMON BOSS",
        bandits: "BANDIT RAID",
        freeze: "ICE STORM",
      };
      this.state.cameraFocusLabel = `${username.toUpperCase()} SUMMONED ${labelMap[power]}!`;
      this.state.addFeed("disaster", `${username} unleashed ${labelMap[power]}!`);
      this.lastCommentatorAt = now;
      this.hooks.onSpeak?.(`${username} unleashed a ${labelMap[power].toLowerCase()}!`);
      this.hooks.onAlert(
        this.state.makeAlert(
          "info",
          `${username.toUpperCase()} UNLEASHED ${labelMap[power]}!`,
          "Type nuke, ufo, boss, bandits, or freeze!",
          "#f4c542",
          3400,
        ),
      );

      if (power === "nuke") {
        await this.wb.usePower("napalm_bomb", target.x, target.y);
        await new Promise((r) => setTimeout(r, 240));
        await this.wb.usePower("bomb", Math.min(244, target.x + 6), Math.max(12, target.y - 5));
        await this.wb.usePower("bomb", Math.max(12, target.x - 6), Math.min(244, target.y + 5));
      } else if (power === "ufo") {
        await this.wb.spawnUnit("UFO", target.x, target.y, 1);
      } else if (power === "boss") {
        const res = await this.wb.spawnUnit("demon", target.x, target.y, 1);
        const bossId = res.unit_ids?.[0];
        if (bossId) {
          await this.wb.editUnit(bossId, {
            name: `${username}'s Demon`,
            add_traits: ["giant", "tough", "strong"],
            full_health: true,
          }).catch(() => {});
        }
      } else if (power === "bandits") {
        await this.wb.spawnUnit("bandit", target.x, target.y, 4);
      } else if (power === "freeze") {
        await this.wb.usePower("cloud_snow", target.x, target.y, { radius: 10, spacing: 4 });
        await this.wb.spawnUnit("cold_one", target.x, target.y, 2);
      }
      this.emitState();
      return `@${username} unleashed ${labelMap[power]}!`;
    } catch {
      return null;
    }
  }

  /** Pick a context-aware, energetic 0ms saved commentator line based on live world action. */
  private speakLiveCommentary(): void {
    const step = this.commentatorIndex++;
    if (this.state.cameraFocusLabel.startsWith("LIVE BATTLE") && step % 2 === 0) {
      this.hooks.onSpeak?.("Massive battle breaking out! Look at these armies colliding!");
      return;
    }
    if (step % 3 === 1 && this.state.kingdoms.length > 0) {
      const top = [...this.state.kingdoms].sort((a, b) => b.population - a.population)[0];
      const sp = top ? this.kingdomSpeciesCache.get(top.id) : undefined;
      const leadLines: Record<string, string> = {
        human: "Humans are taking over the world! Can anyone stop them?",
        elf: "Elves are dominating the map right now! Type meteor to strike them!",
        orc: "Orcs are crushing everyone in their path! Who can stop the horde?",
        dwarf: "Dwarves are building an unstoppable empire! Type join to challenge them!",
      };
      if (sp && leadLines[sp]) {
        this.hooks.onSpeak?.(leadLines[sp]);
        return;
      }
    }
    const rotation = [
      "Type join in chat right now to drop your own hero into this war!",
      "Want to cause chaos? Type nuke, ufo, boss, or bandits in chat right now!",
      "Last species standing wins the entire era! Pick your side with join 1 to 4!",
    ];
    this.hooks.onSpeak?.(rotation[step % rotation.length]);
  }

  /** Spawn an in-game AI Champion when fewer than 3 heroes are alive so the world is always lively on screen. */
  private async spawnAmbientChampion(): Promise<void> {
    try {
      const usedNames = new Set(this.state.getLivingViewers().map((h) => h.username.toLowerCase()));
      const candidates = AMBIENT_CHAMPIONS.filter((n) => !usedNames.has(n.toLowerCase()));
      if (candidates.length === 0) return;
      const name = candidates[Math.floor(Math.random() * candidates.length)];
      const userId = `npc_champ_${name.toLowerCase()}_${Date.now()}`;

      const loc = await this.pickSpawnLocation();
      const species = loc.species ?? DEFAULT_SPECIES[Math.floor(Math.random() * DEFAULT_SPECIES.length)];
      const spawned = await this.wb.spawnUnit(species, loc.x, loc.y, 1);
      const unitId = spawned.unit_ids?.[0];
      if (!unitId) return;

      const trait = HERO_TRAITS[Math.floor(Math.random() * HERO_TRAITS.length)];
      await this.wb
        .editUnit(unitId, {
          name,
          favorite: false,
          add_traits: [...HERO_CORE_TRAITS, trait],
          remove_traits: ["pacifist", "weak", "tiny", "unlucky"],
          full_health: true,
        })
        .catch(() => {});
      await this.wb.callTool("edit_items", { unit_id: unitId, give: rollStarterKit() }, 1500).catch(() => {});
      await this.wb.usePower("powerup", loc.x, loc.y, { radius: 2, duration: 0.5 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 180));
      await this.wb.editUnit(unitId, { full_health: true }).catch(() => {});

      let detail = null;
      try {
        detail = await this.wb.getUnit(unitId);
      } catch {
        // fallback
      }

      this.state.registerHero({
        userId,
        username: name,
        unitId,
        species,
        trait,
        alive: true,
        spawnedAt: Date.now(),
        x: detail?.x ?? loc.x,
        y: detail?.y ?? loc.y,
        age: detail?.age ?? 0,
        level: detail?.level ?? 1,
        kills: detail?.kills ?? 0,
        health: detail?.health ?? 100,
        healthMax: detail?.health_max ?? 100,
        kingdom: formatKingdom(detail?.kingdom ?? loc.kingdom),
        king: Boolean(detail?.king),
        doing: detail?.doing ?? "Exploring",
        traits: detail?.traits ?? [trait],
        statuses: detail?.statuses ?? [],
      });
    } catch {
      // Non-fatal
    }
  }

  private async pickSpawnLocation(
    kingdomQuery?: string,
  ): Promise<{ x: number; y: number; kingdom?: string; species?: string }> {
    try {
      // Fixed 1..4 mapping: 1=human, 2=elf, 3=orc, 4=dwarf
      let targetSpecies: string | undefined;
      if (kingdomQuery) {
        const q = kingdomQuery.trim().toLowerCase();
        if (/^[1-4]$/.test(q)) {
          targetSpecies = DEFAULT_SPECIES[Number(q) - 1];
        } else {
          const singular = q.replace(/ves$/, "f").replace(/s$/, "");
          if ((DEFAULT_SPECIES as readonly string[]).includes(singular)) {
            targetSpecies = singular;
          }
        }
      }

      if (!targetSpecies) {
        targetSpecies = DEFAULT_SPECIES[Math.floor(Math.random() * DEFAULT_SPECIES.length)];
      }

      // Find the main living kingdom of that species (largest pop)
      const matchingKingdom = [...this.state.kingdoms]
        .filter((k) => this.kingdomSpeciesCache.get(k.id) === targetSpecies)
        .sort((a, b) => b.population - a.population)[0];

      if (matchingKingdom && matchingKingdom.capital_x !== undefined && matchingKingdom.capital_y !== undefined) {
        const jitterX = Math.floor((Math.random() - 0.5) * 4);
        const jitterY = Math.floor((Math.random() - 0.5) * 4);
        const dry =
          (await this.findDryTile(matchingKingdom.capital_x + jitterX, matchingKingdom.capital_y + jitterY)) ?? {
            x: matchingKingdom.capital_x,
            y: matchingKingdom.capital_y,
          };
        return {
          x: dry.x,
          y: dry.y,
          kingdom: SPECIES_LABELS[targetSpecies] ?? matchingKingdom.name,
          species: targetSpecies,
        };
      }

      // If no kingdom exists yet for that species, spawn near an existing member of that species
      const existing = await this.wb.callTool<{ units?: Array<{ x: number; y: number }> }>(
        "find_units",
        { species: targetSpecies, limit: 1 },
        1200,
      );
      if (existing.units && existing.units.length > 0) {
        return {
          x: Math.max(4, Math.round(existing.units[0].x)),
          y: Math.max(4, Math.round(existing.units[0].y)),
          kingdom: SPECIES_LABELS[targetSpecies] ?? targetSpecies,
          species: targetSpecies,
        };
      }

      // Fallback to their home land quadrant
      const spots = await this.findLandQuadrants();
      const idx = Math.max(0, DEFAULT_SPECIES.indexOf(targetSpecies as (typeof DEFAULT_SPECIES)[number]));
      const spot = spots[idx] ?? { x: 64, y: 64 };
      return {
        x: spot.x,
        y: spot.y,
        kingdom: SPECIES_LABELS[targetSpecies] ?? targetSpecies,
        species: targetSpecies,
      };
    } catch {
      // Fallback to center
    }
    return { x: 64, y: 64, kingdom: "Wilderness" };
  }

  private async handleHeroDeath(hero: ViewerHero): Promise<void> {
    const cause = await this.detectCauseOfDeath(hero);
    const deathAlert = this.state.markHeroDead(hero, cause);
    recordHallOfFame(this.persisted, {
      username: hero.username,
      species: hero.species,
      kills: hero.kills,
      age: hero.age,
      era: this.eraNumber,
      king: hero.king,
    });
    this.hooks.onAlert(deathAlert);
    this.hooks.onSpeak?.(`${hero.username} has been eliminated!`);
    if (!hero.userId.startsWith("npc_champ_")) {
      this.hooks.onChatReply(hero.username, `@${hero.username} was killed! (${cause})`);
    }

    // Glide Death Cam to the death spot if not currently spotlighting a brand-new spawn
    if (!this.state.activeSpotlight || this.state.activeSpotlight.unitId === hero.unitId) {
      this.state.activeSpotlight = {
        userId: hero.userId,
        username: hero.username,
        unitId: hero.unitId,
        reason: "cam",
        durationSeconds: 3.5,
        endsAt: Date.now() + 3500,
      };
      this.state.cameraFocusLabel = `Death Cam · ${hero.username} (${cause})`;
      try {
        if (this.overviewUntil > 0) this.overviewUntil = 0;
        await this.wb.callTool("set_map_mode", { mode: "none" });
        await this.wb.callTool("ui_set", { nameplates: false });
        await this.wb.cameraFollow();
        await this.wb.cameraGoto(hero.x, hero.y, 26, 0.5);
      } catch {
        // Non-fatal
      }
    }
  }

  private async detectCauseOfDeath(hero: ViewerHero): Promise<string> {
    const d = this.state.lastDisaster;
    if (d && Date.now() - d.at < 20_000) {
      const dist = Math.hypot(hero.x - d.x, hero.y - d.y);
      if (dist <= 28) return `Killed by ${d.label}`;
    }

    try {
      const snap = await this.wb.callTool<{ fire?: number; terrain?: Record<string, number> }>(
        "area_snapshot",
        { x: Math.round(hero.x), y: Math.round(hero.y), radius: 3 },
        1200,
      );
      if ((snap.fire ?? 0) > 0) return "Killed by Fire / Meteor";
      const terrains = Object.keys(snap.terrain ?? {}).join(" ").toLowerCase();
      if (terrains.includes("lava")) return "Melted in Lava";
    } catch {
      // Ignore
    }

    try {
      const near = await this.wb.callTool<{
        units?: Array<{ name?: string; species?: string; kingdom?: string }>;
      }>("find_units", { x: hero.x, y: hero.y, radius: 6, sort: "nearest", limit: 4 }, 1200);
      const killer = near.units?.find(
        (u) => u.species && (u.species !== hero.species || (u.kingdom && u.kingdom !== hero.kingdom)),
      );
      if (killer?.species) {
        const sp = killer.species.replace(/_/g, " ");
        return `Slain by ${sp.charAt(0).toUpperCase() + sp.slice(1)}`;
      }
    } catch {
      // Ignore
    }

    return "Fell in Battle";
  }

  private async updateGravestonePositions(): Promise<void> {
    for (const g of this.state.gravestones) {
      try {
        const pt = await this.wb.screenPoint(g.x, g.y);
        g.screen = {
          nx: pt.screen_width > 0 ? pt.px / pt.screen_width : -1,
          ny: pt.screen_height > 0 ? pt.py / pt.screen_height : -1,
          onScreen: pt.on_screen,
        };
      } catch {
        // Ignore
      }
    }
  }

  private emitState(): void {
    const living = this.state.getLivingViewers();
    const spotlightId = this.state.activeSpotlight?.unitId ?? this.trackedTopHeroId ?? null;
    const spotlightHero = spotlightId ? living.find((h) => h.unitId === spotlightId) : undefined;
    const spotlightCard = spotlightHero
      ? {
          unitId: spotlightHero.unitId,
          username: spotlightHero.username,
          species: spotlightHero.species,
          kingdom: spotlightHero.kingdom,
          level: spotlightHero.level,
          age: spotlightHero.age,
          kills: spotlightHero.kills,
          health: spotlightHero.health,
          healthMax: spotlightHero.healthMax,
          king: spotlightHero.king,
          traits: spotlightHero.traits.slice(0, 6),
          statuses: spotlightHero.statuses.slice(0, 4),
          equipment: spotlightHero.equipment ?? [],
          doing: spotlightHero.doing || "Exploring",
        }
      : null;

    const nametags = living
      .filter((h) => h.screen?.onScreen)
      .map((h) => ({
        unitId: h.unitId,
        username: h.username,
        species: h.species,
        kills: h.kills,
        health: h.health,
        healthMax: h.healthMax,
        king: h.king,
        isSpotlight: h.unitId === spotlightId,
        nx: h.screen!.nx,
        ny: h.screen!.ny,
      }));

    const gravestones = this.state.gravestones
      .filter((g) => g.screen?.onScreen)
      .map((g) => ({
        id: g.id,
        username: g.username,
        cause: g.cause,
        nx: g.screen!.nx,
        ny: g.screen!.ny,
      }));

    const leaderboard = [...living]
      .sort((a, b) => b.kills - a.kills || b.age - a.age)
      .slice(0, 5)
      .map((h) => ({
        username: h.username,
        species: h.species,
        kills: h.kills,
        age: h.age,
        kingdom: h.kingdom,
        king: h.king,
        health: h.health,
        healthMax: h.healthMax,
      }));

    // Always emit the 4 fixed species slots (1=Humans, 2=Elves, 3=Orcs, 4=Dwarves)
    // Show ONLY independent kingdom population (not citizens absorbed inside another empire)
    const kingdoms = DEFAULT_SPECIES.map((sp) => {
      const matching = this.state.kingdoms.filter((k) => this.kingdomSpeciesCache.get(k.id) === sp);
      const pop = matching.reduce((sum, k) => sum + k.population, 0);
      const warriors = matching.reduce((sum, k) => sum + k.warriors, 0);
      const atWar = matching.some((k) => Boolean(k.wars && k.wars.length > 0));
      return {
        id: sp,
        name: SPECIES_LABELS[sp] ?? sp,
        species: sp,
        population: pop,
        warriors,
        wins: this.speciesWins.get(sp) ?? 0,
        atWar,
      };
    });

    this.hooks.onState({
      connected: this.wb.connected,
      cameraFocusLabel: this.state.cameraFocusLabel,
      spotlightUnitId: spotlightId,
      spotlightCard,
      nametags,
      gravestones,
      leaderboard,
      kingdoms,
      era: {
        number: this.eraNumber,
        mapLabel: this.eraMapLabel,
      },
      poll: this.state.getPollState(),
      feed: this.state.feed,
      stats: {
        activeViewers: living.length,
        totalSpawns: this.state.totalSpawns,
      },
    });
  }
}
