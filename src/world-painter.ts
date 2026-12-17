import type { WorldBoxClient } from "./wb-client.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (min: number, max: number) => min + Math.random() * (max - min);
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));

export interface PaintedWorldResult {
  homelands: Array<{ x: number; y: number }>;
}

/**
 * Procedural WorldBox Map Artist:
 * 1) Completely wipes the entire 256x256 map (zero leftover lava, fire, ruins, tornadoes, or units).
 * 2) Draws gorgeous, organic, natural-looking worlds LIVE on camera using layered elevation
 *    (close_ocean -> shallow_waters -> sand -> soil -> high_soil -> hills -> mountains),
 *    jagged organic coastlines, rivers/bays, 4 distinct biomes, forests, and ore veins.
 */
export async function wipeMapCompletely(wb: WorldBoxClient): Promise<void> {
  // 1. Extinguish all fires, cool all lava, erase all units & buildings across every corner & center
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

  // 2. Clean animated deep-ocean wave from north to south with generous overlap (zero leftover pixels!)
  for (const rowY of [240, 192, 144, 96, 48, 8]) {
    await wb.usePower("tile_deep_ocean", 8, rowY, {
      x2: 248,
      y2: rowY,
      brush: "circ_70",
      spacing: 45,
      duration: 0.35,
    });
  }

  // 3. Final rain + life_eraser sweep to clear any stray tornadoes/clouds/lava sparks
  await wb.usePower("life_eraser", 128, 128, { brush: "circ_70" });
  await wb.usePower("rain", 128, 128, { brush: "circ_70" });
  await sleep(450);
}

/** Paint an organic, jagged island cluster around (cx, cy) instead of a single artificial circle. */
async function paintOrganicIsland(
  wb: WorldBoxClient,
  cx: number,
  cy: number,
  radius: number,
  biomeSeed: string,
): Promise<void> {
  // Generate 7-9 organic lobes around the center for a natural coastline
  const lobeCount = 8;
  const lobes: Array<{ x: number; y: number; r: number }> = [{ x: cx, y: cy, r: radius * 0.65 }];
  for (let i = 0; i < lobeCount; i++) {
    const angle = (i / lobeCount) * Math.PI * 2 + rand(-0.35, 0.35);
    const dist = rand(radius * 0.25, radius * 0.68);
    lobes.push({
      x: Math.round(Math.max(22, Math.min(234, cx + Math.cos(angle) * dist))),
      y: Math.round(Math.max(22, Math.min(234, cy + Math.sin(angle) * dist))),
      r: rand(radius * 0.28, radius * 0.48),
    });
  }

  // Layer 1: Close ocean halo -> Shallow water shelf
  for (const l of lobes) {
    await wb.usePower("tile_close_ocean", l.x, l.y, { brush: l.r > 18 ? "circ_30" : "circ_20" });
  }
  await sleep(120);
  for (const l of lobes) {
    await wb.usePower("tile_shallow_waters", l.x, l.y, { brush: l.r > 18 ? "circ_20" : "circ_15" });
  }
  await sleep(120);

  // Layer 2: Organic sandy beaches
  for (const l of lobes) {
    await wb.usePower("tile_sand", l.x, l.y, { brush: l.r > 18 ? "circ_15" : "circ_12" });
    await sleep(35);
  }

  // Layer 3: Lush soil interior (slightly inset so sandy beaches peek naturally around the coast!)
  for (const l of lobes) {
    const ix = Math.round(cx + (l.x - cx) * 0.82);
    const iy = Math.round(cy + (l.y - cy) * 0.82);
    await wb.usePower("tile_soil", ix, iy, { brush: l.r > 18 ? "circ_15" : "circ_10" });
    await sleep(35);
  }

  // Layer 4: High soil plateau + scenic hill/mountain accents offset from center (keeps center clear for town!)
  await wb.usePower("tile_high_soil", cx + randInt(-6, 6), cy + randInt(-6, 6), { brush: "circ_10" });
  const mAngle = rand(0, Math.PI * 2);
  const mx = Math.round(cx + Math.cos(mAngle) * (radius * 0.42));
  const my = Math.round(cy + Math.sin(mAngle) * (radius * 0.42));
  await wb.usePower("tile_hills", mx, my, { brush: "circ_7" });
  await wb.usePower("tile_mountains", mx + randInt(-2, 2), my + randInt(-2, 2), { brush: "circ_4" });

  // Carve 1-2 small coastal coves so coastlines look genuinely hand-sculpted
  const coveAngle = mAngle + Math.PI + rand(-0.6, 0.6);
  const covX = Math.round(cx + Math.cos(coveAngle) * (radius * 0.85));
  const covY = Math.round(cy + Math.sin(coveAngle) * (radius * 0.85));
  await wb.usePower("tile_shallow_waters", covX, covY, { brush: "circ_6" });

  // Layer 5: Biome seeds, forests, and starter ore veins
  for (const l of lobes.slice(0, 5)) {
    await wb.usePower(biomeSeed, l.x, l.y, { brush: "circ_15" });
  }
  await wb.usePower("fertilizer_trees", cx + randInt(-8, 8), cy + randInt(-8, 8), { brush: "circ_12" });
  await wb.usePower("stone", mx + randInt(-5, 5), my + randInt(-5, 5), { brush: "circ_3" });
  await wb.usePower("gold", cx + randInt(-10, 10), cy + randInt(-10, 10), { brush: "circ_2" });
}

