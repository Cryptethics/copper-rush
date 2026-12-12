// Shared "arena" systems used by Deep Dive and Copper Royale:
// miners, push-to-dig mining, swings with auto-aim, loose copper drops and
// the five abilities. Modes own the rules (who can be hit, what a KO means),
// this file owns the mechanics.

import type { Rng } from "../core/rng";
import { DT, T, ticks, type PlayerInput, type SimEvent } from "../core/types";
import { type Grid, idx, inBounds, isDiggableKind, setTile, tileAt } from "./grid";
import { moveBox } from "./movement";
import { MINER, ROYALE, type AbilityId } from "../tuning";

export interface Miner {
  id: number;
  name: string;
  isBot: boolean;
  color: number;
  x: number; y: number;
  fx: number; fy: number; // facing (unit)
  vx: number; vy: number; // knockback velocity (tiles/s), decays
  moving: boolean;
  hp: number; maxHp: number;
  alive: boolean;
  respawnTick: number;
  stunUntil: number;
  stunImmuneUntil: number;
  invulnUntil: number; // spawn shield / hurt i-frames
  shieldUntil: number; // Shield ability
  frozenUntil: number;
  lastHurtTick: number;
  lastRegenTick: number;
  swingCdUntil: number;
  swingTick: number; // last swing (render)
  dashUntil: number;
  dashDx: number; dashDy: number;
  ability: { id: AbilityId; charges: number } | null;
  abilityCdUntil: number;
  magnetUntil: number;
  carried: number;
  banked: number;
  score: number;
  kos: number;
  deaths: number;
  maxCarried: number;
  bankingUntil: number; // render hint
  digTile: number; // tile being pushed into (render)
  speedMul: number; // mode-provided (upgrades, carry weight)
  digMul: number;
  pickupR: number;
  prevA: boolean;
  prevB: boolean;
}

export interface Drop {
  id: number;
  x: number; y: number;
  vx: number; vy: number;
  amount: number;
  /** miner id that cannot pick this up until `lockUntil` (victim of a hit) */
  lockId: number;
  lockUntil: number;
  bornTick: number;
  expireTick: number;
}

export interface Bomb {
  id: number; owner: number;
  x: number; y: number; // landing point
  sx: number; sy: number; // throw origin (render arc)
  throwTick: number; fuseTick: number;
  radius: number;
}

/** Ledger for copper conservation checks (tests + anti-dupe assertions). */
export interface CopperLedger {
  spawned: number; // floor copper + ore content ever created
  burned: number; // destroyed (KO half, expired drops, gas)
}

export interface ArenaWorld {
  grid: Grid;
  rng: Rng;
  tick: number;
  events: SimEvent[];
  miners: Miner[];
  drops: Drop[];
  bombs: Bomb[];
  nextId: number;
  ledger: CopperLedger;
  dropLifetime: number;
  /** mode hook, called after any diggable tile breaks (dig, swing, bomb) */
  onTileBreak?: (tx: number, ty: number, kind: number, by: number) => void;
  /** mode hook, called while a miner pushes into a solid, NON-diggable tile (Mine Wars veins) */
  onPushSolid?: (m: Miner, tileIndex: number) => void;
}

export function makeMiner(id: number, name: string, x: number, y: number, hp: number, color: number, isBot = false): Miner {
  return {
    id, name, isBot, color, x, y, fx: 1, fy: 0, vx: 0, vy: 0, moving: false,
    hp, maxHp: hp, alive: true, respawnTick: 0,
    stunUntil: 0, stunImmuneUntil: 0, invulnUntil: 0, shieldUntil: 0, frozenUntil: 0,
    lastHurtTick: -9999, lastRegenTick: 0,
    swingCdUntil: 0, swingTick: -9999, dashUntil: 0, dashDx: 0, dashDy: 0,
    ability: null, abilityCdUntil: 0, magnetUntil: 0,
    carried: 0, banked: 0, score: 0, kos: 0, deaths: 0, maxCarried: 0, bankingUntil: 0, digTile: -1,
    speedMul: 1, digMul: 1, pickupR: MINER.pickupRadius, prevA: false, prevB: false,
  };
}

