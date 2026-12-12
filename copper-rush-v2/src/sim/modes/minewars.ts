// Mine Wars — 3 v 3 team PvP. Miners dig copper out of veins (CARRIED),
// deliver it to their team's Smelter (DEPOSITED, safe, decides the winner)
// or spend deposited copper in the base shop (INVESTED → the war chest).
// The winning team takes the war chest, split by how much each member
// deposited.
//
// The golden rule (tested on thousands of ticks of bot-only matches):
//   veins + carried + deposited + floor drops + war chest + cart/hired loads
//   + chest shares paid out  ===  MINE_WARS.totalCopper   at every tick.
// Nothing in this file creates or destroys copper; it only moves it.
//
// Deterministic: all randomness from the seeded rng, no clock, no Math.random.

import { deriveSeed, mulberry32, type Rng } from "../core/rng";
import { DT, T, ticks, NO_INPUT, type PlayerInput, type SimEvent } from "../core/types";
import { type Grid, bfsNextStep, idx, inBounds, isSolid, setTile, tileAt } from "../world/grid";
import { moveBox } from "../world/movement";
import {
  type ArenaWorld, type Drop, type Miner, type SwingTarget, breakTile, isProtected, makeMiner, moveMiner, swing,
} from "../world/arena";
import { generateMineWarsMap, veinAtTile, type Base, type Vein } from "../world/mineWarsMap";
import {
  MINE_WARS, MINER, PROFESSIONS, type BotDifficulty, type BotRole, type Profession, type ShopItem,
} from "../tuning";
import { MineWarsBot } from "../bots/mineWarsBot";

export interface MineWarsConfig {
  seed: number;
  /** human-controlled slots (0 = bots only). Humans take ids 0..humans-1 (team 0 first). */
  humans?: number;
  /** profession per miner id; missing entries are picked for bots by the seed */
  professions?: (Profession | undefined)[];
  /** bot role per miner id; missing entries are assigned by the seed */
  roles?: (BotRole | undefined)[];
  difficulty?: BotDifficulty | BotDifficulty[];
  names?: string[];
  matchSeconds?: number;
}

/** Per-miner Mine Wars state (the shared Miner struct stays mode-agnostic). */
export interface MWState {
  team: number;
  prof: Profession;
  role: BotRole | null;
  difficulty: BotDifficulty;
  pickLvl: number;
  capacity: number;
  streak: number;
  wanted: boolean;
  abilityReady: number; // tick when the profession ability is ready again
  sprintUntil: number;
  auraUntil: number; // Guard group shield on this miner (damage taken x0.5)
  invested: number;
  chestShare: number;
  depositedTotal: number; // lifetime copper delivered (stats)
  kos: number;
  lastVeinTick: number; // render: digging a vein
}

export type WorkerKind = "cart" | "hire";
export interface Worker {
  id: number; kind: WorkerKind; owner: number; team: number;
  x: number; y: number; fx: number;
  hp: number; maxHp: number;
  load: number; capacity: number;
  state: "toVein" | "dig" | "toSmelter";
  veinId: number;
  target: number; // tile index the worker walks to
  stuck: number;
  moving: boolean;
}

export interface Turret {
  id: number; team: number; owner: number; slot: number;
  x: number; y: number; hp: number; maxHp: number;
  nextShot: number; aimX: number; aimY: number; lastShot: number;
}

export interface Dynamite {
  id: number; owner: number; team: number;
  x: number; y: number; sx: number; sy: number;
  throwTick: number; fuseTick: number;
}

export interface Ping { team: number; x: number; y: number; r: number; until: number; by: number }

export const TEAM_COLORS = [
  [0x4fc3ff, 0x5ce0c6, 0x8f9dff], // team 0 — blue family
  [0xff5d73, 0xff9a4a, 0xff6ad5], // team 1 — red family
];
export const TEAM_NAMES = ["Blue", "Red"];
const BOT_NAMES = ["Rusty", "Pickles", "Dynamo", "Nugget", "Shale", "Ferro", "Cobble", "Quartz", "Bismuth", "Pyrite"];

export interface ShopResult { ok: boolean; reason?: string }

export class MineWarsSim implements ArenaWorld {
  readonly mode = "minewars" as const;
  readonly cfg: MineWarsConfig;
  grid: Grid;
  rng: Rng;
  tick = 0;
  events: SimEvent[] = [];
  miners: Miner[] = [];
  mw: MWState[] = [];
  drops: Drop[] = [];
  bombs: ArenaWorld["bombs"] = []; // unused (dynamite has its own list)
  nextId = 1000;
  ledger = { spawned: 0, burned: 0 }; // stays 0/0 in this mode: nothing is created or burned
  dropLifetime = 1e7; // loose copper never expires (it is part of the pot)

  veins: Vein[];
  bases: [Base, Base];
  workers: Worker[] = [];
  turrets: Turret[] = [];
  dynamite: Dynamite[] = [];
  pings: Ping[] = [];
  warChest = 0;
  readonly total: number;
  readonly matchTicks: number;
  frenzy = false;
  over = false;
  winner = -1; // 0, 1, or -1 = tie (set at the end)
  humans: number;
  bots: MineWarsBot[] = [];
  private depositAcc = new Map<number, number>();
  onPushSolid?: (m: Miner, tileIndex: number) => void;

