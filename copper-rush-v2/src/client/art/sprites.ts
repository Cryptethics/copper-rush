// Procedural pixel-art sprites. Every image in the game is generated here at
// boot from code (original work, no external art packs). Canvases are turned
// into GPU textures by the renderer and into data-URLs for DOM icons.

import { drawMatrix, makeCanvas, px, shade, hex, type Ctx } from "./pixel";

const K = "#140d0b"; // outline

// ---------------------------------------------------------------------------
// Miner (16x16, facing right). Body/helmet tinted per player.
// ---------------------------------------------------------------------------
const MINER_TOP = [
  "................",
  ".....KKKKK......",
  "....KHHHHhK.....",
  "...KHHHHHHLK....",
  "...KhhhhhhhKK...",
  "....KSSSSESK....",
  "....KSSSSSsK....",
  ".....KsssK......",
  "....KBBBBBK.....",
  "...KBBBBBBSK....",
  "...KbBBBBBSK....",
];
const LEGS = [
  ["....KPPPPPK.....", "....KPP.PPK.....", "....KOO.OOK.....", "....KKK.KKK....."], // stand
  ["....KPPPPPK.....", "...KPP..PPK.....", "...KOO...OOK....", "...KKK...KKK...."], // stride
  ["....KPPPPPK.....", "....KPPPPK......", ".....KOOOK......", ".....KKKKK......"], // pass
];

export function minerFrame(color: number, frame: "stand" | "walk1" | "walk2" | "hurt", bob = 0): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(16, 18);
  const body = hex(color);
  const pal: Record<string, string> = {
    K, H: body, h: shade(body, -0.35), L: "#fff6c2", S: "#eab48c", s: "#b9805c", E: "#1b1210",
    B: shade(body, -0.15), b: shade(body, -0.45), P: "#3c3552", O: "#2a1d17",
  };
  if (frame === "hurt") { pal.S = "#ffffff"; pal.s = "#ffd0d0"; pal.H = "#ffffff"; pal.h = "#ffc9c9"; pal.B = "#ffe0e0"; pal.b = "#ffb0b0"; }
  const legs = frame === "walk1" ? LEGS[1] : frame === "walk2" ? LEGS[2] : LEGS[0];
  // ground shadow
  px(ctx, 4, 16, "rgba(0,0,0,0.35)", 8, 2);
  drawMatrix(ctx, [...MINER_TOP, ...legs], pal, 0, 1 + bob);
  // lamp highlight
  px(ctx, 10, 4 + bob, "#ffffff");
  return c;
}

/** Pickaxe drawn horizontally (handle from pivot at x=1 to the right). */
export function pickCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(14, 11);
  px(ctx, 0, 4, K, 10, 3);
  px(ctx, 1, 5, "#9a6535", 9, 1);
  px(ctx, 1, 4, "#c58b4d", 8, 1);
  // head (vertical, curved tips)
  px(ctx, 9, 1, K, 4, 9);
  px(ctx, 10, 2, "#c9d3de", 2, 7);
  px(ctx, 10, 2, "#ffffff", 1, 3);
  px(ctx, 8, 0, K, 3, 2); px(ctx, 8, 9, K, 3, 2);
  px(ctx, 9, 0, "#9aa6b4", 1, 1); px(ctx, 9, 10, "#9aa6b4", 1, 1);
  return c;
}

