// Copper Royale — 6 miners, 3 minutes, one mine.
// Copper you pick up is CARRIED (can be knocked out of you); copper delivered
// to a minecart is BANKED (safe). Highest banked copper wins.
//
// Designed to run unchanged on an authoritative server: the only inputs are
// PlayerInput per human slot; bots are driven by the same input interface
// (src/sim/bots/royaleBot.ts). Copper is conserved: see `ledgerCheck()`.

import { deriveSeed, mulberry32, type Rng } from "../core/rng";
import { T, ticks, type PlayerInput, type SimEvent, NO_INPUT } from "../core/types";
import { type Grid, isSolid, floodReach } from "../world/grid";
import { generateCave, carveTunnel } from "../world/mapgen";
import {
  type ArenaWorld, type Miner, type SwingTarget, collectNear, explodeTiles, giveAbility, isProtected,
  magnetPull, makeMiner, moveMiner, scatterDrops, swing, updateDrops, useAbility, worldCopper,
} from "../world/arena";
import { ROYALE, MINER, type AbilityId } from "../tuning";
import { RoyaleBot } from "../bots/royaleBot";

export interface RoyaleConfig {
  seed: number;
  /** number of human-controlled slots (0 = all bots, used by tests/soak) */
  humans?: number;
  names?: string[];
  matchSeconds?: number;
}

export const MINER_COLORS = [0xffb547, 0x4fc3ff, 0xff5d73, 0x8cff6a, 0xc28bff, 0xffe45c];
const BOT_NAMES = ["Rusty", "Pickles", "Dynamo", "Nugget", "Shale", "Ferro", "Cobble", "Quartz"];

// 12 unit directions (no trig at runtime → deterministic everywhere)
const RING = [
  [1, 0], [0.866, 0.5], [0.5, 0.866], [0, 1], [-0.5, 0.866], [-0.866, 0.5],
  [-1, 0], [-0.866, -0.5], [-0.5, -0.866], [0, -1], [0.5, -0.866], [0.866, -0.5],
];

export interface Bank { x: number; y: number }
export interface Crate { id: number; x: number; y: number; ability: AbilityId }

export class RoyaleSim implements ArenaWorld {
  readonly mode = "royale" as const;
  readonly cfg: RoyaleConfig;
  grid: Grid;
  rng: Rng;
  tick = 0;
  events: SimEvent[] = [];
  miners: Miner[] = [];
  drops: ArenaWorld["drops"] = [];
  bombs: ArenaWorld["bombs"] = [];
  nextId = 100;
  ledger = { spawned: 0, burned: 0 };
  dropLifetime = ROYALE.dropLifetime;

  banks: Bank[] = [];
  crates: Crate[] = [];
  zone = { cx: 20, cy: 20, r0: 30, r: 30, phase: 0 };
  readonly matchTicks: number;
  over = false;
  surge = false;
  bots: RoyaleBot[] = [];
  humans: number;
  private bankAcc = new Map<number, number>();
  private lastZoneDmg = new Map<number, number>();
  private nextCrateTick: number;
  private nextOreTick: number;

