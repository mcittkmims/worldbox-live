import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Free, unlimited Microsoft Edge Neural TTS announcer (`en-US-AndrewNeural`).
 * Synthesizes crisp broadcaster-quality MP3 clips served to the OBS Browser Source
 * (which has `reroute_audio: true`, so audio goes ONLY to the YouTube stream—never
 * to your Mac speakers and never mixing with other apps!).
 */
export class EventTtsService {
  private clips = new Map<string, { buf: Buffer; mime: string }>();
  private seq = 1;
  public enabled = true;
  public voice = process.env.TTS_VOICE || "en-US-AndrewNeural";

  getClip(id: string): { buf: Buffer; mime: string } | null {
    return this.clips.get(id) ?? null;
  }

  async synthesize(text: string): Promise<string | null> {
    if (!this.enabled) return null;
    const clean = text.replace(/[^\w\s.,!?'-]/g, "").trim().slice(0, 160);
    if (!clean) return null;

    const id = `tts_${Date.now()}_${this.seq++}`;
    const tmpMp3 = path.join(os.tmpdir(), `${id}.mp3`);

    try {
      await execFileAsync(
        "python3",
        ["-m", "edge_tts", "--voice", this.voice, "--text", clean, "--write-media", tmpMp3],
        { timeout: 15_000 },
      );
      const buf = fs.readFileSync(tmpMp3);
      this.clips.set(id, { buf, mime: "audio/mpeg" });

      if (this.clips.size > 12) {
        const oldest = this.clips.keys().next().value;
        if (oldest) this.clips.delete(oldest);
      }
      return `/api/tts/${id}`;
    } catch (err) {
      console.warn("[TTS] edge-tts synthesis failed:", err instanceof Error ? err.message : err);
      return null;
    } finally {
      try { fs.unlinkSync(tmpMp3); } catch {}
    }
  }
}
