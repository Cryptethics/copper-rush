// Mine Wars art — all procedural, original (see docs/ASSETS.md).
// Profession silhouettes are built on top of the shared 16x18 miner so the
// four jobs read at a glance even on a phone:
//   Sapper      red bandana + bundle of dynamite on the back
//   Hauler      huge sack on the back (wider silhouette)
//   Guard       steel helmet with a crest + a big shield in front
//   Prospector  wide-brim hat + a lantern held out front

import { drawMatrix, hex, makeCanvas, px, shade, type Ctx } from "./pixel";
import { minerFrame, registerIcon, pickCanvas } from "./sprites";
import type { Profession } from "../../sim/tuning";

const K = "#140d0b";
type Frame = "stand" | "walk1" | "walk2" | "hurt";

/** 22x22 canvas: miner drawn at (3,3) + profession gear. Faces right. */
export function profMinerFrame(color: number, prof: Profession, frame: Frame): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(22, 22);
  const hurt = frame === "hurt";
  const bob = 0;
  // gear BEHIND the body first
  if (prof === "hauler") {
    // big sack on the back (left side, since the miner faces right)
    drawMatrix(ctx, [
      "...KKKK..",
      "..KtttTK.",
      ".KsssssK.",
      "KssSssssK",
      "KsssssSsK",
      "KssssssK.",
      ".KsssssK.",
      "..KKKKK..",
    ], { K, s: hurt ? "#fff" : "#a27a4a", S: "#7a5530", t: "#c9a06a", T: "#e0bb80" }, 0, 7 + bob);
  } else if (prof === "sapper") {
    // three dynamite sticks strapped to the back, fuses up
    for (let i = 0; i < 3; i++) {
      px(ctx, 2 + i * 2, 10, K, 2, 7);
      px(ctx, 2 + i * 2, 11, hurt ? "#fff" : "#d8382e", 2, 5);
      px(ctx, 2 + i * 2, 11, "#ff7a5a", 1, 5);
      px(ctx, 3 + i * 2, 8 + (i % 2), "#c7a070", 1, 2);
    }
    px(ctx, 2, 13, "#3a2a1a", 6, 1); // strap
  }
  ctx.drawImage(minerFrame(color, frame), 3, 3);
  // gear ON TOP
  if (prof === "sapper") {
    // red bandana tied over the helmet, knot trailing behind
    px(ctx, 7, 6, hurt ? "#fff" : "#c8282a", 7, 1);
    px(ctx, 6, 6, "#c8282a", 1, 2); px(ctx, 5, 7, "#a01e20", 1, 2);
    px(ctx, 8, 6, "#ff6a5a", 2, 1);
  } else if (prof === "guard") {
    // steel helmet with crest
    drawMatrix(ctx, [
      "....CC....",
      "..KKCCKK..",
      ".KmmmmmmK.",
      "KmMMMMMmmK",
      "KmmmmmmmmK",
      ".KKKKKKKK.",
    ], { K, m: hurt ? "#fff" : "#9aa4b2", M: "#dfe6ee", C: hex(color) }, 5, 1 + bob);
    // shield in front
    drawMatrix(ctx, [
      ".KKKKK.",
      "KmmmmmK",
      "KmcccmK",
      "KmcCcmK",
      "KmcccmK",
      ".KmmmK.",
      "..KmK..",
      "...K...",
    ], { K, m: hurt ? "#fff" : "#7d8794", c: hex(color), C: "#ffffff" }, 14, 10 + bob);
  } else if (prof === "prospector") {
    // wide-brim felt hat
    drawMatrix(ctx, [
      "....KKKKK....",
      "...KfffffK...",
      "...KfFFFfK...",
      ".KKKKKKKKKKK.",
      "KbbbbbbbbbbbK",
      ".KKKKKKKKKKK.",
    ], { K, f: hurt ? "#fff" : "#6b4a2a", F: "#8a6238", b: "#4a321c" }, 4, 1 + bob);
    // lantern held out front
    drawMatrix(ctx, [
      ".K.",
      "KyK",
      "KYK",
      "KKK",
    ], { K, y: "#ffd35a", Y: "#fff7c8" }, 17, 12 + bob);
    px(ctx, 16, 12, K, 1, 1);
  } else if (prof === "hauler") {
    // shoulder strap over the chest
    px(ctx, 8, 12, "#6b4a2a", 1, 1); px(ctx, 9, 13, "#6b4a2a", 1, 1); px(ctx, 10, 14, "#6b4a2a", 1, 1);
  }
  return c;
}