  constructor(cfg: RoyaleConfig) {
    this.cfg = cfg;
    this.humans = cfg.humans ?? 1;
    this.matchTicks = ticks(cfg.matchSeconds ?? ROYALE.matchSeconds);
    this.rng = mulberry32(deriveSeed(cfg.seed, 777));
    const W = ROYALE.mapW, H = ROYALE.mapH, cx = (W / 2) | 0, cy = (H / 2) | 0;

    // banks: center + two on a random diagonal
    const r = this.rng.pick([0, 1, 2, 3]);
    const bankDir = [[1, 1], [1, -1], [-1, 1], [-1, -1]][r];
    this.banks = [
      { x: cx, y: cy },
      { x: cx + bankDir[0] * 10, y: cy + bankDir[1] * 9 },
      { x: cx - bankDir[0] * 10, y: cy - bankDir[1] * 9 },
    ];
    // spawns on a ring, every other ring slot, rotated by seed
    const rot = this.rng.int(12);
    const spawns: { x: number; y: number }[] = [];
    for (let i = 0; i < ROYALE.players; i++) {
      const [dx, dy] = RING[(rot + i * 2) % 12];
      spawns.push({ x: Math.round(cx + dx * 15), y: Math.round(cy + dy * 15) });
    }

    this.grid = generateCave(this.rng, {
      w: W, h: H, openness: 0.5, hardRatio: 0.07, oreChance: 0.17, oreAmount: [3, 6], floorCopper: 0.22,
      keepOpen: [{ x: cx, y: cy, r: 2 }, ...this.banks.slice(1).map((b) => ({ ...b, r: 2 })), ...spawns.map((s) => ({ ...s, r: 1 }))],
      connectFloor: true,
    });
    // guaranteed walkable routes: every bank ↔ center, every spawn → nearest bank
    for (const b of this.banks.slice(1)) carveTunnel(this.grid, b.x, b.y, cx, cy, this.rng.chance(0.5));
    for (const s of spawns) {
      const nb = this.nearestBank(s.x + 0.5, s.y + 0.5);
      carveTunnel(this.grid, s.x, s.y, nb.x, nb.y, this.rng.chance(0.5));
    }
    for (const b of this.banks) { const i = b.y * W + b.x; this.grid.copper[i] = 0; }

    const g = this.grid;
    for (let i = 0; i < g.tiles.length; i++) this.ledger.spawned += g.copper[i] + g.ore[i];

    this.zone = { cx: cx + 0.5, cy: cy + 0.5, r0: Math.sqrt(cx * cx + cy * cy) + 1, r: 0, phase: 0 };
    this.zone.r = this.zone.r0;

    const names = cfg.names || [];
    const botNames = this.rng.shuffle([...BOT_NAMES]);
    for (let i = 0; i < ROYALE.players; i++) {
      const isBot = i >= this.humans;
      const name = isBot ? botNames[i] : (names[i] || (i === 0 ? "You" : `Player ${i + 1}`));
      const m = makeMiner(i, name, spawns[i].x + 0.5, spawns[i].y + 0.5, ROYALE.hp, MINER_COLORS[i], isBot);
      m.invulnUntil = ticks(ROYALE.spawnShield);
      this.miners.push(m);
      if (isBot) this.bots.push(new RoyaleBot(this, m.id, deriveSeed(cfg.seed, 1000 + i), i - this.humans));
    }
    this.nextCrateTick = ticks(4);
    this.nextOreTick = ticks(ROYALE.oreRespawnEvery);
    for (let i = 0; i < 2; i++) this.spawnCrate();
    this.events.push({ k: "toast", text: "COPPER ROYALE", sub: "Bank the most copper in 3:00", color: "#ffcf7a" });
  }

  // ---------------------------------------------------------------------------
  get secondsLeft() { return Math.max(0, (this.matchTicks - this.tick) / 60); }
  get human() { return this.miners[0]; }

  zoneRadiusAt(sec: number) {
    let r = this.zone.r0;
    for (const [start, dur, frac] of ROYALE.zone.phases) {
      const target = this.zone.r0 * frac;
      if (sec < start) break;
      const p = Math.min(1, (sec - start) / dur);
      r = r + (target - r) * p;
    }
    return r;
  }

  inZone(x: number, y: number, margin = 0) {
    const dx = x - this.zone.cx, dy = y - this.zone.cy;
    return dx * dx + dy * dy <= (this.zone.r - margin) * (this.zone.r - margin);
  }

