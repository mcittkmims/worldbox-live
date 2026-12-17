import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Zero-cost macOS Event Voiceover (TTS) generator:
 * Uses macOS `say` + `afconvert` to synthesize short dramatic event announcements
 * into WAV buffers served over HTTP to the OBS Browser Source (so OBS captures the
 * voiceover cleanly into the YouTube stream audio without leaking system audio).
 */
export class EventTtsService {
  private clips = new Map<string, Buffer>();
  private seq = 1;
  public enabled = true;

  getClip(id: string): Buffer | null {
    return this.clips.get(id) ?? null;
  }

  async synthesize(text: string): Promise<string | null> {
    if (!this.enabled || process.platform !== "darwin") return null;
    const clean = text.replace(/[^\w\s.,!?'-]/g, "").trim().slice(0, 140);
    if (!clean) return null;

    const id = `tts_${Date.now()}_${this.seq++}`;
    const tmpAiff = path.join(os.tmpdir(), `${id}.aiff`);
    const tmpWav = path.join(os.tmpdir(), `${id}.wav`);

    try {
      await execFileAsync("say", ["-r", "185", "-o", tmpAiff, clean], { timeout: 6000 });
      await execFileAsync("afconvert", ["-f", "WAVE", "-d", "LEI16@22050", tmpAiff, tmpWav], { timeout: 6000 });
      const buf = fs.readFileSync(tmpWav);
      this.clips.set(id, buf);

      // Keep at most 12 recent clips in RAM
      if (this.clips.size > 12) {
        const oldest = this.clips.keys().next().value;
        if (oldest) this.clips.delete(oldest);
      }
      return `/api/tts/${id}`;
    } catch {
      return null;
    } finally {
      try { fs.unlinkSync(tmpAiff); } catch {}
      try { fs.unlinkSync(tmpWav); } catch {}
    }
  }
}
