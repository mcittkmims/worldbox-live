import type { WorldBoxClient } from "./wb-client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface PaintedWorldResult {
  homelands: Array<{ x: number; y: number }>;
}

/** Fast seeded 2D value-noise + 5-octave fBm + domain warping for natural WorldBox coastlines. */
function makeNoise(seed: number) {
  const hash = (ix: number, iy: number): number => {
    let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
    h = (h ^ (h >>> 13)) * 1274126177;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };

  const smooth = (t: number) => t * t * (3 - 2 * t);

  const value2d = (x: number, y: number): number => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = smooth(x - ix);
    const fy = smooth(y - iy);
    const a = hash(ix, iy);
    const b = hash(ix + 1, iy);
    const c = hash(ix, iy + 1);
    const d = hash(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };

  const fbm = (x: number, y: number, octaves = 5): number => {
    let val = 0;
    let amp = 0.5;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      val += value2d(x * freq, y * freq) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.03;
    }
    return val / norm;
  };

  return { fbm };
}

/**
 * Completely wipes the entire 256x256 map (zero leftover units, buildings, fires, or rubble)
 * and sinks it cleanly to deep_ocean in crisp animated bands.
 */
export async function wipeMapCompletely(wb: WorldBoxClient): Promise<void> {
  // Wait for any mid-air meteors/bombs from the finale to finish landing
  await sleep(1200);

  const fullGrid = [
    [32, 32], [128, 32], [224, 32],
    [32, 128], [128, 128], [224, 128],
    [32, 224], [128, 224], [224, 224],
  ];
  for (const [x, y] of fullGrid) {
    await wb.usePower("rain", x, y, { brush: "circ_70" });
    await wb.usePower("life_eraser", x, y, { brush: "circ_70" });
    await wb.usePower("demolish", x, y, { brush: "circ_70" });
  }

  // Animated top-to-bottom ocean flood using exact 1-tile paint_terrain bands
  const bandH = 32;
  for (let y = 256 - bandH; y >= 0; y -= bandH) {
    await wb.callTool("paint_terrain", { x: 0, y, width: 256, height: bandH, tile: "deep_ocean" });
    await sleep(160);
  }

  // Explicitly kill any remaining living units (e.g., flying Dragons, zombies, boats) so 0 survive!
  for (let pass = 0; pass < 3; pass++) {
    try {
      const found = await wb.callTool<{ matched?: number; units?: Array<{ id: string }> }>(
        "find_units",
        { limit: 60 },
        2000,
      );
      const list = found.units ?? [];
      if (list.length === 0) break;
      for (const u of list) {
        await wb.callTool("edit_unit", { unit_id: u.id, kill: true }).catch(() => {});
      }
      await sleep(250);
    } catch {
      break;
    }
  }

  // Final rain + eraser pass so ocean is 100% calm & empty before painting the new world
  await wb.usePower("rain", 128, 128, { brush: "circ_70" });
  await wb.usePower("life_eraser", 128, 128, { brush: "circ_70" });
  await sleep(700);
}

/**
 * Generates a true 1-tile-resolution (256x256) organic WorldBox world using 2D fractal fBm
 * + domain warping, then draws it LIVE on camera in 6 tectonic elevation waves rising from the ocean:
 *   Wave 1: close_ocean shelves
 *   Wave 2: shallow_waters reefs & straits
 *   Wave 3: jagged sand coastlines
 *   Wave 4: lush biome lowlands (Grass, Enchanted, Savanna, Maple)
 *   Wave 5: lush biome highlands
 *   Wave 6: hills, mountains & snow-capped summits
 *   Wave 7: forests & starter ore veins
 */
