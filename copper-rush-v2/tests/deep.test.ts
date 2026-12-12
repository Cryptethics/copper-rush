import { describe, it, expect } from "vitest";
import { DeepDiveSim } from "../src/sim/modes/deepdive";
import { autoplayDeep, DeepAutopilot } from "../src/sim/bots/deepAutopilot";
import { T } from "../src/sim/core/types";
import { MINER, UPGRADES } from "../src/sim/tuning";
import { floodReach } from "../src/sim/world/grid";

const idle = { mx: 0, my: 0, a: false, b: false };

describe("Deep Dive", () => {
  it("push-to-dig breaks soft rock in ~0.42 s and never breaks hard rock", () => {
    const s = new DeepDiveSim({ seed: 5 });
    const g = s.grid, p = s.player;
    // build a test corridor: player at (5,5), soft at (6,5), hard at (5,6)
    for (let y = 3; y <= 7; y++) for (let x = 3; x <= 8; x++) { g.tiles[y * g.w + x] = T.Floor; g.copper[y * g.w + x] = 0; }
    g.tiles[5 * g.w + 6] = T.Soft; g.tiles[6 * g.w + 5] = T.Hard;
    p.x = 5.5; p.y = 5.5; s.gases = []; s.bats = []; s.nextCaveTick = Infinity;
    let t = 0;
    while (g.tiles[5 * g.w + 6] === T.Soft && t < 200) { s.step([{ mx: 1, my: 0, a: false, b: false }]); t++; }
    expect(g.tiles[5 * g.w + 6]).toBe(T.Floor);
    expect(t / 60).toBeGreaterThan(MINER.digTime.soft * 0.8);
    expect(t / 60).toBeLessThan(MINER.digTime.soft * 1.6 + 0.3);
    p.x = 5.5; p.y = 5.5;
    for (let i = 0; i < 300; i++) s.step([{ mx: 0, my: 1, a: true, b: false }]);
    expect(g.tiles[6 * g.w + 5]).toBe(T.Hard);
  });

  it("ore releases exactly its copper as drops", () => {
    const s = new DeepDiveSim({ seed: 9 });
    const g = s.grid, p = s.player;
    for (let y = 3; y <= 7; y++) for (let x = 3; x <= 8; x++) { g.tiles[y * g.w + x] = T.Floor; g.copper[y * g.w + x] = 0; g.ore[y * g.w + x] = 0; }
    g.tiles[5 * g.w + 6] = T.Ore; g.ore[5 * g.w + 6] = 4;
    p.x = 5.5; p.y = 5.5; s.gases = []; s.bats = []; s.nextCaveTick = Infinity; s.drops = [];
    while (g.tiles[5 * g.w + 6] === T.Ore) s.step([{ mx: 1, my: 0, a: false, b: false }]);
    const dropped = s.drops.reduce((a, d) => a + d.amount, 0);
    const picked = s.floorCopper;
    expect(dropped + picked).toBe(4);
  });

  it("elevator opens exactly at the quota and riding it offers 3 upgrades", () => {
    const s = new DeepDiveSim({ seed: 11 });
    (s as any).gainCopper(s.quota - 1, 1, 1);
    s.step([idle]);
    expect(s.elevatorOpen).toBe(false);
    (s as any).gainCopper(1, 1, 1);
    s.step([idle]);
    expect(s.elevatorOpen).toBe(true);
    s.player.x = s.elevator.x + 0.5; s.player.y = s.elevator.y + 0.5;
    s.step([idle]);
    expect(s.phase).toBe("choose");
    expect(new Set(s.offer).size).toBe(3);
    const pick = s.offer[0];
    s.chooseUpgrade(0);
    expect(s.floor).toBe(1);
    expect(s.upgrades[pick]).toBe(1);
  });

  it("upgrades change stats; synergy unlocks with both parts", () => {
    const s = new DeepDiveSim({ seed: 3 });
    const apply = (id: keyof typeof UPGRADES) => { s.phase = "choose"; s.offer = [id as any]; s.chooseUpgrade(0); };
    apply("steelBoots");
    expect(s.player.speedMul).toBeCloseTo(1.12);
    apply("heartyLunch");
    expect(s.player.maxHp).toBe(4);
    expect(s.player.hp).toBe(4);
    apply("blastMiner");
    expect(s.player.ability?.id).toBe("bomb");
    apply("chainReaction");
    expect(s.synergies).toContain("demolition");
  });

  it("gas sleeps, then wakes and hunts; touching it costs a heart with i-frames", () => {
    const s = new DeepDiveSim({ seed: 21 });
    const gas = s.gases[0];
    expect(gas.awake).toBe(false);
    gas.wakeTick = s.floorTick + 1;
    s.step([idle]); s.step([idle]);
    expect(gas.awake).toBe(true);
    gas.x = s.player.x + 0.3; gas.y = s.player.y;
    s.player.invulnUntil = 0;
    const hp = s.player.hp;
    s.step([idle]);
    expect(s.player.hp).toBe(hp - 1);
    s.step([idle]);
    expect(s.player.hp).toBe(hp - 1); // invulnerable right after
  });

  it("cave-ins never trap the player away from the elevator", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const s = new DeepDiveSim({ seed });
      (s as any).buildFloor(3);
      s.gases = []; s.bats = [];
      for (let i = 0; i < 60 * 40; i++) {
        s.player.invulnUntil = s.tick + 100;
        s.step([{ mx: Math.sign(Math.sin(i / 40)), my: Math.sign(Math.cos(i / 55)), a: i % 3 === 0, b: false }]);
      }
      const r = floodReach(s.grid, Math.floor(s.player.x), Math.floor(s.player.y), (k: number) => k !== T.Hard && k !== T.Bedrock);
      expect(r[s.elevator.y * s.grid.w + s.elevator.x]).toBe(1);
    }
  });

  it("boss dies when the 4 valves are broken → victory", () => {
    const s = new DeepDiveSim({ seed: 2 });
    (s as any).buildFloor(5);
    expect(s.boss).not.toBeNull();
    for (const v of s.valves) { (s as any).afterBreak(v.x, v.y, T.Valve); }
    expect(s.phase).toBe("victory");
    expect(s.over).toBe(true);
  });

  it("every floor of every seed is completable (autopilot with god mode reaches victory)", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const s = new DeepDiveSim({ seed: seed * 31 });
      const ap = new DeepAutopilot(s);
      let guard = 0;
      while (!s.over && guard++ < 60 * 60 * 10) {
        if (s.phase === "choose") { s.chooseUpgrade(0); continue; }
        s.player.invulnUntil = s.tick + 10;
        s.step([ap.think()]);
      }
      expect(s.phase, `seed ${seed * 31} stuck on floor ${s.floor + 1}`).toBe("victory");
    }
  });

  it("difficulty: a non-dodging autopilot usually dies before the end (threats matter)", () => {
    let deaths = 0, floors = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const s = autoplayDeep(new DeepDiveSim({ seed: seed * 31 }));
      if (s.phase === "dead") deaths++;
      floors += s.floor + 1;
    }
    expect(deaths).toBeGreaterThanOrEqual(3);
    expect(floors / 8).toBeGreaterThanOrEqual(3); // but not instantly
  });

  it("results screen data is complete", () => {
    const s = new DeepDiveSim({ seed: 4 });
    const ap = new DeepAutopilot(s);
    for (let i = 0; i < 600; i++) s.step([ap.think()]);
    const r = s.results();
    expect(r.copper).toBeGreaterThan(0);
    expect(r.score).toBeGreaterThan(0);
    expect(r.floor).toBeGreaterThanOrEqual(1);
  });
});
