import fs from "node:fs";
import path from "node:path";

export interface HallOfFameEntry {
  username: string;
  species: string;
  kills: number;
  age: number;
  era: number;
  king: boolean;
}

export interface PersistedStats {
  eraNumber: number;
  eraMapLabel: string;
  speciesWins: Record<string, number>;
  hallOfFame: HallOfFameEntry[];
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const STATS_FILE = path.join(DATA_DIR, "stats.json");

const DEFAULT_STATS: PersistedStats = {
  eraNumber: 1,
  eraMapLabel: "Four Continents",
  speciesWins: { human: 0, elf: 0, orc: 0, dwarf: 0 },
  hallOfFame: [],
};

export function loadPersistedStats(): PersistedStats {
  try {
    if (!fs.existsSync(STATS_FILE)) return structuredClone(DEFAULT_STATS);
    const raw = JSON.parse(fs.readFileSync(STATS_FILE, "utf8")) as Partial<PersistedStats>;
    return {
      eraNumber: typeof raw.eraNumber === "number" && raw.eraNumber >= 1 ? raw.eraNumber : 1,
      eraMapLabel: typeof raw.eraMapLabel === "string" ? raw.eraMapLabel : "Four Continents",
      speciesWins: { ...DEFAULT_STATS.speciesWins, ...(raw.speciesWins ?? {}) },
      hallOfFame: Array.isArray(raw.hallOfFame) ? raw.hallOfFame.slice(0, 10) : [],
    };
  } catch {
    return structuredClone(DEFAULT_STATS);
  }
}

export function savePersistedStats(stats: PersistedStats): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(stats, null, 2), "utf8");
    fs.renameSync(tmp, STATS_FILE);
  } catch (err) {
    console.warn("[Persistence] Failed to save stats:", err instanceof Error ? err.message : err);
  }
}

export function recordHallOfFame(stats: PersistedStats, entry: HallOfFameEntry): void {
  if (entry.kills <= 0 && !entry.king) return;
  stats.hallOfFame.push(entry);
  stats.hallOfFame.sort((a, b) => b.kills - a.kills || b.age - a.age);
  if (stats.hallOfFame.length > 10) stats.hallOfFame.length = 10;
  savePersistedStats(stats);
}
