import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";

interface ObsWsConfig {
  server_enabled?: boolean;
  server_port?: number;
  server_password?: string;
  auth_required?: boolean;
}

export function loadLocalObsConfig(): ObsWsConfig {
  const cfgPath = path.join(
    os.homedir(),
    "Library",
    "Application Support",
    "obs-studio",
    "plugin_config",
    "obs-websocket",
    "config.json",
  );
  if (!fs.existsSync(cfgPath)) return {};
  return JSON.parse(fs.readFileSync(cfgPath, "utf8")) as ObsWsConfig;
}

/**
 * Lightweight OBS WebSocket v5 client (zero extra dependencies beyond `ws`).
 * Allows worldbox-live (and CLI scripts) to control OBS hands-free:
 * check stats, start/stop stream, update window capture IDs, and take screenshots.
 */
export class ObsClient {
  private url: string;
  private password: string;
  private ws: WebSocket | null = null;
  private reqId = 1;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(opts?: { host?: string; port?: number; password?: string }) {
    const local = loadLocalObsConfig();
    const host = opts?.host ?? "127.0.0.1";
    const port = opts?.port ?? local.server_port ?? 4455;
    this.url = `ws://${host}:${port}`;
    this.password = opts?.password ?? process.env.OBS_WS_PASSWORD ?? local.server_password ?? "";
  }

  connect(timeoutMs = 5000): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          reject(new Error(`Timed out connecting to OBS WebSocket at ${this.url}`));
        }
      }, timeoutMs);

      ws.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });

      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as { op: number; d: Record<string, unknown> };

        // Op 0: Hello -> send Op 1 Identify
        if (msg.op === 0) {
          const auth = msg.d.authentication as { challenge: string; salt: string } | undefined;
          const identify: Record<string, unknown> = { rpcVersion: 1 };
          if (auth && this.password) {
            const secret = crypto
              .createHash("sha256")
              .update(this.password + auth.salt)
              .digest("base64");
            identify.authentication = crypto
              .createHash("sha256")
              .update(secret + auth.challenge)
              .digest("base64");
          }
          ws.send(JSON.stringify({ op: 1, d: identify }));
          return;
        }

        // Op 2: Identified
        if (msg.op === 2) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
          return;
        }

        // Op 7: RequestResponse
        if (msg.op === 7) {
          const id = String(msg.d.requestId ?? "");
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          const status = msg.d.requestStatus as { result: boolean; comment?: string; code?: number };
          if (status?.result) {
            entry.resolve(msg.d.responseData ?? {});
          } else {
            entry.reject(new Error(status?.comment || `OBS error code ${status?.code}`));
          }
        }
      });

      ws.on("close", () => {
        for (const entry of this.pending.values()) {
          entry.reject(new Error("OBS WebSocket closed"));
        }
        this.pending.clear();
      });
    });
  }

  request<T = Record<string, unknown>>(requestType: string, requestData?: Record<string, unknown>): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("OBS WebSocket is not connected"));
    }
    const requestId = `req_${this.reqId++}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: (v) => resolve(v as T),
        reject,
      });
      this.ws!.send(
        JSON.stringify({
          op: 6,
          d: { requestType, requestId, requestData },
        }),
      );
    });
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
  }

  async getVersion() {
    return this.request<{ obsVersion: string; obsWebSocketVersion: string }>("GetVersion");
  }

  async getStreamStatus() {
    return this.request<{
      outputActive: boolean;
      outputDuration: number;
      outputSkippedFrames: number;
      outputTotalFrames: number;
    }>("GetStreamStatus");
  }

  async startStream() {
    return this.request("StartStream");
  }

  async stopStream() {
    return this.request("StopStream");
  }

  async setWorldBoxWindowId(windowId: number, sourceName = "WorldBox Game") {
    return this.request("SetInputSettings", {
      inputName: sourceName,
      inputSettings: { window: windowId, window_name: "WorldBox" },
      overlay: true,
    });
  }

  async refreshOverlay(sourceName = "WorldBox Live Overlay") {
    return this.request("PressInputPropertiesButton", {
      inputName: sourceName,
      propertyName: "refreshnocache",
    });
  }

  async saveSceneScreenshot(outPath: string, sceneName = "Scene", width = 540, height = 960) {
    const res = await this.request<{ imageData: string }>("GetSourceScreenshot", {
      sourceName: sceneName,
      imageFormat: "png",
      imageWidth: width,
      imageHeight: height,
    });
    const base64 = res.imageData.replace(/^data:image\/\w+;base64,/, "");
    fs.writeFileSync(outPath, Buffer.from(base64, "base64"));
    return outPath;
  }
}
