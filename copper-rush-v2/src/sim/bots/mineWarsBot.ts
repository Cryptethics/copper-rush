// Mine Wars bot. Like the Royale bot it only ever produces the PlayerInput a
// human would send, and it only uses information a human on its team has:
// enemies are known only when the team can see them (vision radius, base,
// Prospector pings, Wanted), hidden veins only if the team discovered them or
// the bot is a Prospector. No speed or damage bonuses.
//
// Roles:
//   farmer  — mines the side corridors and the starter veins, deposits often
//   raider  — hunts enemies that carry a lot of copper, and enemy workers
//   guard   — defends the base and escorts the most loaded teammate
// Difficulty (tuning.MINE_WARS.bots) changes reaction time, re-plan rate,
// how full the pocket gets before depositing, and aggression.

import { mulberry32, type Rng } from "../core/rng";
import { T, type PlayerInput } from "../core/types";
import { costField, lineOfSight, type CostField } from "../world/grid";
import { isProtected, type Miner } from "../world/arena";
import { MINE_WARS, MINER, type ShopItem } from "../tuning";
import type { MineWarsSim } from "../modes/minewars";
import type { Vein } from "../world/mineWarsMap";

type Goal = "deposit" | "hunt" | "loot" | "mine" | "guard" | "shop" | "idle";

export class MineWarsBot {
  readonly id: number;
  private rng: Rng;
  goal: Goal = "idle";
  targetId = -1; // miner/worker being hunted
  targetVein = -1;
  private path: number[] = [];
  private pathK = 0;
  private nextPlan: number;
  private field: CostField | null = null;
  private lastPos = { x: 0, y: 0, tick: 0 };
  private stuckUntil = 0;
  private stuckDir = { x: 0, y: 0 };
  private bHeld = false;
  private shopList: ShopItem[];

  /** `canShop = false` for the human autopilot (purchases must go through the replay log). */
  constructor(private w: MineWarsSim, id: number, seed: number, private canShop = true) {
    this.id = id;
    this.rng = mulberry32(seed);
    this.nextPlan = 6 + (id % 6) * 3;
    const role = w.mw[id].role;
    this.shopList = role === "guard" ? ["turret", "pick", "hire"] : role === "raider" ? ["pick", "pick"] : ["pick", "hire", "cart"];
  }

  private get me(): Miner { return this.w.miners[this.id]; }
  private get st() { return this.w.mw[this.id]; }
  private get D() { return MINE_WARS.bots[this.st.difficulty]; }

  think(): PlayerInput {
    const w = this.w, me = this.me;
    const out: PlayerInput = { mx: 0, my: 0, a: false, b: false };
    if (!me.alive) { this.path = []; this.goal = "idle"; return out; }

    if (w.tick >= this.nextPlan) {
      this.plan();
      this.nextPlan = w.tick + this.D.plan + this.rng.int(6);
    }
    this.checkStuck();

    let mx = 0, my = 0;
    if (w.tick < this.stuckUntil) {
      mx = this.stuckDir.x; my = this.stuckDir.y; out.a = true;
    } else if (this.goal === "hunt") {
      const t = this.huntTarget();
      if (t) {
        const dx = t.x - me.x, dy = t.y - me.y, d = Math.sqrt(dx * dx + dy * dy) || 1;
        if (d < 3 && lineOfSight(w.grid, me.x, me.y, t.x, t.y)) { mx = dx / d; my = dy / d; }
        else { const s = this.followPath(); if (s) { mx = s.x; my = s.y; } }
        if (d < 0.8) { mx *= 0.2; my *= 0.2; }
      }
    } else if (this.goal === "mine" && this.atMiningSpot()) {
      // push into the vein and swing
      const v = w.veins[this.targetVein];
      const vt = this.closestVeinTile(v);
      if (vt) {
        const dx = vt.x - me.x, dy = vt.y - me.y, l = Math.sqrt(dx * dx + dy * dy) || 1;
        mx = dx / l; my = dy / l; out.a = true;
      }
    } else {
      const s = this.followPath();
      if (s) { mx = s.x; my = s.y; }
    }
    out.mx = mx; out.my = my;

    // dig through soft rock on the path
    const nextTile = this.path[this.pathK + 1];
    if (nextTile !== undefined && w.grid.tiles[nextTile] === T.Soft) {
      const nx = (nextTile % w.grid.w) + 0.5, ny = ((nextTile / w.grid.w) | 0) + 0.5;
      if ((nx - me.x) ** 2 + (ny - me.y) ** 2 < 1.7) out.a = true;
    }

    // combat: swing at visible enemies in reach (reaction-limited)
    const retaliate = w.tick - me.lastHurtTick < 120;
    for (const o of w.miners) {
      if (!o.alive || w.mw[o.id].team === this.st.team || isProtected(w, o)) continue;
      if (!w.minerVisibleTo(this.st.team, o)) continue;
      const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
      if (d > MINER.swingRange + MINER.radius) continue;
      const want = this.goal === "hunt" || retaliate || this.st.role !== "farmer" || o.carried > 30;
      if (want && this.rng.chance(this.D.reaction * 2.5)) out.a = true;
    }
    // workers / turrets in reach (raiders and guards break them)
    if (this.st.role !== "farmer" || this.goal === "hunt") {
      for (const wk of w.workers) {
        if (wk.team === this.st.team) continue;
        if ((wk.x - me.x) ** 2 + (wk.y - me.y) ** 2 <= (MINER.swingRange + 0.3) ** 2 && this.rng.chance(this.D.reaction * 2.5)) out.a = true;
      }
    }

    out.b = this.decideAbility();
    return out;
  }