export const isStunned = (w: ArenaWorld, m: Miner) => w.tick < m.stunUntil || w.tick < m.frozenUntil;
export const isProtected = (w: ArenaWorld, m: Miner) => w.tick < m.invulnUntil || w.tick < m.shieldUntil;

// ---------------------------------------------------------------------------
// Movement + push-to-dig
// ---------------------------------------------------------------------------

export function moveMiner(w: ArenaWorld, m: Miner, input: PlayerInput) {
  m.digTile = -1;
  // knockback always applies (even when stunned), then decays
  if (m.vx !== 0 || m.vy !== 0) {
    moveBox(w.grid, m, m.vx * DT, m.vy * DT, MINER.radius, 0);
    const decay = Math.pow(0.0015, DT); // fast exponential decay
    m.vx *= decay; m.vy *= decay;
    if (Math.abs(m.vx) < 0.05 && Math.abs(m.vy) < 0.05) { m.vx = 0; m.vy = 0; }
  }
  if (w.tick < m.dashUntil) {
    const a = ROYALE.abilities.dash;
    const v = a.distance / a.duration;
    moveBox(w.grid, m, m.dashDx * v * DT, m.dashDy * v * DT, MINER.radius, MINER.cornerAssist);
    m.moving = true;
    return;
  }
  if (isStunned(w, m)) { m.moving = false; return; }

  let mx = input.mx, my = input.my;
  const len = Math.sqrt(mx * mx + my * my);
  if (len > 1) { mx /= len; my /= len; }
  m.moving = len > 0.15;
  if (!m.moving) return;
  m.fx = mx / len; m.fy = my / len;
  const sp = MINER.speed * m.speedMul * Math.min(1, len * 1.15);
  const res = moveBox(w.grid, m, mx * sp * DT, my * sp * DT, MINER.radius, MINER.cornerAssist);
  if (res.hitTile >= 0) {
    const k = w.grid.tiles[res.hitTile];
    if (isDiggableKind(k)) {
      m.digTile = res.hitTile;
      digAt(w, res.hitTile % w.grid.w, (res.hitTile / w.grid.w) | 0, DT * m.digMul, m.id);
    } else w.onPushSolid?.(m, res.hitTile);
  }
}

export function digTimeFor(k: number) {
  if (k === T.Soft) return MINER.digTime.soft;
  if (k === T.Ore) return MINER.digTime.ore;
  if (k === T.Valve) return MINER.digTime.valve;
  return Infinity;
}

/**
 * Apply `amount` seconds of digging. Returns true if the tile broke.
 * Ore releases its copper as drops (counted in the ledger when the ore was
 * created, so breaking it never creates copper out of thin air).
 */
export function digAt(w: ArenaWorld, tx: number, ty: number, amount: number, by: number,
  onBreak?: (tx: number, ty: number, kind: number) => void): boolean {
  const g = w.grid;
  if (!inBounds(g, tx, ty)) return false;
  const i = idx(g, tx, ty);
  const k = g.tiles[i];
  if (!isDiggableKind(k)) return false;
  g.dmg[i] += amount;
  if (w.tick % 9 === 0) w.events.push({ k: "dig", x: tx + 0.5, y: ty + 0.5, tile: k, by });
  if (g.dmg[i] < digTimeFor(k)) return false;
  breakTile(w, tx, ty, by, onBreak);
  return true;
}

export function breakTile(w: ArenaWorld, tx: number, ty: number, by: number,
  onBreak?: (tx: number, ty: number, kind: number) => void) {
  const g = w.grid;
  const i = idx(g, tx, ty);
  const k = g.tiles[i];
  if (!isDiggableKind(k)) return;
  const content = g.ore[i];
  g.ore[i] = 0;
  setTile(g, tx, ty, T.Floor);
  w.events.push({ k: "break", x: tx + 0.5, y: ty + 0.5, tile: k, by });
  if (content > 0) scatterDrops(w, tx + 0.5, ty + 0.5, content, -1, 0, 1.6);
  w.onTileBreak?.(tx, ty, k, by);
  onBreak?.(tx, ty, k);
}

