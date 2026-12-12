// 16x16 tile painter with a 3/4 top-down look: walls have a lit top face and
// a darker front face where open floor lies below; floors get contact
// shadows. Painted into one big map canvas; only changed tiles are repainted.

import { T } from "../../sim/core/types";
import type { Grid } from "../../sim/world/grid";
import { type PixBuf, hash2, mix, shade } from "./pixel";

type Ctx = PixBuf;
const px = (b: PixBuf, x: number, y: number, c: string, w = 1, h = 1) => (w === 1 && h === 1 ? b.set(x, y, c) : b.rect(x, y, w, h, c));

export const TS = 16; // tile size in art pixels

export interface Theme {
  name: string;
  floor: string; floor2: string; pebble: string;
  soft: string; softFace: string;
  hard: string; hardFace: string;
  bedrock: string;
  ore: string; oreHi: string;
  risk: string;
  ambient: number; // lightmap ambient (0xRRGGBB)
  fogExplored: number; // light added to explored tiles (Classic)
}

export const THEMES: Record<string, Theme> = {
  classic: {
    name: "classic", floor: "#3a2f27", floor2: "#33291f", pebble: "#4b3d31",
    soft: "#6b4a2f", softFace: "#3e2a1a", hard: "#565560", hardFace: "#2c2b33", bedrock: "#17131a",
    ore: "#e0823a", oreHi: "#ffd08a", risk: "#7a2418", ambient: 0x0a0b12, fogExplored: 0x3a3c4a,
  },
  galleries: {
    name: "galleries", floor: "#2c2420", floor2: "#27201c", pebble: "#3d3129",
    soft: "#71502f", softFace: "#432d1a", hard: "#5b5a66", hardFace: "#2e2d36", bedrock: "#150f14",
    ore: "#e3843a", oreHi: "#ffd391", risk: "#7a2418", ambient: 0x06070c, fogExplored: 0,
  },
  crystal: {
    name: "crystal", floor: "#2b2f3b", floor2: "#262935", pebble: "#3a4052",
    soft: "#4a4f6a", softFace: "#272a3d", hard: "#6a6f86", hardFace: "#33364a", bedrock: "#0f0f1a",
    ore: "#e3843a", oreHi: "#ffd391", risk: "#7a2418", ambient: 0x05070e, fogExplored: 0,
  },
  magma: {
    name: "magma", floor: "#3a2622", floor2: "#33201c", pebble: "#4d302a",
    soft: "#6e3a28", softFace: "#3e1c12", hard: "#4e4446", hardFace: "#272022", bedrock: "#160b0b",
    ore: "#f0913f", oreHi: "#ffe09a", risk: "#7a2418", ambient: 0x0c0505, fogExplored: 0,
  },
  heart: {
    name: "heart", floor: "#26302a", floor2: "#202922", pebble: "#33423a",
    soft: "#4c5a3c", softFace: "#283020", hard: "#4f5a58", hardFace: "#262d2c", bedrock: "#0b120e",
    ore: "#e3843a", oreHi: "#ffd391", risk: "#7a2418", ambient: 0x050a07, fogExplored: 0,
  },
  minewars: {
    name: "minewars", floor: "#2b2420", floor2: "#262019", pebble: "#3c3129",
    soft: "#7d5836", softFace: "#462e1a", hard: "#5a5966", hardFace: "#2d2c36", bedrock: "#141018",
    ore: "#e8873b", oreHi: "#ffd896", risk: "#7a2418", ambient: 0x1c1c2c, fogExplored: 0,
  },
  royale: {
    name: "royale", floor: "#2d2622", floor2: "#28221e", pebble: "#3e342c",
    soft: "#86603a", softFace: "#4a311c", hard: "#5e5d6a", hardFace: "#302f39", bedrock: "#17121a",
    ore: "#e8873b", oreHi: "#ffd896", risk: "#7a2418", ambient: 0x36364c, fogExplored: 0,
  },
};

const isWall = (k: number) => k !== T.Floor;

/**
 * Optional per-tile extras (Mine Wars): `hide` paints a vein as plain soft rock
 * (hidden veins the viewer doesn't know), `vein` = 1 normal / 2 cooperation /
 * 3 hidden-but-known, `team` = 1/2 tints the floor of that team's base.
 */
export interface TileExtra { hide?: Uint8Array; vein?: Uint8Array; team?: Uint8Array; teamColors?: string[] }
let extra: TileExtra | null = null;
export function setTileExtra(e: TileExtra | null) { extra = e; }