  constructor(cfg: MineWarsConfig) {
    this.cfg = cfg;
    this.humans = cfg.humans ?? 1;
    this.matchTicks = ticks(cfg.matchSeconds ?? MINE_WARS.matchSeconds);
    this.rng = mulberry32(deriveSeed(cfg.seed, 4242));
    const map = generateMineWarsMap(this.rng);
    this.grid = map.grid;
    this.veins = map.veins;
    this.bases = map.bases;
    this.total = this.veins.reduce((s, v) => s + v.reserve, 0);

    const n = MINE_WARS.teamSize * 2;
    const botNames = this.rng.shuffle([...BOT_NAMES]);
    // roles: each team gets farmer / raider / guard, shuffled by the seed
    const teamRoles = [this.rng.shuffle<BotRole>(["farmer", "raider", "guard"]), this.rng.shuffle<BotRole>(["farmer", "raider", "guard"])];
    // professions for bots: a shuffled deck per team so teams are varied
    const decks = [this.rng.shuffle([...PROFESSIONS]), this.rng.shuffle([...PROFESSIONS])];
    for (let i = 0; i < n; i++) {
      const team = i < MINE_WARS.teamSize ? 0 : 1;
      const slot = i % MINE_WARS.teamSize;
      const isBot = i >= this.humans;
      let prof = cfg.professions?.[i];
      if (!prof) {
        const deck = decks[team];
        prof = deck[slot % deck.length];
      }
      const role = isBot ? (cfg.roles?.[i] ?? teamRoles[team][slot]) : null;
      const diff = Array.isArray(cfg.difficulty) ? (cfg.difficulty[i] ?? "normal") : (cfg.difficulty ?? "normal");
      const name = isBot ? botNames[i % botNames.length] : (cfg.names?.[i] || (i === 0 ? "You" : `Player ${i + 1}`));
      const b = this.bases[team];
      const sp = this.spawnPoint(team, slot);
      const hp = prof === "guard" ? MINE_WARS.guardHp : MINE_WARS.hp;
      const m = makeMiner(i, name, sp.x, sp.y, hp, TEAM_COLORS[team][slot], isBot);
      m.fx = team === 0 ? 1 : -1;
      m.invulnUntil = ticks(MINE_WARS.spawnShield);
      void b;
      this.miners.push(m);
      this.mw.push({
        team, prof, role, difficulty: diff, pickLvl: 1,
        capacity: prof === "hauler" ? MINE_WARS.haulerCapacity : MINE_WARS.capacity,
        streak: 0, wanted: false, abilityReady: 0, sprintUntil: 0, auraUntil: 0,
        invested: 0, chestShare: 0, depositedTotal: 0, kos: 0, lastVeinTick: -999,
      });
    }
    for (let i = this.humans; i < n; i++) {
      this.bots.push(new MineWarsBot(this, i, deriveSeed(cfg.seed, 2000 + i)));
    }
    this.onPushSolid = (m, ti) => this.pushVein(m, ti);
    this.events.push({ k: "toast", text: "MINE WARS", sub: "Deposit more copper than the other team", color: "#ffcf7a" });
  }

  // ---------------------------------------------------------------------------
  // Queries (used by the client, the bots and the tests)
  // ---------------------------------------------------------------------------
  get secondsLeft() { return Math.max(0, (this.matchTicks - this.tick) / 60); }
  get human() { return this.miners[0]; }
  teamOf(id: number) { return this.mw[id].team; }
  teamMembers(team: number) { return this.miners.filter((m) => this.mw[m.id].team === team); }
  teamDeposited(team: number) { return this.teamMembers(team).reduce((s, m) => s + m.banked, 0); }

  spawnPoint(team: number, slot: number) {
    const s = this.bases[team].spawn;
    return { x: s.x, y: s.y + (slot - 1) * 1.5 };
  }

  inBase(team: number, x: number, y: number) {
    const b = this.bases[team];
    return x >= b.x0 && x < b.x1 + 1 && y >= b.y0 && y < b.y1 + 1;
  }

  /** A team sees a point if any of its miners/turrets/workers is close, it is in its base, or a ping covers it. */
  teamSees(team: number, x: number, y: number) {
    if (this.inBase(team, x, y)) return true;
    const r2 = MINE_WARS.visionRadius * MINE_WARS.visionRadius;
    for (const m of this.miners) {
      if (!m.alive || this.mw[m.id].team !== team) continue;
      if ((m.x - x) ** 2 + (m.y - y) ** 2 <= r2) return true;
    }
    for (const t of this.turrets) if (t.team === team && (t.x - x) ** 2 + (t.y - y) ** 2 <= r2) return true;
    for (const wk of this.workers) if (wk.team === team && (wk.x - x) ** 2 + (wk.y - y) ** 2 <= 16) return true;
    for (const p of this.pings) if (p.team === team && (p.x - x) ** 2 + (p.y - y) ** 2 <= p.r * p.r) return true;
    return false;
  }

  /** Can `team` see enemy miner `m`? (Wanted miners are always visible.) */
  minerVisibleTo(team: number, m: Miner) {
    if (!m.alive) return false;
    if (this.mw[m.id].team === team) return true;
    return this.mw[m.id].wanted || this.teamSees(team, m.x, m.y);
  }

  /** Is a hidden vein shown to this miner? (Prospectors see all; others once their team found it.) */
  veinKnownTo(v: Vein, minerId: number) {
    if (v.kind !== "hidden") return true;
    if (this.mw[minerId].prof === "prospector") return true;
    return (v.known & (1 << this.mw[minerId].team)) !== 0;
  }

