import { exec } from "node:child_process";
import { promisify } from "node:util";
import { ObsClient } from "./obs-client.js";
import type { WorldBoxClient } from "./wb-client.js";

const execAsync = promisify(exec);

export interface WatchdogHealth {
  worldboxUp: boolean;
  consecutiveMisses: number;
  recoveries: number;
  recovering: boolean;
  obsConnected: boolean;
  obsStreaming: boolean;
  obsSkippedFrames: number;
}

/**
 * 24/7 Crash Watchdog:
 * Monitors WorldBox TCP heartbeat every 10s + OBS stream status.
 * If WorldBox crashes or freezes for 30s (3 missed checks), automatically relaunches
 * WorldBox via Steam, restores 9:16 vertical windowed mode, and rebinds [WorldBox] in OBS.
 */
export class StreamWatchdog {
  private wb: WorldBoxClient;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private onRecovered?: () => Promise<void>;

  private health: WatchdogHealth = {
    worldboxUp: false,
    consecutiveMisses: 0,
    recoveries: 0,
    recovering: false,
    obsConnected: false,
    obsStreaming: false,
    obsSkippedFrames: 0,
  };

  constructor(wb: WorldBoxClient, onRecovered?: () => Promise<void>) {
    this.wb = wb;
    this.onRecovered = onRecovered;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), 10_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getHealth(): WatchdogHealth {
    return { ...this.health };
  }

  private async check(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      // 1. Check WorldBox TCP heartbeat
      const up = await this.wb.ping();
      this.health.worldboxUp = up;
      if (up) {
        this.health.consecutiveMisses = 0;
      } else {
        this.health.consecutiveMisses++;
        if (this.health.consecutiveMisses >= 3 && !this.health.recovering) {
          await this.recoverWorldBox();
        }
      }

      // 2. Check OBS WebSocket stream health
      try {
        const obs = new ObsClient();
        await obs.connect(2000);
        const st = await obs.getStreamStatus();
        this.health.obsConnected = true;
        this.health.obsStreaming = st.outputActive;
        this.health.obsSkippedFrames = st.outputSkippedFrames;
        obs.close();
      } catch {
        this.health.obsConnected = false;
        this.health.obsStreaming = false;
      }
    } finally {
      this.busy = false;
    }
  }

  async recoverWorldBox(): Promise<void> {
    this.health.recovering = true;
    console.warn("[Watchdog] WorldBox unresponsive for 30s — initiating auto-recovery...");
    try {
      await execAsync('pkill -KILL -f "worldbox.app/Contents/MacOS/WorldBox" 2>/dev/null || true');
      await new Promise((r) => setTimeout(r, 1500));
      await execAsync('open "steam://rungameid/1206560"');

      // Wait up to 90s for WorldBox mod to come back up
      let ready = false;
      for (let i = 0; i < 45; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        if (await this.wb.ping()) {
          try {
            await this.wb.callTool("wait_ready", {}, 15_000);
            await this.wb.callTool("close_windows");
            ready = true;
            break;
          } catch {
            // Still loading
          }
        }
      }

      if (!ready) {
        console.warn("[Watchdog] WorldBox did not finish loading in time.");
        return;
      }

      await this.wb.setWindow("vertical");
      await this.wb.uiSet(false);
      await this.wb.callTool("set_speed", { id: "x2" });
      await this.wb.pause(false);

      await this.rebindObsWorldBox();
      this.health.recoveries++;
      this.health.consecutiveMisses = 0;
      this.health.worldboxUp = true;
      console.log(`[Watchdog] Recovery #${this.health.recoveries} complete — WorldBox & OBS rebound!`);
      await this.onRecovered?.();
    } catch (err) {
      console.warn("[Watchdog] Recovery failed:", err instanceof Error ? err.message : err);
    } finally {
      this.health.recovering = false;
    }
  }

  /** Re-select the live [WorldBox] window in OBS via WebSocket so capture never stays black after a restart. */
  async rebindObsWorldBox(): Promise<boolean> {
    try {
      const obs = new ObsClient();
      await obs.connect(3000);
      const list = await obs.request<{ propertyItems?: Array<{ itemName: string; itemValue: number }> }>(
        "GetInputPropertiesListPropertyItems",
        { inputName: "WorldBox Game", propertyName: "window" },
      );
      const wbWin = (list.propertyItems ?? []).find((i) => String(i.itemName).startsWith("[WorldBox]"));
      if (wbWin) {
        await obs.request("SetInputSettings", {
          inputName: "WorldBox Game",
          inputSettings: { window: 0 },
          overlay: true,
        });
        await new Promise((r) => setTimeout(r, 250));
        await obs.request("SetInputSettings", {
          inputName: "WorldBox Game",
          inputSettings: {
            type: 1,
            window: wbWin.itemValue,
            window_name: "WorldBox",
            application: "com.mkarpenko.worldbox",
            show_cursor: false,
            hide_obs: true,
          },
          overlay: true,
        });
        await obs.request("SetInputMute", { inputName: "WorldBox Game", inputMuted: true }).catch(() => {});
      }

      // Recreate WorldBox Audio (sck_audio_capture) so it attaches to the new WorldBox PID after any restart
      await obs.request("RemoveInput", { inputName: "WorldBox Audio" }).catch(() => {});
      await new Promise((r) => setTimeout(r, 250));
      await obs.request("CreateInput", {
        sceneName: "Scene",
        inputName: "WorldBox Audio",
        inputKind: "sck_audio_capture",
        inputSettings: { type: 1, application: "com.mkarpenko.worldbox" },
        sceneItemEnabled: true,
      }).catch(() => {});
      await obs.request("SetInputMute", { inputName: "WorldBox Audio", inputMuted: false }).catch(() => {});
      await obs.request("SetInputVolume", { inputName: "WorldBox Audio", inputVolumeDb: 4 }).catch(() => {});
      await obs
        .request("SetInputAudioMonitorType", {
          inputName: "WorldBox Audio",
          monitorType: "OBS_MONITORING_TYPE_NONE",
        })
        .catch(() => {});

      await obs.refreshOverlay();
      obs.close();
      return Boolean(wbWin);
    } catch {
      return false;
    }
  }
}