/** Hired miner: a smaller, plain miner in a desaturated team colour. */
export function hiredFrame(color: number, frame: Frame): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(16, 18);
  const muted = parseInt(shade(hex(color), -0.25).slice(1), 16);
  ctx.drawImage(minerFrame(muted, frame), 0, 0);
  // little "work" cap
  px(ctx, 5, 2, "#d9c27a", 5, 1);
  return c;
}

/** Smelter (deposit point): stone furnace with a glowing mouth and team banner. 32x34 */
export function smelterCanvas(team: number, teamColor: number, frame: number): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(32, 34);
  px(ctx, 3, 30, "rgba(0,0,0,0.45)", 26, 4);
  // chimney
  px(ctx, 19, 0, K, 8, 12); px(ctx, 20, 1, "#6a5e5a", 6, 11); px(ctx, 20, 1, "#8a7e78", 6, 1);
  // furnace body (bricks)
  px(ctx, 2, 9, K, 28, 23);
  for (let y = 10; y < 31; y++) for (let x = 3; x < 29; x++) {
    const row = (y - 10) >> 2, brick = ((x + (row % 2) * 3) / 6) | 0;
    const mortar = (y - 10) % 4 === 3 || (x + (row % 2) * 3) % 6 === 5;
    px(ctx, x, y, mortar ? "#3a302c" : (brick + row) % 3 === 0 ? "#7a6a62" : "#6a5c55");
  }
  px(ctx, 3, 10, "#a09088", 26, 1);
  // copper trim
  px(ctx, 2, 17, "#a4521f", 28, 2); px(ctx, 2, 17, "#e88a3a", 28, 1);
  // glowing mouth (animated)
  const glow = ["#ffcf5a", "#ffb03a", "#ff9a2a"][frame % 3];
  px(ctx, 9, 21, K, 14, 10);
  px(ctx, 10, 22, "#3a1408", 12, 9);
  px(ctx, 11, 24, "#ff6a1a", 10, 7);
  px(ctx, 12, 25, glow, 8, 6);
  px(ctx, 14, 26, "#fff3c0", 4, 3);
  // molten copper ingots on the rim
  px(ctx, 4, 13, "#e88a3a", 4, 2); px(ctx, 4, 13, "#ffd08a", 2, 1);
  px(ctx, 24, 13, "#e88a3a", 4, 2); px(ctx, 24, 13, "#ffd08a", 2, 1);
  // team banner
  const tc = hex(teamColor);
  px(ctx, team === 0 ? 3 : 26, 0, K, 1, 10);
  px(ctx, team === 0 ? 4 : 22, 1, tc, 4, 5);
  px(ctx, team === 0 ? 4 : 22, 6, shade(tc, -0.3), 4, 1);
  return c;
}