  digMul(id: number) {
    const s = this.mw[id];
    let k = 1 + MINE_WARS.shop.pick.digPerLevel * (s.pickLvl - 1);
    if (s.prof === "prospector") k *= MINE_WARS.abilities.prospector.digMul;
    return k;
  }

  damageOf(id: number) { return MINE_WARS.hitDamage + MINE_WARS.pickDamagePerLevel * (this.mw[id].pickLvl - 1); }

  abilityCooldown(prof: Profession) { return MINE_WARS.abilities[prof].cooldown; }

  // ---------------------------------------------------------------------------
  // Step
  // ---------------------------------------------------------------------------
  step(inputs: PlayerInput[]) {
    this.events = [];
    if (this.over) return;
    this.tick++;

    const wasFrenzy = this.frenzy;
    this.frenzy = this.secondsLeft <= MINE_WARS.frenzySeconds;
    if (this.frenzy && !wasFrenzy) {
      this.events.push({ k: "frenzy" });
      this.events.push({ k: "toast", text: "FRENZY", sub: "Veins give copper x2 — last 90 seconds!", color: "#ff8a3d" });
    }

    const all: PlayerInput[] = new Array(this.miners.length);
    for (let i = 0; i < this.humans; i++) all[i] = inputs[i] ?? NO_INPUT;
    for (const b of this.bots) all[b.id] = b.think();

    for (const m of this.miners) {
      const inp = all[m.id];
      const s = this.mw[m.id];
      if (!m.alive) { m.prevA = inp.a; m.prevB = inp.b; continue; }
      if (inp.b && !m.prevB) this.useAbility(m, inp);
      if (inp.a) {
        const hit = swing(this, m, this.targetsFor(m), undefined, MINE_WARS.swingCooldown);
        if (m.swingTick === this.tick) {
          m.invulnUntil = Math.min(m.invulnUntil, this.tick); // acting ends spawn protection
          if (hit) this.hitTarget(m, hit.id);
          else this.swingVein(m);
        }
      }
      m.prevA = inp.a; m.prevB = inp.b;
      let sp = 1;
      if (m.carried > s.capacity * MINE_WARS.heavyFrac) sp *= MINE_WARS.heavySpeed;
      if (this.tick < s.sprintUntil) sp *= MINE_WARS.abilities.hauler.speedMul;
      m.speedMul = sp;
      m.digMul = this.digMul(m.id);
      moveMiner(this, m, inp);
    }

    this.updateDynamite();
    this.updateDrops();
    for (const m of this.miners) {
      if (!m.alive) continue;
      this.pickup(m);
      this.deposit(m);
    }
    this.updateWorkers();
    this.updateTurrets();
    this.pings = this.pings.filter((p) => this.tick < p.until);
    this.updateRespawns();

    if (this.tick >= this.matchTicks) this.finish();
  }

  // ---------------------------------------------------------------------------
  // Veins
  // ---------------------------------------------------------------------------
  /** Pushing into a vein tile digs it (continuous). */
  private pushVein(m: Miner, ti: number) {
    const v = veinAtTile(this.veins, ti);
    if (!v) return;
    m.digTile = ti;
    this.digVein(v, m.id, this.mw[m.id].team, DT * m.digMul, m.x, m.y, null);
  }

