import net from "node:net";
import type {
  WbCity,
  WbFindAction,
  WbKingdom,
  WbScreenPoint,
  WbUnitDetail,
} from "./types.js";

interface ModReply {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export class GameNotRunningError extends Error {
  constructor() {
    super("WorldBox mod is not reachable on TCP. Launch WorldBox with Experimental mode on.");
    this.name = "GameNotRunningError";
  }
}

export class WorldBoxClient {
  private host: string;
  private port: number;
  private seq = 1;
  public connected = false;

  constructor(host: string, port: number) {
    this.host = host;
    this.port = port;
  }

  /** Send one newline-delimited JSON request to the WorldBox MCP C# mod. */
  request<T = unknown>(body: Record<string, unknown>, timeoutMs = 8000): Promise<T> {
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      let buffer = "";
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };

      socket.setTimeout(timeoutMs, () => {
        this.connected = false;
        finish(() => reject(new Error("WorldBox mod request timed out")));
      });

      socket.on("connect", () => {
        socket.write(JSON.stringify({ id, ...body }) + "\n");
      });

      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        const nl = buffer.indexOf("\n");
        if (nl < 0) return;
        finish(() => {
          try {
            const reply = JSON.parse(buffer.slice(0, nl)) as ModReply;
            this.connected = true;
            if (reply.ok) resolve(reply.result as T);
            else reject(new Error(reply.error ?? "Unknown error from WorldBox mod"));
          } catch (err) {
            reject(err);
          }
        });
      });

      socket.on("error", (err: NodeJS.ErrnoException) => {
        this.connected = false;
        finish(() => reject(err.code === "ECONNREFUSED" ? new GameNotRunningError() : err));
      });

      socket.on("close", () => {
        finish(() => reject(new Error("WorldBox mod closed connection")));
      });
    });
  }

  callTool<T = unknown>(tool: string, args: Record<string, unknown> = {}, timeoutMs = 8000): Promise<T> {
    return this.request<T>({ cmd: "call", tool, args }, timeoutMs);
  }

  async ping(): Promise<boolean> {
    try {
      await this.request({ cmd: "manifest" }, 2500);
      this.connected = true;
      return true;
    } catch {
      this.connected = false;
      return false;
    }
  }

  spawnUnit(species: string, x: number, y: number, count = 1) {
    return this.callTool<{ species: string; spawned: number; unit_ids: string[] }>("spawn_unit", {
      species,
      x: Math.round(x),
      y: Math.round(y),
      count,
    });
  }

  editUnit(
    unitId: string,
    opts: {
      name?: string;
      favorite?: boolean;
      add_traits?: string[];
      remove_traits?: string[];
      add_statuses?: string[];
      full_health?: boolean;
    },
  ) {
    return this.callTool("edit_unit", { unit_id: unitId, ...opts });
  }

  getUnit(unitId: string) {
    return this.callTool<WbUnitDetail>("get_unit", { unit_id: unitId });
  }

  screenPoint(x: number, y: number) {
    return this.callTool<WbScreenPoint>("screen_point", { x, y });
  }

  unitsScreenState(unitIds: string[]) {
    return this.callTool<{
      screen_width: number;
      screen_height: number;
      focused: boolean;
      units: Array<{
        id: string;
        alive: boolean;
        x?: number;
        y?: number;
        px?: number;
        py?: number;
        on_screen?: boolean;
        age?: number;
        level?: number;
        health?: number;
        health_max?: number;
        kills?: number;
        king?: boolean;
        kingdom?: string;
      }>;
    }>("units_screen_state", { unit_ids: unitIds }, 2500);
  }

  cameraFollow(unitId?: string, zoom?: number) {
    const args: Record<string, unknown> = {};
    if (unitId) args.unit_id = unitId;
    if (zoom !== undefined) args.zoom = zoom;
    return this.callTool("camera_follow", args);
  }

  cameraGoto(x: number, y: number, zoom?: number, duration = 0.8) {
    const args: Record<string, unknown> = { x, y, duration };
    if (zoom !== undefined) args.zoom = zoom;
    return this.callTool("camera_set", args);
  }

  findAction() {
    return this.callTool<WbFindAction>("find_action");
  }

  listKingdoms() {
    return this.callTool<WbKingdom[]>("list_kingdoms");
  }

  listCities(kingdom?: string) {
    return this.callTool<WbCity[]>("list_cities", kingdom ? { kingdom } : {});
  }

  worldSummary() {
    return this.callTool<Record<string, unknown>>("world_summary");
  }

  triggerDisaster(id: string) {
    return this.callTool("trigger_disaster", { id });
  }

  usePower(id: string, x: number, y: number, extra: Record<string, unknown> = {}) {
    return this.callTool("use_power", { id, x: Math.round(x), y: Math.round(y), ...extra });
  }

  setWindow(shape: "vertical" | "wide" | "square" | "fullscreen") {
    if (shape === "fullscreen") return this.callTool("set_window", { fullscreen: true });
    return this.callTool("set_window", { fullscreen: false, shape });
  }

  uiSet(visible: boolean) {
    return this.callTool("ui_set", { visible });
  }

  pause(paused: boolean) {
    return this.callTool("pause", { paused });
  }
}
