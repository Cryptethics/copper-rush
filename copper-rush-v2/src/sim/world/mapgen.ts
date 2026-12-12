// Procedural cave generation for Deep Dive floors and Copper Royale arenas.
// Deterministic from the rng. Guarantees (tested):
//   - border is bedrock
//   - every non-hard tile is reachable from `start` by walking + digging
//     (hard rock never seals an area)
//   - reserved points (spawns, elevator, banks) are open floor

import type { Rng } from "../core/rng";
import { T } from "../core/types";
import { type Grid, floodReach, makeGrid } from "./grid";

export interface CaveOptions {
  w: number;
  h: number;
  /** initial floor probability for cellular automata */
  openness: number;
  /** fraction of wall tiles turned into hard rock clusters */
  hardRatio: number;
  /** probability a wall tile touching floor becomes ore */
  oreChance: number;
  oreAmount: [number, number];
  /** probability an open floor tile carries loose copper */
  floorCopper: number;
  /** points that must be open floor with this clearance radius */
  keepOpen: { x: number; y: number; r: number }[];
  /** connect all floor pockets with tunnels (Royale) */
  connectFloor?: boolean;
}

export function generateCave(rng: Rng, o: CaveOptions): Grid {
  const { w, h } = o;
  const g = makeGrid(w, h, T.Soft);
  const open = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) open[y * w + x] = rng.chance(o.openness) ? 1 : 0;

  // cellular automata smoothing
  for (let it = 0; it < 4; it++) {
    const nxt = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      let walls = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        if (!open[(y + dy) * w + (x + dx)]) walls++;
      }
      nxt[y * w + x] = walls >= 5 ? 0 : walls <= 3 ? 1 : open[y * w + x];
    }
    open.set(nxt);
  }

  for (const k of o.keepOpen) carveDisc(open, w, h, k.x, k.y, k.r);

  for (let i = 0; i < w * h; i++) g.tiles[i] = open[i] ? T.Floor : T.Soft;

  // hard rock clusters (only inside walls, never touching reserved points)
  const wallCount = g.tiles.reduce((s, t) => s + (t === T.Soft ? 1 : 0), 0);
  let hardLeft = Math.floor(wallCount * o.hardRatio);
  let guard = 0;
  while (hardLeft > 0 && guard++ < 4000) {
    const cx = 1 + rng.int(w - 2), cy = 1 + rng.int(h - 2);
    if (g.tiles[cy * w + cx] !== T.Soft) continue;
    if (o.keepOpen.some((k) => Math.abs(k.x - cx) + Math.abs(k.y - cy) <= k.r + 2)) continue;
    const size = 1 + rng.int(4);
    let x = cx, y = cy;
    for (let s = 0; s < size && hardLeft > 0; s++) {
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1 && g.tiles[y * w + x] === T.Soft) {
        g.tiles[y * w + x] = T.Hard; hardLeft--;
      }
      if (rng.chance(0.5)) x += rng.chance(0.5) ? 1 : -1; else y += rng.chance(0.5) ? 1 : -1;
    }
  }

  // border
  for (let x = 0; x < w; x++) { g.tiles[x] = T.Bedrock; g.tiles[(h - 1) * w + x] = T.Bedrock; }
  for (let y = 0; y < h; y++) { g.tiles[y * w] = T.Bedrock; g.tiles[y * w + w - 1] = T.Bedrock; }

  if (o.connectFloor) connectFloorPockets(g, rng, o.keepOpen[0]);
  ensureDiggableReach(g, o.keepOpen[0].x, o.keepOpen[0].y);

  // ore veins: walls touching floor or near it
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (g.tiles[i] !== T.Soft) continue;
    let nearFloor = false;
    for (let dy = -1; dy <= 1 && !nearFloor; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (g.tiles[(y + dy) * w + x + dx] === T.Floor) { nearFloor = true; break; }
    }
    const p = nearFloor ? o.oreChance : o.oreChance * 0.45;
    if (rng.chance(p)) {
      g.tiles[i] = T.Ore;
      g.ore[i] = o.oreAmount[0] + rng.int(o.oreAmount[1] - o.oreAmount[0] + 1);
    }
  }
  // loose floor copper
  for (let i = 0; i < w * h; i++) {
    if (g.tiles[i] === T.Floor && rng.chance(o.floorCopper)) g.copper[i] = 1;
  }
  for (const k of o.keepOpen) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = k.x + dx, y = k.y + dy;
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1) g.copper[y * w + x] = 0;
    }
  }
  return g;
}

