// Deep Dive — single-player roguelite descent.
// Loop per floor: mine copper (floor + ore in walls) → reach the quota →
// elevator opens → ride it → pick 1 of 3 upgrades → next floor.
// Threats: Gas (pursuer, wakes after a delay), Bats (swoop), Cave-ins
// (telegraphed falling rock). Floor 6 = the Gas Heart boss: break 4 valves.

import { deriveSeed, mulberry32, type Rng } from "../core/rng";
import { DT, T, ticks, type PlayerInput, type SimEvent } from "../core/types";
import { type Grid, bfsNextStep, inBounds, isSolid, lineOfSight, tileAt, floodReach } from "../world/grid";
import { generateCave, carveTunnel } from "../world/mapgen";
import { moveBox } from "../world/movement";
import {
  type ArenaWorld, type Miner, type SwingTarget, breakTile, collectNear, explodeTiles, giveAbility,
  isProtected, magnetPull, makeMiner, moveMiner, swing, updateDrops, useAbility, digAt,
} from "../world/arena";
import { ABILITY_IDS, DEEP, MINER, SYNERGIES, UPGRADES, type AbilityId, type UpgradeId } from "../tuning";

export interface DeepConfig { seed: number }

export interface Gas {
  id: number; x: number; y: number; r: number;
  awake: boolean; wakeTick: number; stunUntil: number;
  ratio: number; puff: boolean; dieTick: number;
  path: { x: number; y: number } | null; pathAge: number;
}
export interface Bat {
  id: number; x: number; y: number; hp: number;
  state: "roost" | "fly" | "swoop" | "recover";
  vx: number; vy: number; homeX: number; homeY: number; timer: number; hurtUntil: number;
}
export interface CaveIn { x: number; y: number; impactTick: number }
export interface Item { id: number; x: number; y: number; kind: "crate" | "diamond"; sub: string }

export type DeepPhase = "play" | "choose" | "dead" | "victory";

export class DeepDiveSim implements ArenaWorld {
  readonly mode = "deep" as const;
  readonly cfg: DeepConfig;
  grid!: Grid;
  rng!: Rng;
  tick = 0;
  floorTick = 0;
  events: SimEvent[] = [];
  miners: Miner[] = [];
  drops: ArenaWorld["drops"] = [];
  bombs: ArenaWorld["bombs"] = [];
  nextId = 1;
  ledger = { spawned: 0, burned: 0 };
  dropLifetime = 60;
  onTileBreak?: (tx: number, ty: number, kind: number, by: number) => void;
  private chainDepth = 0;
  private inExplosion = false;

  player: Miner;
  floor = 0; // 0-based
  phase: DeepPhase = "play";
  over = false;
  start = { x: 2, y: 2 };
  elevator = { x: 10, y: 10 };
  elevatorOpen = false;
  quota = 0;
  floorCopper = 0;
  gases: Gas[] = [];
  bats: Bat[] = [];
  caveIns: CaveIn[] = [];
  items: Item[] = [];
  nextCaveTick = 0;
  boss: { x: number; y: number; hp: number; stunUntil: number; nextPuff: number; path: { x: number; y: number } | null; pathAge: number; dead: boolean } | null = null;
  valves: { x: number; y: number; broken: boolean }[] = [];

  upgrades: Partial<Record<UpgradeId, number>> = {};
  synergies: string[] = [];
  offer: UpgradeId[] = [];
  secondWindUsed = false;

  score = 0;
  totalCopper = 0;
  diamonds = 0;
  kills = 0;
  combo = 0;
  maxCombo = 0;
  lastCopperTick = -9999;
  comboTier = 0;
  deathCause = "";

  constructor(cfg: DeepConfig) {
    this.cfg = cfg;
    this.player = makeMiner(0, "You", 2.5, 2.5, DEEP.startHp, 0xffb547);
    this.miners = [this.player];
    this.onTileBreak = (tx, ty, k) => this.afterBreak(tx, ty, k);
    this.buildFloor(0);
  }

  // ---------------------------------------------------------------------------
  get floorDef() { return DEEP.floor[this.floor]; }
  get isBossFloor() { return this.floor === DEEP.floors - 1; }
  lvl(id: UpgradeId) { return this.upgrades[id] || 0; }
  has(id: UpgradeId) { return this.lvl(id) > 0; }
  hasSyn(id: string) { return this.synergies.includes(id); }
  get comboWindowTicks() { return ticks(DEEP.comboWindow + (this.has("comboKeeper") ? 0.6 : 0)); }
  get comboCap() { return this.has("comboKeeper") ? 30 : 25; }
  get comboMult() {
    const c = this.combo;
    const steps = Math.min(Math.floor(c / 5), this.has("comboKeeper") ? 6 : 5);
    return 1 + steps * 0.1;
  }
  get lightRadius() { return DEEP.lightRadius * (this.has("brightLamp") ? 1.35 : 1); }