  nearestBank(x: number, y: number): Bank {
    let best = this.banks[0], bd = Infinity;
    for (const b of this.banks) {
      const d = (b.x + 0.5 - x) ** 2 + (b.y + 0.5 - y) ** 2;
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  /** current bank leader id (most banked, > 0), or -1 */
  leaderId(): number {
    let id = -1, best = 0;
    for (const m of this.miners) if (m.banked > best) { best = m.banked; id = m.id; }
    return id;
  }

  standings() {
    return [...this.miners].sort((a, b) => b.banked - a.banked || b.kos - a.kos || a.deaths - b.deaths || a.id - b.id);
  }

  // ---------------------------------------------------------------------------
  step(inputs: PlayerInput[]) {
    this.events = [];
    if (this.over) return;
    this.tick++;
    const sec = this.tick / 60;

    // zone
    const phaseIdx = ROYALE.zone.phases.findIndex(([s, d]) => sec >= s && sec < s + d);
    if (phaseIdx >= 0 && phaseIdx + 1 !== this.zone.phase) {
      this.zone.phase = phaseIdx + 1;
      this.events.push({ k: "zone", phase: this.zone.phase });
      this.events.push({ k: "toast", text: "GAS IS CLOSING IN", sub: "Stay inside the safe zone", color: "#7dff9a" });
    }
    this.zone.r = this.zoneRadiusAt(sec);
    const wasSurge = this.surge;
    this.surge = this.secondsLeft <= ROYALE.surgeSeconds;
    if (this.surge && !wasSurge) {
      this.events.push({ k: "frenzy" });
      this.events.push({ k: "toast", text: "COPPER SURGE", sub: "Copper counts double — bank it!", color: "#ff8a3d" });
    }

    // inputs: humans from the caller, bots from their brains
    const all: PlayerInput[] = new Array(this.miners.length);
    for (let i = 0; i < this.humans; i++) all[i] = inputs[i] ?? NO_INPUT;
    for (const b of this.bots) all[b.id] = b.think();

    for (const m of this.miners) {
      const inp = all[m.id];
      if (!m.alive) { m.prevA = inp.a; m.prevB = inp.b; continue; }
      const enemies = this.targetsFor(m);
      if (inp.b && !m.prevB) {
        const used = useAbility(this, m, inp, enemies, { freeze: (x, y, r, by) => this.freezeAt(x, y, r, by) });
        if (used) m.invulnUntil = Math.min(m.invulnUntil, this.tick); // acting ends spawn protection
      }
      if (inp.a) {
        const hit = swing(this, m, enemies);
        if (m.swingTick === this.tick) m.invulnUntil = Math.min(m.invulnUntil, this.tick);
        if (hit) this.hitMiner(m, this.miners[hit.id], ROYALE.hitDropFrac, ROYALE.hitKnockback, true);
      }
      m.prevA = inp.a; m.prevB = inp.b;
      m.speedMul = this.carrySpeed(m.carried);
      moveMiner(this, m, inp);
    }

    this.updateBombs();
    updateDrops(this);
    for (const m of this.miners) {
      if (!m.alive) continue;
      if (this.tick < m.magnetUntil) magnetPull(this, m, ROYALE.abilities.magnet.radius);
      collectNear(this, m, m.pickupR, 1, (amount, x, y) => {
        let gain = amount;
        if (this.surge) { gain = amount * 2; this.ledger.spawned += amount; }
        m.carried += gain;
        if (m.carried > m.maxCarried) m.maxCarried = m.carried;
        this.events.push({ k: "copper", x, y, amount: gain, by: m.id });
      });
      this.pickupCrates(m);
      this.updateBanking(m);
      this.updateZoneDamage(m);
      this.updateRegen(m);
    }
    this.updateRespawns();
    this.updateSpawners();

    if (this.tick >= this.matchTicks) {
      this.over = true;
      // carried copper at the final whistle is lost (it was never banked)
      for (const m of this.miners) { this.ledger.burned += m.carried; m.carried = 0; }
      this.events.push({ k: "end", reason: "time" });
    }
  }

  private carrySpeed(c: number) {
    for (const [min, mul] of ROYALE.carrySlow) if (c >= min) return mul;
    return 1;
  }

  targetsFor(m: Miner): SwingTarget[] {
    const t: SwingTarget[] = [];
    for (const o of this.miners) if (o.id !== m.id && o.alive) t.push({ id: o.id, x: o.x, y: o.y, r: MINER.radius });
    return t;
  }

  /** Damage + stun + knockback + copper knocked out. */
  hitMiner(att: Miner | null, v: Miner, dropFrac: number, knock: number, stun: boolean,
    origin?: { x: number; y: number }) {
    if (!v.alive) return;
    if (isProtected(this, v)) {
      this.events.push({ k: "shieldBlock", x: v.x, y: v.y, id: v.id });
      return;
    }
    const by = att ? att.id : -1;
    v.hp -= ROYALE.hitDamage;
    v.lastHurtTick = this.tick;
    this.bankAcc.set(v.id, 0);
    if (stun && this.tick >= v.stunImmuneUntil) {
      v.stunUntil = this.tick + ticks(ROYALE.hitStun);
      v.stunImmuneUntil = v.stunUntil + ticks(ROYALE.stunImmunity);
    }
    const from = origin || att;
    if (from) {
      const dx = v.x - from.x, dy = v.y - from.y, l = Math.sqrt(dx * dx + dy * dy) || 1;
      v.vx = (dx / l) * knock; v.vy = (dy / l) * knock;
    }
    if (v.hp <= 0) return this.knockOut(att, v);
    let frac = dropFrac;
    if (att && v.id === this.leaderId()) frac += ROYALE.leaderBountyBonus;
    const n = v.carried > 0 ? Math.max(ROYALE.hitDropMin, Math.floor(v.carried * frac)) : 0;
    v.carried -= n;
    scatterDrops(this, v.x, v.y, n, v.id, ROYALE.dropPickupDelayForVictim);
    this.events.push({ k: "hit", x: v.x, y: v.y, target: v.id, by, dropped: n });
  }

  knockOut(att: Miner | null, v: Miner) {
    const dropped = Math.floor(v.carried * ROYALE.koDropFrac);
    const burned = v.carried - dropped;
    this.ledger.burned += burned;
    v.carried = 0;
    scatterDrops(this, v.x, v.y, dropped, v.id, 99);
    v.alive = false;
    v.hp = 0;
    v.deaths++;
    v.ability = null;
    v.respawnTick = this.tick + ticks(ROYALE.respawnDelay);
    v.vx = v.vy = 0; v.magnetUntil = 0; v.shieldUntil = 0; v.dashUntil = 0;
    if (att) att.kos++;
    this.events.push({ k: "ko", x: v.x, y: v.y, target: v.id, by: att ? att.id : -1, dropped });
  }

  private freezeAt(x: number, y: number, r: number, by: number) {
    for (const o of this.miners) {
      if (o.id === by || !o.alive) continue;
      if ((o.x - x) ** 2 + (o.y - y) ** 2 > r * r) continue;
      if (isProtected(this, o)) { this.events.push({ k: "shieldBlock", x: o.x, y: o.y, id: o.id }); continue; }
      o.frozenUntil = this.tick + ticks(ROYALE.abilities.freeze.duration);
      o.stunImmuneUntil = o.frozenUntil + ticks(ROYALE.stunImmunity);
      this.bankAcc.set(o.id, 0);
    }
  }

  private updateBombs() {
    const A = ROYALE.abilities.bomb;
    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const b = this.bombs[i];
      if (this.tick < b.fuseTick) continue;
      this.bombs.splice(i, 1);
      explodeTiles(this, b.x, b.y, b.radius, b.owner);
      const owner = this.miners[b.owner];
      for (const m of this.miners) {
        if (!m.alive) continue;
        const d2 = (m.x - b.x) ** 2 + (m.y - b.y) ** 2;
        if (d2 > b.radius * b.radius) continue;
        if (m.id === b.owner) {
          const l = Math.sqrt(d2) || 1;
          m.vx = ((m.x - b.x) / l) * A.knock * 0.6; m.vy = ((m.y - b.y) / l) * A.knock * 0.6;
          continue;
        }
        // knock away from the blast center; KO credit goes to the thrower
        this.hitMiner(owner, m, A.dropFrac, A.knock, true, { x: b.x, y: b.y });
      }
    }
  }

  private pickupCrates(m: Miner) {
    for (let i = this.crates.length - 1; i >= 0; i--) {
      const c = this.crates[i];
      if ((c.x - m.x) ** 2 + (c.y - m.y) ** 2 > 0.6 * 0.6) continue;
      if (m.ability && m.ability.id !== c.ability) continue; // one slot: walk past if holding another
      this.crates.splice(i, 1);
      giveAbility(m, c.ability);
      this.events.push({ k: "pickupAbility", x: c.x, y: c.y, ability: c.ability, by: m.id });
    }
  }

  private updateBanking(m: Miner) {
    m.bankingUntil = 0;
    if (m.carried <= 0 || this.tick < m.stunUntil || this.tick < m.frozenUntil) return;
    const b = this.banks.find((b) => (b.x + 0.5 - m.x) ** 2 + (b.y + 0.5 - m.y) ** 2 <= ROYALE.bankRadius ** 2);
    if (!b) { this.bankAcc.set(m.id, 0); return; }
    m.bankingUntil = this.tick + 2;
    let acc = (this.bankAcc.get(m.id) || 0) + ROYALE.bankRatePerSec / 60;
    let moved = 0;
    while (acc >= 1 && m.carried > 0) { acc -= 1; m.carried--; m.banked++; moved++; }
    this.bankAcc.set(m.id, acc);
    if (moved > 0) this.events.push({ k: "bank", x: b.x + 0.5, y: b.y + 0.5, amount: moved, by: m.id });
  }

  private updateZoneDamage(m: Miner) {
    if (this.inZone(m.x, m.y)) return;
    const last = this.lastZoneDmg.get(m.id) ?? -9999;
    if (this.tick - last < ticks(ROYALE.zone.damageEvery)) return;
    this.lastZoneDmg.set(m.id, this.tick);
    if (this.tick < m.invulnUntil) return;
    m.hp -= 1;
    m.lastHurtTick = this.tick;
    this.events.push({ k: "hurt", x: m.x, y: m.y, id: m.id });
    if (m.hp <= 0) this.knockOut(null, m);
  }

  private updateRegen(m: Miner) {
    if (m.hp >= m.maxHp) return;
    if (this.tick - m.lastHurtTick < ticks(ROYALE.regenAfter)) return;
    if (this.tick - m.lastRegenTick < ticks(ROYALE.regenEvery)) return;
    m.lastRegenTick = this.tick;
    m.hp++;
  }

  private updateRespawns() {
    for (const m of this.miners) {
      if (m.alive || this.tick < m.respawnTick) continue;
      const p = this.pickRespawn(m.id);
      m.x = p.x + 0.5; m.y = p.y + 0.5;
      m.alive = true; m.hp = m.maxHp; m.vx = m.vy = 0;
      m.stunUntil = 0; m.frozenUntil = 0;
      m.invulnUntil = this.tick + ticks(ROYALE.spawnShield);
      m.lastHurtTick = this.tick;
      this.events.push({ k: "respawn", x: m.x, y: m.y, id: m.id });
    }
  }

  /** Respawn far from living enemies, inside the zone, on reachable floor. */
  pickRespawn(id: number): { x: number; y: number } {
    const g = this.grid;
    const reach = floodReach(g, this.banks[0].x, this.banks[0].y, (k) => k === T.Floor);
    let best = { x: this.banks[0].x, y: this.banks[0].y }, bestScore = -Infinity;
    for (let s = 0; s < 40; s++) {
      const x = 1 + this.rng.int(g.w - 2), y = 1 + this.rng.int(g.h - 2);
      const i = y * g.w + x;
      if (!reach[i] || isSolid(g, x, y)) continue;
      if (!this.inZone(x + 0.5, y + 0.5, 2)) continue;
      let minD = Infinity;
      for (const o of this.miners) {
        if (o.id === id || !o.alive) continue;
        minD = Math.min(minD, Math.sqrt((o.x - x - 0.5) ** 2 + (o.y - y - 0.5) ** 2));
      }
      const bankD = Math.sqrt((this.nearestBank(x, y).x - x) ** 2 + (this.nearestBank(x, y).y - y) ** 2);
      const score = Math.min(minD, 12) - bankD * 0.15; // far from enemies, not too far from a bank
      if (score > bestScore) { bestScore = score; best = { x, y }; }
    }
    return best;
  }

  private spawnCrate() {
    const g = this.grid;
    for (let tries = 0; tries < 30; tries++) {
      const x = 1 + this.rng.int(g.w - 2), y = 1 + this.rng.int(g.h - 2);
      if (isSolid(g, x, y) || !this.inZone(x + 0.5, y + 0.5, 3)) continue;
      if (this.miners.some((m) => m.alive && Math.abs(m.x - x) + Math.abs(m.y - y) < 4)) continue;
      const roll = this.rng.next();
      const ability: AbilityId = roll < 0.25 ? "dash" : roll < 0.45 ? "bomb" : roll < 0.65 ? "magnet" : roll < 0.85 ? "shield" : "freeze";
      this.crates.push({ id: this.nextId++, x: x + 0.5, y: y + 0.5, ability });
      return;
    }
  }

  private updateSpawners() {
    if (this.tick >= this.nextCrateTick) {
      this.nextCrateTick = this.tick + ticks(ROYALE.crateEvery);
      // crates outside the zone are lost to the gas
      this.crates = this.crates.filter((c) => this.inZone(c.x, c.y));
      if (this.crates.length < ROYALE.maxCrates) this.spawnCrate();
    }
    if (this.tick >= this.nextOreTick) {
      this.nextOreTick = this.tick + ticks(ROYALE.oreRespawnEvery);
      const g = this.grid;
      for (let tries = 0; tries < 30; tries++) {
        const x = 1 + this.rng.int(g.w - 2), y = 1 + this.rng.int(g.h - 2);
        const i = y * g.w + x;
        if (g.tiles[i] !== T.Soft || !this.inZone(x + 0.5, y + 0.5, 1)) continue;
        const amount = 3 + this.rng.int(3);
        g.tiles[i] = T.Ore; g.ore[i] = amount; g.dmg[i] = 0; g.dirty.push(i);
        this.ledger.spawned += amount;
        break;
      }
    }
  }

  /** Copper conservation: everything spawned is somewhere or was burned. */
  ledgerCheck() {
    const carried = this.miners.reduce((s, m) => s + m.carried, 0);
    const banked = this.miners.reduce((s, m) => s + m.banked, 0);
    const inWorld = worldCopper(this);
    return { spawned: this.ledger.spawned, accounted: inWorld + carried + banked + this.ledger.burned, inWorld, carried, banked, burned: this.ledger.burned };
  }

  results() {
    return this.standings().map((m, i) => ({
      rank: i + 1, id: m.id, name: m.name, isBot: m.isBot, banked: m.banked, kos: m.kos, deaths: m.deaths,
      maxCarried: m.maxCarried, color: m.color,
    }));
  }
}