/** Shop stall with a striped awning in the team colour. 26x24 */
export function shopCanvas(teamColor: number): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(26, 24);
  const tc = hex(teamColor);
  px(ctx, 2, 21, "rgba(0,0,0,0.4)", 22, 3);
  // posts
  px(ctx, 3, 6, K, 2, 16); px(ctx, 21, 6, K, 2, 16);
  px(ctx, 3, 6, "#7a5434", 1, 15); px(ctx, 21, 6, "#7a5434", 1, 15);
  // awning
  px(ctx, 0, 2, K, 26, 7);
  for (let x = 1; x < 25; x++) px(ctx, x, 3, ((x >> 2) % 2) ? tc : "#f2ead8", 1, 5);
  for (let x = 1; x < 25; x += 4) px(ctx, x, 8, ((x >> 2) % 2) ? shade(tc, -0.3) : "#c9bfae", 2, 1);
  // counter
  px(ctx, 2, 14, K, 22, 8);
  px(ctx, 3, 15, "#8d5a2b", 20, 6); px(ctx, 3, 15, "#b5793e", 20, 1);
  // goods: pick, dynamite, coins
  px(ctx, 6, 11, "#a0a8b4", 5, 1); px(ctx, 8, 11, "#7a4a22", 1, 4);
  px(ctx, 14, 10, "#d8382e", 2, 4); px(ctx, 16, 10, "#d8382e", 2, 4);
  px(ctx, 19, 12, "#e88a3a", 3, 2); px(ctx, 19, 12, "#ffd08a", 1, 1);
  // sign: coin
  px(ctx, 11, 0, K, 4, 3); px(ctx, 12, 0, "#ffd23f", 2, 2);
  return c;
}

/** Empty turret pad. 18x12 */
export function padCanvas(teamColor: number): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(18, 12);
  px(ctx, 1, 2, "rgba(0,0,0,0.35)", 16, 9);
  px(ctx, 2, 3, "#4a4048", 14, 7); px(ctx, 3, 4, "#5c5260", 12, 5);
  px(ctx, 8, 5, hex(teamColor), 2, 3); px(ctx, 7, 6, hex(teamColor), 4, 1);
  return c;
}

/** Turret base (copper cannon mount). 20x16 */
export function turretBaseCanvas(teamColor: number): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(20, 16);
  px(ctx, 2, 12, "rgba(0,0,0,0.45)", 16, 4);
  px(ctx, 3, 6, K, 14, 9);
  px(ctx, 4, 7, "#5c6470", 12, 7); px(ctx, 4, 7, "#8e98a6", 12, 1);
  px(ctx, 4, 11, hex(teamColor), 12, 2);
  px(ctx, 7, 2, K, 6, 6); px(ctx, 8, 3, "#a4521f", 4, 4); px(ctx, 8, 3, "#e88a3a", 4, 1);
  return c;
}

/** Turret barrel, pointing right; pivot at (2, 2.5). 14x5 */
export function turretBarrelCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(14, 5);
  px(ctx, 0, 0, K, 14, 5);
  px(ctx, 1, 1, "#c0662a", 12, 3); px(ctx, 1, 1, "#ffb36a", 12, 1);
  px(ctx, 11, 0, K, 3, 5); px(ctx, 12, 1, "#8f4a1d", 1, 3);
  return c;
}

/** Ore cart (worker). 18x14, loaded shows copper heap. */
export function cartCanvas(teamColor: number, loaded: boolean): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(18, 14);
  px(ctx, 2, 12, "rgba(0,0,0,0.4)", 14, 2);
  px(ctx, 1, 4, K, 16, 7);
  px(ctx, 2, 5, "#5d6470", 14, 5); px(ctx, 2, 5, "#8e98a6", 14, 1);
  px(ctx, 2, 8, hex(teamColor), 14, 1);
  if (loaded) drawMatrix(ctx, ["...oOOhO...", ".oOOOOOOOho", "oOOOOOOOOOO"], { o: "#a4521f", O: "#e88a3a", h: "#ffe0a8" }, 3, 1);
  for (const wx of [3, 11]) { px(ctx, wx, 9, K, 4, 4); px(ctx, wx + 1, 10, "#a0a8b4", 2, 2); }
  return c;
}

/** Lit dynamite (thrown). 9x11 */
export function dynamiteCanvas(): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(9, 11);
  for (let i = 0; i < 3; i++) { px(ctx, 1 + i * 2, 3, K, 3, 8); px(ctx, 2 + i * 2, 4, "#d8382e", 1, 6); }
  px(ctx, 1, 6, "#3a2a1a", 7, 1);
  px(ctx, 4, 0, "#c7a070", 1, 3); px(ctx, 5, 0, "#ffd35a", 1, 1);
  return c;
}

