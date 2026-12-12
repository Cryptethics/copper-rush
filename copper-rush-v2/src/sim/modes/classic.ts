// Classic Rush — 1:1 port of the original 30-second game rules
// (copper-beta.html, Free rotation). Scoring is unchanged:
//   score = round((copperScore * comboMult + diamondAdd) * diamondMult)
// Deviations from the original, all movement/feel only (see docs/CLASSIC_PARITY.md):
//   - fixed 60 Hz timestep instead of variable rAF dt (capped 60 ms)
//   - analog joystick input (speed scales with stick deflection)
//   - corner assist in corridors
//   - the run seed is recorded (replayable) instead of Math.random()

import { mulberry32, type Rng } from "../core/rng";
import { DT, T, TICK_RATE, type PlayerInput, type SimEvent } from "../core/types";
import { gridFromStrings, isSolid, manhattan, bfsNextStep, lineOfSight, type Grid } from "../world/grid";
import { moveBox } from "../world/movement";
import {
  CLASSIC as C, CLASSIC_DIAMONDS, CLASSIC_MUTATORS, classicComboMult, classicGhostRatio,
  type DiamondType, type Mutator,
} from "../tuning";
import mapsData from "../data/classicMaps.json";

export interface ClassicMap {
  id: string; name: string; grid: string[];
  playerStart: { x: number; y: number }; ghostStart: { x: number; y: number };
}
export const CLASSIC_MAPS: ClassicMap[] = (mapsData as any).maps;
export const CLASSIC_ROTATION: string[] = (mapsData as any).freeRotation;

const CORNER_ROTATION = [
  { player: { x: 1, y: 1 }, ghost: { x: 18, y: 18 } },
  { player: { x: 18, y: 18 }, ghost: { x: 1, y: 1 } },
  { player: { x: 1, y: 18 }, ghost: { x: 18, y: 1 } },
  { player: { x: 18, y: 1 }, ghost: { x: 1, y: 18 } },
];

