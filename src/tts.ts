import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const WORKER_SCRIPT = `
import sys, json, base64, asyncio, edge_tts

async def synth_once(text, voice):
    comm = edge_tts.Communicate(text, voice)
    buf = bytearray()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            buf.extend(chunk["data"])
    if not buf:
        raise RuntimeError("empty audio")
    return base64.b64encode(bytes(buf)).decode("ascii")

async def handle(req):
    req_id = req.get("id")
    try:
        b64 = None
        last_err = None
        for attempt in range(2):
            try:
                b64 = await asyncio.wait_for(synth_once(req["text"], req["voice"]), timeout=8.0)
                break
            except Exception as e:
                last_err = e
                await asyncio.sleep(0.3)
        if b64:
            sys.stdout.write(json.dumps({"id": req_id, "b64": b64}) + "\\n")
        else:
            sys.stdout.write(json.dumps({"id": req_id, "err": str(last_err)}) + "\\n")
        sys.stdout.flush()
    except Exception as e:
        sys.stdout.write(json.dumps({"id": req_id, "err": str(e)}) + "\\n")
        sys.stdout.flush()

async def main():
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    protocol = asyncio.StreamReaderProtocol(reader)
    await loop.connect_read_pipe(lambda: protocol, sys.stdin)
    while True:
        raw = await reader.readline()
        if not raw:
            break
        line = raw.decode("utf-8", errors="ignore").strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            asyncio.create_task(handle(req))
        except Exception:
            pass

asyncio.run(main())
`;

const STATIC_VOICE_FILES: Record<string, string> = {
  "disaster incoming! meteor strike!": "/voice/disaster_meteorite.mp3",
  "chat voted for meteor strike!": "/voice/voted_meteorite.mp3",
  "disaster incoming! tornado!": "/voice/disaster_tornado.mp3",
  "chat voted for tornado!": "/voice/voted_tornado.mp3",
  "disaster incoming! madness wave!": "/voice/disaster_mad_thoughts.mp3",
  "chat voted for madness wave!": "/voice/voted_mad_thoughts.mp3",
  "disaster incoming! spawn dragon!": "/voice/disaster_dragon_attack.mp3",
  "chat voted for spawn dragon!": "/voice/voted_dragon_attack.mp3",
  "disaster incoming! zombie outbreak!": "/voice/disaster_zombie_plague.mp3",
  "chat voted for zombie outbreak!": "/voice/voted_zombie_plague.mp3",
  "disaster incoming! lightning storm!": "/voice/disaster_lightning_storm.mp3",
  "chat voted for lightning storm!": "/voice/voted_lightning_storm.mp3",
  "disaster incoming! earthquake!": "/voice/disaster_earthquake.mp3",
  "chat voted for earthquake!": "/voice/voted_earthquake.mp3",
  "disaster incoming! blessing rain!": "/voice/disaster_blessing_rain.mp3",
  "chat voted for blessing rain!": "/voice/voted_blessing_rain.mp3",
  "the apocalypse begins! the world is being wiped from existence!": "/voice/apocalypse.mp3",
  "the era is over! humans have conquered the world!": "/voice/win_humans.mp3",
  "the era is over! elves have conquered the world!": "/voice/win_elves.mp3",
  "the era is over! orcs have conquered the world!": "/voice/win_orcs.mp3",
  "the era is over! dwarves have conquered the world!": "/voice/win_dwarves.mp3",
  "total extinction! every species has perished! forging a brand new world!": "/voice/extinction.mp3",
  "war has been declared!": "/voice/war_declared.mp3",
  "type join in chat right now to drop your own hero into this war!": "/voice/hype_join.mp3",
  "want to cause chaos? type nuke, ufo, boss, or bandits in chat right now!": "/voice/hype_meteor.mp3",
  "ten seconds until the next disaster! type 1, 2, 3, or 4 to vote!": "/voice/hype_vote10.mp3",
  "massive battle breaking out! look at these armies colliding!": "/voice/hype_battle.mp3",
  "humans are taking over the world! can anyone stop them?": "/voice/hype_humans_lead.mp3",
  "elves are dominating the map right now! type meteor to strike them!": "/voice/hype_elves_lead.mp3",
  "orcs are crushing everyone in their path! who can stop the horde?": "/voice/hype_orcs_lead.mp3",
  "dwarves are building an unstoppable empire! type join to challenge them!": "/voice/hype_dwarves_lead.mp3",
  "last species standing wins the entire era! pick your side with join 1 to 4!": "/voice/hype_chaos.mp3",
  "a new era begins! drawing four continents! type join 1 to 4 to enter!": "/voice/era_four_continents.mp3",
  "a new era begins! drawing ring world! type join 1 to 4 to enter!": "/voice/era_ring_world.mp3",
  "a new era begins! drawing twin continents! type join 1 to 4 to enter!": "/voice/era_twin_continents.mp3",
  "a new era begins! drawing grand pangaea! type join 1 to 4 to enter!": "/voice/era_grand_pangaea.mp3",
  "a new era begins! drawing crossroads! type join 1 to 4 to enter!": "/voice/era_crossroads.mp3",
  "a new era begins! drawing archipelago! type join 1 to 4 to enter!": "/voice/era_archipelago.mp3",
  "a new era begins! drawing north vs south! type join 1 to 4 to enter!": "/voice/era_north_south.mp3",
  "a new era begins! drawing crescent bay! type join 1 to 4 to enter!": "/voice/era_crescent.mp3",
};

