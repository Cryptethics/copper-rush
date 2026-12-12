import { describe, it, expect } from "vitest";
import { DeepDiveSim } from "../src/sim/modes/deepdive";
import { RoyaleSim } from "../src/sim/modes/royale";
import { floodReach } from "../src/sim/world/grid";
import { T } from "../src/sim/core/types";
import { DEEP } from "../src/sim/tuning";

const notHard = (k: number) => k !== T.Hard && k !== T.Bedrock;
const floorOnly = (k: number) => k === T.Floor;

function borderIsBedrock(g: { w: number; h: number; tiles: Uint8Array }) {
  for (let x = 0; x < g.w; x++) if (g.tiles[x] !== T.Bedrock || g.tiles[(g.h - 1) * g.w + x] !== T.Bedrock) return false;
  for (let y = 0; y < g.h; y++) if (g.tiles[y * g.w] !== T.Bedrock || g.tiles[y * g.w + g.w - 1] !== T.Bedrock) return false;
  return true;
}

describe("map generation + reachability", () => {
  for (let seed = 1; seed <= 25; seed++) {
    it(`Deep Dive seed ${seed}: every floor — elevator reachable, nothing sealed by hard rock`, () => {
      const sim = new DeepDiveSim({ seed });
      for (let f = 0; f < DEEP.floors; f++) {
        if (f > 0) (sim as any).buildFloor(f);
        const g = sim.grid;
        expect(borderIsBedrock(g)).toBe(true);
        const reach = floodReach(g, sim.start.x, sim.start.y, notHard);
        for (let i = 0; i < g.tiles.length; i++) if (notHard(g.tiles[i])) expect(reach[i]).toBe(1);
        if (!sim.isBossFloor) {
          expect(g.tiles[sim.elevator.y * g.w + sim.elevator.x]).toBe(T.Floor);
          let copper = 0;
          for (let i = 0; i < g.tiles.length; i++) copper += g.copper[i] + g.ore[i];
          expect(copper).toBeGreaterThanOrEqual(sim.quota);
        } else {
          expect(sim.valves).toHaveLength(4);
          for (const v of sim.valves) expect(g.tiles[v.y * g.w + v.x]).toBe(T.Valve);
        }
      }
    });
  }

  for (let seed = 1; seed <= 25; seed++) {
    it(`Royale seed ${seed}: every spawn walks to every bank without digging`, () => {
      const sim = new RoyaleSim({ seed, humans: 0 });
      const g = sim.grid;
      expect(borderIsBedrock(g)).toBe(true);
      for (const m of sim.miners) {
        const reach = floodReach(g, Math.floor(m.x), Math.floor(m.y), floorOnly);
        for (const b of sim.banks) expect(reach[b.y * g.w + b.x]).toBe(1);
      }
      const all = floodReach(g, sim.banks[0].x, sim.banks[0].y, notHard);
      for (let i = 0; i < g.tiles.length; i++) if (notHard(g.tiles[i])) expect(all[i]).toBe(1);
      // the final zone circle contains the center bank
      const finalR = sim.zone.r0 * 0.22;
      const b = sim.banks[0];
      expect((b.x + 0.5 - sim.zone.cx) ** 2 + (b.y + 0.5 - sim.zone.cy) ** 2).toBeLessThan(finalR * finalR);
    });
  }
});