export function paintTile(ctx: Ctx, g: Grid, x: number, y: number, th: Theme, oreGlow = false) {
  let k = g.tiles[y * g.w + x];
  if (k === T.Vein && extra?.hide?.[y * g.w + x]) k = T.Soft;
  const ox = x * TS, oy = y * TS;
  const below = y + 1 < g.h ? g.tiles[(y + 1) * g.w + x] : T.Bedrock;
  const faceH = !isWall(below) ? 5 : 0; // front face visible when floor below

  if (k === T.Floor) {
    paintFloor(ctx, g, x, y, th, ox, oy);
    return;
  }
  let top: string, face: string;
  switch (k) {
    case T.Soft: case T.Ore: top = th.soft; face = th.softFace; break;
    case T.Hard: top = th.hard; face = th.hardFace; break;
    case T.Valve: top = "#5a6470"; face = "#2c3238"; break;
    case T.Vein: top = "#4a3a34"; face = "#2a1e1a"; break;
    default: top = th.bedrock; face = shade(th.bedrock, -0.3);
  }
  const topH = TS - faceH;
  // top face base + noise
  for (let j = 0; j < topH; j++) for (let i = 0; i < TS; i++) {
    const n = hash2(ox + i, oy + j, k);
    let c = top;
    if (n < 0.12) c = shade(top, -0.18);
    else if (n > 0.9) c = shade(top, 0.12);
    px(ctx, ox + i, oy + j, c);
  }
  if (k === T.Hard) {
    // chunky boulders
    for (let b = 0; b < 3; b++) {
      const bx = ox + 2 + Math.floor(hash2(x, y, 10 + b) * 10), by = oy + 1 + Math.floor(hash2(x, y, 20 + b) * Math.max(1, topH - 6));
      px(ctx, bx, by, shade(top, 0.18), 4, 3);
      px(ctx, bx, by + 3, shade(top, -0.25), 4, 1);
      px(ctx, bx + 1, by, shade(top, 0.32), 2, 1);
    }
    if (hash2(x, y, 3) > 0.5) { px(ctx, ox + 3, oy + 4, shade(top, -0.4), 5, 1); px(ctx, ox + 7, oy + 5, shade(top, -0.4), 1, 3); }
  } else if (k === T.Soft || k === T.Ore) {
    // dirt strata on top
    for (let s = 0; s < 4; s++) {
      const sy = oy + 2 + Math.floor(hash2(x, y, 30 + s) * Math.max(1, topH - 3));
      const sx = ox + Math.floor(hash2(x, y, 40 + s) * 10);
      px(ctx, sx, sy, shade(top, -0.14), 3 + Math.floor(hash2(x, y, 50 + s) * 4), 1);
    }
  } else if (k === T.Bedrock) {
    for (let s = 0; s < 3; s++) px(ctx, ox + Math.floor(hash2(x, y, 60 + s) * 15), oy + Math.floor(hash2(x, y, 70 + s) * Math.max(1, topH)), "#2a2230");
  }
  if (k === T.Ore) paintOre(ctx, x, y, ox, oy, topH, th, oreGlow);
  if (k === T.Valve) paintValve(ctx, ox, oy, topH);
  if (k === T.Vein) paintVein(ctx, x, y, ox, oy, topH, extra?.vein?.[y * g.w + x] ?? 1);

  // rim: highlight where open floor touches the top face
  const up = y > 0 ? g.tiles[(y - 1) * g.w + x] : T.Bedrock;
  const left = x > 0 ? g.tiles[y * g.w + x - 1] : T.Bedrock;
  const right = x + 1 < g.w ? g.tiles[y * g.w + x + 1] : T.Bedrock;
  if (!isWall(up)) px(ctx, ox, oy, shade(top, 0.28), TS, 1);
  if (!isWall(left)) px(ctx, ox, oy, shade(top, 0.15), 1, topH);
  if (!isWall(right)) px(ctx, ox + TS - 1, oy, shade(top, -0.3), 1, topH);

  // front face
  if (faceH) {
    for (let j = 0; j < faceH; j++) for (let i = 0; i < TS; i++) {
      const n = hash2(ox + i, oy + topH + j, 7);
      let c = j === 0 ? shade(face, 0.25) : face;
      if (j > 0 && n < 0.18) c = shade(face, -0.25);
      if (j > 0 && (i + Math.floor(hash2(x, y, 8) * 5)) % 5 === 0) c = shade(face, -0.15); // vertical strata
      px(ctx, ox + i, oy + topH + j, c);
    }
    if (k === T.Vein) {
      px(ctx, ox + 3, oy + topH + 1, "#e88a3a", 3, 2); px(ctx, ox + 9, oy + topH + 2, "#ffb36a", 2, 2);
      px(ctx, ox + 12, oy + topH + 1, "#4fd6b0", 1, 1);
    }
    if (k === T.Ore) {
      px(ctx, ox + 4, oy + topH + 2, th.ore, 2, 2);
      px(ctx, ox + 10, oy + topH + 1, th.ore, 2, 1);
    }
  }
}