  // ---------------------------------------------------------------------------
  private buildFloor(f: number) {
    this.floor = f;
    this.floorTick = 0;
    const def = DEEP.floor[f];
    this.rng = mulberry32(deriveSeed(this.cfg.seed, f + 1));
    const rng = this.rng;
    this.drops = []; this.bombs = []; this.gases = []; this.bats = []; this.caveIns = []; this.items = [];
    this.elevatorOpen = false; this.floorCopper = 0; this.boss = null; this.valves = [];
    this.secondWindUsed = false;
    this.quota = def.quota;

    if (this.isBossFloor) this.buildBossArena();
    else {
      const sy = 3 + rng.int(def.h - 6);
      const ey = 3 + rng.int(def.h - 6);
      this.start = { x: 3, y: sy };
      this.elevator = { x: def.w - 4, y: ey };
      this.grid = generateCave(rng, {
        w: def.w, h: def.h, openness: 0.47, hardRatio: def.hardRatio,
        oreChance: 0.15, oreAmount: [2, 4], floorCopper: 0.16,
        keepOpen: [{ ...this.start, r: 2 }, { ...this.elevator, r: 2 }],
      });
      this.topUpCopper(Math.ceil(this.quota * 1.7));
    }
    this.player.x = this.start.x + 0.5; this.player.y = this.start.y + 0.5;
    this.player.vx = this.player.vy = 0;
    this.player.invulnUntil = this.tick + ticks(1.5);
    this.applyUpgradeStats();
    if (this.has("blastMiner") && (!this.player.ability || this.player.ability.id === "bomb")) {
      this.player.ability = { id: "bomb", charges: (this.player.ability?.charges || 0) + 2 };
    }

    // spawn points away from the player
    const far = this.floorTilesWhere((x, y) => Math.abs(x - this.start.x) + Math.abs(y - this.start.y) > 10);
    const mid = this.floorTilesWhere((x, y) => Math.abs(x - this.start.x) + Math.abs(y - this.start.y) > 5);
    const wake = def.gasWake + (this.has("gasMask") ? 5 : 0);
    for (let i = 0; i < def.gasCount; i++) {
      const p = far.length ? rng.pick(far) : this.elevator;
      this.gases.push(this.makeGas(p.x + 0.5, p.y + 0.5, false, this.floorTick + ticks(wake + i * 6)));
    }
    for (let i = 0; i < def.bats; i++) {
      const p = mid.length ? rng.pick(mid) : this.elevator;
      this.bats.push({ id: this.nextId++, x: p.x + 0.5, y: p.y + 0.5, hp: DEEP.batHp, state: "roost", vx: 0, vy: 0,
        homeX: p.x + 0.5, homeY: p.y + 0.5, timer: rng.int(120), hurtUntil: 0 });
    }
    for (let i = 0; i < def.crates; i++) {
      const p = mid.length ? rng.pick(mid) : this.elevator;
      this.items.push({ id: this.nextId++, x: p.x + 0.5, y: p.y + 0.5, kind: "crate", sub: rng.pick(ABILITY_IDS) });
    }
    for (let i = 0; i < def.diamonds; i++) {
      const p = far.length ? rng.pick(far) : this.elevator;
      const roll = rng.next();
      this.items.push({ id: this.nextId++, x: p.x + 0.5, y: p.y + 0.5, kind: "diamond",
        sub: roll < 0.55 ? "blue" : roll < 0.85 ? "green" : "gold" });
    }
    this.nextCaveTick = def.caveIns > 0 ? ticks(def.caveIns + 4) : Infinity;
    this.events.push({ k: "toast", text: this.isBossFloor ? "THE GAS HEART" : `FLOOR ${f + 1}`,
      sub: this.isBossFloor ? "Break the 4 valves to destroy it" : `Mine ${this.quota} copper to power the lift`,
      color: this.isBossFloor ? "#7dff9a" : "#ffcf7a" });
  }

