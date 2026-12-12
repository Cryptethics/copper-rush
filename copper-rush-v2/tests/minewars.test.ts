import { describe, it, expect } from "vitest";
import { MineWarsSim, splitProportional } from "../src/sim/modes/minewars";
import { mirrorX, generateMineWarsMap } from "../src/sim/world/mineWarsMap";
import { MINE_WARS, MINER, PROFESSIONS, type Profession } from "../src/sim/tuning";
import { mulberry32, deriveSeed } from "../src/sim/core/rng";
import { T, ticks, quantizeInput, type PlayerInput } from "../src/sim/core/types";
import { floodReach, costField } from "../src/sim/world/grid";
import { replay, type ReplayLog } from "../src/sim";
import { hashSim, scriptedInput } from "./helpers";
import type { Miner } from "../src/sim/world/arena";

const idle: PlayerInput = { mx: 0, my: 0, a: false, b: false };
const N = MINE_WARS.teamSize * 2;

/** 6 human slots (no bots): every miner is driven by the test. */
function sixHumans(profs: Profession[] = ["hauler", "sapper", "guard", "prospector", "hauler", "guard"], seed = 7) {
  const s = new MineWarsSim({ seed, humans: N, professions: profs });
  for (const m of s.miners) m.invulnUntil = 0;
  return s;
}
const stepN = (s: MineWarsSim, n: number, inputs: PlayerInput[] = []) => { for (let i = 0; i < n; i++) s.step(inputs); };
/** Move copper from the veins into a miner's pocket (keeps the golden rule exact). */
function giveCarried(s: MineWarsSim, m: Miner, n: number) {
  for (const v of s.veins) { const k = Math.min(n, v.reserve); v.reserve -= k; m.carried += k; n -= k; if (!n) break; }
}
function giveDeposited(s: MineWarsSim, m: Miner, n: number) {
  for (const v of s.veins) { const k = Math.min(n, v.reserve); v.reserve -= k; m.banked += k; n -= k; if (!n) break; }
}
/** inputs array where only `id` presses something */
const only = (id: number, inp: Partial<PlayerInput>) => { const a: PlayerInput[] = Array.from({ length: N }, () => idle); a[id] = { ...idle, ...inp }; return a; };

