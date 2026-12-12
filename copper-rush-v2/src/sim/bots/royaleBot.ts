// Copper Royale bot. Produces exactly the PlayerInput a human would send —
// no teleporting, no special rules — so a bot can be swapped for a network
// player on the server. Decisions use only what a player could reasonably
// see: enemies within a perception radius, the map, the zone, banks.
//
// Goals (re-planned every ~0.25 s): ZONE > FLEE > BANK > HUNT > LOOT > CRATE > MINE.
// Personality: aggression, greed (bank threshold), skill (reaction + swing rate).

import { mulberry32, type Rng } from "../core/rng";
import { T, type PlayerInput } from "../core/types";
import { costField, lineOfSight, type CostField } from "../world/grid";
import { isProtected, type Miner } from "../world/arena";
import { MINER, ROYALE } from "../tuning";
import type { RoyaleSim } from "../modes/royale";

type GoalKind = "zone" | "flee" | "bank" | "hunt" | "loot" | "crate" | "mine" | "idle";

export interface BotPersona { aggression: number; greed: number; skill: number; label: string }

// Mix of difficulties so the lobby feels like real people: not all sharks.
const PERSONAS: BotPersona[] = [
  { aggression: 0.75, greed: 55, skill: 0.85, label: "brawler" },
  { aggression: 0.25, greed: 30, skill: 0.6, label: "miner" },
  { aggression: 0.5, greed: 45, skill: 0.7, label: "balanced" },
  { aggression: 0.35, greed: 70, skill: 0.5, label: "greedy" },
  { aggression: 0.6, greed: 40, skill: 0.75, label: "opportunist" },
];

const PERCEPTION = 8.5;

export class RoyaleBot {
  readonly id: number;
  readonly persona: BotPersona;
  private rng: Rng;
  goal: GoalKind = "idle";
  goalTarget = -1; // miner id for hunt/flee
  private path: number[] = [];
  private pathK = 0;
  private nextPlan: number;
  private lastPos = { x: 0, y: 0, tick: 0 };
  private stuckUntil = 0;
  private stuckDir = { x: 0, y: 0 };
  private bHeld = false;
  private field: CostField | null = null;

  constructor(private w: RoyaleSim, id: number, seed: number, index: number) {
    this.id = id;
    this.rng = mulberry32(seed);
    this.persona = PERSONAS[((index % PERSONAS.length) + PERSONAS.length) % PERSONAS.length];
    this.nextPlan = 10 + index * 3; // stagger planning across bots
  }

  private get me(): Miner { return this.w.miners[this.id]; }