// ---------------------------------------------------------------------------
// Drops (loose copper)
// ---------------------------------------------------------------------------

/** Split `amount` into a few drop entities flying out of (x,y). */
export function scatterDrops(w: ArenaWorld, x: number, y: number, amount: number, lockId: number,
  lockSeconds: number, speed = 2.6) {
  if (amount <= 0) return;
  const pieces = Math.min(amount, amount >= 20 ? 6 : amount >= 6 ? 4 : amount);
  let left = amount;
  for (let p = 0; p < pieces; p++) {
    const share = p === pieces - 1 ? left : Math.max(1, Math.floor(amount / pieces));
    left -= share;
    // direction from rng (no trig: pick a random unit vector by rejection)
    let dx = 0, dy = 0, l = 0;
    do { dx = w.rng.range(-1, 1); dy = w.rng.range(-1, 1); l = dx * dx + dy * dy; } while (l > 1 || l < 0.05);
    l = Math.sqrt(l);
    const s = speed * w.rng.range(0.55, 1.0);
    w.drops.push({
      id: w.nextId++, x, y, vx: (dx / l) * s, vy: (dy / l) * s, amount: share,
      lockId, lockUntil: w.tick + ticks(lockSeconds), bornTick: w.tick,
      expireTick: w.tick + ticks(w.dropLifetime),
    });
  }
}

export function updateDrops(w: ArenaWorld) {
  const g = w.grid;
  for (let i = w.drops.length - 1; i >= 0; i--) {
    const d = w.drops[i];
    if (d.vx !== 0 || d.vy !== 0) {
      moveBox(g, d, d.vx * DT, d.vy * DT, 0.12, 0);
      d.vx *= 0.9; d.vy *= 0.9;
      if (Math.abs(d.vx) + Math.abs(d.vy) < 0.05) { d.vx = 0; d.vy = 0; }
    }
    // a wall rebuilt / bomb can't trap a drop: if inside solid, burn it
    if (tileAt(g, Math.floor(d.x), Math.floor(d.y)) !== T.Floor || w.tick >= d.expireTick) {
      w.ledger.burned += d.amount;
      w.drops.splice(i, 1);
    }
  }
}

/** Miner picks up drops + floor copper in radius. Returns copper gained. */
export function collectNear(w: ArenaWorld, m: Miner, radius: number, valueMul = 1,
  onPick?: (amount: number, x: number, y: number) => void): number {
  let gained = 0;
  const r2 = radius * radius;
  for (let i = w.drops.length - 1; i >= 0; i--) {
    const d = w.drops[i];
    if (d.lockId === m.id && w.tick < d.lockUntil) continue;
    if (w.tick - d.bornTick < 6) continue; // let it fly a moment
    const dx = d.x - m.x, dy = d.y - m.y;
    if (dx * dx + dy * dy > r2) continue;
    w.drops.splice(i, 1);
    gained += d.amount;
    onPick?.(d.amount, d.x, d.y);
  }
  // floor copper (tile-based) within radius
  const g = w.grid;
  const R = Math.ceil(radius);
  const cx = Math.floor(m.x), cy = Math.floor(m.y);
  for (let y = cy - R; y <= cy + R; y++) {
    for (let x = cx - R; x <= cx + R; x++) {
      if (!inBounds(g, x, y)) continue;
      const i = y * g.w + x;
      const c = g.copper[i];
      if (!c) continue;
      const dx = x + 0.5 - m.x, dy = y + 0.5 - m.y;
      if (dx * dx + dy * dy > r2 + 0.15) continue;
      g.copper[i] = 0;
      g.dirty.push(i);
      gained += c;
      onPick?.(c, x + 0.5, y + 0.5);
    }
  }
  void valueMul;
  return gained;
}