  private buildBossArena() {
    const def = this.floorDef, rng = this.rng;
    const w = def.w, h = def.h, cx = (w / 2) | 0, cy = (h / 2) | 0;
    this.start = { x: cx, y: h - 4 };
    this.elevator = { x: cx, y: 3 };
    this.grid = generateCave(rng, {
      w, h, openness: 0.4, hardRatio: 0, oreChance: 0.2, oreAmount: [2, 3], floorCopper: 0.12,
      keepOpen: [{ ...this.start, r: 2 }, { x: cx, y: cy, r: 8 }],
    });
    const g = this.grid;
    // pillars of hard rock inside the arena for cover
    for (const [px, py] of [[cx - 4, cy - 3], [cx + 4, cy - 3], [cx - 4, cy + 3], [cx + 4, cy + 3]]) {
      g.tiles[py * w + px] = T.Hard;
    }
    // 4 valves at the compass points of the arena rim
    const spots = [[cx, cy - 7], [cx + 7, cy], [cx, cy + 6], [cx - 7, cy]];
    for (const [vx, vy] of spots) {
      g.tiles[vy * w + vx] = T.Valve;
      this.valves.push({ x: vx, y: vy, broken: false });
      // make sure each valve is touchable from the arena floor
      carveTunnel(g, cx, cy, vx + Math.sign(cx - vx), vy + Math.sign(cy - vy), true);
    }
    this.boss = { x: cx + 0.5, y: cy - 1.5, hp: DEEP.bossHp, stunUntil: ticks(3), nextPuff: ticks(5), path: null, pathAge: 0, dead: false };
  }

  private makeGas(x: number, y: number, puff: boolean, wakeTick: number): Gas {
    return { id: this.nextId++, x, y, r: puff ? 0.35 : 0.42, awake: puff, wakeTick, stunUntil: 0,
      ratio: puff ? 0.7 : this.floorDef.gasSpeed, puff, dieTick: puff ? this.floorTick + ticks(7) : Infinity,
      path: null, pathAge: 0 };
  }

  private floorTilesWhere(pred: (x: number, y: number) => boolean) {
    const g = this.grid, out: { x: number; y: number }[] = [];
    for (let y = 1; y < g.h - 1; y++) for (let x = 1; x < g.w - 1; x++) {
      if (g.tiles[y * g.w + x] === T.Floor && pred(x, y)) out.push({ x, y });
    }
    return out;
  }

  /** Make sure enough copper exists on the floor to reach the quota. */
  private topUpCopper(target: number) {
    const g = this.grid;
    let total = 0;
    for (let i = 0; i < g.tiles.length; i++) total += g.copper[i] + g.ore[i];
    const tiles = this.floorTilesWhere((x, y) => Math.abs(x - this.start.x) + Math.abs(y - this.start.y) > 3);
    let guard = 0;
    while (total < target && tiles.length && guard++ < 5000) {
      const t = this.rng.pick(tiles);
      const i = t.y * g.w + t.x;
      if (g.copper[i] < 2) { g.copper[i]++; total++; }
    }
  }

  private applyUpgradeStats() {
    const p = this.player;
    p.speedMul = Math.pow(1.12, this.lvl("steelBoots"));
    p.digMul = Math.pow(1.45, this.lvl("sharpPick"));
    p.pickupR = MINER.pickupRadius + 1.5 * this.lvl("copperMagnet");
    p.maxHp = DEEP.startHp + this.lvl("heartyLunch");
  }

  // ---------------------------------------------------------------------------
  /** UI command: pick one of the 3 offered upgrades. */
  chooseUpgrade(i: number) {
    if (this.phase !== "choose") return;
    const id = this.offer[i];
    if (!id) return;
    this.upgrades[id] = (this.upgrades[id] || 0) + 1;
    if (id === "heartyLunch") { this.applyUpgradeStats(); this.player.hp = this.player.maxHp; }
    for (const s of SYNERGIES) {
      if (!this.synergies.includes(s.id) && s.needs.every((n) => this.has(n))) {
        this.synergies.push(s.id);
        this.events.push({ k: "toast", text: "SYNERGY: " + s.name.toUpperCase(), sub: s.desc, color: "#ffd84a" });
      }
    }
    this.offer = [];
    this.phase = "play";
    this.buildFloor(this.floor + 1);
  }

  private rollOffer() {
    const pool = (Object.keys(UPGRADES) as UpgradeId[]).filter((id) => this.lvl(id) < UPGRADES[id].max);
    // bias toward completing a synergy so players actually discover them
    const syn = SYNERGIES.filter((s) => !this.synergies.includes(s.id) && s.needs.some((n) => this.has(n)))
      .flatMap((s) => s.needs.filter((n) => !this.has(n)));
    const picks: UpgradeId[] = [];
    if (syn.length && this.rng.chance(0.6)) picks.push(this.rng.pick(syn));
    const rest = this.rng.shuffle(pool.filter((p) => !picks.includes(p)));
    while (picks.length < 3 && rest.length) picks.push(rest.shift()!);
    this.offer = picks;
  }

