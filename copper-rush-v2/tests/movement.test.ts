import { describe, it, expect } from "vitest";
import { gridFromStrings } from "../src/sim/world/grid";
import { moveBox, entityOverlapsSolid } from "../src/sim/world/movement";

const G = gridFromStrings([
  "#######",
  "#.....#",
  "#.###.#",
  "#.#...#",
  "#.#.###",
  "#.....#",
  "#######",
]);

describe("movement + collision", () => {
  it("box never ends inside a wall, from any start, any direction", () => {
    for (let sx = 1; sx < 6; sx++) for (let sy = 1; sy < 6; sy++) {
      if (G.tiles[sy * 7 + sx] !== 0) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7]]) {
        const e = { x: sx + 0.5, y: sy + 0.5 };
        for (let i = 0; i < 120; i++) {
          moveBox(G, e, dx * 0.08, dy * 0.08, 0.3, 0.4);
          expect(entityOverlapsSolid(G, e.x, e.y, 0.3)).toBe(false);
        }
      }
    }
  });

  it("point entity (Classic) never enters a wall tile", () => {
    const e = { x: 1.5, y: 1.5 };
    for (let i = 0; i < 200; i++) {
      moveBox(G, e, 0.09, 0.05, 0, 0.35);
      expect(G.tiles[Math.floor(e.y) * 7 + Math.floor(e.x)]).toBe(0);
    }
  });

  it("corner assist slides an off-centre miner into a side corridor", () => {
    // standing in the left column at y=4.85 (just above row 5's centre band), pushing right:
    // row 4 is blocked at x=2, row 5 is open → assist should nudge down into row 5 and move right
    const e = { x: 1.5, y: 4.75 };
    for (let i = 0; i < 40; i++) moveBox(G, e, 0.08, 0, 0.3, 0.4);
    expect(e.x).toBeGreaterThan(2.5);
    expect(Math.floor(e.y)).toBe(5);
  });

  it("without assist the same push stays stuck on the corner", () => {
    const e = { x: 1.5, y: 4.75 };
    for (let i = 0; i < 40; i++) moveBox(G, e, 0.08, 0, 0.3, 0);
    expect(e.x).toBeLessThan(2);
  });

  it("reports the blocking tile for push-to-dig", () => {
    const e = { x: 3.5, y: 3.5 };
    const r = moveBox(G, e, 0, 0.6, 0.3, 0); // move down into (3,4) is open... then (3,5) open; go up instead
    expect(r.hitTile).toBe(-1);
    const r2 = moveBox(G, { x: 3.5, y: 3.5 }, 0, -0.5, 0.3, 0);
    expect(r2.blockedY).toBe(true);
    expect(r2.hitTile).toBe(2 * 7 + 3);
  });
});
