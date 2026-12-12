// Mine Wars map: 64 x 40, mirrored left <-> right so both teams get exactly
// the same mine. Layout (left half; the right half is its mirror image):
//
//   ┌──────────────────────────────── top corridor (small veins) ─────────┐
//   │ base │ ── soft plugs ── mid lane ── soft plugs ── COOP VEIN (center) │
//   └──────────────────────────────── bottom corridor (small veins) ──────┘
//   + 2 big veins above/below the center, 2 hidden veins in the rock,
//     2 starter veins next to each base.
//
// Guarantees (tested in tests/minewars.test.ts):
//   - perfect mirror symmetry of tiles and veins
//   - each spawn reaches its own Smelter by WALKING (floor only)
//   - each spawn reaches the center by walking + digging soft rock
//   - every vein has at least one diggable/walkable neighbour reachable from both spawns
//   - the vein reserves add up to exactly MINE_WARS.totalCopper

import type { Rng } from "../core/rng";
import { T } from "../core/types";
import { type Grid, floodReach, makeGrid } from "./grid";
import { MINE_WARS } from "../tuning";

export type VeinKind = "big" | "coop" | "small" | "hidden" | "starter";

export interface Vein {
  id: number;
  kind: VeinKind;
  /** tile indices that belong to this vein (all share one reserve) */
  tiles: number[];
  /** center in tile units (for bots, minimap, effects) */
  x: number; y: number;
  reserve: number;
  initial: number;
  /** dig seconds accumulated toward the next chunk, per miner id */
  progress: Map<number, number>;
  /** last tick each miner dug this vein (cooperation check) */
  lastDig: Map<number, number>;
  /** hidden veins: which teams have discovered it (bit 0 = team 0, bit 1 = team 1) */
  known: number;
}

export interface Base {
  team: number;
  /** inclusive tile rectangle of the base */
  x0: number; y0: number; x1: number; y1: number;
  smelter: { x: number; y: number };
  spawn: { x: number; y: number };
  shop: { x: number; y: number };
  turretSlots: { x: number; y: number }[];
}

export interface MineWarsMap {
  grid: Grid;
  veins: Vein[];
  bases: [Base, Base];
}

const W = () => MINE_WARS.mapW;
const H = () => MINE_WARS.mapH;
export const mirrorX = (x: number) => W() - 1 - x;