/** Magnet: pull drops toward the miner. */
export function magnetPull(w: ArenaWorld, m: Miner, radius: number) {
  const r2 = radius * radius;
  for (const d of w.drops) {
    if (d.lockId === m.id && w.tick < d.lockUntil) continue;
    const dx = m.x - d.x, dy = m.y - d.y;
    const dd = dx * dx + dy * dy;
    if (dd > r2 || dd < 0.0001) continue;
    const l = Math.sqrt(dd);
    d.vx = (dx / l) * 7; d.vy = (dy / l) * 7;
  }
  // floor copper inside radius jumps out as drops flying to the miner
  const g = w.grid, R = Math.ceil(radius), cx = Math.floor(m.x), cy = Math.floor(m.y);
  for (let y = cy - R; y <= cy + R; y++) for (let x = cx - R; x <= cx + R; x++) {
    if (!inBounds(g, x, y)) continue;
    const i = y * g.w + x;
    if (!g.copper[i]) continue;
    const dx = m.x - (x + 0.5), dy = m.y - (y + 0.5);
    const dd = dx * dx + dy * dy;
    if (dd > r2) continue;
    const l = Math.sqrt(dd) || 1;
    const amount = g.copper[i];
    g.copper[i] = 0; g.dirty.push(i);
    w.drops.push({ id: w.nextId++, x: x + 0.5, y: y + 0.5, vx: (dx / l) * 7, vy: (dy / l) * 7, amount,
      lockId: -1, lockUntil: 0, bornTick: w.tick - 10, expireTick: w.tick + ticks(w.dropLifetime) });
  }
}

// ---------------------------------------------------------------------------
// Swing (auto-aim)
// ---------------------------------------------------------------------------

export interface SwingTarget { id: number; x: number; y: number; r: number }

/**
 * Swing the pick. Auto-aims at the closest valid target in range (any
 * direction — touch players can't aim precisely); if none, damages the
 * diggable tile in front. Returns the target hit, or null.
 */
export function swing(w: ArenaWorld, m: Miner, targets: SwingTarget[],
  onBreak?: (tx: number, ty: number, kind: number) => void, cooldown = MINER.swingCooldown): SwingTarget | null {
  if (w.tick < m.swingCdUntil || isStunned(w, m) || !m.alive) return null;
  m.swingCdUntil = w.tick + ticks(cooldown);
  m.swingTick = w.tick;
  let best: SwingTarget | null = null, bestD = Infinity;
  for (const t of targets) {
    const dx = t.x - m.x, dy = t.y - m.y;
    const d = Math.sqrt(dx * dx + dy * dy) - t.r;
    if (d <= MINER.swingRange && d < bestD) { best = t; bestD = d; }
  }
  if (best) {
    const dx = best.x - m.x, dy = best.y - m.y;
    const l = Math.sqrt(dx * dx + dy * dy) || 1;
    m.fx = dx / l; m.fy = dy / l;
    w.events.push({ k: "swing", x: m.x, y: m.y, dx: m.fx, dy: m.fy, by: m.id });
    return best;
  }
  w.events.push({ k: "swing", x: m.x, y: m.y, dx: m.fx, dy: m.fy, by: m.id });
  // no enemy: hit the best diggable tile around, weighted toward facing
  const tx = Math.floor(m.x), ty = Math.floor(m.y);
  let bt = -1, bs = -Infinity;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue;
    const x = tx + dx, y = ty + dy;
    if (!isDiggableKind(tileAt(w.grid, x, y))) continue;
    const cx = x + 0.5 - m.x, cy = y + 0.5 - m.y;
    const l = Math.sqrt(cx * cx + cy * cy);
    if (l > 1.45) continue;
    const dot = (cx * m.fx + cy * m.fy) / l;
    if (dot < MINER.swingArcCos) continue;
    const s = dot - l * 0.3;
    if (s > bs) { bs = s; bt = y * w.grid.w + x; }
  }
  if (bt >= 0) digAt(w, bt % w.grid.w, (bt / w.grid.w) | 0, MINER.swingDigDamage * m.digMul, m.id, onBreak);
  return null;
}

// ---------------------------------------------------------------------------
// Abilities
// ---------------------------------------------------------------------------

export function giveAbility(m: Miner, id: AbilityId) {
  const a = ROYALE.abilities;
  const charges = id === "dash" ? a.dash.charges : id === "bomb" ? a.bomb.charges : 1;
  if (m.ability && m.ability.id === id) m.ability.charges = Math.min(m.ability.charges + charges, charges * 2);
  else m.ability = { id, charges };
}