  // -------------------------------------------------------------------------
  private plan() {
    const w = this.w, me = this.me, g = w.grid, st = this.st;
    const tx = Math.floor(me.x), ty = Math.floor(me.y);
    const soft = 1 + MINER.digTime.soft * MINER.speed;
    const field = costField(g, tx, ty, (k) => (k === T.Floor ? 1 : k === T.Soft ? soft : Infinity));
    this.field = field;
    const start = ty * g.w + tx;
    this.targetId = -1;
    const capFrac = me.carried / st.capacity;
    const base = w.bases[st.team];
    const smelterTile = Math.floor(base.smelter.y) * g.w + Math.floor(base.smelter.x);

    const enemies = w.miners.filter((o) => o.alive && w.mw[o.id].team !== st.team && w.minerVisibleTo(st.team, o));
    let threat: Miner | null = null, td = Infinity;
    for (const o of enemies) {
      const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
      if (d < td) { td = d; threat = o; }
    }

    // 1. DEPOSIT
    const late = w.secondsLeft < 30;
    const scared = !!threat && td < 5 && me.hp < me.maxHp * 0.45 && me.carried > 10;
    if (me.carried > 0 && (capFrac >= this.D.depositFrac || (late && me.carried >= 5) || scared || (w.secondsLeft < 12))) {
      return this.setPath("deposit", start, smelterTile);
    }

    // 2. SHOP (only in base, only with a healthy cushion of deposited copper)
    if (this.canShop && w.inBase(st.team, me.x, me.y) && w.secondsLeft > 150) {
      for (const item of this.shopList) {
        const price = w.shopPrice(this.id, item);
        if (price === null) continue;
        if (me.banked >= price * 1.6) {
          if (w.buy(this.id, item).ok) { this.shopList.splice(this.shopList.indexOf(item), 1); break; }
        }
      }
    }

    // 3. FIGHT
    const healthy = me.hp >= me.maxHp * 0.5;
    if (healthy && st.role !== "farmer") {
      let best: { id: number; tile: number } | null = null, bs = -Infinity;
      for (const o of enemies) {
        if (isProtected(w, o)) continue;
        const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
        let s = -d * 2;
        if (st.role === "raider") s += o.carried * 0.8 * (0.5 + this.D.aggression) + (w.mw[o.id].wanted ? 15 : 0) + (o.hp < o.maxHp * 0.4 ? 12 : 0);
        else { // guard: enemies near the base or near a loaded teammate
          const nearBase = Math.abs(o.x - base.smelter.x) < 16;
          const nearMate = w.miners.some((a) => a.alive && a.id !== me.id && w.mw[a.id].team === st.team && a.carried > 30 && (a.x - o.x) ** 2 + (a.y - o.y) ** 2 < 25);
          s += (nearBase ? 30 : 0) + (nearMate ? 18 : 0) + o.carried * 0.2;
        }
        if (s > bs) { bs = s; best = { id: o.id, tile: Math.floor(o.y) * g.w + Math.floor(o.x) }; }
      }
      if (st.role === "raider") {
        for (const wk of w.workers) {
          if (wk.team === st.team || !w.teamSees(st.team, wk.x, wk.y)) continue;
          const d = Math.sqrt((wk.x - me.x) ** 2 + (wk.y - me.y) ** 2);
          const s = wk.load * 0.6 + 14 - d * 2;
          if (s > bs) { bs = s; best = { id: wk.id, tile: Math.floor(wk.y) * g.w + Math.floor(wk.x) }; }
        }
      }
      const bar = st.role === "raider" ? 18 - this.D.aggression * 14 : 10;
      if (best && bs > bar && isFinite(field.dist[best.tile])) {
        this.targetId = best.id;
        return this.setPath("hunt", start, best.tile);
      }
    }
    // farmers (and anyone hurt recently) fight back when cornered
    if (threat && td < 2.2 && w.tick - me.lastHurtTick < 90 && me.hp > me.maxHp * 0.3) {
      this.targetId = threat.id;
      return this.setPath("hunt", start, Math.floor(threat.y) * g.w + Math.floor(threat.x));
    }

    // 4. LOOT: visible loose copper close by, if the pocket has room
    if (capFrac < 0.9) {
      let li = -1, ls = -Infinity;
      for (const d of w.drops) {
        if (d.lockId === me.id && w.tick < d.lockUntil) continue;
        if (!w.teamSees(st.team, d.x, d.y)) continue;
        const i = Math.floor(d.y) * g.w + Math.floor(d.x);
        const c = field.dist[i];
        if (!isFinite(c) || c > 14) continue;
        const s = d.amount * 2 - c;
        if (s > ls) { ls = s; li = i; }
      }
      if (li >= 0 && ls > 0) return this.setPath("loot", start, li);
    }

    // 5. GUARD duty: hang around the base front when nothing else to do (part of the time)
    // 6. MINE
    let bestV: Vein | null = null, bestTile = -1, bv = -Infinity;
    for (const v of w.veins) {
      if (v.reserve <= 0 || !w.veinKnownTo(v, this.id)) continue;
      const spot = this.bestSpot(v, field);
      if (spot < 0) continue;
      const c = field.dist[spot];
      let value = Math.min(v.reserve, 60) * (v.kind === "coop" ? 1.3 : 1);
      if (v.kind === "coop") {
        const mates = w.miners.filter((a) => a.alive && a.id !== me.id && w.mw[a.id].team === st.team && (a.x - v.x) ** 2 + (a.y - v.y) ** 2 < 9).length;
        if (mates > 0) value *= 2.4;
      }
      // role preferences: farmers like the safe side, guards stay close to home
      const homeDist = Math.abs(v.x - base.smelter.x);
      if (st.role === "farmer" && (v.kind === "small" || v.kind === "starter")) value *= 1.4;
      if (st.role === "guard") value *= homeDist < 20 ? 1.6 : 0.6;
      // avoid veins where visible enemies are
      let danger = 0;
      for (const o of enemies) if ((o.x - v.x) ** 2 + (o.y - v.y) ** 2 < 25) danger++;
      const s = (value * 10) / (c + 8) - danger * (6 - this.D.aggression * 4) + this.rng.next() * 0.4
        - w.miners.filter((a) => a.alive && a.id !== me.id && w.mw[a.id].team === st.team && v.kind !== "coop" && (a.x - v.x) ** 2 + (a.y - v.y) ** 2 < 6).length * 3;
      if (s > bv) { bv = s; bestV = v; bestTile = spot; }
    }
    if (bestV) {
      this.targetVein = bestV.id;
      return this.setPath("mine", start, bestTile);
    }
    if (me.carried > 0) return this.setPath("deposit", start, smelterTile);
    this.goal = "idle"; this.path = [];
  }