export function generateMineWarsMap(rng: Rng): MineWarsMap {
  const w = W(), h = H();
  const half = w / 2; // 32: columns 0..31 are the left half
  const midY = h / 2; // 20
  const g = makeGrid(w, h, T.Soft);
  const set = (x: number, y: number, k: number) => {
    if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) return;
    g.tiles[y * w + x] = k;
    g.tiles[y * w + mirrorX(x)] = k;
  };
  const get = (x: number, y: number) => g.tiles[y * w + x];

  // 1. organic cave noise on the left half (cellular automata), mirrored
  let open = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < half; x++) {
    const v = rng.chance(0.43) ? 1 : 0;
    open[y * w + x] = v; open[y * w + mirrorX(x)] = v;
  }
  for (let it = 0; it < 4; it++) {
    const nxt = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < half; x++) {
      let walls = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        if (!open[(y + dy) * w + (x + dx)]) walls++;
      }
      const v = walls >= 5 ? 0 : walls <= 3 ? 1 : open[y * w + x];
      nxt[y * w + x] = v; nxt[y * w + mirrorX(x)] = v;
    }
    open = nxt;
  }
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < half; x++) set(x, y, open[y * w + x] ? T.Floor : T.Soft);

  // 2. hard rock clusters (only in the rock between lanes; dynamite breaks them)
  let hardLeft = 70;
  for (let guard = 0; hardLeft > 0 && guard < 3000; guard++) {
    let x = 11 + rng.int(half - 15), y = 2 + rng.int(h - 4);
    if (Math.abs(y - midY) < 4 || y < 7 || y > h - 8) continue;
    const size = 2 + rng.int(4);
    for (let s = 0; s < size && hardLeft > 0; s++) {
      if (x > 10 && x < half - 3 && y > 6 && y < h - 7 && Math.abs(y - midY) >= 3 && get(x, y) === T.Soft) { set(x, y, T.Hard); hardLeft--; }
      if (rng.chance(0.5)) x += rng.chance(0.5) ? 1 : -1; else y += rng.chance(0.5) ? 1 : -1;
    }
  }

  // 3. bases (left edge), walled by soft rock with three exits
  const bw = MINE_WARS.baseW, bh = MINE_WARS.baseH;
  const by0 = midY - (bh >> 1), by1 = by0 + bh - 1; // 13..26
  for (let y = by0; y <= by1; y++) for (let x = 1; x <= bw; x++) set(x, y, T.Floor);
  for (let y = by0 - 1; y <= by1 + 1; y++) { if (get(bw + 1, y) === T.Floor || get(bw + 1, y) === T.Hard) set(bw + 1, y, T.Soft); }

  // 4. lanes. Mid lane: floor from the base to the center with two soft plugs
  //    (dig to open). Corridors top/bottom: open floor with small veins.
  const lane = (x0: number, x1: number, y0: number, y1: number, k: number = T.Floor) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, k);
  };
  lane(bw + 1, half - 1, midY - 1, midY); // mid lane y 19..20
  lane(15, 16, midY - 1, midY, T.Soft); // plug 1
  lane(23, 24, midY - 1, midY, T.Soft); // plug 2
  // base exits to the corridors (vertical shafts) + the corridors themselves
  lane(4, 5, 4, by0 - 1);
  lane(4, 5, by1 + 1, h - 5);
  lane(4, half - 1, 4, 5);
  lane(4, half - 1, h - 6, h - 5);
  // corridors bend toward the center
  lane(28, half - 1, 4, 13);
  lane(28, half - 1, h - 14, h - 5);

  // 5. center arena around the cooperation vein + pockets around the big veins
  lane(27, half - 1, midY - 3, midY + 2);
  lane(28, half - 1, 7, 12);
  lane(28, half - 1, h - 13, h - 8);

  // 6. veins (left-half positions; every vein is mirrored except center ones)
  const veins: Vein[] = [];
  const total = MINE_WARS.totalCopper;
  const addVein = (kind: VeinKind, cells: [number, number][]) => {
    const tiles: number[] = [];
    let sx = 0, sy = 0;
    for (const [x, y] of cells) {
      g.tiles[y * w + x] = T.Vein;
      tiles.push(y * w + x);
      sx += x + 0.5; sy += y + 0.5;
    }
    veins.push({ id: veins.length, kind, tiles, x: sx / cells.length, y: sy / cells.length, reserve: 0, initial: 0,
      progress: new Map(), lastDig: new Map(), known: kind === "hidden" ? 0 : 3 });
  };
  const pair = (kind: VeinKind, cells: [number, number][]) => {
    addVein(kind, cells);
    addVein(kind, cells.map(([x, y]) => [mirrorX(x), y] as [number, number]));
  };
  // center (straddle the mirror line, already symmetric)
  addVein("big", [[31, 9], [32, 9], [31, 10], [32, 10]]);
  addVein("coop", [[31, midY - 1], [32, midY - 1], [31, midY], [32, midY]]);
  addVein("big", [[31, h - 11], [32, h - 11], [31, h - 10], [32, h - 10]]);
  // corridor veins: wall above the top corridor / below the bottom corridor
  for (const x of [11, 18, 25]) {
    pair("small", [[x, 3]]);
    pair("small", [[x, h - 4]]);
  }
  // starter veins just outside the base wall, reachable from the mid lane
  pair("starter", [[bw + 2, midY - 3]]);
  pair("starter", [[bw + 2, midY + 2]]);
  lane(bw + 2, bw + 2, midY - 2, midY - 2);
  lane(bw + 2, bw + 2, midY + 1, midY + 1);
  // hidden veins: embedded in rock, only Prospectors see them
  pair("hidden", [[19, 11]]);
  pair("hidden", [[19, h - 12]]);
  for (const v of veins) if (v.kind === "hidden") {
    for (const t of v.tiles) {
      const x = t % w, y = (t / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const i = (y + dy) * w + x + dx;
        if (g.tiles[i] === T.Hard) g.tiles[i] = T.Soft;
      }
    }
  }

  // reserves: weights scaled to the pot; rounding leftovers go to the coop vein
  const weight = (k: VeinKind) => MINE_WARS.veinWeights[k];
  const sumW = veins.reduce((s, v) => s + weight(v.kind), 0);
  let assigned = 0;
  for (const v of veins) { v.reserve = v.initial = Math.floor((total * weight(v.kind)) / sumW); assigned += v.reserve; }
  const coop = veins.find((v) => v.kind === "coop")!;
  coop.reserve += total - assigned; coop.initial = coop.reserve;

  // 7. bedrock border
  for (let x = 0; x < w; x++) { g.tiles[x] = T.Bedrock; g.tiles[(h - 1) * w + x] = T.Bedrock; }
  for (let y = 0; y < h; y++) { g.tiles[y * w] = T.Bedrock; g.tiles[y * w + w - 1] = T.Bedrock; }

  // 8. no sealed pockets: every non-hard tile reachable from the left spawn by walk+dig,
  //    softening hard rock symmetrically where needed
  const spawnL = { x: 2, y: midY };
  const passable = (k: number) => k === T.Floor || k === T.Soft || k === T.Vein;
  for (let guard = 0; guard < 200; guard++) {
    const reach = floodReach(g, spawnL.x, spawnL.y, passable);
    let sealed = -1;
    for (let i = 0; i < g.tiles.length; i++) if (passable(g.tiles[i]) && !reach[i]) { sealed = i; break; }
    if (sealed < 0) break;
    let x = sealed % w, y = (sealed / w) | 0;
    while (x !== spawnL.x || y !== spawnL.y) {
      if (y !== spawnL.y) y += Math.sign(spawnL.y - y); else x += Math.sign(spawnL.x - x);
      const i = y * w + x;
      if (g.tiles[i] === T.Hard) { g.tiles[i] = T.Soft; g.tiles[y * w + mirrorX(x)] = T.Soft; }
      if (reach[i]) break;
    }
  }

  const mkBase = (team: number): Base => {
    const fx = (x: number) => (team === 0 ? x : mirrorX(x));
    const x0 = team === 0 ? 1 : mirrorX(bw), x1 = team === 0 ? bw : mirrorX(1);
    return {
      team, x0, y0: by0, x1, y1: by1,
      smelter: { x: fx(4) + 0.5, y: midY },
      spawn: { x: fx(2) + 0.5, y: midY + 0.5 },
      shop: { x: fx(4) + 0.5, y: by0 + 2.5 },
      turretSlots: [{ x: fx(bw - 1) + 0.5, y: by0 + 2.5 }, { x: fx(bw - 1) + 0.5, y: by1 - 1.5 }],
    };
  };
  return { grid: g, veins, bases: [mkBase(0), mkBase(1)] };
}

export function veinAtTile(veins: Vein[], tileIndex: number): Vein | undefined {
  for (const v of veins) if (v.reserve > 0 && v.tiles.includes(tileIndex)) return v;
  return undefined;
}