const JOINED_SPECIES_VOICE: Record<string, string> = {
  human: "/voice/joined_human.mp3",
  elf: "/voice/joined_elf.mp3",
  orc: "/voice/joined_orc.mp3",
  dwarf: "/voice/joined_dwarf.mp3",
};

/**
 * Low-latency concurrent Microsoft Edge Neural TTS announcer (`en-US-AndrewNeural`).
 * - Keeps a single warm async Python worker alive (zero cold-start overhead, zero disk I/O).
 * - Handles requests concurrently so one slow request never blocks another.
 * - Returns inline `data:audio/mpeg;base64,...` URLs (zero extra HTTP fetch from OBS).
 * - Caches synthesized clips in memory so repeat phrases play in 0ms.
 */
export class EventTtsService {
  private clips = new Map<string, { buf: Buffer; mime: string }>();
  private cache = new Map<string, string>();
  private pending = new Map<
    number,
    { resolve: (b64: string) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private worker: ChildProcessWithoutNullStreams | null = null;
  private reqSeq = 1;
  private cacheDir = path.resolve(process.cwd(), "data", "tts-cache");
  public enabled = true;
  public voice = process.env.TTS_VOICE || "en-US-AndrewNeural";

  constructor() {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
    } catch {
      // ignore
    }
  }

  private diskPathFor(key: string): string {
    const hash = crypto.createHash("sha1").update(key).digest("hex");
    return path.join(this.cacheDir, `${hash}.mp3`);
  }