function carveDisc(open: Uint8Array, w: number, h: number, cx: number, cy: number, r: number) {
  for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
    if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
    if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r + 0.5) open[y * w + x] = 1;
  }
}

/** Carve an L-shaped floor tunnel (used to connect pockets, banks, spawns). */
export function carveTunnel(g: Grid, ax: number, ay: number, bx: number, by: number, horizontalFirst: boolean) {
  const set = (x: number, y: number) => {
    if (x < 1 || y < 1 || x >= g.w - 1 || y >= g.h - 1) return;
    const i = y * g.w + x;
    if (g.tiles[i] !== T.Floor) { g.tiles[i] = T.Floor; g.ore[i] = 0; }
  };
  let x = ax, y = ay;
  if (horizontalFirst) {
    while (x !== bx) { set(x, y); x += Math.sign(bx - x); }
    while (y !== by) { set(x, y); y += Math.sign(by - y); }
  } else {
    while (y !== by) { set(x, y); y += Math.sign(by - y); }
    while (x !== bx) { set(x, y); x += Math.sign(bx - x); }
  }
  set(bx, by);
}

/** Join every floor pocket to the main one with a tunnel. */
function connectFloorPockets(g: Grid, rng: Rng, anchor: { x: number; y: number }) {
  const isFloor = (k: number) => k === T.Floor;
  for (let guard = 0; guard < 60; guard++) {
    const main = floodReach(g, anchor.x, anchor.y, isFloor);
    let found = -1;
    for (let i = 0; i < g.tiles.length; i++) if (g.tiles[i] === T.Floor && !main[i]) { found = i; break; }
    if (found < 0) return;
    // nearest main tile to the pocket
    const fx = found % g.w, fy = (found / g.w) | 0;
    let best = -1, bd = Infinity;
    for (let i = 0; i < main.length; i++) {
      if (!main[i]) continue;
      const d = Math.abs((i % g.w) - fx) + Math.abs(((i / g.w) | 0) - fy);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return;
    carveTunnel(g, fx, fy, best % g.w, (best / g.w) | 0, rng.chance(0.5));
  }
}

/**
 * Hard rock must never seal anything off: every non-hard interior tile must
 * be reachable from start through floor + diggable tiles. Any sealed tile
 * gets a dug-out path by softening the hard rock in between.
 */
export function ensureDiggableReach(g: Grid, sx: number, sy: number) {
  const passable = (k: number) => k !== T.Hard && k !== T.Bedrock;
  for (let guard = 0; guard < 200; guard++) {
    const reach = floodReach(g, sx, sy, passable);
    let sealed = -1;
    for (let i = 0; i < g.tiles.length; i++) {
      if (passable(g.tiles[i]) && !reach[i]) { sealed = i; break; }
    }
    if (sealed < 0) return;
    // soften hard tiles on a straight L path from the sealed tile toward start
    let x = sealed % g.w, y = (sealed / g.w) | 0;
    while (x !== sx || y !== sy) {
      if (x !== sx) x += Math.sign(sx - x); else y += Math.sign(sy - y);
      const i = y * g.w + x;
      if (g.tiles[i] === T.Hard) g.tiles[i] = T.Soft;
      if (reach[i]) break;
    }
  }
}

export function countTiles(g: Grid, kind: number) {
  let n = 0;
  for (let i = 0; i < g.tiles.length; i++) if (g.tiles[i] === kind) n++;
  return n;
}
