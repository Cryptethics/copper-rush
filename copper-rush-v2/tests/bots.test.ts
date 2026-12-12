import { describe, it, expect } from "vitest";
import { RoyaleSim } from "../src/sim/modes/royale";
import { MINER, ROYALE } from "../src/sim/tuning";

describe("Royale bots", () => {
  it("bots mine, bank, fight, loot and use abilities across a match", () => {
    const s = new RoyaleSim({ seed: 1234, humans: 0 });
    const goals = new Map<string, number>();
    let abilities = 0, breaks = 0, banks = 0, hits = 0;
    while (!s.over) {
      s.step([]);
      for (const b of s.bots) goals.set(b.goal, (goals.get(b.goal) || 0) + 1);
      for (const e of s.events) {
        if (e.k === "ability") abilities++;
        if (e.k === "break") breaks++;
        if (e.k === "bank") banks++;
        if (e.k === "hit") hits++;
      }
    }
    for (const g of ["mine", "bank", "hunt", "loot"]) expect(goals.get(g) || 0, g).toBeGreaterThan(0);
    expect(abilities).toBeGreaterThan(3);
    expect(breaks).toBeGreaterThan(40);
    expect(banks).toBeGreaterThan(20);
    expect(hits).toBeGreaterThan(10);
  });

  it("bots never move faster than a human can (no speed cheats)", () => {
    const s = new RoyaleSim({ seed: 77, humans: 0 });
    const prev = s.miners.map((m) => ({ x: m.x, y: m.y, alive: m.alive }));
    const maxStep = (ROYALE.abilities.dash.distance / ROYALE.abilities.dash.duration) / 60 + ROYALE.abilities.bomb.knock / 60 + 0.01;
    for (let t = 0; t < 60 * 60; t++) {
      s.step([]);
      s.miners.forEach((m, i) => {
        if (m.alive && prev[i].alive) {
          const d = Math.sqrt((m.x - prev[i].x) ** 2 + (m.y - prev[i].y) ** 2);
          expect(d).toBeLessThanOrEqual(Math.max(maxStep, MINER.speed / 60 + 0.12));
        }
        prev[i] = { x: m.x, y: m.y, alive: m.alive };
      });
    }
  });

  it("bots don't get stuck: each bot covers ground every 10 s", () => {
    const s = new RoyaleSim({ seed: 5150, humans: 0 });
    const last = s.miners.map((m) => ({ x: m.x, y: m.y }));
    for (let t = 1; t <= 60 * 90; t++) {
      s.step([]);
      if (t % 600 === 0) {
        s.miners.forEach((m, i) => {
          const d = Math.abs(m.x - last[i].x) + Math.abs(m.y - last[i].y);
          if (m.alive) expect(d + (s.bots[i].goal === "bank" ? 5 : 0), `bot ${i} goal ${s.bots[i].goal}`).toBeGreaterThan(1);
          last[i] = { x: m.x, y: m.y };
        });
      }
    }
  });

  it("bots are flagged as bots", () => {
    const s = new RoyaleSim({ seed: 1, humans: 1 });
    expect(s.miners[0].isBot).toBe(false);
    expect(s.miners.slice(1).every((m) => m.isBot)).toBe(true);
  });
});
