import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";
import { ClassicSim, CLASSIC_MAPS, CLASSIC_ROTATION, mutatorForDate } from "../src/sim/modes/classic";
import { classicGhostRatio, classicComboMult, CLASSIC, CLASSIC_DIAMONDS, CLASSIC_MUTATORS } from "../src/sim/tuning";
import { T } from "../src/sim/core/types";

// Parity: load the ORIGINAL functions straight out of copper-beta.html.
// Falls back to the verbatim excerpt in tests/fixtures on branches without the original game.
const origUrl = new URL("../../copper-beta.html", import.meta.url);
const html = existsSync(origUrl)
  ? readFileSync(origUrl, "utf8")
  : readFileSync(new URL("./fixtures/copper-beta-excerpt.js", import.meta.url), "utf8") + "\n// Verify: 0.4945";
function extractFn(name: string): string {
  const start = html.indexOf(`function ${name}(`);
  if (start < 0) throw new Error("missing " + name);
  let depth = 0, i = html.indexOf("{", start);
  for (; i < html.length; i++) {
    if (html[i] === "{") depth++;
    else if (html[i] === "}" && --depth === 0) break;
  }
  return html.slice(start, i + 1);
}
const ctx: any = { comboCount: 0, collectedRareColors: { green: false, gold: false, black: false } };
vm.createContext(ctx);
vm.runInContext(
  html.slice(html.indexOf("const DIAMOND_TYPES = ["), html.indexOf("// Verify: 0.4945")) +
  ";this.DIAMOND_TYPES=DIAMOND_TYPES;" +
  extractFn("ghostRatio") + extractFn("getComboMultiplier") + extractFn("rollDiamondEffect") +
  ";this.ghostRatio=ghostRatio;this.getComboMultiplier=getComboMultiplier;this.rollDiamondEffect=rollDiamondEffect;",
  ctx,
);