export async function paintWorldLive(wb: WorldBoxClient, layout: string): Promise<PaintedWorldResult> {
  const biomes = ["seeds_grass", "seeds_enchanted", "seeds_savanna", "seeds_maple"];
  let homelands: Array<{ x: number; y: number }> = [
    { x: 74, y: 184 },
    { x: 182, y: 184 },
    { x: 74, y: 72 },
    { x: 182, y: 72 },
  ];

  if (layout === "ring_world") {
    homelands = [
      { x: 128, y: 196 },
      { x: 196, y: 128 },
      { x: 128, y: 60 },
      { x: 60, y: 128 },
    ];
    // Sculpt 4 curved archipelagos forming an organic ring around a volcanic central sea
    for (let i = 0; i < 4; i++) {
      await paintOrganicIsland(wb, homelands[i].x, homelands[i].y, 34, biomes[i]);
      // Connecting organic land bridge to next island
      const next = homelands[(i + 1) % 4];
      const midX = Math.round((homelands[i].x + next.x) / 2 + randInt(-6, 6));
      const midY = Math.round((homelands[i].y + next.y) / 2 + randInt(-6, 6));
      await wb.usePower("tile_shallow_waters", homelands[i].x, homelands[i].y, {
        x2: midX,
        y2: midY,
        brush: "circ_12",
        spacing: 10,
        duration: 0.35,
      });
      await wb.usePower("tile_sand", midX, midY, { brush: "circ_8" });
      await wb.usePower("tile_soil", midX, midY, { brush: "circ_5" });
      await wb.usePower(biomes[i], midX, midY, { brush: "circ_6" });
    }
    // Central dramatic crystal/mountain isle
    await paintOrganicIsland(wb, 128, 128, 18, "seeds_crystal");
  } else if (layout === "twin_continents") {
    homelands = [
      { x: 70, y: 178 },
      { x: 186, y: 178 },
      { x: 70, y: 78 },
      { x: 186, y: 78 },
    ];
    // Sculpt West Continent (NW + SW merged organically) and East Continent (NE + SE merged)
    for (let i = 0; i < 4; i++) {
      await paintOrganicIsland(wb, homelands[i].x, homelands[i].y, 36, biomes[i]);
    }
    // Organic land spine linking West (70,178 <-> 70,78) and East (186,178 <-> 186,78)
    for (const [cx, seed] of [
      [70, "seeds_grass"],
      [186, "seeds_enchanted"],
    ] as const) {
      await wb.usePower("tile_sand", cx, 160, { x2: cx + randInt(-6, 6), y2: 96, brush: "circ_15", spacing: 10, duration: 0.5 });
      await wb.usePower("tile_soil", cx, 158, { x2: cx + randInt(-5, 5), y2: 98, brush: "circ_12", spacing: 10, duration: 0.5 });
      await wb.usePower(seed, cx, 128, { brush: "circ_15" });
      await wb.usePower("tile_hills", cx + randInt(-4, 4), 128, { brush: "circ_6" });
    }
    // Small stepping-stone strait islands in the middle channel
    await paintOrganicIsland(wb, 128, 148, 13, "seeds_clover");
    await paintOrganicIsland(wb, 128, 106, 13, "seeds_birch");
  } else if (layout === "grand_pangaea") {
    homelands = [
      { x: 78, y: 178 },
      { x: 178, y: 178 },
      { x: 78, y: 78 },
      { x: 178, y: 78 },
    ];
    // Sculpt 4 organic provinces + merge into a grand central continent with a river & mountain spine
    for (let i = 0; i < 4; i++) {
      await paintOrganicIsland(wb, homelands[i].x, homelands[i].y, 38, biomes[i]);
    }
    await paintOrganicIsland(wb, 128, 128, 36, "seeds_clover");
    // Scenic winding river & mountain pass through the center
    await wb.usePower("tile_mountains", 104, 152, { x2: 152, y2: 104, brush: "circ_5", spacing: 6, duration: 0.6 });
    await wb.usePower("tile_shallow_waters", 96, 96, { x2: 160, y2: 160, brush: "circ_4", spacing: 5, duration: 0.6 });
  } else {
    // Default: Four Continents (4 lush organic islands + scenic central battle isle)
    homelands = [
      { x: 74, y: 184 },
      { x: 182, y: 184 },
      { x: 74, y: 72 },
      { x: 182, y: 72 },
    ];
    for (let i = 0; i < 4; i++) {
      await paintOrganicIsland(wb, homelands[i].x, homelands[i].y, 36, biomes[i]);
    }
    await paintOrganicIsland(wb, 128, 128, 16, "seeds_crystal");
  }

  // Final refreshing rain sweep across the freshly painted world
  await wb.usePower("rain", 40, 128, { x2: 216, y2: 128, brush: "circ_30", spacing: 30, duration: 0.7 });
  await sleep(400);

  return { homelands };
}