  think(): PlayerInput {
    const w = this.w, me = this.me;
    const out: PlayerInput = { mx: 0, my: 0, a: false, b: false };
    if (!me.alive) { this.path = []; this.goal = "idle"; return out; }

    if (w.tick >= this.nextPlan) {
      this.plan();
      this.nextPlan = w.tick + (this.goal === "hunt" || this.goal === "flee" ? 9 : 15) + this.rng.int(5);
    }
    this.checkStuck();

    // ---- movement
    let mx = 0, my = 0;
    if (w.tick < this.stuckUntil) {
      mx = this.stuckDir.x; my = this.stuckDir.y; out.a = true;
    } else {
      const tgt = this.goalTarget >= 0 ? w.miners[this.goalTarget] : null;
      if (this.goal === "flee" && tgt) {
        const dx = me.x - tgt.x, dy = me.y - tgt.y, l = Math.sqrt(dx * dx + dy * dy) || 1;
        // flee along the path if we have one (usually toward a bank), else straight away
        const step = this.followPath();
        if (step) { mx = step.x * 0.6 + (dx / l) * 0.4; my = step.y * 0.6 + (dy / l) * 0.4; }
        else { mx = dx / l; my = dy / l; }
      } else if (this.goal === "hunt" && tgt && tgt.alive) {
        const dx = tgt.x - me.x, dy = tgt.y - me.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        if (d < 3 && lineOfSight(w.grid, me.x, me.y, tgt.x, tgt.y)) { mx = dx / d; my = dy / d; }
        else { const s = this.followPath(); if (s) { mx = s.x; my = s.y; } }
        if (d < 0.75) { mx *= 0.2; my *= 0.2; } // don't run through them
      } else {
        const s = this.followPath();
        if (s) { mx = s.x; my = s.y; }
      }
    }
    out.mx = mx; out.my = my;

    // dig faster: swing when the next path tile is rock
    const nextTile = this.path[this.pathK + 1];
    if (nextTile !== undefined) {
      const k = w.grid.tiles[nextTile];
      if (k === T.Soft || k === T.Ore) {
        const nx = (nextTile % w.grid.w) + 0.5, ny = ((nextTile / w.grid.w) | 0) + 0.5;
        if ((nx - me.x) ** 2 + (ny - me.y) ** 2 < 1.6) out.a = true;
      }
    }

    // ---- combat: swing at enemies in reach (reaction-limited, no shields)
    const swingP = 0.06 + this.persona.skill * 0.14;
    for (const o of w.miners) {
      if (o.id === me.id || !o.alive || isProtected(w, o)) continue;
      const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
      if (d > MINER.swingRange + MINER.radius) continue;
      const retaliate = w.tick - me.lastHurtTick < 120;
      const wantFight = (this.goal === "hunt" && o.id === this.goalTarget) || retaliate ||
        (me.hp >= 2 && this.persona.aggression > 0.55 && o.carried >= 15);
      if (wantFight && this.rng.chance(swingP)) out.a = true;
    }
    // don't swing into a spawn-protected or shielded target only — if the only
    // nearby target is protected and no rock ahead, keep the button released
    out.b = this.decideAbility();
    return out;
  }