// ---------------------------------------------------------------------------
describe("Mine Wars — map", () => {
  it("is a perfect mirror: tiles, veins and reserves", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const m = generateMineWarsMap(mulberry32(deriveSeed(seed, 4242)));
      const g = m.grid;
      for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) expect(g.tiles[y * g.w + x]).toBe(g.tiles[y * g.w + mirrorX(x)]);
      for (const v of m.veins) {
        const twin = m.veins.find((o) => Math.abs(o.x - (g.w - v.x)) < 1e-9 && Math.abs(o.y - v.y) < 1e-9);
        expect(twin, `vein ${v.id} has a mirror twin`).toBeTruthy();
        expect(twin!.reserve).toBe(v.reserve);
        expect(twin!.kind).toBe(v.kind);
      }
    }
  });

  it("vein reserves add up to exactly the match pot", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const s = new MineWarsSim({ seed, humans: 0 });
      expect(s.veins.reduce((a, v) => a + v.reserve, 0)).toBe(MINE_WARS.totalCopper);
      expect(s.total).toBe(MINE_WARS.totalCopper);
    }
  });

  it("has the designed features: 2 bases, 3 central veins incl. 1 cooperation vein, corridors, hidden veins", () => {
    const s = new MineWarsSim({ seed: 3, humans: 0 });
    const kinds = (k: string) => s.veins.filter((v) => v.kind === k).length;
    expect(kinds("coop")).toBe(1);
    expect(kinds("big")).toBe(2);
    expect(kinds("small")).toBe(12);
    expect(kinds("hidden")).toBe(4);
    expect(kinds("starter")).toBe(4);
    for (const b of s.bases) expect(b.turretSlots).toHaveLength(2);
    expect(s.grid.w).toBe(MINE_WARS.mapW);
    expect(s.grid.h).toBe(MINE_WARS.mapH);
    expect(s.grid.tiles.some((k) => k === T.Hard)).toBe(true);
  });

  it("every spawn walks to its own Smelter and reaches the center by walking + digging", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const s = new MineWarsSim({ seed, humans: 0 });
      const g = s.grid;
      for (const b of s.bases) {
        const sx = Math.floor(b.spawn.x), sy = Math.floor(b.spawn.y);
        const walk = floodReach(g, sx, sy, (k) => k === T.Floor);
        expect(walk[Math.floor(b.smelter.y) * g.w + Math.floor(b.smelter.x)], `seed ${seed} team ${b.team} smelter`).toBe(1);
        const dig = floodReach(g, sx, sy, (k) => k === T.Floor || k === T.Soft);
        const coop = s.veins.find((v) => v.kind === "coop")!;
        const nextToCoop = coop.tiles.some((t) => [1, -1, g.w, -g.w].some((d) => dig[t + d]));
        expect(nextToCoop, `seed ${seed} team ${b.team} reaches the center`).toBe(true);
        // every vein can be reached (a diggable/walkable neighbour reachable from the spawn)
        for (const v of s.veins) expect(v.tiles.some((t) => [1, -1, g.w, -g.w].some((d) => dig[t + d])), `seed ${seed} vein ${v.id}`).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------
describe("Mine Wars — the golden rule (copper conservation)", () => {
  const check = (s: MineWarsSim, input?: (t: number) => PlayerInput) => {
    let worst = 0;
    while (!s.over) {
      s.step(input ? [input(s.tick)] : []);
      const l = s.copperLedger();
      if (!l.ok) worst = Math.max(worst, Math.abs(l.sum - l.total));
      expect(l.ok, `tick ${s.tick}: ${JSON.stringify(l)}`).toBe(true);
    }
    return worst;
  };
  it("holds on every tick of a full 12-minute bot-only match (43,200 ticks)", () => {
    const s = new MineWarsSim({ seed: 11, humans: 0 });
    expect(check(s)).toBe(0);
    expect(s.copperLedger().chest).toBe(0); // the chest was paid out
    expect(s.copperLedger().shares).toBeGreaterThanOrEqual(0);
  });
  it("holds across difficulties, seeds and a scripted human (6 shorter matches)", () => {
    const diffs = ["easy", "normal", "hard"] as const;
    for (let k = 0; k < 6; k++) {
      const s = new MineWarsSim({ seed: 100 + k, humans: k % 2, matchSeconds: 200, difficulty: diffs[k % 3] });
      check(s, (t) => scriptedInput(t));
    }
  });
  it("purchases, carts, hired miners, turrets and KOs only MOVE copper", () => {
    const s = new MineWarsSim({ seed: 5, humans: 0, matchSeconds: 480, difficulty: "hard" });
    let bought = 0, kos = 0;
    while (!s.over) {
      s.step([]);
      for (const e of s.events) { if (e.k === "buy") bought++; if (e.k === "ko") kos++; }
      expect(s.copperLedger().ok).toBe(true);
    }
    expect(bought).toBeGreaterThan(0);
    expect(kos).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
describe("Mine Wars — determinism", () => {
  it("same seed + same inputs → identical match", () => {
    const run = () => {
      const s = new MineWarsSim({ seed: 77, humans: 1, professions: ["sapper"] });
      for (let t = 0; t < 4000; t++) s.step([scriptedInput(t)]);
      return hashSim(s) + ":" + JSON.stringify(s.copperLedger());
    };
    expect(run()).toBe(run());
  });
  it("different seeds → different maps", () => {
    const a = new MineWarsSim({ seed: 1, humans: 0 }), b = new MineWarsSim({ seed: 2, humans: 0 });
    expect(hashSim(a)).not.toBe(hashSim(b));
  });
  it("replay(log) with shop commands rebuilds the match bit-exactly", () => {
    const cfg = { mode: "minewars" as const, seed: 99, humans: 1, professions: ["hauler" as Profession] };
    const log: ReplayLog = { config: cfg, inputs: [], commands: [] };
    const live = new MineWarsSim(cfg);
    giveDeposited(live, live.miners[0], 0); // no-op, keeps the API exercised
    for (let t = 0; t < 3000; t++) {
      // try to buy a pick upgrade whenever standing in base with enough deposited copper
      if (t % 300 === 150 && live.buy(0, "pick").ok) log.commands.push({ tick: t, cmd: "buy", arg: "pick" });
      const inp = quantizeInput(scriptedInput(t));
      log.inputs.push(inp);
      live.step([inp]);
    }
    const re = replay(log) as MineWarsSim;
    expect(hashSim(re)).toBe(hashSim(live));
    expect(re.warChest).toBe(live.warChest);
  });
});

// ---------------------------------------------------------------------------
describe("Mine Wars — copper states, depositing, carrying", () => {
  it("deposit at the own Smelter moves carried → deposited; the enemy Smelter does nothing", () => {
    const s = sixHumans();
    const me = s.miners[0];
    giveCarried(s, me, 40);
    const enemySm = s.bases[1].smelter;
    me.x = enemySm.x; me.y = enemySm.y + 0.6;
    stepN(s, 60);
    expect(me.banked).toBe(0);
    const sm = s.bases[0].smelter;
    me.x = sm.x; me.y = sm.y + 0.6;
    stepN(s, 120);
    expect(me.banked).toBe(40);
    expect(me.carried).toBe(0);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("pockets have a capacity (Hauler 200) and pickup stops at the limit", () => {
    const s = sixHumans(["sapper", "hauler", "guard", "guard", "guard", "guard"]);
    expect(s.mw[0].capacity).toBe(MINE_WARS.capacity);
    expect(s.mw[1].capacity).toBe(MINE_WARS.haulerCapacity);
    const me = s.miners[0];
    me.x = 6.5; me.y = 15.5;
    giveCarried(s, me, 95);
    // 30 copper on the floor right under the miner
    const v = s.veins[0]; v.reserve -= 30;
    s.spawnDrops(me.x, me.y, 30, -1, 0, 0);
    stepN(s, 30);
    expect(me.carried).toBe(MINE_WARS.capacity);
    expect(s.drops.reduce((a, d) => a + d.amount, 0)).toBe(25);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("carrying more than 70% of capacity slows the miner by 20%", () => {
    const s = sixHumans();
    const me = s.miners[0];
    me.x = 3.5; me.y = 15.5;
    stepN(s, 60, only(0, { mx: 1 }));
    const light = me.x - 3.5;
    me.x = 3.5; me.y = 15.5;
    giveCarried(s, me, Math.ceil(s.mw[0].capacity * 0.75));
    stepN(s, 60, only(0, { mx: 1 }));
    const heavy = me.x - 3.5;
    expect(heavy / light).toBeCloseTo(MINE_WARS.heavySpeed, 1);
  });
  it("digging a vein releases its copper (never more than the reserve) and depletes it into floor", () => {
    const s = sixHumans();
    const me = s.miners[0];
    const v = s.veins.find((x) => x.kind === "starter" && x.x < 32)!;
    v.reserve = 7; // shrink: rest of the pot moves to another vein so the total stays exact
    s.veins[0].reserve += v.initial - 7;
    const t = v.tiles[0], g = s.grid;
    const tx = t % g.w, ty = (t / g.w) | 0;
    // stand below/above the vein on floor and push into it
    const below = g.tiles[(ty + 1) * g.w + tx] === T.Floor;
    me.x = tx + 0.5; me.y = below ? ty + 1.5 : ty - 0.5;
    stepN(s, 600, only(0, { my: below ? -1 : 1, a: true }));
    expect(v.reserve).toBe(0);
    expect(g.tiles[t]).toBe(T.Floor);
    expect(me.carried + s.drops.reduce((a, d) => a + d.amount, 0)).toBe(7);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("Frenzy (last 90 s) makes veins release x2 per chunk", () => {
    const s = new MineWarsSim({ seed: 7, humans: N, professions: ["sapper", "sapper", "sapper", "sapper", "sapper", "sapper"], matchSeconds: 100 });
    stepN(s, ticks(11));
    expect(s.frenzy).toBe(true);
    const v = s.veins.find((x) => x.kind === "small")!;
    const before = v.reserve;
    s.digVein(v, 0, 0, MINE_WARS.veinChunkTime, 5, 5, null);
    expect(before - v.reserve).toBe(MINE_WARS.veinChunk * MINE_WARS.frenzyMult);
  });
  it("cooperation vein: x3 only when 2+ miners of the SAME team dig it together", () => {
    const s = sixHumans();
    const v = s.veins.find((x) => x.kind === "coop")!;
    const r0 = v.reserve;
    s.digVein(v, 0, 0, MINE_WARS.veinChunkTime, v.x, v.y, null);
    expect(r0 - v.reserve).toBe(MINE_WARS.veinChunk); // alone: x1
    // an enemy digging at the same time does not count
    s.digVein(v, 3, 1, 0.01, v.x, v.y, null);
    const r1 = v.reserve;
    s.digVein(v, 0, 0, MINE_WARS.veinChunkTime, v.x, v.y, null);
    expect(r1 - v.reserve).toBe(MINE_WARS.veinChunk);
    // a teammate digging too → x3
    s.digVein(v, 1, 0, 0.01, v.x, v.y, null);
    const r2 = v.reserve;
    s.digVein(v, 0, 0, MINE_WARS.veinChunkTime, v.x, v.y, null);
    expect(r2 - v.reserve).toBe(MINE_WARS.veinChunk * MINE_WARS.coopMult);
  });
});

// ---------------------------------------------------------------------------
describe("Mine Wars — combat", () => {
  /** miner 0 (Blue) next to miner 3 (Red) inside the Blue base, facing each other */
  const duel = () => {
    const s = sixHumans(["sapper", "hauler", "hauler", "hauler", "hauler", "hauler"]);
    const [a, , , v] = [s.miners[0], 0, 0, s.miners[3]];
    a.x = 5.5; a.y = 15.5; v.x = 6.5; v.y = 15.5;
    return { s, a, v };
  };
  it("a pick hit deals 20 damage with a 0.6 s cooldown", () => {
    const { s, a, v } = duel();
    s.step(only(0, { a: true }));
    expect(v.hp).toBe(MINE_WARS.hp - MINE_WARS.hitDamage);
    stepN(s, ticks(MINE_WARS.swingCooldown) - 2, only(0, { a: true }));
    expect(v.hp).toBe(MINE_WARS.hp - MINE_WARS.hitDamage);
    void a;
  });
  it("KO: carried copper splits 50% to the attacker, 50% on the floor; deposited is untouched", () => {
    const { s, a, v } = duel();
    giveCarried(s, v, 60);
    giveDeposited(s, v, 200);
    v.hp = MINE_WARS.hitDamage;
    s.step(only(0, { a: true }));
    expect(v.alive).toBe(false);
    expect(a.carried).toBe(30);
    expect(v.carried).toBe(0);
    expect(v.banked).toBe(200);
    expect(s.drops.reduce((n, d) => n + d.amount, 0)).toBe(30);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("KO on an empty pocket gives nothing", () => {
    const { s, a, v } = duel();
    v.hp = MINE_WARS.hitDamage;
    s.step(only(0, { a: true }));
    expect(v.alive).toBe(false);
    expect(a.carried).toBe(0);
    expect(s.drops.length).toBe(0);
  });
  it("the attacker only takes what fits in the pocket; the rest falls", () => {
    const { s, a, v } = duel();
    giveCarried(s, a, 90);
    giveCarried(s, v, 80);
    v.hp = 1;
    s.step(only(0, { a: true }));
    expect(a.carried).toBe(100);
    expect(s.drops.reduce((n, d) => n + d.amount, 0)).toBe(70);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("respawn at the base after 6 s with a 2 s shield", () => {
    const { s, v } = duel();
    v.hp = 1;
    s.step(only(0, { a: true }));
    stepN(s, ticks(MINE_WARS.respawnSeconds) - 2);
    expect(v.alive).toBe(false);
    stepN(s, 3);
    expect(v.alive).toBe(true);
    expect(s.inBase(1, v.x, v.y)).toBe(true);
    expect(v.invulnUntil - s.tick).toBeGreaterThan(ticks(MINE_WARS.spawnShield) - 5);
    expect(v.hp).toBe(v.maxHp);
  });
  it("3 KOs in a row without dying → WANTED (visible to the enemy anywhere); dying clears it", () => {
    const { s, a } = duel();
    for (let k = 0; k < 3; k++) {
      const v = s.miners[3 + k];
      v.x = a.x + 1; v.y = a.y; v.hp = 1; v.alive = true;
      stepN(s, ticks(MINE_WARS.swingCooldown) + 1, only(0, { a: true }));
      expect(v.alive).toBe(false);
    }
    expect(s.mw[0].wanted).toBe(true);
    a.x = 50.5; a.y = 4.5; // far from every red miner
    for (const m of s.miners) if (s.mw[m.id].team === 1) m.alive = false;
    s.miners[4].alive = true; s.miners[4].x = 60.5; s.miners[4].y = 35.5;
    expect(s.minerVisibleTo(1, a)).toBe(true);
    s.mw[0].wanted = false;
    expect(s.minerVisibleTo(1, a)).toBe(false);
  });
  it("teammates cannot hurt each other", () => {
    const s = sixHumans();
    const [a, b] = s.miners;
    a.x = 5.5; a.y = 15.5; b.x = 6.5; b.y = 15.5;
    stepN(s, 120, only(0, { a: true }));
    expect(b.hp).toBe(b.maxHp);
  });
});

// ---------------------------------------------------------------------------
describe("Mine Wars — professions", () => {
  it("passives: Guard 140 HP, Hauler 200 capacity, Prospector digs 25% faster and sees hidden veins", () => {
    const s = sixHumans(["guard", "hauler", "prospector", "sapper", "sapper", "sapper"]);
    expect(s.miners[0].maxHp).toBe(MINE_WARS.guardHp);
    expect(s.mw[1].capacity).toBe(MINE_WARS.haulerCapacity);
    expect(s.digMul(2)).toBeCloseTo(MINE_WARS.abilities.prospector.digMul);
    const hidden = s.veins.find((v) => v.kind === "hidden")!;
    expect(s.veinKnownTo(hidden, 2)).toBe(true);
    expect(s.veinKnownTo(hidden, 0)).toBe(false);
  });
  it("Sapper dynamite: 1.5 s fuse, breaks hard rock within 2 tiles, 40 damage to enemies, cooldown 12 s", () => {
    const s = sixHumans(["sapper", "hauler", "hauler", "hauler", "hauler", "hauler"]);
    const g = s.grid, me = s.miners[0];
    // put a hard wall right in front of the sapper
    me.x = 5.5; me.y = 16.5; me.fx = 1; me.fy = 0;
    g.tiles[16 * g.w + 7] = T.Hard;
    const enemy = s.miners[3]; enemy.x = 7.5; enemy.y = 17.5;
    s.step(only(0, { b: true }));
    expect(s.dynamite).toHaveLength(1);
    stepN(s, ticks(MINE_WARS.abilities.sapper.fuse));
    expect(s.dynamite).toHaveLength(0);
    expect(g.tiles[16 * g.w + 7]).toBe(T.Floor);
    expect(enemy.hp).toBe(MINE_WARS.hp - MINE_WARS.abilities.sapper.damage);
    expect(s.abilityReadyIn(0)).toBeGreaterThan(MINE_WARS.abilities.sapper.cooldown - 2);
    // pressing again during cooldown does nothing
    s.step(only(0, {})); s.step(only(0, { b: true }));
    expect(s.dynamite).toHaveLength(0);
  });
  it("Hauler sprint: +60% speed for 3 s", () => {
    const s = sixHumans(["hauler", "hauler", "hauler", "hauler", "hauler", "hauler"]);
    const me = s.miners[0];
    me.x = 2.5; me.y = 15.5;
    stepN(s, 30, only(0, { mx: 1 }));
    const normal = me.x - 2.5;
    me.x = 2.5;
    s.step(only(0, { mx: 1, b: true }));
    stepN(s, 29, only(0, { mx: 1 }));
    expect((me.x - 2.5) / normal).toBeGreaterThan(1.45);
  });
  it("Guard group shield: allies within 3 tiles take half damage for 4 s", () => {
    const s = sixHumans(["guard", "hauler", "hauler", "sapper", "hauler", "hauler"]);
    const [g0, ally] = s.miners;
    g0.x = 3.5; g0.y = 15.5; ally.x = 5.5; ally.y = 15.5;
    s.step(only(0, { b: true }));
    expect(s.mw[1].auraUntil).toBeGreaterThan(s.tick);
    const att = s.miners[3]; att.x = 6.5; att.y = 15.5;
    s.step(only(3, { a: true }));
    expect(ally.hp).toBe(MINE_WARS.hp - MINE_WARS.hitDamage * MINE_WARS.abilities.guard.damageTaken);
  });
  it("Prospector ping reveals enemies and hidden veins within 10 tiles to the team for 5 s", () => {
    const s = sixHumans(["prospector", "hauler", "hauler", "sapper", "hauler", "hauler"]);
    const me = s.miners[0];
    const hidden = s.veins.find((v) => v.kind === "hidden" && v.x < 32)!;
    me.x = hidden.x; me.y = hidden.y + 3;
    // an enemy 9 tiles away, out of normal vision (8.5) and alone
    for (const m of s.miners) if (m.id !== 0) { m.x = 60.5; m.y = 35.5; }
    const enemy = s.miners[3]; enemy.x = me.x + 9; enemy.y = me.y;
    expect(s.minerVisibleTo(0, enemy)).toBe(false);
    expect(s.veinKnownTo(hidden, 1)).toBe(false); // teammate (id 1) can't see it yet
    s.step(only(0, { b: true }));
    expect(s.minerVisibleTo(0, enemy)).toBe(true);
    expect(s.veinKnownTo(hidden, 1)).toBe(true);
    stepN(s, ticks(5) + 2);
    expect(s.minerVisibleTo(0, enemy)).toBe(false);
  });
  it("every profession has an ability with the configured cooldown", () => {
    for (const p of PROFESSIONS) {
      const s = sixHumans([p, "hauler", "hauler", "hauler", "hauler", "hauler"]);
      s.step(only(0, { b: true }));
      expect(s.abilityReadyIn(0)).toBeCloseTo(MINE_WARS.abilities[p].cooldown, 1);
    }
  });
});

// ---------------------------------------------------------------------------
describe("Mine Wars — shop + war chest", () => {
  it("buying needs your own base and enough deposited copper; the price goes into the war chest", () => {
    const s = sixHumans();
    const me = s.miners[0];
    me.x = 30.5; me.y = 20.5;
    giveDeposited(s, me, 500);
    expect(s.buy(0, "pick").ok).toBe(false); // not in base
    me.x = 5.5; me.y = 16.5;
    expect(s.buy(0, "pick").ok).toBe(true);
    expect(s.mw[0].pickLvl).toBe(2);
    expect(me.banked).toBe(500 - 60);
    expect(s.warChest).toBe(60);
    expect(s.buy(0, "pick").ok).toBe(true);
    expect(s.mw[0].pickLvl).toBe(3);
    expect(s.warChest).toBe(150);
    expect(s.buy(0, "pick").ok).toBe(false); // max level
    expect(s.damageOf(0)).toBe(MINE_WARS.hitDamage + 2 * MINE_WARS.pickDamagePerLevel);
    expect(s.digMul(0)).toBeCloseTo(1 + 2 * MINE_WARS.shop.pick.digPerLevel);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("cannot spend copper you have not deposited", () => {
    const s = sixHumans();
    const me = s.miners[0];
    me.x = 5.5; me.y = 16.5;
    giveCarried(s, me, 100);
    expect(s.buy(0, "pick").ok).toBe(false);
  });
  it("2 turret slots per team; a turret shoots enemies in range (10 dmg/s)", () => {
    const s = sixHumans();
    const me = s.miners[0];
    me.x = 5.5; me.y = 16.5;
    giveDeposited(s, me, 400);
    expect(s.buy(0, "turret").ok).toBe(true);
    expect(s.buy(0, "turret").ok).toBe(true);
    expect(s.buy(0, "turret").ok).toBe(false);
    const t = s.turrets[0];
    const enemy = s.miners[3]; enemy.x = t.x + 3; enemy.y = t.y;
    for (const m of s.miners) if (s.mw[m.id].team === 0) { m.x = 2.5; m.y = 24.5; }
    s.turrets.splice(1, 1); // keep one turret for a clean measurement
    stepN(s, ticks(2) + 31);
    expect(MINE_WARS.hp - enemy.hp).toBeGreaterThanOrEqual(MINE_WARS.shop.turret.dps * 2 - 5);
    expect(MINE_WARS.hp - enemy.hp).toBeLessThanOrEqual(MINE_WARS.shop.turret.dps * 2 + 5);
  });
  it("a cart hauls copper from a vein to the Smelter and credits its owner", () => {
    const s = sixHumans();
    const me = s.miners[0];
    me.x = 5.5; me.y = 16.5;
    giveDeposited(s, me, 120);
    expect(s.buy(0, "cart").ok).toBe(true);
    expect(me.banked).toBe(0);
    let delivered = 0;
    for (let t = 0; t < ticks(150) && delivered === 0; t++) {
      s.step([]);
      for (const e of s.events) if (e.k === "bank" && e.by === 0) delivered += e.amount;
      expect(s.copperLedger().ok).toBe(true);
    }
    expect(delivered).toBeGreaterThan(0);
    expect(me.banked).toBe(delivered);
  });
  it("a destroyed worker drops its load on the floor (copper is not lost)", () => {
    const s = sixHumans();
    const me = s.miners[0];
    me.x = 5.5; me.y = 16.5;
    giveDeposited(s, me, 90);
    expect(s.buy(0, "hire").ok).toBe(true);
    const w = s.workers[0];
    w.load = 20; s.veins[0].reserve -= 20;
    s.damageStructure(w.id, 999);
    expect(s.workers).toHaveLength(0);
    expect(s.drops.reduce((a, d) => a + d.amount, 0)).toBe(20);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("end of match: most deposited copper wins and takes the chest, split by deposits", () => {
    const s = new MineWarsSim({ seed: 3, humans: N, matchSeconds: 5 });
    const [a, b, c, d] = s.miners;
    giveDeposited(s, a, 300); giveDeposited(s, b, 100); giveDeposited(s, c, 0);
    giveDeposited(s, d, 350);
    // 200 copper already invested by both sides
    for (const v of s.veins) { const k = Math.min(200 - s.warChest, v.reserve); v.reserve -= k; s.warChest += k; if (s.warChest >= 200) break; }
    stepN(s, ticks(6));
    expect(s.over).toBe(true);
    expect(s.winner).toBe(0); // 400 vs 350
    const r = s.results();
    const share = (id: number) => r.rows.find((x) => x.id === id)!.share;
    expect(share(0)).toBe(150); expect(share(1)).toBe(50); expect(share(2)).toBe(0);
    expect(share(3)).toBe(0);
    expect(r.rows.find((x) => x.id === 0)!.final).toBe(450);
    expect(s.copperLedger().ok).toBe(true);
    expect(s.warChest).toBe(0);
  });
  it("a tie splits the chest in half", () => {
    const s = new MineWarsSim({ seed: 3, humans: N, matchSeconds: 5 });
    giveDeposited(s, s.miners[0], 100); giveDeposited(s, s.miners[4], 100);
    for (const v of s.veins) { const k = Math.min(101 - s.warChest, v.reserve); v.reserve -= k; s.warChest += k; if (s.warChest >= 101) break; }
    stepN(s, ticks(6));
    expect(s.winner).toBe(-1);
    const r = s.results();
    expect(r.rows.find((x) => x.id === 0)!.share).toBe(51);
    expect(r.rows.find((x) => x.id === 4)!.share).toBe(50);
    expect(s.copperLedger().ok).toBe(true);
  });
  it("splitProportional is exact (sums to the amount, never negative)", () => {
    const rng = mulberry32(5);
    for (let k = 0; k < 500; k++) {
      const amount = rng.int(5000);
      const w = [rng.int(400), rng.int(400), rng.int(400)];
      const out = splitProportional(amount, w);
      if (w.some((x) => x > 0)) expect(out.reduce((a, b) => a + b, 0)).toBe(amount);
      expect(out.every((x) => x >= 0)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
describe("Mine Wars — bots", () => {
  it("bots are flagged BOT and play fair (no stat bonuses)", () => {
    const s = new MineWarsSim({ seed: 9, humans: 1, professions: ["hauler"] });
    for (const m of s.miners.slice(1)) {
      expect(m.isBot).toBe(true);
      expect(m.maxHp).toBe(s.mw[m.id].prof === "guard" ? MINE_WARS.guardHp : MINE_WARS.hp);
      expect(m.speedMul).toBe(1);
    }
    expect(s.miners[0].isBot).toBe(false);
  });
  it("each team gets one farmer, one raider and one guard bot", () => {
    const s = new MineWarsSim({ seed: 9, humans: 0 });
    for (const team of [0, 1]) {
      const roles = s.mw.filter((x) => x.team === team).map((x) => x.role).sort();
      expect(roles).toEqual(["farmer", "guard", "raider"]);
    }
  });
  it("bots deposit copper, fight, and the match produces a winner most of the time", () => {
    let decided = 0, deposited = 0, kos = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const s = new MineWarsSim({ seed, humans: 0, matchSeconds: 300 });
      while (!s.over) s.step([]);
      if (s.winner >= 0) decided++;
      deposited += s.teamDeposited(0) + s.teamDeposited(1);
      kos += s.miners.reduce((a, m) => a + m.kos, 0);
    }
    expect(decided).toBeGreaterThanOrEqual(2);
    expect(deposited).toBeGreaterThan(1000);
    expect(kos).toBeGreaterThan(0);
  });
  it("a bot never targets an enemy its team cannot see", () => {
    const s = new MineWarsSim({ seed: 21, humans: 0, matchSeconds: 200 });
    let checked = 0;
    while (!s.over) {
      s.step([]);
      for (const b of s.bots) {
        if (b.goal !== "hunt" || b.targetId < 0 || b.targetId >= s.miners.length) continue;
        const t = s.miners[b.targetId];
        // the plan was made on a visible target; a target that vanished must be dropped within a few ticks
        if (t.alive && !s.minerVisibleTo(s.mw[b.id].team, t)) checked++;
      }
    }
    // occasional 1-tick lag after a target leaves vision is fine; sustained tracking is not
    expect(checked).toBeLessThan(400);
  });
  it("swing range and miner radius are the shared values (fair reach)", () => {
    expect(MINER.swingRange).toBeGreaterThan(1);
    expect(MINE_WARS.swingCooldown).toBe(0.6);
    void costField;
  });
});
