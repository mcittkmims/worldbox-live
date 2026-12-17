export interface WbKingdom {
  id: string;
  name: string;
  cities: number;
  population: number;
  warriors: number;
  king?: string;
  capital?: string;
  capital_x?: number;
  capital_y?: number;
  wars?: string[];
  alliance?: string;
}

export interface WbCity {
  id: string;
  name: string;
  kingdom?: string | null;
  population: number;
  warriors: number;
  zones: number;
  x?: number;
  y?: number;
  capital?: boolean;
  leader?: string;
}

export interface WbUnitDetail {
  id: string;
  name: string;
  species: string | null;
  x: number;
  y: number;
  age: number;
  level: number;
  kills?: number;
  health?: number;
  health_max?: number;
  kingdom?: string;
  city?: string;
  king?: boolean;
  favorite?: boolean;
  traits?: string[];
  statuses?: string[];
  doing?: string;
  profession?: string;
}

export interface WbScreenPoint {
  px: number;
  py: number;
  screen_width: number;
  screen_height: number;
  on_screen: boolean;
  focused: boolean;
}

export interface WbFindAction {
  battles: Array<{
    x: number;
    y: number;
    deaths: number;
    near_city?: string;
    kingdom?: string;
  }>;
  recent_located_events: Array<{
    timestamp: number;
    date: string;
    type: string;
    text: string;
    x?: number;
    y?: number;
    unit_id?: string;
    kingdom_id?: string;
  }>;
}

export interface ViewerHero {
  userId: string;
  username: string;
  unitId: string;
  species: string;
  trait: string;
  alive: boolean;
  spawnedAt: number;
  diedAt?: number;
  x: number;
  y: number;
  age: number;
  level: number;
  kills: number;
  health: number;
  healthMax: number;
  kingdom: string;
  king: boolean;
  doing: string;
  traits: string[];
  statuses: string[];
  equipment?: Array<{ item: string; name: string }>;
  /** Normalized 0..1 screen coords for resolution-independent overlay rendering */
  screen?: {
    nx: number;
    ny: number;
    onScreen: boolean;
  };
}

export interface SpotlightItem {
  userId: string;
  username: string;
  unitId: string;
  reason: "spawn" | "cam";
  durationSeconds: number;
}

export interface PollOption {
  key: "1" | "2" | "3" | "4";
  id: string;
  label: string;
  emoji: string;
  votes: number;
}

export interface PollState {
  round: number;
  endsAt: number;
  remainingSeconds: number;
  options: PollOption[];
  totalVotes: number;
}

export interface FeedItem {
  id: string;
  kind: "spawn" | "kill" | "king" | "death" | "disaster" | "world";
  text: string;
  timestamp: number;
}

export interface OverlayAlert {
  id: string;
  kind: "spawn" | "death" | "poll_win" | "info";
  title: string;
  subtitle: string;
  accent?: string;
  durationMs: number;
}

export interface Gravestone {
  id: string;
  username: string;
  cause: string;
  x: number;
  y: number;
  expiresAt: number;
  screen?: {
    nx: number;
    ny: number;
    onScreen: boolean;
  };
}

export interface SpotlightCard {
  unitId: string;
  username: string;
  species: string;
  kingdom: string;
  level: number;
  age: number;
  kills: number;
  health: number;
  healthMax: number;
  king: boolean;
  traits: string[];
  statuses: string[];
  equipment?: Array<{ item: string; name: string }>;
  doing: string;
}

export interface OverlayStateSnapshot {
  connected: boolean;
  cameraFocusLabel: string;
  spotlightUnitId: string | null;
  spotlightCard: SpotlightCard | null;
  nametags: Array<{
    unitId: string;
    username: string;
    species: string;
    kills: number;
    health: number;
    healthMax: number;
    king: boolean;
    isSpotlight: boolean;
    nx: number;
    ny: number;
  }>;
  gravestones: Array<{
    id: string;
    username: string;
    cause: string;
    nx: number;
    ny: number;
  }>;
  leaderboard: Array<{
    username: string;
    species: string;
    kills: number;
    age: number;
    kingdom: string;
    king: boolean;
    health: number;
    healthMax: number;
  }>;
  kingdoms: Array<{
    id: string;
    name: string;
    species: string;
    population: number;
    warriors: number;
    wins: number;
    atWar: boolean;
  }>;
  era: {
    number: number;
    mapLabel: string;
  };
  poll: PollState;
  feed: FeedItem[];
  stats: {
    activeViewers: number;
    totalSpawns: number;
  };
}

export interface ChatCommandMessage {
  userId: string;
  username: string;
  text: string;
}