function paintOre(ctx: Ctx, x: number, y: number, ox: number, oy: number, topH: number, th: Theme, glow: boolean) {
  const n = 3 + Math.floor(hash2(x, y, 90) * 2);
  for (let c = 0; c < n; c++) {
    const cx = ox + 2 + Math.floor(hash2(x, y, 100 + c) * 11);
    const cy = oy + 2 + Math.floor(hash2(x, y, 110 + c) * Math.max(1, topH - 5));
    px(ctx, cx, cy, shade(th.ore, -0.35), 3, 3);
    px(ctx, cx, cy, th.ore, 2, 2);
    px(ctx, cx, cy, th.oreHi, 1, 1);
    if (glow) px(ctx, cx + 1, cy + 1, "#fff2c0", 1, 1);
  }
}

/** Copper vein: big crystals of native copper with green verdigris. kind 2 = cooperation vein (gold glints). */
function paintVein(ctx: Ctx, x: number, y: number, ox: number, oy: number, topH: number, kind: number) {
  const hi = kind === 2 ? "#fff0a0" : kind === 3 ? "#e8c8ff" : "#ffe0a8";
  const mid = kind === 2 ? "#ffc23a" : "#ef8f3c";
  const dark = kind === 2 ? "#a06a10" : "#8f4a1d";
  // seams
  for (let s = 0; s < 3; s++) {
    const sx = ox + 1 + Math.floor(hash2(x, y, 500 + s) * 8), sy = oy + 2 + Math.floor(hash2(x, y, 510 + s) * Math.max(1, topH - 4));
    px(ctx, sx, sy, dark, 6, 1); px(ctx, sx + 2, sy + 1, dark, 5, 1);
  }
  // crystals
  const n = 4 + Math.floor(hash2(x, y, 520) * 2);
  for (let c = 0; c < n; c++) {
    const cx = ox + 1 + Math.floor(hash2(x, y, 530 + c) * 11);
    const cy = oy + 1 + Math.floor(hash2(x, y, 540 + c) * Math.max(1, topH - 5));
    px(ctx, cx, cy + 1, dark, 4, 3);
    px(ctx, cx, cy, mid, 3, 3);
    px(ctx, cx, cy, hi, 1, 2);
    px(ctx, cx + 1, cy, hi, 1, 1);
  }
  // verdigris specks (oxidised copper)
  for (let v = 0; v < 2; v++) px(ctx, ox + 2 + Math.floor(hash2(x, y, 560 + v) * 12), oy + 1 + Math.floor(hash2(x, y, 570 + v) * Math.max(1, topH - 2)), kind === 3 ? "#c08aff" : "#4fd6b0");
}

function paintValve(ctx: Ctx, ox: number, oy: number, topH: number) {
  // pipe + red wheel
  px(ctx, ox + 2, oy + 6, "#8a96a3", 12, 3);
  px(ctx, ox + 2, oy + 6, "#b8c4d0", 12, 1);
  const cx = ox + 8, cy = oy + Math.min(7, topH - 4);
  px(ctx, cx - 3, cy - 3, "#9b1e1e", 7, 7);
  px(ctx, cx - 2, cy - 2, "#e0423a", 5, 5);
  px(ctx, cx - 1, cy - 1, "#5a0f0f", 3, 3);
  px(ctx, cx, cy - 3, "#ff8a80", 1, 2);
  px(ctx, ox + 1, oy + 1, "#7dff9a", 1, 1);
  px(ctx, ox + 14, oy + 1, "#7dff9a", 1, 1);
}