/** Daily mutator from a UTC date key (YYYYMMDD) — same hash as the original. */
export function mutatorForDate(utcKey: number): Mutator {
  let h = utcKey >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) >>> 0;
  return CLASSIC_MUTATORS[h % CLASSIC_MUTATORS.length];
}
export function utcDateKey(d: Date): number {
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

export interface ClassicConfig {
  seed: number;
  /** run counter for map + corner rotation (Free rotation in the original) */
  runIndex: number;
  /** UTC date key for the daily mutator */
  dateKey: number;
  mutatorId?: string | null; // override (tests / dev)
  mapId?: string | null; // override: use the map's own starts
  /** touch controls active → original mobile ghost handicap (x0.95) */
  touch?: boolean;
}

interface ActiveDiamond { tx: number; ty: number; type: DiamondType; spawnMs: number; despawnMs: number }

export class ClassicSim {
  readonly mode = "classic" as const;
  readonly cfg: ClassicConfig;
  readonly map: ClassicMap;
  readonly mutator: Mutator;
  readonly grid: Grid;
  readonly rng: Rng;
  tick = 0;
  over = false;
  died = false;
  events: SimEvent[] = [];

  player = { x: 1.5, y: 1.5, fx: 1, fy: 0 };
  ghost = { x: 18.5, y: 18.5 };
  explored: Uint8Array;

  copperCollected = 0;
  copperScore = 0;
  riskCopperCollected = 0;
  frenzyCopperCollected = 0;
  comboCount = 0;
  maxCombo = 0;
  comboLastTier = 0;
  lastCopperMs = 0;
  ghostRiskBoost = 0;
  frenzy = false;
  lastWarnSec = -1;

  puAvail = { mag: false, spd: false };
  puUsed = { mag: false, spd: false };
  magUntilMs = 0;
  spdUntilMs = 0;

  diamondIdx = 0;
  diamonds: ActiveDiamond[] = [];
  diamondsCollected: DiamondType[] = [];
  diamondAdd = 0;
  diamondMult = 1;
  jackpot = false;
  rareTaken = { green: false, gold: false, black: false };

  private ghostPathTarget: { x: number; y: number } | null = null;
  private ghostPathAge = 0;
  private prevA = false;
  private prevB = false;

  constructor(cfg: ClassicConfig) {
    this.cfg = cfg;
    this.mutator = (cfg.mutatorId && CLASSIC_MUTATORS.find((m) => m.id === cfg.mutatorId)) || mutatorForDate(cfg.dateKey);

    let playerSpawn: { x: number; y: number }, ghostSpawn: { x: number; y: number };
    if (cfg.mapId) {
      this.map = CLASSIC_MAPS.find((m) => m.id === cfg.mapId) || CLASSIC_MAPS[0];
      playerSpawn = this.map.playerStart;
      ghostSpawn = this.map.ghostStart;
    } else {
      const n = CLASSIC_ROTATION.length;
      const mapIdx = cfg.runIndex % n;
      const cornerIdx = Math.floor(cfg.runIndex / n) % CORNER_ROTATION.length;
      this.map = CLASSIC_MAPS.find((m) => m.id === CLASSIC_ROTATION[mapIdx])!;
      playerSpawn = CORNER_ROTATION[cornerIdx].player;
      ghostSpawn = CORNER_ROTATION[cornerIdx].ghost;
    }
    this.grid = gridFromStrings(this.map.grid);
    this.explored = new Uint8Array(this.grid.w * this.grid.h);

    const p = this.nearestWalkable(playerSpawn.x, playerSpawn.y);
    this.player.x = p.x + 0.5; this.player.y = p.y + 0.5;
    const gs = this.nearestWalkable(ghostSpawn.x, ghostSpawn.y);
    this.ghost.x = gs.x + 0.5; this.ghost.y = gs.y + 0.5;

    this.rng = mulberry32(cfg.seed);
    this.placeRiskZones();
    this.placeCopper();
    this.markExplored();
    this.events.push({ k: "toast", text: this.mutator.name.toUpperCase(), sub: this.mutator.desc, color: this.mutator.color });
  }

  // ---- derived values -----------------------------------------------------
  get elapsedMs() { return (this.tick * 1000) / TICK_RATE; }
  get leftMs() { return Math.max(0, C.runMs - this.elapsedMs); }
  get comboMult() { return classicComboMult(this.comboCount); }
  get riskMult() { return (this.mutator as any).riskCopperMult ?? C.riskCopperMult; }
  get riskBoostVal() { return (this.mutator as any).riskGhostBoost ?? C.riskGhostBoost; }
  get schedule(): readonly number[] { return (this.mutator as any).diamondScheduleMs ?? C.diamondScheduleMs; }
  get magActive() { return this.elapsedMs < this.magUntilMs; }
  get spdActive() { return this.elapsedMs < this.spdUntilMs; }

  score() {
    const base = this.copperScore * this.comboMult + this.diamondAdd;
    return Math.round(base * this.diamondMult);
  }

  // ---- setup --------------------------------------------------------------
  private nearestWalkable(tx: number, ty: number) {
    if (!isSolid(this.grid, tx, ty)) return { x: tx, y: ty };
    const g = this.grid;
    for (let r = 1; r < Math.max(g.w, g.h); r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = tx + dx, ny = ty + dy;
          if (nx >= 0 && ny >= 0 && nx < g.w && ny < g.h && !isSolid(g, nx, ny)) return { x: nx, y: ny };
        }
      }
    }
    return { x: tx, y: ty };
  }

  private placeRiskZones() {
    const g = this.grid, ps = this.map.playerStart, gs = this.map.ghostStart, rng = this.rng;
    const cand: { x: number; y: number }[] = [];
    for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
      if (g.tiles[y * g.w + x] !== T.Floor) continue;
      if (manhattan(x, y, ps.x, ps.y) <= 4 || manhattan(x, y, gs.x, gs.y) <= 4) continue;
      cand.push({ x, y });
    }
    for (let i = cand.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [cand[i], cand[j]] = [cand[j], cand[i]];
    }
    const used = new Set<number>();
    for (let z = 0; z < C.riskZoneCount && cand.length > 0; z++) {
      let seed: { x: number; y: number } | null = null;
      while (cand.length > 0) {
        const s = cand.pop()!;
        if (!used.has(s.y * g.w + s.x)) { seed = s; break; }
      }
      if (!seed) break;
      const cluster: { x: number; y: number }[] = [];
      const visited = new Set<number>([seed.y * g.w + seed.x]);
      const queue = [seed];
      while (queue.length > 0 && cluster.length < C.riskZoneSize) {
        const i = Math.floor(rng.next() * queue.length);
        const t = queue.splice(i, 1)[0];
        const tk = t.y * g.w + t.x;
        if (used.has(tk)) continue;
        cluster.push(t); used.add(tk);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = t.x + dx, ny = t.y + dy, nk = ny * g.w + nx;
          if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
          if (g.tiles[nk] !== T.Floor || visited.has(nk) || used.has(nk)) continue;
          if (manhattan(nx, ny, ps.x, ps.y) <= 3 || manhattan(nx, ny, gs.x, gs.y) <= 3) continue;
          visited.add(nk); queue.push({ x: nx, y: ny });
        }
      }
      for (const t of cluster) g.risk[t.y * g.w + t.x] = 1;
    }
  }

  private placeCopper() {
    const g = this.grid, ps = this.map.playerStart, gs = this.map.ghostStart, rng = this.rng;
    const el: { x: number; y: number }[] = [];
    for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
      if (g.tiles[y * g.w + x] !== T.Floor) continue;
      if (manhattan(x, y, ps.x, ps.y) <= C.excludeR || manhattan(x, y, gs.x, gs.y) <= C.excludeR) continue;
      el.push({ x, y });
    }
    for (let i = el.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [el[i], el[j]] = [el[j], el[i]];
    }
    for (const p of el) g.copper[p.y * g.w + p.x] = 1;
    const richRatio = (this.mutator as any).richCopperRatio || 0;
    if (richRatio > 0) {
      const n = Math.min(el.length, Math.round(el.length * richRatio));
      for (let i = 0; i < n; i++) g.rich[el[i].y * g.w + el[i].x] = 1;
    }
  }

  private markExplored() {
    const tx = Math.floor(this.player.x), ty = Math.floor(this.player.y), g = this.grid;
    for (let dy = -C.fogR; dy <= C.fogR; dy++) for (let dx = -C.fogR; dx <= C.fogR; dx++) {
      const x = tx + dx, y = ty + dy;
      if (x < 0 || y < 0 || x >= g.w || y >= g.h) continue;
      this.explored[y * g.w + x] = 1;
    }
  }

  // ---- step ---------------------------------------------------------------
  step(inputs: PlayerInput[]) {
    this.events = [];
    if (this.over) return;
    const input = inputs[0] ?? { mx: 0, my: 0, a: false, b: false };
    this.tick++;
    const t = this.elapsedMs;
    const leftMs = this.leftMs;
    const elapsedSec = t / 1000;

    const wasFrenzy = this.frenzy;
    this.frenzy = leftMs > 0 && leftMs <= C.frenzyMs;
    if (this.frenzy && !wasFrenzy) this.events.push({ k: "frenzy" });

    if (t >= C.magnetUnlockMs && !this.puAvail.mag && !this.puUsed.mag) this.puAvail.mag = true;
    if (t >= C.speedUnlockMs && !this.puAvail.spd && !this.puUsed.spd) this.puAvail.spd = true;
    // edge-triggered buttons: A = Magnet (key 1), B = Speed (key 2)
    if (input.a && !this.prevA) this.activateMagnet();
    if (input.b && !this.prevB) this.activateSpeed();
    this.prevA = input.a; this.prevB = input.b;

    // movement
    const speed = C.playerSpeed * (this.spdActive ? C.speedMul : 1);
    let mx = input.mx, my = input.my;
    const len = Math.sqrt(mx * mx + my * my);
    if (len > 1) { mx /= len; my /= len; }
    if (len > 0.05) { this.player.fx = mx / Math.max(len, 1e-6); this.player.fy = my / Math.max(len, 1e-6); }
    moveBox(this.grid, this.player, mx * speed * DT, my * speed * DT, 0, C.cornerAssist);
    this.markExplored();

    if (this.magActive) this.applyMagnet();

    const ptx = Math.floor(this.player.x), pty = Math.floor(this.player.y);
    const onRisk = this.grid.risk[pty * this.grid.w + ptx] === 1;
    if (onRisk) this.ghostRiskBoost = this.riskBoostVal;
    else if (this.ghostRiskBoost > 0) this.ghostRiskBoost = Math.max(0, this.ghostRiskBoost - DT * C.riskBoostDecayPerSec);

    if (this.comboCount > 0 && this.lastCopperMs > 0 && t - this.lastCopperMs >= C.comboWindowMs) {
      this.comboCount = 0;
      this.comboLastTier = 0;
    }

    this.pickupAt(ptx, pty, true);
    this.spawnDiamonds(t);
    this.pickupDiamond(t);
    this.updateGhost(elapsedSec);

    const secLeft = Math.floor(leftMs / 1000);
    if (secLeft <= 4 && secLeft >= 0 && secLeft !== this.lastWarnSec) {
      this.lastWarnSec = secLeft;
      this.events.push({ k: "warn", sec: secLeft });
    }

    const dx = this.player.x - this.ghost.x, dy = this.player.y - this.ghost.y;
    if (Math.sqrt(dx * dx + dy * dy) < C.catchRadius) {
      this.died = true; this.over = true;
      this.events.push({ k: "end", reason: "caught" });
      return;
    }
    if (leftMs <= 0) {
      this.over = true;
      this.events.push({ k: "end", reason: "time" });
    }
  }

  private activateMagnet() {
    if (!this.puAvail.mag) return;
    this.puAvail.mag = false; this.puUsed.mag = true;
    this.magUntilMs = this.elapsedMs + C.powerupDurationMs;
    this.events.push({ k: "ability", x: this.player.x, y: this.player.y, ability: "magnet", by: 0 });
  }
  private activateSpeed() {
    if (!this.puAvail.spd) return;
    this.puAvail.spd = false; this.puUsed.spd = true;
    this.spdUntilMs = this.elapsedMs + C.powerupDurationMs;
    this.events.push({ k: "ability", x: this.player.x, y: this.player.y, ability: "speed", by: 0 });
  }

  private copperValueAt(i: number) {
    const base = this.grid.risk[i] ? this.riskMult : 1;
    return this.frenzy ? base * C.frenzyCopperMult : base;
  }

  private pickupAt(tx: number, ty: number, direct: boolean) {
    const g = this.grid;
    if (tx < 0 || ty < 0 || tx >= g.w || ty >= g.h) return;
    const i = ty * g.w + tx;
    if (!g.copper[i]) return;
    g.copper[i] = 0;
    g.dirty.push(i);
    const val = this.copperValueAt(i);
    const risk = g.risk[i] === 1;
    const rich = g.rich[i] === 1;
    g.rich[i] = 0;
    const inc = rich ? C.richCopperCount : 1;
    this.copperCollected += inc;
    this.copperScore += val * inc;
    if (risk) this.riskCopperCollected += inc;
    if (direct && this.frenzy) this.frenzyCopperCollected += inc;
    this.registerCombo();
    this.events.push({ k: "copper", x: tx + 0.5, y: ty + 0.5, amount: val * inc, by: 0, rich, risk });
  }

  private applyMagnet() {
    const tx = Math.floor(this.player.x), ty = Math.floor(this.player.y), R = C.magnetRadius;
    for (let y = ty - R; y <= ty + R; y++) for (let x = tx - R; x <= tx + R; x++) this.pickupAt(x, y, false);
  }

  private registerCombo() {
    const t = this.elapsedMs;
    if (this.lastCopperMs > 0 && t - this.lastCopperMs < C.comboWindowMs) {
      this.comboCount = Math.min(C.comboMax, this.comboCount + 1);
    } else {
      this.comboCount = 0;
    }
    if (this.comboCount > this.maxCombo) this.maxCombo = this.comboCount;
    this.lastCopperMs = t;
    const tier = this.comboCount >= 5 ? Math.min(5, Math.floor(this.comboCount / 5)) : 0;
    if (tier > this.comboLastTier) this.events.push({ k: "combo", tier, mult: this.comboMult });
    this.comboLastTier = tier;
  }

  private rollDiamond(): DiamondType {
    const allowed = CLASSIC_DIAMONDS.filter((d) => {
      if (d.color === "green" && this.rareTaken.green) return false;
      if (d.color === "gold" && this.rareTaken.gold) return false;
      if (d.color === "black" && this.rareTaken.black) return false;
      return true;
    });
    if (allowed.length === 0) return CLASSIC_DIAMONDS[0];
    const total = allowed.reduce((s, d) => s + d.prob, 0);
    const x = this.rng.next() * total;
    let c = 0;
    for (const d of allowed) { c += d.prob; if (x < c) return d; }
    return allowed[allowed.length - 1];
  }

  private spawnDiamonds(t: number) {
    const sched = this.schedule;
    const g = this.grid, ps = this.map.playerStart, gs = this.map.ghostStart;
    while (this.diamondIdx < sched.length) {
      const target = sched[this.diamondIdx];
      if (t < target) break;
      if (this.diamonds.filter((d) => !("jackpot" in d.type)).length >= C.maxActiveDiamonds) break;
      const walk: { x: number; y: number }[] = [];
      for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
        if (g.tiles[y * g.w + x] !== T.Floor) continue;
        if (manhattan(x, y, ps.x, ps.y) <= 3 || manhattan(x, y, gs.x, gs.y) <= 3) continue;
        walk.push({ x, y });
      }
      const node = walk[Math.floor(this.rng.next() * walk.length)];
      const type = this.rollDiamond();
      const jackpot = "jackpot" in type;
      this.diamonds.push({ tx: node.x, ty: node.y, type, spawnMs: target, despawnMs: jackpot ? Infinity : target + C.diamondTtlMs });
      this.diamondIdx++;
    }
    this.diamonds = this.diamonds.filter((d) => t <= d.despawnMs);
  }

  private pickupDiamond(_t: number) {
    const tx = Math.floor(this.player.x), ty = Math.floor(this.player.y);
    for (let i = 0; i < this.diamonds.length; i++) {
      const d = this.diamonds[i];
      if (d.tx !== tx || d.ty !== ty) continue;
      const dt = d.type as any;
      this.diamondsCollected.push(d.type);
      if (dt.scoreAdd) this.diamondAdd += dt.scoreAdd;
      if (dt.scoreMult) this.diamondMult *= dt.scoreMult;
      if (dt.jackpot) this.jackpot = true;
      if (dt.color === "green" || dt.color === "gold" || dt.color === "black") (this.rareTaken as any)[dt.color] = true;
      this.events.push({ k: "diamond", x: tx + 0.5, y: ty + 0.5, label: dt.label, color: dt.color, by: 0 });
      this.diamonds.splice(i, 1);
      break;
    }
  }

  private updateGhost(elapsedSec: number) {
    const playerSpeed = C.playerSpeed * (this.spdActive ? C.speedMul : 1);
    const maxGhost = playerSpeed * C.ghostMaxPlayerRatio;
    const boost = (this.mutator as any).ghostRatioBoost || 0;
    const base = C.playerSpeed * (classicGhostRatio(elapsedSec) + boost);
    let speed = Math.min(maxGhost, base * (1 + this.ghostRiskBoost));
    if (this.cfg.touch) speed *= C.mobileGhostMul;

    const g = this.grid, gh = this.ghost, p = this.player;
    const dist = Math.sqrt((p.x - gh.x) ** 2 + (p.y - gh.y) ** 2);
    let vx = 0, vy = 0;
    if (dist < C.ghostDirectSeekDist && lineOfSight(g, gh.x, gh.y, p.x, p.y)) {
      vx = p.x - gh.x; vy = p.y - gh.y;
      const l = Math.sqrt(vx * vx + vy * vy) || 1;
      vx /= l; vy /= l;
    } else {
      this.ghostPathAge++;
      if (!this.ghostPathTarget || this.ghostPathAge > C.ghostRepathTicks) {
        this.ghostPathTarget = bfsNextStep(g, Math.floor(gh.x), Math.floor(gh.y), Math.floor(p.x), Math.floor(p.y));
        this.ghostPathAge = 0;
      }
      if (this.ghostPathTarget) {
        const tx = this.ghostPathTarget.x + 0.5, ty = this.ghostPathTarget.y + 0.5;
        vx = tx - gh.x; vy = ty - gh.y;
        const l = Math.sqrt(vx * vx + vy * vy) || 1;
        vx /= l; vy /= l;
        if (Math.sqrt((tx - gh.x) ** 2 + (ty - gh.y) ** 2) < 0.15) this.ghostPathTarget = null;
      }
    }
    const dx = vx * speed * DT, dy = vy * speed * DT;
    gh.x += dx; if (isSolid(g, Math.floor(gh.x), Math.floor(gh.y))) gh.x -= dx;
    gh.y += dy; if (isSolid(g, Math.floor(gh.x), Math.floor(gh.y))) gh.y -= dy;
  }

  /** Summary for the results screen. */
  results() {
    return {
      score: this.score(),
      copper: this.copperCollected,
      copperScore: this.copperScore,
      riskCopper: this.riskCopperCollected,
      maxCombo: this.maxCombo,
      comboMult: this.comboMult,
      diamonds: this.diamondsCollected.length,
      diamondAdd: this.diamondAdd,
      diamondMult: this.diamondMult,
      jackpot: this.jackpot,
      died: this.died,
      survivedMs: Math.min(C.runMs, this.elapsedMs),
      map: this.map.name,
      mutator: this.mutator.name,
    };
  }
}