  // ---------------------------------------------------------------------------
  step(inputs: PlayerInput[]) {
    this.events = [];
    if (this.over || this.phase !== "play") return;
    const input = inputs[0] ?? { mx: 0, my: 0, a: false, b: false };
    this.tick++;
    this.floorTick++;
    const p = this.player;

    // abilities / swing
    if (input.b && !p.prevB) useAbility(this, p, input, this.enemyTargets(), { freeze: (x, y, r) => this.freezeAt(x, y, r) });
    if (input.a) {
      const hit = swing(this, p, this.enemyTargets());
      if (hit) this.onSwingHit(hit);
    }
    p.prevA = input.a; p.prevB = input.b;

    const rushOn = this.hasSyn("rush") && this.combo >= 10;
    p.speedMul = Math.pow(1.12, this.lvl("steelBoots")) * (rushOn ? 1.15 : 1);
    moveMiner(this, p, input);

    // pickups
    if (this.tick < p.magnetUntil) magnetPull(this, p, 4.2);
    updateDrops(this);
    const got = collectNear(this, p, p.pickupR, 1, (amt, x, y) => this.gainCopper(amt, x, y));
    void got;
    this.pickupItems();

    // elevator
    if (!this.elevatorOpen && !this.isBossFloor && this.floorCopper >= this.quota) {
      this.elevatorOpen = true;
      this.events.push({ k: "elevatorOpen", x: this.elevator.x + 0.5, y: this.elevator.y + 0.5 });
      this.events.push({ k: "toast", text: "LIFT POWERED", sub: "Get to the elevator!", color: "#7dd3ff" });
      for (const gs of this.gases) if (!gs.awake) gs.wakeTick = Math.min(gs.wakeTick, this.floorTick + ticks(2));
    }
    if (this.elevatorOpen) {
      const dx = p.x - (this.elevator.x + 0.5), dy = p.y - (this.elevator.y + 0.5);
      if (dx * dx + dy * dy < 0.6 * 0.6) return this.completeFloor();
    }

    this.updateGases();
    this.updateBats();
    this.updateCaveIns();
    this.updateBombs();
    if (this.boss) this.updateBoss();

    // combo decay
    if (this.combo > 0 && this.tick - this.lastCopperTick > this.comboWindowTicks) { this.combo = 0; this.comboTier = 0; }
  }

  private enemyTargets(): SwingTarget[] {
    const t: SwingTarget[] = [];
    for (const b of this.bats) t.push({ id: b.id, x: b.x, y: b.y, r: 0.3 });
    for (const g of this.gases) if (g.awake) t.push({ id: g.id, x: g.x, y: g.y, r: g.r });
    if (this.boss && !this.boss.dead) t.push({ id: -99, x: this.boss.x, y: this.boss.y, r: 0.9 });
    return t;
  }

  private onSwingHit(t: SwingTarget) {
    const bat = this.bats.find((b) => b.id === t.id);
    if (bat) {
      bat.hp -= this.has("sharpPick") ? 2 : 1;
      bat.hurtUntil = this.tick + ticks(0.25);
      const dx = bat.x - this.player.x, dy = bat.y - this.player.y, l = Math.sqrt(dx * dx + dy * dy) || 1;
      bat.vx = (dx / l) * 6; bat.vy = (dy / l) * 6; bat.state = "recover"; bat.timer = ticks(0.8);
      this.events.push({ k: "hit", x: bat.x, y: bat.y, target: bat.id, by: 0, dropped: 0 });
      if (bat.hp <= 0) {
        this.bats.splice(this.bats.indexOf(bat), 1);
        this.kills++;
        this.events.push({ k: "ko", x: bat.x, y: bat.y, target: bat.id, by: 0, dropped: 3 });
        this.spawnDropsAt(bat.x, bat.y, 3);
      }
      return;
    }
    const gas = this.gases.find((g) => g.id === t.id);
    if (gas) {
      // the pick disperses gas for a moment and shoves it back
      gas.stunUntil = this.floorTick + ticks(0.9);
      const dx = gas.x - this.player.x, dy = gas.y - this.player.y, l = Math.sqrt(dx * dx + dy * dy) || 1;
      moveBox(this.grid, gas, (dx / l) * 0.9, (dy / l) * 0.9, 0, 0);
      this.events.push({ k: "hit", x: gas.x, y: gas.y, target: gas.id, by: 0, dropped: 0 });
      if (gas.puff) { this.gases.splice(this.gases.indexOf(gas), 1); this.kills++; }
      return;
    }
    if (t.id === -99 && this.boss) {
      this.boss.stunUntil = this.floorTick + ticks(0.5);
      this.events.push({ k: "hit", x: this.boss.x, y: this.boss.y, target: -99, by: 0, dropped: 0 });
    }
  }