export async function paintWorldLive(wb: WorldBoxClient, layout: string): Promise<PaintedWorldResult> {
  const W = 256;
  const H = 256;
  const seed = Math.floor(Math.random() * 1_000_000);
  const { fbm } = makeNoise(seed);

  let homelands: Array<{ x: number; y: number }> = [
    { x: 74, y: 182 },
    { x: 182, y: 182 },
    { x: 74, y: 74 },
    { x: 182, y: 74 },
  ];

  if (layout === "ring_world") {
    homelands = [
      { x: 128, y: 194 },
      { x: 194, y: 128 },
      { x: 128, y: 62 },
      { x: 62, y: 128 },
    ];
  } else if (layout === "twin_continents") {
    homelands = [
      { x: 70, y: 176 },
      { x: 186, y: 176 },
      { x: 70, y: 80 },
      { x: 186, y: 80 },
    ];
  } else if (layout === "grand_pangaea") {
    homelands = [
      { x: 80, y: 176 },
      { x: 176, y: 176 },
      { x: 80, y: 80 },
      { x: 176, y: 80 },
    ];
  } else if (layout === "crossroads") {
    homelands = [
      { x: 64, y: 192 },
      { x: 192, y: 192 },
      { x: 64, y: 64 },
      { x: 192, y: 64 },
    ];
  } else if (layout === "archipelago") {
    homelands = [
      { x: 64, y: 190 },
      { x: 192, y: 190 },
      { x: 64, y: 66 },
      { x: 192, y: 66 },
    ];
  } else if (layout === "north_south") {
    homelands = [
      { x: 82, y: 188 },
      { x: 174, y: 188 },
      { x: 82, y: 68 },
      { x: 174, y: 68 },
    ];
  } else if (layout === "crescent") {
    homelands = [
      { x: 168, y: 196 },
      { x: 66, y: 156 },
      { x: 66, y: 98 },
      { x: 168, y: 60 },
    ];
  }

  // Build 256x256 character grid (row 0 = top of map, y = 255)
  const rows: string[] = new Array(H);

  // Track best buildable soil tile nearest to each target homeland
  const bestHome = homelands.map((h) => ({ x: h.x, y: h.y, score: -1e9 }));

  for (let row = 0; row < H; row++) {
    const y = H - 1 - row;
    let line = "";

    for (let x = 0; x < W; x++) {
      // Domain warping for natural fractal coves, bays, and peninsulas
      const wx = x / 42 + (fbm(x / 55 + 11.3, y / 55 + 4.7, 3) - 0.5) * 1.35;
      const wy = y / 42 + (fbm(x / 55 + 29.1, y / 55 + 17.9, 3) - 0.5) * 1.35;
      const n = fbm(wx, wy, 5); // 0..1

      // Edge falloff so ocean frames the whole map naturally
      const edgeDist = Math.min(x, y, W - 1 - x, H - 1 - y) / 22;
      const edgeMask = Math.min(1, Math.max(0, edgeDist));

      // Archetype macro-shape mask
      let shape = 0;
      if (layout === "ring_world") {
        const dCenter = Math.hypot(x - 128, y - 128);
        const ring = Math.exp(-Math.pow((dCenter - 66) / 30, 2));
        const centerIsle = Math.exp(-Math.pow(dCenter / 24, 2)) * 0.85;
        shape = Math.max(ring, centerIsle);
      } else if (layout === "twin_continents") {
        const west = Math.exp(-Math.pow((x - 76) / 44, 2) - Math.pow((y - 128) / 80, 2));
        const east = Math.exp(-Math.pow((x - 180) / 44, 2) - Math.pow((y - 128) / 80, 2));
        const straitIsle = Math.exp(-Math.pow((x - 128) / 22, 2) - Math.pow((y - 128) / 26, 2)) * 0.78;
        shape = Math.max(west, east, straitIsle);
      } else if (layout === "grand_pangaea") {
        const dCenter = Math.hypot((x - 128) / 98, (y - 128) / 98);
        shape = Math.max(0, 1 - dCenter * dCenter * 0.90);
      } else if (layout === "crossroads") {
        // Dramatic X-shaped land bridges meeting at a central fortress
        const diag1 = Math.abs((x - 128) - (y - 128)) / Math.SQRT2;
        const diag2 = Math.abs((x - 128) + (y - 128)) / Math.SQRT2;
        const arm1 = Math.exp(-Math.pow(diag1 / 28, 2));
        const arm2 = Math.exp(-Math.pow(diag2 / 28, 2));
        const radial = Math.max(0, 1 - Math.pow(Math.hypot(x - 128, y - 128) / 118, 2));
        shape = Math.max(arm1, arm2) * (0.45 + 0.55 * radial);
      } else if (layout === "archipelago") {
        // Tightly clustered fractal islands with narrow swimmable straits & natural sandbars
        const isles: Array<[number, number, number]> = [
          [70, 184, 38], [186, 184, 38], [70, 72, 38], [186, 72, 38],
          [128, 198, 26], [128, 58, 26], [56, 128, 26], [200, 128, 26],
          [112, 140, 26], [144, 116, 26],
        ];
        for (const [ix, iy, ir] of isles) {
          const v = Math.exp(-Math.pow(Math.hypot(x - ix, y - iy) / ir, 2));
          if (v > shape) shape = v;
        }
      } else if (layout === "north_south") {
        // Giant Northern & Southern supercontinents with a narrow central strait & stepping-stone isle
        const north = Math.exp(-Math.pow((x - 128) / 88, 2) - Math.pow((y - 180) / 44, 2));
        const south = Math.exp(-Math.pow((x - 128) / 88, 2) - Math.pow((y - 76) / 44, 2));
        const midIsle = Math.exp(-Math.pow((x - 128) / 30, 2) - Math.pow((y - 128) / 22, 2)) * 0.80;
        shape = Math.max(north, south, midIsle);
      } else if (layout === "crescent") {
        // Sweeping C-shaped crescent continent wrapping around a glowing eastern bay & isle
        const dOuter = Math.hypot(x - 134, y - 128);
        const dBay = Math.hypot(x - 168, y - 128);
        const outer = Math.exp(-Math.pow(dOuter / 94, 2));
        const bayCut = Math.exp(-Math.pow(dBay / 50, 2)) * 0.92;
        const bayIsle = Math.exp(-Math.pow(Math.hypot(x - 178, y - 128) / 22, 2)) * 0.78;
        shape = Math.max(0, outer - bayCut, bayIsle);
      } else {
        // Four Continents: 4 large organic landmasses meeting near a central stepping-stone island
        for (const h of homelands) {
          const d = Math.hypot(x - h.x, y - h.y);
          const v = Math.exp(-Math.pow(d / 50, 2));
          if (v > shape) shape = v;
        }
        const center = Math.exp(-Math.pow(Math.hypot(x - 128, y - 128) / 28, 2)) * 0.80;
        if (center > shape) shape = center;
      }

      // Subtle ridged noise so mountains are rare scenic peaks, leaving ~95% of land fertile & buildable
      const rRaw = fbm(x / 30 + 41.2, y / 30 + 13.7, 4);
      const ridge = Math.pow(1 - Math.abs(rRaw * 2 - 1), 3.0);

      // Pure organic fractal elevation (zero artificial bridge lines or clamps!)
      const elev = (shape * 0.66 + n * 0.48 + (shape > 0.60 ? ridge * 0.12 : 0) - 0.14) * edgeMask;

      // Pick regional biome (0=Grass, 1=Enchanted, 2=Savanna, 3=Maple) with wide organic fractal borders
      let bIdx = 0;
      let bestD = 1e9;
      const bx = x + (fbm(x / 48 + 2.3, y / 48 + 8.1, 3) - 0.5) * 68;
      const by = y + (fbm(x / 48 + 15.7, y / 48 + 21.4, 3) - 0.5) * 68;
      for (let i = 0; i < homelands.length; i++) {
        const d = Math.hypot(bx - homelands[i].x, by - homelands[i].y);
        if (d < bestD) {
          bestD = d;
          bIdx = i;
        }
      }

      let ch = "~"; // deep_ocean
      if (elev >= 0.92) {
        ch = "S"; // rare snow-capped summit
      } else if (elev >= 0.87) {
        ch = "M"; // rare mountain peak
      } else if (elev >= 0.80) {
        ch = "H"; // occasional hills
      } else if (elev >= 0.59) {
        // High soil + biome (A, B, C, D)
        ch = ["A", "B", "C", "D"][bIdx];
      } else if (elev >= 0.44) {
        // Low soil + biome (a, b, c, d)
        ch = ["a", "b", "c", "d"][bIdx];
      } else if (elev >= 0.385) {
        ch = "s"; // sand
      } else if (elev >= 0.31) {
        ch = "w"; // shallow_waters
      } else if (elev >= 0.23) {
        ch = "o"; // close_ocean
      }

      // Record best flat buildable soil tile near each homeland center
      if (elev >= 0.48 && elev < 0.70) {
        for (let i = 0; i < homelands.length; i++) {
          const dist = Math.hypot(x - homelands[i].x, y - homelands[i].y);
          const score = -dist + (elev > 0.52 && elev < 0.64 ? 4 : 0);
          if (score > bestHome[i].score) {
            bestHome[i] = { x, y, score };
          }
        }
      }

      line += ch;
    }
    rows[row] = line;
  }

  // Paint in 6 smooth tectonic waves so the entire world visibly rises from the ocean!
  const waves: Array<{ legend: Record<string, string>; pauseMs: number }> = [
    { legend: { o: "close_ocean" }, pauseMs: 450 },
    { legend: { w: "shallow_waters" }, pauseMs: 450 },
    { legend: { s: "sand" }, pauseMs: 550 },
    {
      legend: {
        a: "soil_low+grass_low",
        b: "soil_low+enchanted_low",
        c: "soil_low+savanna_low",
        d: "soil_low+maple_low",
      },
      pauseMs: 650,
    },
    {
      legend: {
        A: "soil_high+grass_high",
        B: "soil_high+enchanted_high",
        C: "soil_high+savanna_high",
        D: "soil_high+maple_high",
      },
      pauseMs: 650,
    },
    {
      legend: {
        H: "hills",
        M: "mountains",
        S: "mountains+snow_summit",
      },
      pauseMs: 600,
    },
  ];

  // Send each wave in 2 horizontal halves (256x128) to keep TCP payloads snappy & animated
  for (const wave of waves) {
    await wb.callTool("paint_terrain", {
      x: 0,
      y: 128,
      rows: rows.slice(0, 128),
      legend: wave.legend,
      scale: 1,
    });
    await sleep(160);
    await wb.callTool("paint_terrain", {
      x: 0,
      y: 0,
      rows: rows.slice(128, 256),
      legend: wave.legend,
      scale: 1,
    });
    await sleep(wave.pauseMs);
  }

  // Blanket the continents with lush WorldBox forests, bushes, flowers, and ore veins!
  const floraGrid = [
    [56, 56], [128, 56], [200, 56],
    [56, 128], [128, 128], [200, 128],
    [56, 200], [128, 200], [200, 200],
  ];
  for (const [fx, fy] of floraGrid) {
    await wb.usePower("fertilizer_trees", fx, fy, { brush: "circ_15" });
    await wb.usePower("fertilizer_plants", fx, fy, { brush: "circ_15" });
  }
  await sleep(220);

  // Sprinkle extra forests & starter stone/iron/gold resources near each homeland
  const finalHomes = bestHome.map((h) => ({ x: h.x, y: h.y }));
  for (const h of finalHomes) {
    await wb.usePower("fertilizer_trees", h.x, h.y, { brush: "circ_15" });
    await wb.usePower("fertilizer_plants", h.x, h.y, { brush: "circ_15" });
    await wb.usePower("stone", Math.min(248, h.x + 8), Math.min(248, h.y + 6), { brush: "circ_3" });
    await wb.usePower("gold", Math.max(8, h.x - 8), Math.max(8, h.y - 6), { brush: "circ_2" });
    await sleep(160);
  }

  return { homelands: finalHomes };
}
