import { T } from "../core/types";

/**
 * Tile world shared by every mode. Flat typed arrays (index = y * w + x) so
 * it is cheap to copy, hash and serialize for the network later.
 */
export interface Grid {
  w: number;
  h: number;
  tiles: Uint8Array;
  /** dig progress in seconds already applied to a diggable tile */
  dmg: Float32Array;
  /** copper units lying on a floor tile */
  copper: Uint8Array;
  /** Classic: rich copper flag; Deep/Royale: unused */
  rich: Uint8Array;
  /** Classic risk-zone flag */
  risk: Uint8Array;
  /** copper hidden inside an Ore tile */
  ore: Uint8Array;
  /** tiles changed since last read (renderer redraws only these) */
  dirty: number[];
}

export function makeGrid(w: number, h: number, fill: number = T.Floor): Grid {
  const n = w * h;
  const g: Grid = {
    w, h,
    tiles: new Uint8Array(n).fill(fill),
    dmg: new Float32Array(n),
    copper: new Uint8Array(n),
    rich: new Uint8Array(n),
    risk: new Uint8Array(n),
    ore: new Uint8Array(n),
    dirty: [],
  };
  return g;
}

export const idx = (g: Grid, x: number, y: number) => y * g.w + x;
export const inBounds = (g: Grid, x: number, y: number) => x >= 0 && y >= 0 && x < g.w && y < g.h;

export function tileAt(g: Grid, x: number, y: number): number {
  if (!inBounds(g, x, y)) return T.Bedrock;
  return g.tiles[y * g.w + x];
}

export const isSolidKind = (k: number) => k !== T.Floor;
export const isDiggableKind = (k: number) => k === T.Soft || k === T.Ore || k === T.Valve;

export function isSolid(g: Grid, x: number, y: number): boolean {
  return isSolidKind(tileAt(g, x, y));
}

export function setTile(g: Grid, x: number, y: number, k: number) {
  const i = idx(g, x, y);
  g.tiles[i] = k;
  g.dmg[i] = 0;
  g.dirty.push(i);
}

export function gridFromStrings(rows: readonly string[]): Grid {
  const h = rows.length, w = rows[0].length;
  const g = makeGrid(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      g.tiles[y * w + x] = rows[y][x] === "#" ? T.Hard : T.Floor;
    }
  }
  return g;
}

export function manhattan(ax: number, ay: number, bx: number, by: number) {
  return Math.abs(ax - bx) + Math.abs(ay - by);
}

// ---------------------------------------------------------------------------
// Pathfinding
// ---------------------------------------------------------------------------

const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

let bfsQueue = new Int32Array(0);
let bfsParent = new Int32Array(0);
function ensure(n: number) {
  if (bfsQueue.length < n) {
    bfsQueue = new Int32Array(n);
    bfsParent = new Int32Array(n);
  }
}

/**
 * BFS over walkable (non-solid) tiles. Returns the first step tile from
 * (fx,fy) toward (tx,ty), or null if unreachable / already there.
 * Neighbour order matches the original Classic ghost (+x, -x, +y, -y).
 */
export function bfsNextStep(g: Grid, fx: number, fy: number, tx: number, ty: number,
  passable: (k: number) => boolean = (k) => k === T.Floor): { x: number; y: number } | null {
  if (fx === tx && fy === ty) return null;
  if (!inBounds(g, fx, fy) || !inBounds(g, tx, ty)) return null;
  const n = g.w * g.h;
  ensure(n);
  bfsParent.fill(-2, 0, n);
  let head = 0, tail = 0;
  const start = fy * g.w + fx, goal = ty * g.w + tx;
  bfsQueue[tail++] = start;
  bfsParent[start] = -1;
  while (head < tail) {
    const cur = bfsQueue[head++];
    if (cur === goal) {
      let step = cur;
      while (bfsParent[step] !== start && bfsParent[step] !== -1) step = bfsParent[step];
      return { x: step % g.w, y: (step / g.w) | 0 };
    }
    const cx = cur % g.w, cy = (cur / g.w) | 0;
    for (const [dx, dy] of DIRS4) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
      const ni = ny * g.w + nx;
      if (bfsParent[ni] !== -2) continue;
      if (!passable(g.tiles[ni])) continue;
      bfsParent[ni] = cur;
      bfsQueue[tail++] = ni;
    }
  }
  return null;
}