  private spawnDropsAt(x: number, y: number, amount: number) {
    if (this.hasSyn("midas")) { this.gainCopper(amount, x, y); return; }
    // reuse arena scatter through a tiny ore-less helper
    for (let i = 0; i < amount; i++) {
      let dx = 0, dy = 0, l = 0;
      do { dx = this.rng.range(-1, 1); dy = this.rng.range(-1, 1); l = dx * dx + dy * dy; } while (l > 1 || l < 0.05);
      l = Math.sqrt(l);
      this.drops.push({ id: this.nextId++, x, y, vx: (dx / l) * 2.2, vy: (dy / l) * 2.2, amount: 1, lockId: -1,
        lockUntil: 0, bornTick: this.tick, expireTick: this.tick + ticks(this.dropLifetime) });
    }
  }

  private afterBreak(tx: number, ty: number, k: number) {
    if (k === T.Ore) {
      if (this.has("oreSense")) this.spawnDropsAt(tx + 0.5, ty + 0.5, 2);
      if (this.hasSyn("midas")) {
        // Midas Touch: the ore's copper flies straight into the player's pocket
        for (const d of this.drops) {
          if (Math.abs(d.x - (tx + 0.5)) < 0.01 && Math.abs(d.y - (ty + 0.5)) < 0.01 && d.bornTick === this.tick) {
            d.x = this.player.x; d.y = this.player.y; d.vx = d.vy = 0; d.bornTick = -99;
          }
        }
      }
      const chainOk = this.has("chainReaction") && (!this.inExplosion || this.hasSyn("demolition"));
      if (chainOk && this.chainDepth < 2) {
        const chance = this.inExplosion ? 0.6 : 0.35;
        this.chainDepth++;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nk = tileAt(this.grid, tx + dx, ty + dy);
          if ((nk === T.Soft || nk === T.Ore) && this.rng.chance(chance)) breakTile(this, tx + dx, ty + dy, 0);
        }
        this.chainDepth--;
      }
    }
    if (k === T.Valve) {
      const v = this.valves.find((v) => v.x === tx && v.y === ty);
      if (v && !v.broken && this.boss) {
        v.broken = true;
        this.boss.hp--;
        this.boss.stunUntil = this.floorTick + ticks(2.2);
        this.events.push({ k: "explode", x: tx + 0.5, y: ty + 0.5, r: 1.6 });
        if (this.boss.hp <= 0) this.killBoss();
        else this.events.push({ k: "toast", text: `VALVE BROKEN ${DEEP.bossHp - this.boss.hp}/${DEEP.bossHp}`, color: "#7dff9a" });
      }
    }
  }

  private gainCopper(amount: number, x: number, y: number) {
    this.floorCopper += amount;
    this.totalCopper += amount;
    if (this.tick - this.lastCopperTick <= this.comboWindowTicks) this.combo = Math.min(this.comboCap, this.combo + 1);
    else this.combo = 1;
    this.lastCopperTick = this.tick;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    const tier = Math.floor(this.combo / 5);
    if (tier > this.comboTier && tier > 0) this.events.push({ k: "combo", tier, mult: this.comboMult });
    this.comboTier = tier;
    const pts = Math.round(amount * 10 * this.comboMult);
    this.score += pts;
    this.events.push({ k: "copper", x, y, amount, by: 0 });
  }

  private pickupItems() {
    const p = this.player;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      const dx = it.x - p.x, dy = it.y - p.y;
      if (dx * dx + dy * dy > 0.55 * 0.55) continue;
      this.items.splice(i, 1);
      if (it.kind === "crate") {
        giveAbility(p, it.sub as AbilityId);
        this.events.push({ k: "pickupAbility", x: it.x, y: it.y, ability: it.sub, by: 0 });
      } else {
        this.diamonds++;
        const idx = it.sub === "blue" ? 0 : it.sub === "green" ? 1 : 2;
        this.score += DEEP.diamondScore[idx] * 10;
        if (it.sub === "green") p.hp = Math.min(p.maxHp, p.hp + 1);
        if (it.sub === "gold") this.gainCopper(10, it.x, it.y);
        this.events.push({ k: "diamond", x: it.x, y: it.y, by: 0, color: it.sub,
          label: it.sub === "green" ? "+1 HEART" : it.sub === "gold" ? "+10 COPPER" : "+" + DEEP.diamondScore[idx] * 10 });
      }
    }
  }

  // ---------------------------------------------------------------------------
  private hurtPlayer(cause: string, fromX: number, fromY: number) {
    const p = this.player;
    if (isProtected(this, p)) {
      if (this.tick < p.shieldUntil) this.events.push({ k: "shieldBlock", x: p.x, y: p.y, id: 0 });
      return false;
    }
    p.hp--;
    p.invulnUntil = this.tick + ticks(DEEP.hurtInvuln);
    const dx = p.x - fromX, dy = p.y - fromY, l = Math.sqrt(dx * dx + dy * dy) || 1;
    p.vx = (dx / l) * DEEP.hurtKnockback; p.vy = (dy / l) * DEEP.hurtKnockback;
    this.combo = 0; this.comboTier = 0;
    this.events.push({ k: "hurt", x: p.x, y: p.y, id: 0 });
    if (p.hp <= 0) {
      if (this.has("secondWind") && !this.secondWindUsed) {
        this.secondWindUsed = true;
        p.hp = 1; p.invulnUntil = this.tick + ticks(2.5);
        this.events.push({ k: "toast", text: "SECOND WIND", color: "#9effa8" });
      } else {
        p.alive = false;
        this.deathCause = cause;
        this.phase = "dead"; this.over = true;
        this.events.push({ k: "end", reason: cause });
      }
    }
    return true;
  }

  private completeFloor() {
    this.score += DEEP.floorClearBonus * 10 * (this.floor + 1);
    this.events.push({ k: "toast", text: `FLOOR ${this.floor + 1} CLEAR`, sub: `+${DEEP.floorClearBonus * 10 * (this.floor + 1)}`, color: "#ffd84a" });
    this.rollOffer();
    this.phase = "choose";
  }

  private killBoss() {
    if (!this.boss) return;
    this.boss.dead = true;
    this.gases = [];
    this.score += 5000 + this.player.hp * 1000;
    this.events.push({ k: "explode", x: this.boss.x, y: this.boss.y, r: 3 });
    this.events.push({ k: "toast", text: "GAS HEART DESTROYED", sub: "The mine is safe. For now.", color: "#ffd84a" });
    this.phase = "victory"; this.over = true;
    this.events.push({ k: "end", reason: "victory" });
  }

  private freezeAt(x: number, y: number, r: number) {
    const until = this.floorTick + ticks(2.5);
    for (const g of this.gases) if ((g.x - x) ** 2 + (g.y - y) ** 2 <= r * r) g.stunUntil = until;
    for (const b of this.bats) if ((b.x - x) ** 2 + (b.y - y) ** 2 <= r * r) { b.state = "recover"; b.timer = ticks(2.5); b.vx = b.vy = 0; }
    if (this.boss && (this.boss.x - x) ** 2 + (this.boss.y - y) ** 2 <= (r + 1) ** 2) this.boss.stunUntil = until;
  }

  // ---------------------------------------------------------------------------
  private chase(e: { x: number; y: number; path: { x: number; y: number } | null; pathAge: number }, speed: number) {
    const g = this.grid, p = this.player;
    const dist = Math.sqrt((p.x - e.x) ** 2 + (p.y - e.y) ** 2);
    let vx = 0, vy = 0;
    if (dist < 2.2 && lineOfSight(g, e.x, e.y, p.x, p.y)) {
      vx = p.x - e.x; vy = p.y - e.y;
    } else {
      e.pathAge++;
      if (!e.path || e.pathAge > 8) {
        e.path = bfsNextStep(g, Math.floor(e.x), Math.floor(e.y), Math.floor(p.x), Math.floor(p.y));
        e.pathAge = 0;
      }
      if (e.path) {
        vx = e.path.x + 0.5 - e.x; vy = e.path.y + 0.5 - e.y;
        if (vx * vx + vy * vy < 0.02) e.path = null;
      }
    }
    const l = Math.sqrt(vx * vx + vy * vy);
    if (l < 1e-6) return;
    moveBox(g, e, (vx / l) * speed * DT, (vy / l) * speed * DT, 0, 0);
  }

  private updateGases() {
    const p = this.player;
    for (let i = this.gases.length - 1; i >= 0; i--) {
      const gs = this.gases[i];
      if (gs.puff && this.floorTick >= gs.dieTick) { this.gases.splice(i, 1); continue; }
      if (!gs.awake) {
        if (this.floorTick >= gs.wakeTick) {
          gs.awake = true;
          this.events.push({ k: "gasWake", x: gs.x, y: gs.y });
          this.events.push({ k: "toast", text: "THE GAS IS AWAKE", color: "#7dff9a" });
        }
        continue;
      }
      if (this.floorTick < gs.stunUntil) continue;
      if (!gs.puff) {
        const awakeSec = (this.floorTick - gs.wakeTick) / 60;
        gs.ratio = Math.min(DEEP.gasMaxRatio, this.floorDef.gasSpeed + awakeSec * DEEP.gasRampPerSec + (this.elevatorOpen ? 0.06 : 0));
      }
      const speed = MINER.speed * gs.ratio * (this.has("gasMask") ? 0.88 : 1);
      this.chase(gs, speed);
      const d = Math.sqrt((p.x - gs.x) ** 2 + (p.y - gs.y) ** 2);
      if (d < gs.r + MINER.radius + 0.05) {
        if (this.hurtPlayer("gas", gs.x, gs.y)) gs.stunUntil = this.floorTick + ticks(DEEP.gasStunOnHit);
        if (gs.puff) this.gases.splice(i, 1);
      }
    }
  }

  private updateBats() {
    const p = this.player, g = this.grid;
    const swoopRange = DEEP.batSwoopRange * (this.has("brightLamp") ? 0.6 : 1);
    for (const b of this.bats) {
      b.timer--;
      const dx = p.x - b.x, dy = p.y - b.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      switch (b.state) {
        case "roost":
          if (d < swoopRange + 1.5 && lineOfSight(g, b.x, b.y, p.x, p.y)) { b.state = "fly"; b.timer = ticks(0.6); }
          break;
        case "fly": {
          // flutter around near home, drifting toward the player
          if (b.timer <= 0) {
            if (d < swoopRange && lineOfSight(g, b.x, b.y, p.x, p.y)) {
              b.state = "swoop"; b.timer = ticks(0.9);
              const sp = DEEP.batSpeed * (this.has("brightLamp") ? 0.8 : 1) * (1 + this.floor * 0.06);
              b.vx = (dx / (d || 1)) * sp; b.vy = (dy / (d || 1)) * sp;
            } else {
              b.timer = ticks(0.5 + this.rng.next());
              const hx = b.homeX - b.x + this.rng.range(-1.5, 1.5) + (d < 8 ? dx * 0.3 : 0);
              const hy = b.homeY - b.y + this.rng.range(-1.5, 1.5) + (d < 8 ? dy * 0.3 : 0);
              const l = Math.sqrt(hx * hx + hy * hy) || 1;
              b.vx = (hx / l) * 1.6; b.vy = (hy / l) * 1.6;
            }
          }
          break;
        }
        case "swoop":
          if (b.timer <= 0) { b.state = "recover"; b.timer = ticks(0.8); }
          if (d < 0.55) {
            this.hurtPlayer("bat", b.x, b.y);
            b.state = "recover"; b.timer = ticks(1.1);
            b.vx = -b.vx * 0.6; b.vy = -b.vy * 0.6;
          }
          break;
        case "recover":
          b.vx *= 0.92; b.vy *= 0.92;
          if (b.timer <= 0) { b.state = "fly"; b.timer = ticks(0.4); }
          break;
      }
      if (b.state !== "roost") {
        const r = moveBox(g, b, b.vx * DT, b.vy * DT, 0.2, 0);
        if (r.blockedX) b.vx = -b.vx * 0.5;
        if (r.blockedY) b.vy = -b.vy * 0.5;
      }
    }
  }

  private updateCaveIns() {
    const def = this.floorDef, p = this.player, g = this.grid;
    if (this.floorTick >= this.nextCaveTick) {
      this.nextCaveTick = this.floorTick + ticks(def.caveIns * this.rng.range(0.7, 1.3));
      // land near the player, ahead of their movement
      for (let tries = 0; tries < 12; tries++) {
        const x = Math.floor(p.x + p.fx * 1.5 + this.rng.range(-2.5, 2.5));
        const y = Math.floor(p.y + p.fy * 1.5 + this.rng.range(-2.5, 2.5));
        if (!inBounds(g, x, y) || isSolid(g, x, y)) continue;
        if (Math.abs(x - this.elevator.x) + Math.abs(y - this.elevator.y) <= 1) continue;
        this.caveIns.push({ x: x + 0.5, y: y + 0.5, impactTick: this.floorTick + ticks(DEEP.caveInWarn) });
        this.events.push({ k: "caveWarn", x: x + 0.5, y: y + 0.5 });
        break;
      }
    }
    for (let i = this.caveIns.length - 1; i >= 0; i--) {
      const c = this.caveIns[i];
      if (this.floorTick < c.impactTick) continue;
      this.caveIns.splice(i, 1);
      this.events.push({ k: "caveIn", x: c.x, y: c.y });
      const d = Math.sqrt((p.x - c.x) ** 2 + (p.y - c.y) ** 2);
      if (d < DEEP.caveInRadius) this.hurtPlayer("cave-in", c.x, c.y);
      // rubble: the impact tile becomes soft rock if nobody stands on it
      const tx = Math.floor(c.x), ty = Math.floor(c.y);
      const pTx = Math.floor(p.x), pTy = Math.floor(p.y);
      const occupied = Math.abs(pTx - tx) <= 0 && Math.abs(pTy - ty) <= 0 ||
        Math.abs(p.x - c.x) < 0.5 + MINER.radius && Math.abs(p.y - c.y) < 0.5 + MINER.radius;
      if (!occupied && g.tiles[ty * g.w + tx] === T.Floor) {
        g.tiles[ty * g.w + tx] = T.Soft; g.dmg[ty * g.w + tx] = 0; g.dirty.push(ty * g.w + tx);
        // never trap the player: if the player can no longer reach the elevator by floor+dig, undo
        const reach = floodReach(g, pTx, pTy, (k) => k !== T.Hard && k !== T.Bedrock);
        if (!reach[this.elevator.y * g.w + this.elevator.x]) { g.tiles[ty * g.w + tx] = T.Floor; g.dirty.push(ty * g.w + tx); }
      }
    }
  }

  private updateBombs() {
    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const b = this.bombs[i];
      if (this.tick < b.fuseTick) continue;
      this.bombs.splice(i, 1);
      const r = b.radius + (this.has("blastMiner") ? 0.6 : 0);
      this.inExplosion = true;
      explodeTiles(this, b.x, b.y, r, 0);
      this.inExplosion = false;
      // valves take heavy damage from bombs
      for (const v of this.valves) {
        if (v.broken) continue;
        if ((v.x + 0.5 - b.x) ** 2 + (v.y + 0.5 - b.y) ** 2 <= (r + 0.5) ** 2) {
          digAt(this, v.x, v.y, 1.3, 0);
        }
      }
      for (let j = this.bats.length - 1; j >= 0; j--) {
        const bt = this.bats[j];
        if ((bt.x - b.x) ** 2 + (bt.y - b.y) ** 2 <= r * r) {
          this.bats.splice(j, 1); this.kills++;
          this.events.push({ k: "ko", x: bt.x, y: bt.y, target: bt.id, by: 0, dropped: 3 });
          this.spawnDropsAt(bt.x, bt.y, 3);
        }
      }
      for (const g of this.gases) if ((g.x - b.x) ** 2 + (g.y - b.y) ** 2 <= (r + 0.5) ** 2) g.stunUntil = this.floorTick + ticks(2);
      this.gases = this.gases.filter((g) => !(g.puff && (g.x - b.x) ** 2 + (g.y - b.y) ** 2 <= r * r));
      if (this.boss && (this.boss.x - b.x) ** 2 + (this.boss.y - b.y) ** 2 <= (r + 1) ** 2) this.boss.stunUntil = this.floorTick + ticks(1.5);
    }
  }

  private updateBoss() {
    const b = this.boss!;
    if (b.dead) return;
    const p = this.player;
    if (this.floorTick >= b.nextPuff) {
      b.nextPuff = this.floorTick + ticks(DEEP.bossPuffEvery * (0.7 + 0.1 * b.hp));
      if (this.gases.filter((g) => g.puff).length < 4) {
        this.gases.push(this.makeGas(b.x, b.y, true, 0));
        this.events.push({ k: "gasWake", x: b.x, y: b.y });
      }
    }
    if (this.floorTick < b.stunUntil) return;
    const enraged = DEEP.bossHp - b.hp; // faster as valves break
    this.chase(b, MINER.speed * (DEEP.bossSpeed + enraged * 0.07));
    const d = Math.sqrt((p.x - b.x) ** 2 + (p.y - b.y) ** 2);
    if (d < 0.9 + MINER.radius) {
      if (this.hurtPlayer("gas heart", b.x, b.y)) b.stunUntil = this.floorTick + ticks(1.2);
    }
  }

  results() {
    return {
      score: this.score,
      floor: this.floor + 1,
      victory: this.phase === "victory",
      copper: this.totalCopper,
      diamonds: this.diamonds,
      kills: this.kills,
      maxCombo: this.maxCombo,
      upgrades: { ...this.upgrades },
      synergies: [...this.synergies],
      cause: this.deathCause,
      seconds: Math.round(this.tick / 60),
    };
  }
}