/** Swing arc (white crescent), drawn pointing right. */
export function swingArcCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(32, 32);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const dx = x + 0.5 - 6, dy = y + 0.5 - 16;
    const d = Math.sqrt(dx * dx + dy * dy);
    const a = Math.atan2(dy, dx);
    if (d > 15 && d < 22 && Math.abs(a) < 1.15) {
      const t = 1 - Math.abs(a) / 1.15;
      const inner = d < 17.5;
      ctx.fillStyle = inner ? `rgba(255,255,255,${0.95 * t})` : `rgba(255,214,150,${0.6 * t})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return c;
}

// ---------------------------------------------------------------------------
// Gas creatures
// ---------------------------------------------------------------------------
export function gasCanvas(frame: number, angry = false, size = 20, tint = "#6dff9a"): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(size, size);
  const r = size / 2;
  const dark = shade(tint, -0.55), mid = shade(tint, -0.2), hi = shade(tint, 0.45);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = x + 0.5 - r, dy = y + 0.5 - r;
    const wob = Math.sin(Math.atan2(dy, dx) * 5 + frame * 1.7) * 1.1;
    const d = Math.sqrt(dx * dx + dy * dy);
    const edge = r - 1.5 + wob;
    if (d < edge) {
      let col = d > edge - 1.6 ? dark : d > edge - 4 ? mid : tint;
      if (dx < -1 && dy < -2 && d < edge - 3 && d > edge - 6) col = hi;
      px(ctx, x, y, col);
    }
  }
  // eyes
  const ey = Math.round(r - size * 0.08), ex1 = Math.round(r - size * 0.2), ex2 = Math.round(r + size * 0.1);
  const ew = Math.max(2, Math.round(size / 10)), eh = Math.max(3, Math.round(size / 7));
  px(ctx, ex1, ey, "#0a1f12", ew, eh); px(ctx, ex2, ey, "#0a1f12", ew, eh);
  px(ctx, ex1, ey, "#e8fff0", 1, 1); px(ctx, ex2, ey, "#e8fff0", 1, 1);
  if (angry) {
    px(ctx, ex1 - 1, ey - 2, "#0a1f12", ew + 1, 1);
    px(ctx, ex2, ey - 2, "#0a1f12", ew + 1, 1);
    px(ctx, Math.round(r - size * 0.12), Math.round(r + size * 0.18), "#0a1f12", Math.round(size * 0.26), 2);
  } else {
    px(ctx, Math.round(r - size * 0.06), Math.round(r + size * 0.2), "#0a1f12", Math.round(size * 0.14), 1);
  }
  return c;
}

export function batCanvas(frame: number): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(18, 12);
  const up = frame === 0;
  const body = "#5b4470", dark = "#2c1f38", wing = "#433256";
  // wings
  if (up) {
    drawMatrix(ctx, [
      "K.......K.......K.",
      "KK.....KKK.....KK.",
      "KWWK..KBBBK..KWWK.",
      ".KWWWKBBBBBKWWWK..",
      "..KWWWBEBEBWWWK...",
      "...KKKBBBBBKKK....",
      "......KBBBK.......",
      ".......KKK........",
    ], { K: dark, W: wing, B: body, E: "#ff5a5a" }, 0, 1);
  } else {
    drawMatrix(ctx, [
      "......KKKKK.......",
      ".....KBBBBBK......",
      "..KKKBBEBEBKKK....",
      ".KWWWBBBBBBBWWWK..",
      "KWWWKKBBBBBKKWWWK.",
      "KWK....KBK....KWK.",
      "K.......K.......K.",
    ], { K: dark, W: wing, B: body, E: "#ff5a5a" }, 0, 2);
  }
  return c;
}

export function bossCanvas(frame: number, enraged: boolean): HTMLCanvasElement {
  return gasCanvas(frame, true, 34, enraged ? "#ff9a5a" : "#9dff6d");
}

// ---------------------------------------------------------------------------
// Pickups & props
// ---------------------------------------------------------------------------
export function nuggetCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(7, 7);
  drawMatrix(ctx, [
    ".KKKK..",
    "KoOOhK.",
    "KoOOOOK",
    "KdoOOOK",
    ".KddoK.",
    "..KKK..",
  ], { K: "#4a210c", O: "#e88a3a", o: "#c0662a", h: "#ffe0a8", d: "#8f4a1d" });
  return c;
}

const GEM: Record<string, [string, string, string]> = {
  blue: ["#4aa8ff", "#1f5fc4", "#c9ecff"],
  green: ["#4dff8a", "#14a14a", "#d6ffe6"],
  gold: ["#ffd23f", "#c48a0f", "#fff7c8"],
  black: ["#5a4a7a", "#1a1226", "#e0c8ff"],
  red: ["#ff5a6a", "#a8182a", "#ffd0d6"],
};
export function gemCanvas(color: string): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(11, 11);
  const [m, d, h] = GEM[color] || GEM.blue;
  drawMatrix(ctx, [
    "...KKKKK...",
    "..KhmmmdK..",
    ".KhmmmmmdK.",
    "KhhmmmmmddK",
    "KKKKKKKKKKK",
    ".KdmmmmmdK.",
    "..KdmmmdK..",
    "...KdmdK...",
    "....KdK....",
    ".....K.....",
  ], { K: shade(d, -0.6), m, d, h }, 0, 0);
  return c;
}

export function crateCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(14, 15);
  px(ctx, 1, 13, "rgba(0,0,0,0.35)", 12, 2);
  px(ctx, 0, 1, K, 14, 13);
  px(ctx, 1, 2, "#b5793e", 12, 11);
  px(ctx, 1, 2, "#d79a55", 12, 1);
  px(ctx, 1, 12, "#7a4a22", 12, 1);
  px(ctx, 1, 6, "#7a4a22", 12, 1);
  px(ctx, 1, 8, "#7a4a22", 12, 1);
  for (let i = 0; i < 9; i++) px(ctx, 2 + i, 3 + i > 11 ? 11 : 3 + i, "#8d5a2b");
  px(ctx, 2, 2, "#e8c070", 1, 1); px(ctx, 11, 2, "#e8c070", 1, 1);
  px(ctx, 0, 0, "#3a3a46", 14, 1);
  return c;
}

export function bombCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(9, 10);
  drawMatrix(ctx, [
    "......fF.",
    ".....f...",
    "..KKKK...",
    ".KbhbbK..",
    "KbhbbbbK.",
    "KbbbbbbK.",
    "KbbbbbbK.",
    ".KbbbbK..",
    "..KKKK...",
  ], { K: "#06060a", b: "#2c2c3a", h: "#8a8aa8", f: "#c7a070", F: "#ffd35a" });
  return c;
}

export function bankCanvas(): HTMLCanvasElement {
  // ore cart on a little rail platform, 28x26
  const [c, ctx] = makeCanvas(28, 26);
  px(ctx, 2, 22, "rgba(0,0,0,0.4)", 24, 3);
  // platform
  px(ctx, 1, 18, "#2a1d16", 26, 5);
  px(ctx, 2, 19, "#6e4a2e", 24, 3);
  for (let x = 3; x < 26; x += 4) px(ctx, x, 19, "#4b3020", 1, 3);
  // cart
  px(ctx, 4, 7, K, 20, 11);
  px(ctx, 5, 8, "#5d6470", 18, 9);
  px(ctx, 5, 8, "#8e98a6", 18, 1);
  px(ctx, 5, 12, "#3e434c", 18, 1);
  for (const rx of [6, 13, 20]) px(ctx, rx, 9, "#b8c2d0", 1, 1);
  // copper heap
  const heap = ["....oOOhO.....", "..oOOOOOOOhO..", ".oOOOOOOOOOOOo", "oOOOOOOOOOOOOOo"];
  drawMatrix(ctx, heap, { o: "#a4521f", O: "#e88a3a", h: "#ffe0a8" }, 6, 3);
  // wheels
  for (const wx of [6, 18]) { px(ctx, wx, 16, K, 5, 5); px(ctx, wx + 1, 17, "#4a4f58", 3, 3); px(ctx, wx + 2, 18, "#a0a8b4", 1, 1); }
  // flag
  px(ctx, 24, 0, K, 1, 9);
  px(ctx, 25, 0, "#ffcf3a", 3, 3);
  px(ctx, 25, 3, "#e09a1a", 2, 1);
  return c;
}

export function elevatorCanvas(open: boolean): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(16, 16);
  px(ctx, 0, 0, "#1c1c24", 16, 16);
  px(ctx, 1, 1, open ? "#3a5a3a" : "#2a2a36", 14, 14);
  for (let i = 2; i < 14; i += 3) px(ctx, i, 1, "#4a4a5a", 1, 14);
  px(ctx, 1, 1, "#7a7a8e", 14, 1); px(ctx, 1, 14, "#0e0e14", 14, 1);
  const lamp = open ? "#7dff9a" : "#ff4a4a";
  px(ctx, 2, 2, lamp, 2, 2); px(ctx, 12, 2, lamp, 2, 2);
  if (open) {
    drawMatrix(ctx, ["...KK...", "..KGGK..", ".KGGGGK.", "KKKGGKKK", "..KGGK..", "..KGGK..", "..KKKK.."], { K: "#0c2a14", G: "#9dffb4" }, 4, 5);
  } else {
    px(ctx, 5, 7, "#8a8a9a", 6, 2); px(ctx, 7, 5, "#8a8a9a", 2, 6);
  }
  return c;
}

export function heartCanvas(full: boolean): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(9, 8);
  drawMatrix(ctx, [
    ".KK.KK...",
    "KrhKrrK..",
    "KrrrrrK..",
    "KrrrrrK..",
    ".KrrrK...",
    "..KrK....",
    "...K.....",
  ], full ? { K: "#2a0408", r: "#ff3a4e", h: "#ffd0d6" } : { K: "#1a1418", r: "#3c2a30", h: "#5a4048" }, 1, 0);
  return c;
}

export function rubbleCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(6, 6);
  px(ctx, 0, 1, "#3a2a20", 6, 4); px(ctx, 1, 0, "#6b5040", 4, 5); px(ctx, 1, 0, "#9a7a5a", 2, 1);
  return c;
}

export function squareCanvas(size = 2, color = "#ffffff"): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(size, size);
  px(ctx, 0, 0, color, size, size);
  return c;
}

export function ringCanvas(size = 64): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(size, size);
  const r = size / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.sqrt((x + 0.5 - r) ** 2 + (y + 0.5 - r) ** 2);
    if (d > r - 3 && d < r - 0.5) px(ctx, x, y, d > r - 1.5 ? "rgba(255,255,255,0.5)" : "#ffffff");
  }
  return c;
}

// ---------------------------------------------------------------------------
// Icons (12x12) for abilities + upgrades — used in the HUD and on cards.
// ---------------------------------------------------------------------------
type IconFn = (ctx: Ctx) => void;
const ICONS: Record<string, IconFn> = {
  dash: (x) => drawMatrix(x, [
    "............", "....KK......", "....KwK.....", "KKKKKwwK....", "KwwwwwwwK...", "KwwwwwwwwK..",
    "KwwwwwwwK...", "KKKKKwwK....", "....KwK.....", "....KK......"], { K: "#0a2a3a", w: "#6fe0ff" }, 1, 1),
  bomb: (x) => x.drawImage(bombCanvas(), 1, 1),
  magnet: (x) => drawMatrix(x, [
    ".KKK..KKK...", ".KrK..KrK...", ".KrK..KrK...", ".KrK..KrK...", ".KrKKKKrK...", ".KrrrrrrK...",
    "..KrrrrK....", "...KKKK.....", ".WW....WW...", ], { K: "#2a0408", r: "#ff4a5a", W: "#e8eef6" }, 1, 1),
  shield: (x) => drawMatrix(x, [
    ".KKKKKKKK.", "KbhhbbbbbK", "KbhbbbbbbK", "KbbbbbbbbK", "KbbbbbbbbK", ".KbbbbbbK.", "..KbbbbK..", "...KbbK...", "....KK...."],
    { K: "#0a1a3a", b: "#5a9bff", h: "#d6e8ff" }, 1, 1),
  freeze: (x) => drawMatrix(x, [
    ".....K.....", "..K..w..K..", "...w.w.w...", "....www....", "KwwwwwwwwwK", "....www....", "...w.w.w...", "..K..w..K..", ".....K....."],
    { K: "#bfefff", w: "#8ad8ff" }, 0, 1),
  pick: (x) => { x.save(); x.translate(6, 6); x.rotate(-Math.PI / 4); x.drawImage(pickCanvas(), -6, -5); x.restore(); },
  boot: (x) => drawMatrix(x, [
    "...KKKK...", "...KssK...", "...KssK...", "...KssK...", "...KssKK..", "..KsssssK.", ".KssssssK.", ".KhhhhhhhK", ".KKKKKKKK."],
    { K: "#1a1418", s: "#8e98a6", h: "#c9d3de" }, 1, 1),
  heart: (x) => x.drawImage(heartCanvas(true), 1, 2),
  lamp: (x) => drawMatrix(x, [
    "....KK....", "...KyyK...", "..KyYYyK..", "..KyYYyK..", "..KyyyyK..", "...KyyK...", "..KKKKKK..", "..KggggK..", "..KKKKKK.."],
    { K: "#2a1a08", y: "#ffd35a", Y: "#fff7c8", g: "#8e98a6" }, 1, 1),
  chain: (x) => drawMatrix(x, [
    "..KKK......", ".KoooK.....", ".Ko.oK.....", ".KoooKKK...", "..KKKoooK..", "....Ko.oK..", "....KoooKK.", ".....KKKooK", "........KK."],
    { K: "#3a1a08", o: "#ffaa4a" }, 0, 1),
  eye: (x) => drawMatrix(x, [
    "...KKKKK...", ".KKwwwwwKK.", "KwwwoOowwwK", "KwwoOKOowwK", "KwwwoOowwwK", ".KKwwwwwKK.", "...KKKKK..."],
    { K: "#1a0d04", w: "#fff0d8", o: "#e88a3a", O: "#ffd08a" }, 0, 2),
  flame: (x) => drawMatrix(x, [
    ".....K....", "....KrK...", "...KrrK...", "..KrryrK..", "..KryyrK.K", ".KrryYyrKr", ".KryYYYyrK", ".KryYYYyrK", "..KryyyrK.", "...KKKKK.."],
    { K: "#3a0a04", r: "#ff5a2a", y: "#ffb43a", Y: "#fff2a0" }, 1, 0),
  wing: (x) => drawMatrix(x, [
    "........KK", "......KKwK", "....KKwwwK", "..KKwwwwK.", ".KwwwwwwK.", "KwwwwwKK..", "KwwwKK....", ".KKK......"],
    { K: "#3a3a46", w: "#e8eef6" }, 1, 2),
  mask: (x) => drawMatrix(x, [
    "..KKKKKK..", ".KggggggK.", "KgwwggwwgK", "KgwwggwwgK", "KggggggggK", ".KgKKKKgK.", "..KfffffK.", "...KfffK..", "....KKK..."],
    { K: "#0c1410", g: "#5a7a5e", w: "#bff8d0", f: "#8a9a8a" }, 1, 1),
  copper: (x) => { x.drawImage(nuggetCanvas(), 2, 2); x.drawImage(nuggetCanvas(), 4, 4); },
  bank: (x) => { x.drawImage(bankCanvas(), 0, 0, 28, 26, 0, 1, 12, 11); },
};

/** Modes can add their own icons (Mine Wars professions, shop items...). */
export function registerIcon(id: string, fn: IconFn) { ICONS[id] = fn; }

export function iconCanvas(id: string, scale = 1): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(12 * scale, 12 * scale);
  const [base, bctx] = makeCanvas(12, 12);
  (ICONS[id] || ICONS.copper)(bctx);
  ctx.drawImage(base, 0, 0, 12 * scale, 12 * scale);
  return c;
}

const iconURLCache = new Map<string, string>();
export function iconURL(id: string): string {
  let u = iconURLCache.get(id);
  if (!u) { u = iconCanvas(id, 4).toDataURL(); iconURLCache.set(id, u); }
  return u;
}