  /** Reachable floor/soft tile next to a vein with the lowest path cost. */
  private bestSpot(v: Vein, f: CostField): number {
    const g = this.w.grid;
    let best = -1, bd = Infinity;
    for (const t of v.tiles) {
      const x = t % g.w, y = (t / g.w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const i = (y + dy) * g.w + x + dx;
        const k = g.tiles[i];
        if (k !== T.Floor && k !== T.Soft) continue;
        if (f.dist[i] < bd) { bd = f.dist[i]; best = i; }
      }
    }
    return isFinite(bd) ? best : -1;
  }

  private atMiningSpot() {
    if (this.targetVein < 0) return false;
    const v = this.w.veins[this.targetVein];
    if (!v || v.reserve <= 0) { this.nextPlan = this.w.tick; return false; }
    const vt = this.closestVeinTile(v);
    if (!vt) return false;
    const me = this.me;
    return Math.abs(vt.x - me.x) + Math.abs(vt.y - me.y) < 1.35;
  }

  private closestVeinTile(v: Vein) {
    const me = this.me, g = this.w.grid;
    let best: { x: number; y: number } | null = null, bd = Infinity;
    for (const t of v.tiles) {
      if (g.tiles[t] !== T.Vein) continue;
      const x = (t % g.w) + 0.5, y = ((t / g.w) | 0) + 0.5;
      const d = (x - me.x) ** 2 + (y - me.y) ** 2;
      if (d < bd) { bd = d; best = { x, y }; }
    }
    return best;
  }

