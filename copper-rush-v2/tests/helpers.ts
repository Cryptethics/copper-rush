import type { AnySim } from "../src/sim";

/** Stable hash of the gameplay-relevant state (for determinism tests). */
export function hashSim(sim: AnySim): string {
  const g = sim.grid;
  let h = 2166136261 >>> 0;
  const mix = (n: number) => { h ^= Math.round(n * 1000) | 0; h = Math.imul(h, 16777619) >>> 0; };
  for (let i = 0; i < g.tiles.length; i++) { mix(g.tiles[i]); mix(g.copper[i]); mix(g.ore[i]); }
  mix(sim.tick);
  const anyS = sim as any;
  if (anyS.player) { mix(anyS.player.x); mix(anyS.player.y); }
  if (anyS.ghost) { mix(anyS.ghost.x); mix(anyS.ghost.y); }
  if (anyS.miners) for (const m of anyS.miners) { mix(m.x); mix(m.y); mix(m.hp); mix(m.carried); mix(m.banked); }
  if (anyS.score !== undefined) mix(typeof anyS.score === "function" ? anyS.score() : anyS.score);
  return h.toString(16);
}

/** Deterministic pseudo-random input script. */
export function scriptedInput(t: number) {
  const phase = Math.floor(t / 45) % 8;
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const [mx, my] = dirs[phase];
  return { mx, my, a: t % 23 === 0, b: t % 97 === 0 };
}
