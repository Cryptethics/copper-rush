// Deep Dive autopilot — used by tests (are floors completable?) and by the
// soak script. Not shipped as gameplay. Plays like a cautious human: mines
// the cheapest copper, swings at nearby threats, heads to the lift when it
// opens, picks the first offered upgrade.

import { T, type PlayerInput } from "../core/types";
import { costField } from "../world/grid";
import { MINER } from "../tuning";
import type { DeepDiveSim } from "../modes/deepdive";

export class DeepAutopilot {
  private path: number[] = [];
  private k = 0;
  private nextPlan = 0;
  constructor(private s: DeepDiveSim) {}

  think(): PlayerInput {
    const s = this.s, p = s.player, g = s.grid;
    const out: PlayerInput = { mx: 0, my: 0, a: false, b: false };
    if (s.tick >= this.nextPlan || this.k >= this.path.length - 1) { this.plan(); this.nextPlan = s.tick + 20; }
    const cur = Math.floor(p.y) * g.w + Math.floor(p.x);
    for (let j = this.path.length - 1; j > this.k; j--) if (this.path[j] === cur) { this.k = j; break; }
    const next = this.path[Math.min(this.k + 1, this.path.length - 1)];
    if (next !== undefined) {
      const dx = (next % g.w) + 0.5 - p.x, dy = ((next / g.w) | 0) + 0.5 - p.y;
      const l = Math.sqrt(dx * dx + dy * dy);
      if (l > 0.05) { out.mx = dx / l; out.my = dy / l; }
      const k = g.tiles[next];
      if (k === T.Soft || k === T.Ore || k === T.Valve) out.a = true;
    }
    // fight back
    for (const b of s.bats) if ((b.x - p.x) ** 2 + (b.y - p.y) ** 2 < 2.2) out.a = true;
    for (const gs of s.gases) if (gs.awake && (gs.x - p.x) ** 2 + (gs.y - p.y) ** 2 < 2.4) out.a = true;
    if (s.boss && (s.boss.x - p.x) ** 2 + (s.boss.y - p.y) ** 2 < 3) out.a = true;
    // abilities: use whenever something is close
    if (p.ability && s.tick % 30 === 0) {
      const threat = s.gases.some((gs) => gs.awake && (gs.x - p.x) ** 2 + (gs.y - p.y) ** 2 < 9) ||
        s.bats.some((b) => (b.x - p.x) ** 2 + (b.y - p.y) ** 2 < 9);
      if (threat || p.ability.id === "magnet") out.b = true;
    }
    return out;
  }

  private plan() {
    const s = this.s, p = s.player, g = s.grid;
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    const dig = (k: number) => k === T.Floor ? 1 : k === T.Soft ? 1 + MINER.digTime.soft * MINER.speed / p.digMul
      : k === T.Ore ? 1 + MINER.digTime.ore * MINER.speed / p.digMul : k === T.Valve ? 12 : Infinity;
    const f = costField(g, tx, ty, dig);
    const start = ty * g.w + tx;
    let goal = -1;
    if (s.boss && !s.boss.dead) {
      let bd = Infinity;
      for (const v of s.valves) if (!v.broken) { const i = v.y * g.w + v.x; if (f.dist[i] < bd) { bd = f.dist[i]; goal = i; } }
    } else if (s.elevatorOpen) {
      goal = s.elevator.y * g.w + s.elevator.x;
    } else {
      let best = -Infinity;
      for (let i = 0; i < f.dist.length; i++) {
        if (!isFinite(f.dist[i])) continue;
        const v = g.tiles[i] === T.Ore ? g.ore[i] : g.tiles[i] === T.Floor ? g.copper[i] : 0;
        if (!v) continue;
        const sc = (v * 10) / (f.dist[i] + 2);
        if (sc > best) { best = sc; goal = i; }
      }
      for (const d of s.drops) {
        const i = Math.floor(d.y) * g.w + Math.floor(d.x);
        if (isFinite(f.dist[i]) && (d.amount * 10) / (f.dist[i] + 2) > best) { best = (d.amount * 10) / (f.dist[i] + 2); goal = i; }
      }
    }
    this.path = []; this.k = 0;
    if (goal < 0) return;
    const rev: number[] = [];
    let c = goal, guard = 0;
    while (c !== start && c >= 0 && guard++ < 5000) { rev.push(c); c = f.parent[c]; }
    if (c !== start) return;
    rev.push(start);
    this.path = rev.reverse();
  }
}

/** Run a full Deep Dive with the autopilot. Returns the sim at the end. */
export function autoplayDeep(sim: DeepDiveSim, maxTicks = 60 * 60 * 15) {
  const ap = new DeepAutopilot(sim);
  let guard = 0;
  while (!sim.over && guard++ < maxTicks) {
    if (sim.phase === "choose") { sim.chooseUpgrade(0); continue; }
    sim.step([ap.think()]);
  }
  return sim;
}