/** Flood fill: returns a Uint8Array mask of tiles reachable from (sx,sy). */
export function floodReach(g: Grid, sx: number, sy: number, passable: (k: number) => boolean): Uint8Array {
  const n = g.w * g.h;
  const seen = new Uint8Array(n);
  ensure(n);
  let head = 0, tail = 0;
  const s = sy * g.w + sx;
  if (!passable(g.tiles[s])) return seen;
  seen[s] = 1;
  bfsQueue[tail++] = s;
  while (head < tail) {
    const cur = bfsQueue[head++];
    const cx = cur % g.w, cy = (cur / g.w) | 0;
    for (const [dx, dy] of DIRS4) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
      const ni = ny * g.w + nx;
      if (seen[ni] || !passable(g.tiles[ni])) continue;
      seen[ni] = 1;
      bfsQueue[tail++] = ni;
    }
  }
  return seen;
}

/**
 * Dijkstra distance field where digging costs extra time. Used by bots and
 * by map validation ("every bank reachable"). Returns dist (seconds-ish) and
 * parent arrays; Infinity = unreachable (hard rock / bedrock).
 */
export interface CostField { dist: Float64Array; parent: Int32Array; w: number }

export function costField(g: Grid, sx: number, sy: number, costOf: (k: number) => number,
  maxCost = Infinity): CostField {
  const n = g.w * g.h;
  const dist = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const heap = new MinHeap();
  const s = sy * g.w + sx;
  dist[s] = 0;
  heap.push(s, 0);
  while (heap.size) {
    const [cur, d] = heap.pop();
    if (d > dist[cur]) continue;
    if (d > maxCost) break;
    const cx = cur % g.w, cy = (cur / g.w) | 0;
    for (const [dx, dy] of DIRS4) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= g.w || ny >= g.h) continue;
      const ni = ny * g.w + nx;
      const c = costOf(g.tiles[ni]);
      if (!isFinite(c)) continue;
      const nd = d + c;
      if (nd < dist[ni] - 1e-9) {
        dist[ni] = nd;
        parent[ni] = cur;
        heap.push(ni, nd);
      }
    }
  }
  return { dist, parent, w: g.w };
}

/** Walk the parent chain back from goal to the tile right after start. */
export function firstStepFrom(f: CostField, start: number, goal: number): number {
  let cur = goal;
  let guard = 0;
  while (f.parent[cur] !== start && f.parent[cur] !== -1 && guard++ < 100000) cur = f.parent[cur];
  return f.parent[cur] === start ? cur : -1;
}

class MinHeap {
  private ids: number[] = [];
  private keys: number[] = [];
  get size() { return this.ids.length; }
  push(id: number, key: number) {
    const ids = this.ids, keys = this.keys;
    let i = ids.length;
    ids.push(id); keys.push(key);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      ids[i] = ids[p]; keys[i] = keys[p];
      i = p;
    }
    ids[i] = id; keys[i] = key;
  }
  pop(): [number, number] {
    const ids = this.ids, keys = this.keys;
    const topId = ids[0], topKey = keys[0];
    const lastId = ids.pop()!, lastKey = keys.pop()!;
    const n = ids.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, mk = lastKey;
        if (l < n && keys[l] < mk) { m = l; mk = keys[l]; }
        if (r < n && keys[r] < mk) { m = r; mk = keys[r]; }
        if (m === i) break;
        ids[i] = ids[m]; keys[i] = keys[m];
        i = m;
      }
      ids[i] = lastId; keys[i] = lastKey;
    }
    return [topId, topKey];
  }
}

/** Line of sight sampled at 4 points per tile (same as the Classic ghost). */
export function lineOfSight(g: Grid, ax: number, ay: number, bx: number, by: number): boolean {
  const dx = bx - ax, dy = by - ay;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 0.01) return true;
  const steps = Math.max(2, Math.ceil(len * 4));
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    if (isSolid(g, Math.floor(ax + dx * f), Math.floor(ay + dy * f))) return false;
  }
  return true;
}