  public warmUpWorker(): void {
    this.ensureWorker();
  }

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.worker && !this.worker.killed && this.worker.exitCode === null) {
      return this.worker;
    }

    const child = spawn("python3", ["-u", "-c", WORKER_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.worker = child;

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      try {
        const msg = JSON.parse(line) as { id?: number; b64?: string; err?: string };
        if (typeof msg.id !== "number") return;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(msg.id);
        if (msg.b64) entry.resolve(msg.b64);
        else entry.reject(new Error(msg.err || "TTS synthesis failed"));
      } catch {
        // ignore non-JSON output
      }
    });

    child.on("exit", () => {
      if (this.worker === child) this.worker = null;
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error("TTS worker exited"));
        this.pending.delete(id);
      }
    });

    return child;
  }

  getClip(id: string): { buf: Buffer; mime: string } | null {
    return this.clips.get(id) ?? null;
  }

  async synthesize(text: string): Promise<string | null> {
    if (!this.enabled) return null;
    const clean = text.replace(/[^\w\s.,!?'-]/g, "").trim().slice(0, 160);
    if (!clean) return null;

    // 1. Instant 0ms static saved MP3 for all non-dynamic announcements (disasters, apocalypse, wins)
    const staticUrl = STATIC_VOICE_FILES[clean.toLowerCase()];
    if (staticUrl) {
      const staticDisk = path.resolve(process.cwd(), "overlay", staticUrl.slice(1));
      if (fs.existsSync(staticDisk)) return staticUrl;
    }

    const key = `${this.voice}|${clean.toLowerCase()}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    // Check persistent disk cache (survives restarts -> instant 0ms playback!)
    const diskPath = this.diskPathFor(key);
    try {
      if (fs.existsSync(diskPath)) {
        const b64 = fs.readFileSync(diskPath).toString("base64");
        const dataUrl = `data:audio/mpeg;base64,${b64}`;
        this.cache.set(key, dataUrl);
        return dataUrl;
      }
    } catch {
      // fall through to live synthesis
    }

    try {
      const child = this.ensureWorker();
      const id = this.reqSeq++;
      const b64 = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error("TTS timeout"));
        }, 18_000);
        this.pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ id, text: clean, voice: this.voice }) + "\n");
      });

      try {
        fs.writeFileSync(diskPath, Buffer.from(b64, "base64"));
      } catch {
        // non-fatal
      }

      const dataUrl = `data:audio/mpeg;base64,${b64}`;
      this.cache.set(key, dataUrl);
      if (this.cache.size > 120) {
        const oldest = this.cache.keys().next().value;
        if (oldest) this.cache.delete(oldest);
      }
      return dataUrl;
    } catch (err) {
      console.warn("[TTS] edge-tts synthesis failed:", err instanceof Error ? err.message : err);
      return null;
    }
  }

  /**
   * Splits dynamic sentences into static saved MP3s + tiny dynamic username clip
   * (e.g. "<username> joined as a elf!" -> [synth(username), "/voice/joined_elf.mp3"]).
   */
  async synthesizeSequence(text: string): Promise<string[] | null> {
    if (!this.enabled) return null;
    const clean = text.replace(/[^\w\s.,!?'-]/g, "").trim().slice(0, 160);
    if (!clean) return null;

    // 1. Dynamic spawn split: "<username> joined as a <species>!"
    const spawnMatch = /^(.+?)\s+joined as an?\s+(human|elf|orc|dwarf)!?$/i.exec(clean);
    if (spawnMatch) {
      const username = spawnMatch[1].trim();
      const species = spawnMatch[2].toLowerCase();
      const suffixUrl = JOINED_SPECIES_VOICE[species];
      const suffixDisk = suffixUrl ? path.resolve(process.cwd(), "overlay", suffixUrl.slice(1)) : "";
      if (suffixUrl && fs.existsSync(suffixDisk)) {
        const nameUrl = await this.synthesize(username);
        if (nameUrl) return [nameUrl, suffixUrl];
      }
    }

    // 2. Dynamic king split: "All hail King <username>!"
    const kingMatch = /^all hail king\s+(.+?)!?$/i.exec(clean);
    if (kingMatch) {
      const username = kingMatch[1].trim();
      const prefixUrl = "/voice/all_hail_king.mp3";
      const prefixDisk = path.resolve(process.cwd(), "overlay", prefixUrl.slice(1));
      if (fs.existsSync(prefixDisk)) {
        const nameUrl = await this.synthesize(username);
        if (nameUrl) return [prefixUrl, nameUrl];
      }
    }

    // 3. Dynamic kill-streak split: "<username> is on an unstoppable kill streak!"
    const streakMatch = /^(.+?)\s+is on an unstoppable kill streak!?$/i.exec(clean);
    if (streakMatch) {
      const username = streakMatch[1].trim();
      const suffixUrl = "/voice/hype_streak.mp3";
      const suffixDisk = path.resolve(process.cwd(), "overlay", suffixUrl.slice(1));
      if (fs.existsSync(suffixDisk)) {
        const nameUrl = await this.synthesize(username);
        if (nameUrl) return [nameUrl, suffixUrl];
      }
    }

    // 4. Dynamic death split: "<username> has been eliminated!"
    const deathMatch = /^(.+?)\s+has been eliminated!?$/i.exec(clean);
    if (deathMatch) {
      const username = deathMatch[1].trim();
      const suffixUrl = "/voice/has_fallen.mp3";
      const suffixDisk = path.resolve(process.cwd(), "overlay", suffixUrl.slice(1));
      if (fs.existsSync(suffixDisk)) {
        const nameUrl = await this.synthesize(username);
        if (nameUrl) return [nameUrl, suffixUrl];
      }
    }

    // 5. Single static or cached clip
    const single = await this.synthesize(clean);
    return single ? [single] : null;
  }

  stop(): void {
    if (this.worker && !this.worker.killed) {
      this.worker.kill();
      this.worker = null;
    }
  }
}