  // -------------------------------------------------------------------------
  private plan() {
    const w = this.w, me = this.me, g = w.grid;
    const tx = Math.floor(me.x), ty = Math.floor(me.y);
    const digCost = (k: number) =>
      k === T.Floor ? 1 : k === T.Soft ? 1 + MINER.digTime.soft * MINER.speed : k === T.Ore ? 1 + MINER.digTime.ore * MINER.speed : Infinity;
    const field = costField(g, tx, ty, digCost);
    this.field = field;
    const start = ty * g.w + tx;
    this.goalTarget = -1;

    const enemies = w.miners.filter((o) => o.id !== me.id && o.alive &&
      (o.x - me.x) ** 2 + (o.y - me.y) ** 2 <= PERCEPTION * PERCEPTION);
    const nearestEnemy = enemies.reduce<{ m: Miner | null; d: number }>((acc, o) => {
      const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
      return d < acc.d ? { m: o, d } : acc;
    }, { m: null, d: Infinity });

    // 1. ZONE — outside (or about to be) → go to center
    const sec = w.tick / 60;
    const futureR = w.zoneRadiusAt(sec + 8);
    const dzx = me.x - w.zone.cx, dzy = me.y - w.zone.cy;
    if (dzx * dzx + dzy * dzy > (futureR - 1.5) ** 2) {
      return this.setPath("zone", start, this.bestTile(field, (i) => {
        const x = (i % g.w) + 0.5, y = ((i / g.w) | 0) + 0.5;
        const d = Math.sqrt((x - w.zone.cx) ** 2 + (y - w.zone.cy) ** 2);
        return d < futureR - 3 ? 10 - d * 0.1 : -Infinity;
      }));
    }

    const endgame = w.secondsLeft < 28;
    const bankThreshold = endgame ? 6 : this.persona.greed;

    // 2. FLEE — low hp (or carrying a lot) with a threat close by
    if (nearestEnemy.m && nearestEnemy.d < 4.5 && !isProtected(w, me) &&
      (me.hp <= 1 || (me.carried >= bankThreshold && nearestEnemy.m.carried < me.carried && me.hp <= 2))) {
      this.goalTarget = nearestEnemy.m.id;
      const bank = w.nearestBank(me.x, me.y);
      return this.setPath("flee", start, bank.y * g.w + bank.x);
    }

    // 3. BANK
    if (me.carried >= bankThreshold || (me.carried > 0 && w.secondsLeft < 12)) {
      let best = -1, bd = Infinity;
      for (const b of w.banks) {
        const i = b.y * g.w + b.x;
        if (!w.inZone(b.x + 0.5, b.y + 0.5, 1)) continue;
        if (field.dist[i] < bd) { bd = field.dist[i]; best = i; }
      }
      if (best >= 0) return this.setPath("bank", start, best);
    }

    // 4. HUNT — juicy, reachable target, and we're healthy
    if (me.hp >= 2 && !endgame || me.hp >= 2 && this.persona.aggression > 0.6) {
      let bestM: Miner | null = null, bestS = -Infinity;
      for (const o of enemies) {
        if (isProtected(w, o)) continue;
        const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
        const s = o.carried * this.persona.aggression * 1.4 + (o.hp === 1 ? 12 : 0)
          + (o.id === w.leaderId() ? 6 : 0) - d * 2.2 - (me.hp < o.hp ? 8 : 0);
        if (s > bestS) { bestS = s; bestM = o; }
      }
      if (bestM && bestS > 15 - this.persona.aggression * 8) {
        this.goalTarget = bestM.id;
        return this.setPath("hunt", start, Math.floor(bestM.y) * g.w + Math.floor(bestM.x));
      }
    }

    // 5. LOOT — loose copper nearby
    let lootI = -1, lootS = -Infinity;
    for (const d of w.drops) {
      if (d.lockId === me.id && w.tick < d.lockUntil) continue;
      const i = Math.floor(d.y) * g.w + Math.floor(d.x);
      const c = field.dist[i];
      if (!isFinite(c) || c > 12) continue;
      const s = d.amount * 3 - c;
      if (s > lootS) { lootS = s; lootI = i; }
    }
    if (lootI >= 0 && lootS > 0) return this.setPath("loot", start, lootI);

    // 6. CRATE
    if (!me.ability) {
      let ci = -1, cd = Infinity;
      for (const c of w.crates) {
        const i = Math.floor(c.y) * g.w + Math.floor(c.x);
        if (field.dist[i] < cd && field.dist[i] < 16) { cd = field.dist[i]; ci = i; }
      }
      if (ci >= 0) return this.setPath("crate", start, ci);
    }

    // 7. MINE — best value per cost, inside the zone, slightly away from others
    const target = this.bestTile(field, (i) => {
      const k = g.tiles[i];
      const val = k === T.Ore ? g.ore[i] * 1.1 : k === T.Floor ? g.copper[i] : 0;
      if (val <= 0) return -Infinity;
      const x = (i % g.w) + 0.5, y = ((i / g.w) | 0) + 0.5;
      if (!w.inZone(x, y, 2)) return -Infinity;
      let crowd = 0;
      for (const o of w.miners) if (o.id !== me.id && o.alive && (o.x - x) ** 2 + (o.y - y) ** 2 < 9) crowd++;
      return (val * 10) / (field.dist[i] + 3) - crowd * 0.6 + this.rng.next() * 0.3;
    });
    if (target >= 0) return this.setPath("mine", start, target);
    this.goal = "idle"; this.path = [];
  }

  private bestTile(f: CostField, score: (i: number) => number): number {
    let best = -1, bs = -Infinity;
    for (let i = 0; i < f.dist.length; i++) {
      if (!isFinite(f.dist[i])) continue;
      const s = score(i);
      if (s > bs) { bs = s; best = i; }
    }
    return best;
  }

  private setPath(goal: GoalKind, start: number, goalIdx: number) {
    this.goal = goal;
    this.path = [];
    this.pathK = 0;
    if (goalIdx < 0 || !this.field) return;
    const f = this.field;
    const rev: number[] = [];
    let cur = goalIdx, guard = 0;
    while (cur !== start && cur >= 0 && guard++ < 4000) { rev.push(cur); cur = f.parent[cur]; }
    if (cur !== start) return; // unreachable
    rev.push(start);
    this.path = rev.reverse();
  }

