import { config } from "./config.js";
import type {
  FeedItem,
  Gravestone,
  OverlayAlert,
  PollOption,
  PollState,
  SpotlightItem,
  ViewerHero,
  WbKingdom,
} from "./types.js";

const BLOCKED_WORDS = [
  "fuck",
  "shit",
  "bitch",
  "cunt",
  "nigger",
  "nigga",
  "faggot",
  "retard",
  "hitler",
  "nazi",
  "porn",
];

export const DISASTER_POOL: Array<{ id: string; label: string; emoji: string }> = [
  { id: "meteorite", label: "Meteor Strike", emoji: "☄️" },
  { id: "tornado", label: "Tornado", emoji: "🌪️" },
  { id: "mad_thoughts", label: "Madness Wave", emoji: "😈" },
  { id: "dragon_attack", label: "Spawn Dragon", emoji: "🐉" },
  { id: "zombie_plague", label: "Zombie Outbreak", emoji: "🧟" },
  { id: "lightning_storm", label: "Lightning Storm", emoji: "⚡" },
  { id: "earthquake", label: "Earthquake", emoji: "🌋" },
  { id: "blessing_rain", label: "Blessing Rain", emoji: "✨" },
];

let uidCounter = 1;
const nextId = (prefix: string) => `${prefix}_${Date.now()}_${uidCounter++}`;

export function sanitizeUsername(raw: string): string {
  const cleaned = raw
    .replace(/^@+/, "")
    .replace(/[^a-zA-Z0-9 _.-]/g, "")
    .trim()
    .slice(0, 16);

  if (!cleaned) return `Hero${Math.floor(100 + Math.random() * 900)}`;

  const lower = cleaned.toLowerCase();
  if (BLOCKED_WORDS.some((w) => lower.includes(w))) {
    return `Hero${Math.floor(100 + Math.random() * 900)}`;
  }
  return cleaned;
}

export class LiveState {
  public viewers = new Map<string, ViewerHero>();
  public respawnCooldowns = new Map<string, number>();
  public camCooldowns = new Map<string, number>();
  public meCooldowns = new Map<string, number>();
  public spotlightQueue: SpotlightItem[] = [];
  public activeSpotlight: (SpotlightItem & { endsAt: number }) | null = null;
  public cameraFocusLabel = "Auto-Cam · Scanning World";
  public kingdoms: WbKingdom[] = [];
  public feed: FeedItem[] = [];
  public gravestones: Gravestone[] = [];
  public lastDisaster: { id: string; label: string; x: number; y: number; at: number } | null = null;
  public totalSpawns = 0;

  private pollRound = 0;
  private pollEndsAt = 0;
  private pollOptions: PollOption[] = [];
  private pollVoters = new Map<string, "1" | "2" | "3" | "4">();

  constructor() {
    this.startNewPoll();
  }

  getLivingViewers(): ViewerHero[] {
    const out: ViewerHero[] = [];
    for (const v of this.viewers.values()) {
      if (v.alive) out.push(v);
    }
    return out;
  }

  getViewerByUserId(userId: string): ViewerHero | undefined {
    return this.viewers.get(userId);
  }

  registerHero(hero: ViewerHero): void {
    this.viewers.set(hero.userId, hero);
    this.totalSpawns++;
    this.addFeed("spawn", `⚔️ ${hero.username} entered as ${hero.species}`);
  }

  markHeroDead(hero: ViewerHero, cause = "Fell in battle"): OverlayAlert {
    hero.alive = false;
    hero.diedAt = Date.now();
    this.respawnCooldowns.set(hero.userId, Date.now() + config.respawnCooldownSeconds * 1000);

    const killsText = hero.kills === 1 ? "1 kill" : `${hero.kills} kills`;
    this.addFeed("death", `${hero.username} — ${cause} (Age ${hero.age}, ${killsText})`);

    this.gravestones.push({
      id: nextId("rip"),
      username: hero.username,
      cause,
      x: hero.x,
      y: hero.y,
      expiresAt: Date.now() + 7000,
    });
    if (this.gravestones.length > 6) this.gravestones.shift();

    return {
      id: nextId("alert"),
      kind: "death",
      title: `${hero.username} WAS KILLED!`,
      subtitle: `${cause} · Age ${hero.age} · ${killsText} · !spawn in ${config.respawnCooldownSeconds}s`,
      accent: "#d93b3b",
      durationMs: 4500,
    };
  }

  pruneGravestones(): void {
    const now = Date.now();
    this.gravestones = this.gravestones.filter((g) => g.expiresAt > now);
  }

  addFeed(kind: FeedItem["kind"], text: string): void {
    this.feed.unshift({
      id: nextId("feed"),
      kind,
      text,
      timestamp: Date.now(),
    });
    if (this.feed.length > 8) this.feed.length = 8;
  }

  enqueueSpotlight(item: SpotlightItem): void {
    // Avoid duplicating the same user in queue
    if (this.spotlightQueue.some((q) => q.userId === item.userId)) return;
    if (this.spotlightQueue.length >= 12) this.spotlightQueue.shift();
    this.spotlightQueue.push(item);
  }

  startNewPoll(): void {
    this.pollRound++;
    this.pollVoters.clear();
    this.pollEndsAt = Date.now() + config.pollIntervalSeconds * 1000;

    // Pick 4 distinct options from the pool
    const shuffled = [...DISASTER_POOL].sort(() => Math.random() - 0.5).slice(0, 4);
    const keys: Array<"1" | "2" | "3" | "4"> = ["1", "2", "3", "4"];
    this.pollOptions = shuffled.map((item, i) => ({
      key: keys[i],
      id: item.id,
      label: item.label,
      emoji: item.emoji,
      votes: 0,
    }));
  }

  castVote(userId: string, choice: "1" | "2" | "3" | "4"): PollOption | null {
    const prev = this.pollVoters.get(userId);
    if (prev === choice) return null;
    if (prev) {
      const oldOpt = this.pollOptions.find((o) => o.key === prev);
      if (oldOpt && oldOpt.votes > 0) oldOpt.votes--;
    }
    const nextOpt = this.pollOptions.find((o) => o.key === choice);
    if (!nextOpt) return null;
    nextOpt.votes++;
    this.pollVoters.set(userId, choice);
    return nextOpt;
  }

  getPollState(): PollState {
    const remainingSeconds = Math.max(0, Math.ceil((this.pollEndsAt - Date.now()) / 1000));
    const totalVotes = this.pollOptions.reduce((sum, o) => sum + o.votes, 0);
    return {
      round: this.pollRound,
      endsAt: this.pollEndsAt,
      remainingSeconds,
      options: this.pollOptions.map((o) => ({ ...o })),
      totalVotes,
    };
  }

  isPollExpired(): boolean {
    return Date.now() >= this.pollEndsAt;
  }

  pickPollWinner(): PollOption {
    const sorted = [...this.pollOptions].sort((a, b) => b.votes - a.votes);
    // If 0 votes, pick randomly among the 4 so the world stays lively
    if (sorted[0].votes === 0) {
      return this.pollOptions[Math.floor(Math.random() * this.pollOptions.length)];
    }
    return sorted[0];
  }

  makeAlert(
    kind: OverlayAlert["kind"],
    title: string,
    subtitle: string,
    accent?: string,
    durationMs = 4000,
  ): OverlayAlert {
    return { id: nextId("alert"), kind, title, subtitle, accent, durationMs };
  }
}