/** War chest (HUD + results). 14x12 */
export function chestCanvas(open = false): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(14, 12);
  px(ctx, 0, 3, K, 14, 9);
  px(ctx, 1, 4, "#8d5a2b", 12, 7); px(ctx, 1, 4, "#b5793e", 12, 1);
  px(ctx, 1, 7, "#5a3418", 12, 1);
  px(ctx, 6, 6, "#ffd23f", 2, 3); px(ctx, 6, 6, "#fff3a0", 1, 1);
  if (open) {
    px(ctx, 1, 0, K, 12, 4); px(ctx, 2, 1, "#e88a3a", 10, 2); px(ctx, 3, 1, "#ffe0a8", 3, 1);
  } else {
    px(ctx, 0, 1, K, 14, 3); px(ctx, 1, 2, "#a4682f", 12, 1);
  }
  px(ctx, 0, 3, "#d9c27a", 1, 9); px(ctx, 13, 3, "#d9c27a", 1, 9);
  return c;
}

// ---------------------------------------------------------------------------
// Icons (12x12) for the HUD, the profession picker and the shop
// ---------------------------------------------------------------------------
registerIcon("sapper", (x: Ctx) => x.drawImage(dynamiteCanvas(), 1, 0));
registerIcon("hauler", (x: Ctx) => drawMatrix(x, [
  "...KKKK...", "..KtttTK..", ".KsssssK..", "KssSssssK.", "KsssssSsK.", "KssssssssK", ".KsssssssK", "..KKKKKKK."],
  { K, s: "#a27a4a", S: "#7a5530", t: "#c9a06a", T: "#e0bb80" }, 1, 2));
registerIcon("guard", (x: Ctx) => drawMatrix(x, [
  ".KKKKKKK.", "KmmmmmmmK", "KmcccccmK", "KmcCCCcmK", "KmcccccmK", ".KmcccmK.", "..KmcmK..", "...KmK...", "....K...."],
  { K, m: "#7d8794", c: "#4f8cff", C: "#ffffff" }, 1, 1));
registerIcon("prospector", (x: Ctx) => drawMatrix(x, [
  "....KKKK....", "...KfffFK...", "...KfFFfK...", ".KKKKKKKKKK.", "KbbbbbbbbbbK", ".KKKKKKKKKK.", "....KyyK....", "....KYYK....", "....KKKK...."],
  { K, f: "#6b4a2a", F: "#8a6238", b: "#4a321c", y: "#ffd35a", Y: "#fff7c8" }, 0, 1));
registerIcon("cart", (x: Ctx) => x.drawImage(cartCanvas(0x4fc3ff, true), 0, 0, 18, 14, 0, 1, 12, 10));
registerIcon("turret", (x: Ctx) => { x.drawImage(turretBaseCanvas(0x4fc3ff), 0, 0, 20, 16, 0, 2, 12, 10); x.drawImage(turretBarrelCanvas(), 0, 0, 14, 5, 5, 2, 7, 3); });
registerIcon("hire", (x: Ctx) => x.drawImage(minerFrame(0x9a9aa8, "stand"), 0, 0, 16, 18, 1, 0, 10, 12));
registerIcon("chest", (x: Ctx) => x.drawImage(chestCanvas(true), 0, 0));
registerIcon("smelter", (x: Ctx) => x.drawImage(smelterCanvas(0, 0x4fc3ff, 0), 0, 0, 32, 34, 1, 0, 11, 12));
registerIcon("pickup", (x: Ctx) => { x.save(); x.translate(6, 6); x.rotate(-Math.PI / 4); x.drawImage(pickCanvas(), -6, -5); x.restore(); px(x, 8, 0, "#7dff9a", 1, 3); px(x, 7, 1, "#7dff9a", 3, 1); });