  /** Steering vector toward the next path tile (null when done). */
  private followPath(): { x: number; y: number } | null {
    const me = this.me, g = this.w.grid;
    if (this.path.length === 0) return null;
    const cur = Math.floor(me.y) * g.w + Math.floor(me.x);
    // advance if we've reached any later path tile
    for (let k = this.path.length - 1; k > this.pathK; k--) if (this.path[k] === cur) { this.pathK = k; break; }
    const next = this.path[Math.min(this.pathK + 1, this.path.length - 1)];
    const nx = (next % g.w) + 0.5, ny = ((next / g.w) | 0) + 0.5;
    const dx = nx - me.x, dy = ny - me.y;
    const l = Math.sqrt(dx * dx + dy * dy);
    if (l < 0.08) return this.pathK >= this.path.length - 1 ? null : { x: 0, y: 0 };
    return { x: dx / l, y: dy / l };
  }

  private checkStuck() {
    const w = this.w, me = this.me;
    if (w.tick - this.lastPos.tick < 60) return;
    const moved = Math.abs(me.x - this.lastPos.x) + Math.abs(me.y - this.lastPos.y);
    const wantsMove = this.path.length > 1 && this.pathK < this.path.length - 1 && this.goal !== "bank";
    if (wantsMove && moved < 0.35 && w.tick >= this.stuckUntil) {
      this.stuckUntil = w.tick + 18;
      let dx = 0, dy = 0, l = 0;
      do { dx = this.rng.range(-1, 1); dy = this.rng.range(-1, 1); l = dx * dx + dy * dy; } while (l < 0.1 || l > 1);
      l = Math.sqrt(l);
      this.stuckDir = { x: dx / l, y: dy / l };
      this.nextPlan = w.tick + 19;
    }
    this.lastPos = { x: me.x, y: me.y, tick: w.tick };
  }

  /** Returns the B button state (edge-triggered by the sim). */
  private decideAbility(): boolean {
    const w = this.w, me = this.me;
    if (this.bHeld) { this.bHeld = false; return false; } // release after a press
    if (!me.ability || w.tick < me.abilityCdUntil) return false;
    if (!this.rng.chance(0.08 + this.persona.skill * 0.12)) return false; // reaction
    const A = ROYALE.abilities;
    let nearest: Miner | null = null, nd = Infinity, inFreeze = 0;
    for (const o of w.miners) {
      if (o.id === me.id || !o.alive) continue;
      const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
      if (d < nd) { nd = d; nearest = o; }
      if (d <= A.freeze.radius - 0.4 && !isProtected(w, o)) inFreeze++;
    }
    let press = false;
    switch (me.ability.id) {
      case "dash":
        press = (this.goal === "flee" && nd < 3) || (this.goal === "hunt" && nd > 2 && nd < 4)
          || (this.goal === "bank" && me.carried > 40 && nd < 4) || (this.goal === "zone" && !w.inZone(me.x, me.y));
        break;
      case "bomb":
        press = !!nearest && nd <= A.bomb.throwRange && nd > 1.2 && !isProtected(w, nearest) &&
          (this.goal === "hunt" || nearest.carried >= 8 || this.goal === "flee");
        break;
      case "magnet": {
        let n = 0;
        for (const d of w.drops) if ((d.x - me.x) ** 2 + (d.y - me.y) ** 2 < A.magnet.radius ** 2) n += d.amount;
        press = n >= 5;
        break;
      }
      case "shield":
        press = (nd < 2.5 && me.hp <= 2) || (this.goal === "bank" && me.carried > 30 && nd < 3);
        break;
      case "freeze":
        press = inFreeze >= 1 && (this.goal === "flee" || this.goal === "hunt" || inFreeze >= 2);
        break;
    }
    if (press) this.bHeld = true;
    return press;
  }
}