/**
 * Use the held ability. `enemies` = miners/creatures the user may target.
 * Effects that need mode rules (damage, drops) go through callbacks.
 */
export function useAbility(w: ArenaWorld, m: Miner, input: PlayerInput, enemies: SwingTarget[],
  fx: { freeze: (x: number, y: number, r: number, by: number) => void }): AbilityId | null {
  if (!m.ability || w.tick < m.abilityCdUntil || !m.alive) return null;
  if (isStunned(w, m) && m.ability.id !== "shield") return null;
  const id = m.ability.id;
  const A = ROYALE.abilities;
  switch (id) {
    case "dash": {
      let dx = input.mx, dy = input.my;
      let l = Math.sqrt(dx * dx + dy * dy);
      if (l < 0.2) { dx = m.fx; dy = m.fy; l = 1; }
      m.dashDx = dx / l; m.dashDy = dy / l;
      m.dashUntil = w.tick + ticks(A.dash.duration);
      m.stunUntil = 0; // dash breaks out of nothing, but clears pending stun
      m.abilityCdUntil = w.tick + ticks(A.dash.cooldown);
      break;
    }
    case "bomb": {
      // auto-aim: nearest enemy in throw range, else in front
      let tx = m.x + m.fx * 2.5, ty = m.y + m.fy * 2.5, bd = Infinity;
      for (const e of enemies) {
        const d = Math.sqrt((e.x - m.x) ** 2 + (e.y - m.y) ** 2);
        if (d <= A.bomb.throwRange && d < bd) { bd = d; tx = e.x; ty = e.y; }
      }
      tx = Math.max(0.5, Math.min(w.grid.w - 0.5, tx));
      ty = Math.max(0.5, Math.min(w.grid.h - 0.5, ty));
      w.bombs.push({ id: w.nextId++, owner: m.id, x: tx, y: ty, sx: m.x, sy: m.y,
        throwTick: w.tick, fuseTick: w.tick + ticks(A.bomb.fuse), radius: A.bomb.radius });
      m.abilityCdUntil = w.tick + ticks(0.4);
      break;
    }
    case "magnet":
      m.magnetUntil = w.tick + ticks(A.magnet.duration);
      break;
    case "shield":
      m.shieldUntil = w.tick + ticks(A.shield.duration);
      m.stunUntil = 0; m.frozenUntil = 0;
      break;
    case "freeze":
      fx.freeze(m.x, m.y, A.freeze.radius, m.id);
      w.events.push({ k: "freeze", x: m.x, y: m.y, r: A.freeze.radius });
      break;
  }
  w.events.push({ k: "ability", x: m.x, y: m.y, ability: id, by: m.id });
  m.ability.charges--;
  if (m.ability.charges <= 0) m.ability = null;
  return id;
}

/** Tiles destroyed by an explosion: soft/ore only, hard rock survives. */
export function explodeTiles(w: ArenaWorld, x: number, y: number, r: number, by: number,
  onBreak?: (tx: number, ty: number, kind: number) => void) {
  const g = w.grid;
  const R = Math.ceil(r);
  for (let ty = Math.floor(y) - R; ty <= Math.floor(y) + R; ty++) {
    for (let tx = Math.floor(x) - R; tx <= Math.floor(x) + R; tx++) {
      if (!inBounds(g, tx, ty)) continue;
      const dx = tx + 0.5 - x, dy = ty + 0.5 - y;
      if (dx * dx + dy * dy > r * r) continue;
      const k = g.tiles[ty * g.w + tx];
      if (k === T.Soft || k === T.Ore) breakTile(w, tx, ty, by, onBreak);
    }
  }
  w.events.push({ k: "explode", x, y, r });
}

/** Total copper currently existing in the world (floor + ore + drops). */
export function worldCopper(w: ArenaWorld): number {
  let s = 0;
  const g = w.grid;
  for (let i = 0; i < g.copper.length; i++) s += g.copper[i] + g.ore[i];
  for (const d of w.drops) s += d.amount;
  return s;
}