function paintFloor(ctx: Ctx, g: Grid, x: number, y: number, th: Theme, ox: number, oy: number) {
  const i0 = y * g.w + x;
  const risk = g.risk[i0] === 1;
  for (let j = 0; j < TS; j++) for (let i = 0; i < TS; i++) {
    const n = hash2(ox + i, oy + j, 1);
    let c = (Math.floor((ox + i) / 4) + Math.floor((oy + j) / 4)) % 2 === 0 ? th.floor : th.floor2;
    if (n < 0.06) c = shade(c, -0.25);
    else if (n > 0.96) c = th.pebble;
    if (risk) c = mix(c, th.risk, 0.38);
    const tm = extra?.team?.[i0];
    if (tm && extra?.teamColors) c = mix(c, extra.teamColors[tm - 1], (Math.floor((ox + i) / 8) + Math.floor((oy + j) / 8)) % 2 ? 0.16 : 0.22);
    px(ctx, ox + i, oy + j, c);
  }
  // pebbles + cracks
  if (hash2(x, y, 2) > 0.6) {
    const pxp = ox + 3 + Math.floor(hash2(x, y, 3) * 9), pyp = oy + 3 + Math.floor(hash2(x, y, 4) * 9);
    px(ctx, pxp, pyp, shade(th.pebble, 0.2), 2, 1);
    px(ctx, pxp, pyp + 1, shade(th.pebble, -0.3), 2, 1);
  }
  if (hash2(x, y, 5) > 0.82) {
    const cx = ox + 2 + Math.floor(hash2(x, y, 6) * 10), cy = oy + 2 + Math.floor(hash2(x, y, 7) * 10);
    px(ctx, cx, cy, shade(th.floor, -0.35), 3, 1); px(ctx, cx + 2, cy + 1, shade(th.floor, -0.35), 2, 1);
  }
  if (risk) {
    for (let e = 0; e < 3; e++) {
      const ex = ox + 2 + Math.floor(hash2(x, y, 200 + e) * 12), ey = oy + 2 + Math.floor(hash2(x, y, 210 + e) * 12);
      px(ctx, ex, ey, "#ff6a3a");
    }
  }
  // contact shadow from wall above / left
  const up = y > 0 ? g.tiles[(y - 1) * g.w + x] : T.Bedrock;
  const left = x > 0 ? g.tiles[y * g.w + x - 1] : T.Bedrock;
  if (isWall(up)) { px(ctx, ox, oy, "rgba(0,0,0,0.38)", TS, 3); px(ctx, ox, oy + 3, "rgba(0,0,0,0.18)", TS, 2); }
  if (isWall(left)) px(ctx, ox, oy, "rgba(0,0,0,0.22)", 2, TS);

  // copper lying on the floor
  const c = g.copper[i0];
  if (c > 0) {
    const rich = g.rich[i0] === 1;
    const cx = ox + 5 + Math.floor(hash2(x, y, 300) * 5), cy = oy + 6 + Math.floor(hash2(x, y, 301) * 4);
    if (rich) {
      px(ctx, cx - 1, cy - 1, "#6b3a12", 7, 6);
      px(ctx, cx, cy - 1, "#f2b33d", 5, 4);
      px(ctx, cx + 1, cy - 2, "#ffe17a", 3, 2);
      px(ctx, cx + 1, cy - 2, "#fff7d1", 1, 1);
    } else {
      px(ctx, cx, cy + 1, "rgba(0,0,0,0.35)", 5, 2);
      px(ctx, cx, cy - 1, "#7a3f17", 4, 3);
      px(ctx, cx, cy - 1, "#d9792f", 3, 2);
      px(ctx, cx + 1, cy - 1, "#ffc27a", 1, 1);
      if (c > 1 || hash2(x, y, 302) > 0.5) { px(ctx, cx + 3, cy, "#b8612a", 2, 2); px(ctx, cx + 3, cy, "#f0a058", 1, 1); }
    }
  }
}

/** Paint the whole grid. */
export function paintGrid(ctx: Ctx, g: Grid, th: Theme, oreGlow = false) {
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) paintTile(ctx, g, x, y, th, oreGlow);
}

/** Repaint dirty tiles + neighbours (faces/shadows depend on neighbours). */
export function repaintDirty(ctx: Ctx, g: Grid, th: Theme, oreGlow = false): boolean {
  if (g.dirty.length === 0) return false;
  const set = new Set<number>();
  for (const i of g.dirty) {
    const x = i % g.w, y = (i / g.w) | 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < g.w && ny < g.h) set.add(ny * g.w + nx);
    }
  }
  g.dirty.length = 0;
  for (const i of set) paintTile(ctx, g, i % g.w, (i / g.w) | 0, th, oreGlow);
  return true;
}