  /** A swing with nothing to hit chips the vein the miner faces. */
  private swingVein(m: Miner) {
    const tx = Math.floor(m.x), ty = Math.floor(m.y), g = this.grid;
    let best: Vein | undefined, bs = -Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const x = tx + dx, y = ty + dy;
      if (tileAt(g, x, y) !== T.Vein) continue;
      const v = veinAtTile(this.veins, y * g.w + x);
      if (!v) continue;
      const cx = x + 0.5 - m.x, cy = y + 0.5 - m.y, l = Math.sqrt(cx * cx + cy * cy);
      if (l > 1.45) continue;
      const s = (cx * m.fx + cy * m.fy) / l - l * 0.3;
      if (s > bs) { bs = s; best = v; }
    }
    if (best) this.digVein(best, m.id, this.mw[m.id].team, MINE_WARS.veinSwingDig * m.digMul, m.x, m.y, null);
  }

  /**
   * Add dig time to a vein; every full chunk moves copper OUT of the vein's
   * reserve — onto the floor next to a miner, or straight into a worker.
   */
  digVein(v: Vein, by: number, team: number, seconds: number, x: number, y: number, into: Worker | null) {
    if (v.reserve <= 0) return;
    if (by < this.miners.length) { v.lastDig.set(by, this.tick); this.mw[by].lastVeinTick = this.tick; }
    let prog = (v.progress.get(by) || 0) + seconds;
    if (this.tick % 9 === 0) this.events.push({ k: "dig", x: v.x, y: v.y, tile: T.Vein, by });
    while (prog >= MINE_WARS.veinChunkTime && v.reserve > 0) {
      prog -= MINE_WARS.veinChunkTime;
      let mult = 1;
      let coop = false;
      if (v.kind === "coop" && by < this.miners.length) {
        let diggers = 0;
        const win = ticks(MINE_WARS.coopWindow);
        for (const [id, t] of v.lastDig) {
          if (this.tick - t <= win && this.miners[id].alive && this.mw[id].team === team) diggers++;
        }
        if (diggers >= MINE_WARS.coopMinMiners) { mult *= MINE_WARS.coopMult; coop = true; }
      }
      if (this.frenzy) mult *= MINE_WARS.frenzyMult;
      let amount = Math.min(v.reserve, MINE_WARS.veinChunk * mult);
      if (into) amount = Math.min(amount, into.capacity - into.load);
      if (amount <= 0) break;
      v.reserve -= amount;
      if (v.kind === "hidden") v.known = 3; // whoever digs it reveals it
      if (into) into.load += amount;
      else this.spawnDrops(x, y, amount, -1, 0, 1.4);
      this.events.push({ k: "vein", x: v.x, y: v.y, amount, by, coop, frenzy: this.frenzy });
      if (v.reserve <= 0) this.depleteVein(v);
    }
    v.progress.set(by, prog);
  }

  private depleteVein(v: Vein) {
    for (const t of v.tiles) {
      setTile(this.grid, t % this.grid.w, (t / this.grid.w) | 0, T.Floor);
      this.events.push({ k: "break", x: (t % this.grid.w) + 0.5, y: ((t / this.grid.w) | 0) + 0.5, tile: T.Vein, by: -1 });
    }
    this.events.push({ k: "toast", text: "VEIN DEPLETED", sub: v.kind === "coop" ? "The cooperation vein is empty" : undefined, color: "#c8a07a" });
  }

  // ---------------------------------------------------------------------------
  // Loose copper (never burned: it stays on the map until someone takes it)
  // ---------------------------------------------------------------------------
  spawnDrops(x: number, y: number, amount: number, lockId: number, lockSeconds: number, speed = 2.4) {
    if (amount <= 0) return;
    const pieces = Math.min(amount, amount >= 40 ? 8 : amount >= 12 ? 5 : amount >= 4 ? 3 : amount);
    let left = amount;
    for (let p = 0; p < pieces; p++) {
      const share = p === pieces - 1 ? left : Math.floor(amount / pieces);
      left -= share;
      let dx = 0, dy = 0, l = 0;
      do { dx = this.rng.range(-1, 1); dy = this.rng.range(-1, 1); l = dx * dx + dy * dy; } while (l > 1 || l < 0.05);
      l = Math.sqrt(l);
      const s = speed * this.rng.range(0.5, 1.0);
      this.drops.push({ id: this.nextId++, x, y, vx: (dx / l) * s, vy: (dy / l) * s, amount: share,
        lockId, lockUntil: this.tick + ticks(lockSeconds), bornTick: this.tick, expireTick: Number.MAX_SAFE_INTEGER });
    }
  }

  private updateDrops() {
    const g = this.grid;
    for (const d of this.drops) {
      if (d.vx !== 0 || d.vy !== 0) {
        moveBox(g, d, d.vx * DT, d.vy * DT, 0.12, 0);
        d.vx *= 0.9; d.vy *= 0.9;
        if (Math.abs(d.vx) + Math.abs(d.vy) < 0.05) { d.vx = 0; d.vy = 0; }
      }
      // never lose copper inside rock: nudge it to the nearest open tile
      if (isSolid(g, Math.floor(d.x), Math.floor(d.y))) {
        const p = this.nearestFloor(Math.floor(d.x), Math.floor(d.y));
        d.x = p.x + 0.5; d.y = p.y + 0.5; d.vx = d.vy = 0;
      }
    }
  }

  nearestFloor(tx: number, ty: number) {
    const g = this.grid;
    for (let r = 1; r < 12; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = tx + dx, y = ty + dy;
        if (inBounds(g, x, y) && !isSolid(g, x, y)) return { x, y };
      }
    }
    const sp = this.bases[0].smelter;
    return { x: Math.floor(sp.x), y: Math.floor(sp.y) };
  }

  /** Pick up loose copper up to the pocket capacity (partial pickups split a drop). */
  private pickup(m: Miner) {
    const cap = this.mw[m.id].capacity;
    if (m.carried >= cap) return;
    const r2 = m.pickupR * m.pickupR;
    for (let i = this.drops.length - 1; i >= 0 && m.carried < cap; i--) {
      const d = this.drops[i];
      if (d.lockId === m.id && this.tick < d.lockUntil) continue;
      if (this.tick - d.bornTick < 8) continue;
      if ((d.x - m.x) ** 2 + (d.y - m.y) ** 2 > r2) continue;
      const take = Math.min(d.amount, cap - m.carried);
      m.carried += take;
      d.amount -= take;
      if (d.amount <= 0) this.drops.splice(i, 1);
      if (m.carried > m.maxCarried) m.maxCarried = m.carried;
      this.events.push({ k: "copper", x: d.x, y: d.y, amount: take, by: m.id });
    }
  }

  private deposit(m: Miner) {
    m.bankingUntil = 0;
    if (m.carried <= 0) { this.depositAcc.set(m.id, 0); return; }
    const team = this.mw[m.id].team;
    const sm = this.bases[team].smelter;
    if ((sm.x - m.x) ** 2 + (sm.y - m.y) ** 2 > MINE_WARS.smelterRadius ** 2) { this.depositAcc.set(m.id, 0); return; }
    m.bankingUntil = this.tick + 2;
    let acc = (this.depositAcc.get(m.id) || 0) + MINE_WARS.depositPerSec / 60;
    let moved = 0;
    while (acc >= 1 && m.carried > 0) { acc -= 1; m.carried--; m.banked++; moved++; }
    this.depositAcc.set(m.id, acc);
    if (moved > 0) {
      this.mw[m.id].depositedTotal += moved;
      this.events.push({ k: "bank", x: sm.x, y: sm.y, amount: moved, by: m.id });
    }
  }

  // ---------------------------------------------------------------------------
  // Combat
  // ---------------------------------------------------------------------------
  /** Everything a miner's swing may hit: enemy miners, workers and turrets. */
  targetsFor(m: Miner): SwingTarget[] {
    const team = this.mw[m.id].team;
    const t: SwingTarget[] = [];
    for (const o of this.miners) if (o.alive && this.mw[o.id].team !== team) t.push({ id: o.id, x: o.x, y: o.y, r: MINER.radius });
    for (const w of this.workers) if (w.team !== team) t.push({ id: w.id, x: w.x, y: w.y, r: 0.3 });
    for (const tu of this.turrets) if (tu.team !== team) t.push({ id: tu.id, x: tu.x, y: tu.y, r: 0.45 });
    return t;
  }

  private hitTarget(att: Miner, id: number) {
    const dmg = this.damageOf(att.id);
    if (id < this.miners.length) return this.damageMiner(att.id, this.miners[id], dmg, att.x, att.y);
    this.damageStructure(id, dmg);
  }

  /** attacker = miner id, or -1 (turret / environment). */
  damageMiner(attacker: number, v: Miner, dmg: number, fromX: number, fromY: number) {
    if (!v.alive) return;
    if (isProtected(this, v)) { this.events.push({ k: "shieldBlock", x: v.x, y: v.y, id: v.id }); return; }
    const vs = this.mw[v.id];
    if (this.tick < vs.auraUntil) dmg = Math.round(dmg * MINE_WARS.abilities.guard.damageTaken);
    v.hp -= dmg;
    v.lastHurtTick = this.tick;
    this.depositAcc.set(v.id, 0);
    const dx = v.x - fromX, dy = v.y - fromY, l = Math.sqrt(dx * dx + dy * dy) || 1;
    v.vx = (dx / l) * MINE_WARS.hitKnockback; v.vy = (dy / l) * MINE_WARS.hitKnockback;
    this.events.push({ k: "hit", x: v.x, y: v.y, target: v.id, by: attacker, dropped: 0 });
    if (v.hp <= 0) this.knockOut(attacker, v);
  }

  /**
   * KO: only CARRIED copper is at stake. Half goes to the attacker's pocket
   * (as much as fits), the rest falls on the floor for anyone. Deposited
   * copper is never touched. An empty pocket gives nothing.
   */
  knockOut(attacker: number, v: Miner) {
    const c = v.carried;
    v.carried = 0;
    let toKiller = 0;
    const killer = attacker >= 0 && attacker < this.miners.length ? this.miners[attacker] : null;
    if (killer && killer.alive) {
      const ks = this.mw[killer.id];
      toKiller = Math.min(Math.floor(c / 2), Math.max(0, ks.capacity - killer.carried));
      killer.carried += toKiller;
      if (killer.carried > killer.maxCarried) killer.maxCarried = killer.carried;
    }
    const dropped = c - toKiller;
    this.spawnDrops(v.x, v.y, dropped, v.id, 99, 2.8);
    v.alive = false; v.hp = 0; v.deaths++;
    v.respawnTick = this.tick + ticks(MINE_WARS.respawnSeconds);
    v.vx = v.vy = 0; v.shieldUntil = 0; v.dashUntil = 0;
    const vs = this.mw[v.id];
    vs.streak = 0; vs.wanted = false; vs.sprintUntil = 0; vs.auraUntil = 0;
    if (killer) {
      killer.kos++;
      const ks = this.mw[killer.id];
      ks.kos++; ks.streak++;
      if (ks.streak >= MINE_WARS.wantedStreak && !ks.wanted) {
        ks.wanted = true;
        this.events.push({ k: "wanted", id: killer.id });
        this.events.push({ k: "toast", text: `${killer.name} is WANTED`, sub: "Visible on the enemy map", color: "#ff5a6a" });
      }
      if (toKiller > 0) this.events.push({ k: "copper", x: killer.x, y: killer.y, amount: toKiller, by: killer.id });
    }
    this.events.push({ k: "ko", x: v.x, y: v.y, target: v.id, by: attacker, dropped: c });
  }

  damageStructure(id: number, dmg: number) {
    const w = this.workers.find((x) => x.id === id);
    if (w) {
      w.hp -= dmg;
      this.events.push({ k: "structHit", x: w.x, y: w.y, id });
      if (w.hp <= 0) {
        this.spawnDrops(w.x, w.y, w.load, -1, 0, 2.4);
        w.load = 0;
        this.workers.splice(this.workers.indexOf(w), 1);
        this.events.push({ k: "structDown", x: w.x, y: w.y, id, kind: w.kind });
      }
      return;
    }
    const t = this.turrets.find((x) => x.id === id);
    if (t) {
      t.hp -= dmg;
      this.events.push({ k: "structHit", x: t.x, y: t.y, id });
      if (t.hp <= 0) {
        this.turrets.splice(this.turrets.indexOf(t), 1);
        this.events.push({ k: "structDown", x: t.x, y: t.y, id, kind: "turret" });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Professions (button B)
  // ---------------------------------------------------------------------------
  abilityReadyIn(id: number) { return Math.max(0, (this.mw[id].abilityReady - this.tick) / 60); }

  private useAbility(m: Miner, inp: PlayerInput) {
    const s = this.mw[m.id];
    if (this.tick < s.abilityReady) return;
    const A = MINE_WARS.abilities;
    switch (s.prof) {
      case "sapper": {
        // auto-aim: nearest visible enemy in range, else the rock in front
        let tx = m.x + m.fx * 1.3, ty = m.y + m.fy * 1.3, bd = Infinity;
        for (const o of this.miners) {
          if (!o.alive || this.mw[o.id].team === s.team || !this.minerVisibleTo(s.team, o)) continue;
          const d = Math.sqrt((o.x - m.x) ** 2 + (o.y - m.y) ** 2);
          if (d <= A.sapper.throwRange && d < bd) { bd = d; tx = o.x; ty = o.y; }
        }
        tx = Math.max(1, Math.min(this.grid.w - 1, tx)); ty = Math.max(1, Math.min(this.grid.h - 1, ty));
        this.dynamite.push({ id: this.nextId++, owner: m.id, team: s.team, x: tx, y: ty, sx: m.x, sy: m.y,
          throwTick: this.tick, fuseTick: this.tick + ticks(A.sapper.fuse) });
        break;
      }
      case "hauler": s.sprintUntil = this.tick + ticks(A.hauler.duration); break;
      case "guard":
        for (const o of this.miners) {
          if (!o.alive || this.mw[o.id].team !== s.team) continue;
          if ((o.x - m.x) ** 2 + (o.y - m.y) ** 2 <= A.guard.radius * A.guard.radius) this.mw[o.id].auraUntil = this.tick + ticks(A.guard.duration);
        }
        break;
      case "prospector": {
        this.pings.push({ team: s.team, x: m.x, y: m.y, r: A.prospector.radius, until: this.tick + ticks(A.prospector.duration), by: m.id });
        for (const v of this.veins) if ((v.x - m.x) ** 2 + (v.y - m.y) ** 2 <= A.prospector.radius ** 2) v.known |= 1 << s.team;
        this.events.push({ k: "ping", x: m.x, y: m.y, r: A.prospector.radius, by: m.id });
        break;
      }
    }
    void inp;
    s.abilityReady = this.tick + ticks(this.abilityCooldown(s.prof));
    m.invulnUntil = Math.min(m.invulnUntil, this.tick);
    this.events.push({ k: "ability", x: m.x, y: m.y, ability: s.prof, by: m.id });
  }

  private updateDynamite() {
    const A = MINE_WARS.abilities.sapper;
    for (let i = this.dynamite.length - 1; i >= 0; i--) {
      const d = this.dynamite[i];
      if (this.tick < d.fuseTick) continue;
      this.dynamite.splice(i, 1);
      const g = this.grid, R = Math.ceil(A.radius);
      for (let ty = Math.floor(d.y) - R; ty <= Math.floor(d.y) + R; ty++) for (let tx = Math.floor(d.x) - R; tx <= Math.floor(d.x) + R; tx++) {
        if (tx < 1 || ty < 1 || tx >= g.w - 1 || ty >= g.h - 1) continue;
        if ((tx + 0.5 - d.x) ** 2 + (ty + 0.5 - d.y) ** 2 > A.radius * A.radius) continue;
        const k = g.tiles[idx(g, tx, ty)];
        if (k === T.Soft) breakTile(this, tx, ty, d.owner);
        else if (k === T.Hard) {
          setTile(g, tx, ty, T.Floor);
          this.events.push({ k: "break", x: tx + 0.5, y: ty + 0.5, tile: T.Hard, by: d.owner });
        }
      }
      this.events.push({ k: "explode", x: d.x, y: d.y, r: A.radius });
      const r2 = (A.radius + 0.3) ** 2;
      for (const m of this.miners) {
        if (!m.alive || this.mw[m.id].team === d.team) continue;
        if ((m.x - d.x) ** 2 + (m.y - d.y) ** 2 > r2) continue;
        this.damageMiner(d.owner, m, A.damage, d.x, d.y);
      }
      for (const w of [...this.workers]) if (w.team !== d.team && (w.x - d.x) ** 2 + (w.y - d.y) ** 2 <= r2) this.damageStructure(w.id, A.damage);
      for (const t of [...this.turrets]) if (t.team !== d.team && (t.x - d.x) ** 2 + (t.y - d.y) ** 2 <= r2) this.damageStructure(t.id, A.damage);
    }
  }

  // ---------------------------------------------------------------------------
  // Shop (deposited copper → war chest)
  // ---------------------------------------------------------------------------
  shopPrice(id: number, item: ShopItem): number | null {
    const s = this.mw[id], S = MINE_WARS.shop;
    switch (item) {
      case "pick": return s.pickLvl >= 3 ? null : S.pick.costs[s.pickLvl - 1];
      case "cart": return this.workers.filter((w) => w.owner === id && w.kind === "cart").length >= S.cart.maxPerPlayer ? null : S.cart.cost;
      case "turret": return this.freeTurretSlot(s.team) < 0 ? null : S.turret.cost;
      case "hire": return this.workers.filter((w) => w.owner === id && w.kind === "hire").length >= S.hire.maxPerPlayer ? null : S.hire.cost;
    }
  }

  canShop(id: number) {
    const m = this.miners[id];
    return m.alive && !this.over && this.inBase(this.mw[id].team, m.x, m.y);
  }

  buy(id: number, item: ShopItem): ShopResult {
    const m = this.miners[id], s = this.mw[id];
    if (!this.canShop(id)) return { ok: false, reason: "Go back to your base to shop" };
    const price = this.shopPrice(id, item);
    if (price === null) return { ok: false, reason: item === "turret" ? "Both turret slots are taken" : item === "pick" ? "Pick is at max level" : "Limit reached" };
    if (m.banked < price) return { ok: false, reason: `Need ${price} deposited copper` };
    m.banked -= price;
    this.warChest += price;
    s.invested += price;
    const S = MINE_WARS.shop, b = this.bases[s.team];
    switch (item) {
      case "pick": s.pickLvl++; break;
      case "cart":
      case "hire": {
        const isCart = item === "cart";
        this.workers.push({
          id: this.nextId++, kind: item, owner: id, team: s.team,
          x: b.smelter.x + (s.team === 0 ? 1 : -1), y: b.smelter.y + 0.5, fx: s.team === 0 ? 1 : -1,
          hp: isCart ? S.cart.hp : S.hire.hp, maxHp: isCart ? S.cart.hp : S.hire.hp,
          load: 0, capacity: isCart ? S.cart.load : S.hire.carry,
          state: "toVein", veinId: -1, target: -1, stuck: 0, moving: false,
        });
        break;
      }
      case "turret": {
        const slot = this.freeTurretSlot(s.team);
        const p = b.turretSlots[slot];
        this.turrets.push({ id: this.nextId++, team: s.team, owner: id, slot, x: p.x, y: p.y, hp: S.turret.hp, maxHp: S.turret.hp,
          nextShot: this.tick + 30, aimX: s.team === 0 ? 1 : -1, aimY: 0, lastShot: -999 });
        break;
      }
    }
    this.events.push({ k: "buy", x: m.x, y: m.y, item, cost: price, by: id });
    return { ok: true };
  }

  freeTurretSlot(team: number) {
    for (let i = 0; i < 2; i++) if (!this.turrets.some((t) => t.team === team && t.slot === i)) return i;
    return -1;
  }

  // ---------------------------------------------------------------------------
  // Carts + hired miners
  // ---------------------------------------------------------------------------
  /** Floor tile next to a live vein, closest (walking) to (x,y). Returns tile index or -1. */
  private pickVeinFor(wk: Worker): { vein: number; tile: number } {
    const g = this.grid;
    let best = { vein: -1, tile: -1 }, bd = Infinity;
    for (const v of this.veins) {
      if (v.reserve <= 0) continue;
      if (v.kind === "hidden" && !(v.known & (1 << wk.team))) continue;
      for (const t of v.tiles) {
        const x = t % g.w, y = (t / g.w) | 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (tileAt(g, nx, ny) !== T.Floor) continue;
          // crowding: other workers already there cost extra
          const crowd = this.workers.filter((o) => o !== wk && o.veinId === v.id).length;
          const d = Math.abs(nx + 0.5 - wk.x) + Math.abs(ny + 0.5 - wk.y) + crowd * 6;
          if (d < bd) { bd = d; best = { vein: v.id, tile: ny * g.w + nx }; }
        }
      }
    }
    return best;
  }

  private updateWorkers() {
    const S = MINE_WARS.shop, g = this.grid;
    for (const wk of this.workers) {
      const speed = wk.kind === "cart" ? S.cart.speed : S.hire.speed;
      const base = this.bases[wk.team];
      wk.moving = false;
      if (wk.state === "toVein") {
        const v = this.veins[wk.veinId];
        if (wk.veinId < 0 || !v || v.reserve <= 0 || this.tick % 120 === 0) {
          const p = this.pickVeinFor(wk);
          if (p.vein < 0) { wk.state = wk.load > 0 ? "toSmelter" : "toVein"; continue; }
          wk.veinId = p.vein; wk.target = p.tile;
        }
        if (this.walkTo(wk, wk.target, speed)) wk.state = "dig";
      } else if (wk.state === "dig") {
        const v = this.veins[wk.veinId];
        if (!v || v.reserve <= 0) { wk.state = wk.load > 0 ? "toSmelter" : "toVein"; wk.veinId = -1; continue; }
        const mul = wk.kind === "cart" ? S.cart.digMul : S.hire.digMul;
        this.digVein(v, wk.id, wk.team, DT * mul, wk.x, wk.y, wk);
        if (wk.load >= wk.capacity) wk.state = "toSmelter";
      } else {
        const sm = base.smelter;
        const ti = Math.floor(sm.y) * g.w + Math.floor(sm.x);
        const near = (sm.x - wk.x) ** 2 + (sm.y - wk.y) ** 2 <= MINE_WARS.smelterRadius ** 2;
        if (near || this.walkTo(wk, ti, speed)) {
          const owner = this.miners[wk.owner];
          if (wk.load > 0) {
            owner.banked += wk.load;
            this.mw[wk.owner].depositedTotal += wk.load;
            this.events.push({ k: "bank", x: sm.x, y: sm.y, amount: wk.load, by: wk.owner });
            wk.load = 0;
          }
          wk.state = "toVein"; wk.veinId = -1;
        }
      }
    }
  }

  /** Walk a worker one tick toward a tile along floor. Returns true when it arrived. */
  private walkTo(wk: Worker, tile: number, speed: number): boolean {
    const g = this.grid;
    const tx = tile % g.w, ty = (tile / g.w) | 0;
    const cx = Math.floor(wk.x), cy = Math.floor(wk.y);
    if (cx === tx && cy === ty) {
      const dx = tx + 0.5 - wk.x, dy = ty + 0.5 - wk.y, l = Math.sqrt(dx * dx + dy * dy);
      if (l < 0.1) return true;
      const st = Math.min(l, speed * DT);
      wk.x += (dx / l) * st; wk.y += (dy / l) * st;
      wk.moving = true;
      return false;
    }
    const step = bfsNextStep(g, cx, cy, tx, ty);
    if (!step) { wk.stuck++; if (wk.stuck > 90) { wk.stuck = 0; wk.veinId = -1; wk.state = wk.load > 0 ? "toSmelter" : "toVein"; } return false; }
    wk.stuck = 0;
    const dx = step.x + 0.5 - wk.x, dy = step.y + 0.5 - wk.y, l = Math.sqrt(dx * dx + dy * dy) || 1;
    const st = Math.min(l, speed * DT);
    moveBox(g, wk, (dx / l) * st, (dy / l) * st, 0.25, 0.4);
    if (Math.abs(dx) > 0.05) wk.fx = Math.sign(dx);
    wk.moving = true;
    return false;
  }

  // ---------------------------------------------------------------------------
  // Turrets
  // ---------------------------------------------------------------------------
  private updateTurrets() {
    const T_ = MINE_WARS.shop.turret;
    for (const t of this.turrets) {
      if (this.tick < t.nextShot) continue;
      let best: { x: number; y: number; id: number } | null = null, bd = Infinity;
      for (const m of this.miners) {
        if (!m.alive || this.mw[m.id].team === t.team || isProtected(this, m)) continue;
        const d = (m.x - t.x) ** 2 + (m.y - t.y) ** 2;
        if (d <= T_.range * T_.range && d < bd) { bd = d; best = m; }
      }
      for (const w of this.workers) {
        if (w.team === t.team) continue;
        const d = (w.x - t.x) ** 2 + (w.y - t.y) ** 2;
        if (d <= T_.range * T_.range && d < bd) { bd = d; best = w; }
      }
      if (!best) continue;
      t.nextShot = this.tick + ticks(T_.fireEvery);
      t.lastShot = this.tick;
      const l = Math.sqrt(bd) || 1;
      t.aimX = (best.x - t.x) / l; t.aimY = (best.y - t.y) / l;
      this.events.push({ k: "shot", x: t.x, y: t.y - 0.4, tx: best.x, ty: best.y, team: t.team });
      const dmg = T_.dps * T_.fireEvery;
      if (best.id < this.miners.length) this.damageMiner(-1, this.miners[best.id], dmg, t.x, t.y);
      else this.damageStructure(best.id, dmg);
    }
  }

  // ---------------------------------------------------------------------------
  private updateRespawns() {
    for (const m of this.miners) {
      if (m.alive || this.tick < m.respawnTick) continue;
      const s = this.mw[m.id];
      const p = this.spawnPoint(s.team, m.id % MINE_WARS.teamSize);
      m.x = p.x; m.y = p.y;
      m.alive = true; m.hp = m.maxHp; m.vx = m.vy = 0;
      m.stunUntil = 0; m.frozenUntil = 0;
      m.invulnUntil = this.tick + ticks(MINE_WARS.spawnShield);
      m.lastHurtTick = this.tick;
      this.events.push({ k: "respawn", x: m.x, y: m.y, id: m.id });
    }
  }

  /** End of match: compare deposited copper, pay the war chest to the winners. */
  private finish() {
    this.over = true;
    const d0 = this.teamDeposited(0), d1 = this.teamDeposited(1);
    this.winner = d0 > d1 ? 0 : d1 > d0 ? 1 : -1;
    const chest = this.warChest;
    if (this.winner >= 0) this.payShares(this.winner, chest);
    else {
      const half = Math.floor(chest / 2);
      this.payShares(0, chest - half); // an odd unit goes to team Blue (documented)
      this.payShares(1, half);
    }
    this.warChest = 0;
    this.events.push({ k: "end", reason: "time" });
  }

  /** Split `amount` across a team in proportion to deposited copper (largest remainder, exact). */
  private payShares(team: number, amount: number) {
    const members = this.teamMembers(team);
    const weights = members.map((m) => m.banked);
    const shares = splitProportional(amount, weights.every((x) => x === 0) ? weights.map(() => 1) : weights);
    members.forEach((m, i) => { this.mw[m.id].chestShare += shares[i]; });
  }

  // ---------------------------------------------------------------------------
  /** The golden rule. `ok` must be true at every tick. */
  copperLedger() {
    const veins = this.veins.reduce((s, v) => s + v.reserve, 0);
    const carried = this.miners.reduce((s, m) => s + m.carried, 0);
    const deposited = this.miners.reduce((s, m) => s + m.banked, 0);
    const floor = this.drops.reduce((s, d) => s + d.amount, 0);
    const loads = this.workers.reduce((s, w) => s + w.load, 0);
    const shares = this.mw.reduce((s, x) => s + x.chestShare, 0);
    const sum = veins + carried + deposited + floor + this.warChest + loads + shares;
    return { total: this.total, sum, ok: sum === this.total, veins, carried, deposited, floor, chest: this.warChest, loads, shares };
  }

  results() {
    const rows = this.miners.map((m) => {
      const s = this.mw[m.id];
      return {
        id: m.id, name: m.name, isBot: m.isBot, team: s.team, prof: s.prof, role: s.role, color: m.color,
        deposited: m.banked, share: s.chestShare, final: m.banked + s.chestShare, invested: s.invested,
        kos: m.kos, deaths: m.deaths, carried: m.carried, depositedTotal: s.depositedTotal,
      };
    });
    rows.sort((a, b) => b.final - a.final || b.kos - a.kos || a.id - b.id);
    return { winner: this.winner, teams: [this.teamDeposited(0), this.teamDeposited(1)], rows };
  }
}

/** Exact integer split of `amount` by weights (largest remainder; ties → lower index). */
export function splitProportional(amount: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (amount <= 0 || sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (amount * w) / sum);
  const out = raw.map((r) => Math.floor(r));
  let left = amount - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k].i]++;
  return out;
}