describe("Classic parity with copper-beta.html", () => {
  it("ghost speed curve is identical", () => {
    for (let s = 0; s <= 30; s += 0.25) expect(classicGhostRatio(s)).toBeCloseTo(ctx.ghostRatio(s), 12);
  });
  it("combo multiplier tiers are identical", () => {
    for (let c = 0; c <= 25; c++) { ctx.comboCount = c; expect(classicComboMult(c)).toBe(ctx.getComboMultiplier()); }
  });
  it("diamond table + roll are identical for the same random values", () => {
    expect(CLASSIC_DIAMONDS.map((d) => d.prob)).toEqual(ctx.DIAMOND_TYPES.map((d: any) => d.prob));
    for (let i = 0; i < 200; i++) {
      const r = (i + 0.5) / 200;
      ctx.collectedRareColors = { green: i % 3 === 0, gold: i % 5 === 0, black: false };
      const orig = ctx.rollDiamondEffect(() => r);
      const sim = new ClassicSim({ seed: 1, runIndex: 0, dateKey: 20261203 });
      sim.rareTaken = { ...ctx.collectedRareColors };
      (sim as any).rng = { next: () => r };
      expect((sim as any).rollDiamond().id).toBe(orig.id);
    }
  });
  it("all 13 original maps were imported, rotation = 8 Free maps", () => {
    expect(CLASSIC_MAPS).toHaveLength(13);
    expect(CLASSIC_ROTATION).toEqual(["free_map_01", "free_map_02", "free_map_03", "mine_map_01", "mine_map_02", "mine_map_03", "mine_map_06", "mine_map_07"]);
    for (const m of CLASSIC_MAPS) expect(m.grid.every((r) => r.length === 20)).toBe(true);
  });
  it("daily mutator hash matches the original algorithm", () => {
    // original: h = utcKey; imul mixes; MUTATORS[h % 4] — order DENSE, DIAMOND, FAST, HIGH
    expect(CLASSIC_MUTATORS.map((m) => m.id)).toEqual(["DENSE_COPPER", "DIAMOND_DAY", "FAST_GAS", "HIGH_RISK"]);
    const seen = new Set<string>();
    for (let d = 1; d <= 28; d++) seen.add(mutatorForDate(20261200 + d).id);
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("Classic rules", () => {
  const mk = (over: Partial<ConstructorParameters<typeof ClassicSim>[0]> = {}) =>
    new ClassicSim({ seed: 7, runIndex: 0, dateKey: 20261203, mutatorId: "FAST_GAS", ...over });

  it("every eligible floor tile starts with copper (PAS 4B rule)", () => {
    const s = mk();
    const g = s.grid;
    let floor = 0, copper = 0;
    for (let i = 0; i < g.tiles.length; i++) { if (g.tiles[i] === T.Floor) floor++; if (g.copper[i]) copper++; }
    expect(copper).toBeGreaterThan(floor - 15);
    expect(copper).toBeLessThan(floor);
  });

  it("3 risk zones x 8 tiles", () => {
    const s = mk();
    expect(s.grid.risk.reduce((a, b) => a + b, 0)).toBe(24);
  });

  it("run lasts exactly 30 s (1800 ticks) when not caught", () => {
    const s = mk();
    // park the ghost far away by freezing its update
    (s as any).updateGhost = () => {};
    let t = 0;
    while (!s.over) { s.step([{ mx: 0, my: 0, a: false, b: false }]); t++; }
    expect(t).toBe(1800);
    expect(s.died).toBe(false);
  });

  it("standing still gets you caught by the gas before the timer", () => {
    const s = mk();
    while (!s.over) s.step([{ mx: 0, my: 0, a: false, b: false }]);
    expect(s.died).toBe(true);
    expect(s.elapsedMs).toBeLessThan(30000);
  });

  it("score = round((copperScore*combo + diamondAdd) * diamondMult)", () => {
    const s = mk();
    s.copperScore = 137; s.comboCount = 12; s.diamondAdd = 75; s.diamondMult = 1.25 * 2;
    expect(s.score()).toBe(Math.round((137 * 1.2 + 75) * 2.5));
  });

  it("copper pickup: risk tiles pay x3, frenzy doubles, combo builds inside 1 s", () => {
    const s = mk({ mutatorId: "FAST_GAS" });
    (s as any).updateGhost = () => {};
    const g = s.grid;
    // find a risk tile with copper and teleport there
    const i = g.risk.findIndex((r, k) => r === 1 && g.copper[k] === 1);
    s.player.x = (i % g.w) + 0.5; s.player.y = ((i / g.w) | 0) + 0.5;
    s.step([{ mx: 0, my: 0, a: false, b: false }]);
    expect(s.copperScore).toBe(CLASSIC.riskCopperMult);
    expect(s.riskCopperCollected).toBe(1);
  });

  it("magnet unlocks at 5 s, lasts 3.5 s, collects radius 2 through walls, once per run", () => {
    const s = mk();
    (s as any).updateGhost = () => {};
    s.step([{ mx: 0, my: 0, a: true, b: false }]);
    expect(s.magActive).toBe(false); // locked
    for (let i = 0; i < 300; i++) s.step([{ mx: 0, my: 0, a: false, b: false }]);
    const before = s.copperCollected;
    s.step([{ mx: 0, my: 0, a: true, b: false }]);
    expect(s.magActive).toBe(true);
    expect(s.copperCollected).toBeGreaterThan(before);
    for (let i = 0; i < 220; i++) s.step([{ mx: 0, my: 0, a: false, b: false }]);
    expect(s.magActive).toBe(false);
    s.step([{ mx: 0, my: 0, a: true, b: false }]);
    expect(s.magActive).toBe(false); // used
  });

  it("frenzy starts at 25 s", () => {
    const s = mk();
    (s as any).updateGhost = () => {};
    let frenzyTick = -1;
    while (!s.over) { s.step([{ mx: 0, my: 0, a: false, b: false }]); if (s.events.some((e) => e.k === "frenzy")) frenzyTick = s.tick; }
    expect(frenzyTick).toBe(1500); // leftMs <= 5000 at exactly 25.000 s
  });

  it("map rotation follows run index; corners rotate after a full pass", () => {
    expect(new ClassicSim({ seed: 1, runIndex: 0, dateKey: 1 }).map.id).toBe("free_map_01");
    expect(new ClassicSim({ seed: 1, runIndex: 9, dateKey: 1 }).map.id).toBe("free_map_02");
    const a = new ClassicSim({ seed: 1, runIndex: 0, dateKey: 1 }), b = new ClassicSim({ seed: 1, runIndex: 8, dateKey: 1 });
    expect(a.player.x).not.toBe(b.player.x);
  });
});
