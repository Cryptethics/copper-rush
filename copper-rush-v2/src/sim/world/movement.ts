import type { Grid } from "./grid";
import { isSolid } from "./grid";

/**
 * Axis-separated box movement against the tile grid, with corner assist.
 *
 * - `half` is the half-size of the entity box in tiles (0 = point, as in
 *   the original Classic game).
 * - Corner assist: when an axis is blocked, look at the neighbouring row /
 *   column the player is drifting toward; if the way is open there, nudge
 *   the entity perpendicular so it slides into the opening instead of
 *   snagging on the corner. This is what makes 1-tile corridors playable on
 *   a touch joystick.
 *
 * Returns which tile (if any) blocked the movement — Deep Dive and Royale use
 * it for "push into a wall to dig".
 */
export interface MoveResult {
  blockedX: boolean;
  blockedY: boolean;
  /** solid tile hit in the dominant input direction, -1 if none */
  hitTile: number;
}

const EPS = 1e-4;

function boxHitsSolid(g: Grid, x: number, y: number, half: number): number {
  if (half <= 0) {
    const tx = Math.floor(x), ty = Math.floor(y);
    return isSolid(g, tx, ty) ? ty * g.w + tx : -1;
  }
  const x0 = Math.floor(x - half), x1 = Math.floor(x + half - EPS);
  const y0 = Math.floor(y - half), y1 = Math.floor(y + half - EPS);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      if (isSolid(g, tx, ty)) return ty * g.w + tx;
    }
  }
  return -1;
}

export function entityOverlapsSolid(g: Grid, x: number, y: number, half: number) {
  return boxHitsSolid(g, x, y, half) >= 0;
}

export function moveBox(g: Grid, e: { x: number; y: number }, dx: number, dy: number,
  half: number, assist: number): MoveResult {
  const res: MoveResult = { blockedX: false, blockedY: false, hitTile: -1 };
  const preferX = Math.abs(dx) >= Math.abs(dy);

  // --- X axis
  if (dx !== 0) {
    const nx = e.x + dx;
    const hit = boxHitsSolid(g, nx, e.y, half);
    if (hit < 0) {
      e.x = nx;
    } else {
      res.blockedX = true;
      if (preferX) res.hitTile = hit;
      // snap flush against the wall
      if (half > 0) {
        const tx = hit % g.w;
        e.x = dx > 0 ? tx - half - EPS : tx + 1 + half + EPS;
        if (boxHitsSolid(g, e.x, e.y, half) >= 0) e.x = nx - dx; // safety: revert
      }
      if (assist > 0 && Math.abs(dy) < Math.abs(dx) * 0.9) {
        nudge(g, e, "y", Math.sign(dx), Math.abs(dx), half, assist);
      }
    }
  }
  // --- Y axis
  if (dy !== 0) {
    const ny = e.y + dy;
    const hit = boxHitsSolid(g, e.x, ny, half);
    if (hit < 0) {
      e.y = ny;
    } else {
      res.blockedY = true;
      if (!preferX || res.hitTile < 0) res.hitTile = hit;
      if (half > 0) {
        const ty = (hit / g.w) | 0;
        e.y = dy > 0 ? ty - half - EPS : ty + 1 + half + EPS;
        if (boxHitsSolid(g, e.x, e.y, half) >= 0) e.y = ny - dy;
      }
      if (assist > 0 && Math.abs(dx) < Math.abs(dy) * 0.9) {
        nudge(g, e, "x", Math.sign(dy), Math.abs(dy), half, assist);
      }
    }
  }
  return res;
}

/**
 * Blocked while moving along `mainAxis` (the other one); try sliding along
 * `axis` toward the closest lane whose next tile in the movement direction
 * is open.
 */
function nudge(g: Grid, e: { x: number; y: number }, axis: "x" | "y", dir: number,
  amount: number, half: number, assist: number) {
  const pos = axis === "y" ? e.y : e.x;
  const base = Math.floor(pos);
  const frac = pos - base;
  const lanes = [base, frac < 0.5 ? base - 1 : base + 1];
  for (const lane of lanes) {
    const center = lane + 0.5;
    const off = center - pos;
    // neighbour lane only if we are within `assist` tiles of the shared edge
    if (lane !== base && Math.abs(off) - 0.5 > assist) continue;
    // tile we'd enter in the main direction from this lane
    let open: boolean;
    if (axis === "y") {
      const aheadX = Math.floor(e.x + dir * (half + 0.5));
      open = !isSolid(g, aheadX, lane) && !isSolid(g, Math.floor(e.x), lane);
    } else {
      const aheadY = Math.floor(e.y + dir * (half + 0.5));
      open = !isSolid(g, lane, aheadY) && !isSolid(g, lane, Math.floor(e.y));
    }
    if (!open) continue;
    if (Math.abs(off) < 0.002) return; // already centered; wall really blocks
    const step = Math.sign(off) * Math.min(Math.abs(off), amount);
    if (axis === "y") {
      const ny = e.y + step;
      if (boxHitsSolid(g, e.x, ny, half) < 0) e.y = ny;
    } else {
      const nx = e.x + step;
      if (boxHitsSolid(g, nx, e.y, half) < 0) e.x = nx;
    }
    return;
  }
}
