// Shared simulation types. Everything here is plain data (no DOM, no Pixi),
// so a state can be stepped in Node, in a Web Worker or on a Colyseus server.

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const ticks = (seconds: number) => Math.round(seconds * TICK_RATE);

/** Tile kinds. Values are stored in a Uint8Array. */
export const T = {
  Floor: 0,
  Soft: 1, // diggable dirt
  Ore: 2, // diggable, drops copper
  Hard: 3, // never diggable (Classic walls are Hard)
  Bedrock: 4, // map border
  Valve: 5, // boss objective, diggable but tough
  Vein: 6, // Mine Wars copper vein: solid, mined in chunks from a shared reserve
} as const;
export type TileKind = (typeof T)[keyof typeof T];

export type ModeId = "classic" | "deep" | "royale" | "minewars";

/**
 * One player's input for one tick. mx/my are an analog vector (|v| <= 1).
 * Quantized to 1/127 so a recorded input log replays bit-exactly.
 */
export interface PlayerInput {
  mx: number;
  my: number;
  /** primary action: swing / dig (Royale, Deep) — Magnet in Classic */
  a: boolean;
  /** secondary: use held power-up — Speed in Classic */
  b: boolean;
}

export const NO_INPUT: PlayerInput = { mx: 0, my: 0, a: false, b: false };

export function quantizeInput(i: PlayerInput): PlayerInput {
  let mx = i.mx, my = i.my;
  const len = Math.sqrt(mx * mx + my * my);
  if (len > 1) { mx /= len; my /= len; }
  return {
    mx: Math.round(mx * 127) / 127,
    my: Math.round(my * 127) / 127,
    a: !!i.a,
    b: !!i.b,
  };
}

/**
 * Render/audio hooks. The simulation pushes events; the client turns them
 * into particles, sounds and floating numbers. Events never feed back into
 * gameplay, so a headless run simply ignores them.
 */
export type SimEvent =
  | { k: "copper"; x: number; y: number; amount: number; by: number; rich?: boolean; risk?: boolean }
  | { k: "diamond"; x: number; y: number; label: string; color: string; by: number }
  | { k: "combo"; tier: number; mult: number }
  | { k: "dig"; x: number; y: number; tile: number; by: number }
  | { k: "break"; x: number; y: number; tile: number; by: number }
  | { k: "swing"; x: number; y: number; dx: number; dy: number; by: number }
  | { k: "hit"; x: number; y: number; target: number; by: number; dropped: number }
  | { k: "ko"; x: number; y: number; target: number; by: number; dropped: number }
  | { k: "respawn"; x: number; y: number; id: number }
  | { k: "bank"; x: number; y: number; amount: number; by: number }
  | { k: "ability"; x: number; y: number; ability: string; by: number }
  | { k: "pickupAbility"; x: number; y: number; ability: string; by: number }
  | { k: "explode"; x: number; y: number; r: number }
  | { k: "freeze"; x: number; y: number; r: number }
  | { k: "shieldBlock"; x: number; y: number; id: number }
  | { k: "hurt"; x: number; y: number; id: number }
  | { k: "frenzy" }
  | { k: "warn"; sec: number }
  | { k: "caveWarn"; x: number; y: number }
  | { k: "caveIn"; x: number; y: number }
  | { k: "gasWake"; x: number; y: number }
  | { k: "elevatorOpen"; x: number; y: number }
  | { k: "zone"; phase: number }
  | { k: "toast"; text: string; sub?: string; color?: string }
  | { k: "end"; reason: string }
  // Mine Wars
  | { k: "vein"; x: number; y: number; amount: number; by: number; coop: boolean; frenzy: boolean }
  | { k: "buy"; x: number; y: number; item: string; cost: number; by: number }
  | { k: "wanted"; id: number }
  | { k: "shot"; x: number; y: number; tx: number; ty: number; team: number }
  | { k: "ping"; x: number; y: number; r: number; by: number }
  | { k: "structHit"; x: number; y: number; id: number }
  | { k: "structDown"; x: number; y: number; id: number; kind: string };

export interface Vec { x: number; y: number }