  private huntTarget(): { x: number; y: number } | null {
    const w = this.w;
    if (this.targetId < 0) return null;
    if (this.targetId < w.miners.length) {
      const o = w.miners[this.targetId];
      if (!o.alive || !w.minerVisibleTo(this.st.team, o)) { this.nextPlan = w.tick; return null; }
      return o;
    }
    const wk = w.workers.find((x) => x.id === this.targetId);
    if (!wk) { this.nextPlan = w.tick; return null; }
    return wk;
  }

  private setPath(goal: Goal, start: number, goalIdx: number) {
    this.goal = goal;
    this.path = [];
    this.pathK = 0;
    if (goalIdx < 0 || !this.field) return;
    const f = this.field;
    const rev: number[] = [];
    let cur = goalIdx, guard = 0;
    while (cur !== start && cur >= 0 && guard++ < 5000) { rev.push(cur); cur = f.parent[cur]; }
    if (cur !== start) return;
    rev.push(start);
    this.path = rev.reverse();
  }

  private followPath(): { x: number; y: number } | null {
    const me = this.me, g = this.w.grid;
    if (this.path.length === 0) return null;
    const cur = Math.floor(me.y) * g.w + Math.floor(me.x);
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
    const wantsMove = this.path.length > 1 && this.pathK < this.path.length - 1 && this.goal !== "deposit";
    if (wantsMove && moved < 0.35 && w.tick >= this.stuckUntil && !(this.goal === "mine" && this.atMiningSpot())) {
      this.stuckUntil = w.tick + 18;
      let dx = 0, dy = 0, l = 0;
      do { dx = this.rng.range(-1, 1); dy = this.rng.range(-1, 1); l = dx * dx + dy * dy; } while (l < 0.1 || l > 1);
      l = Math.sqrt(l);
      this.stuckDir = { x: dx / l, y: dy / l };
      this.nextPlan = w.tick + 19;
    }
    this.lastPos = { x: me.x, y: me.y, tick: w.tick };
  }

  private decideAbility(): boolean {
    const w = this.w, me = this.me, st = this.st;
    if (this.bHeld) { this.bHeld = false; return false; }
    if (w.tick < st.abilityReady) return false;
    if (!this.rng.chance(this.D.reaction)) return false;
    let nearest: Miner | null = null, nd = Infinity;
    for (const o of w.miners) {
      if (!o.alive || w.mw[o.id].team === st.team || !w.minerVisibleTo(st.team, o)) continue;
      const d = Math.sqrt((o.x - me.x) ** 2 + (o.y - me.y) ** 2);
      if (d < nd) { nd = d; nearest = o; }
    }
    const A = MINE_WARS.abilities;
    let press = false;
    switch (st.prof) {
      case "sapper": press = !!nearest && nd <= A.sapper.throwRange && nd > 1 && !isProtected(w, nearest); break;
      case "hauler": press = (this.goal === "deposit" && me.carried > st.capacity * 0.4) || (nd < 3 && me.hp < me.maxHp * 0.5); break;
      case "guard": {
        const mates = w.miners.filter((a) => a.alive && w.mw[a.id].team === st.team && (a.x - me.x) ** 2 + (a.y - me.y) ** 2 <= A.guard.radius ** 2).length;
        press = nd < 3.5 && (mates >= 2 || me.hp < me.maxHp * 0.6);
        break;
      }
      case "prospector": press = this.goal === "mine" || nd < 9; break;
    }
    if (press) this.bHeld = true;
    return press;
  }
}
