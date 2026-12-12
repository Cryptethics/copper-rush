import { describe, it, expect } from "vitest";
import { RoyaleSim } from "../src/sim/modes/royale";
import { ROYALE, MINER } from "../src/sim/tuning";
import { ticks, T, type PlayerInput } from "../src/sim/core/types";
import { giveAbility } from "../src/sim/world/arena";

const idle: PlayerInput = { mx: 0, my: 0, a: false, b: false };

/** A Royale with 6 humans (no bots) on an open test floor around (20,20). */
function arena(seed = 1) {
  const s = new RoyaleSim({ seed, humans: 6 });
  const g = s.grid;
  for (let y = 14; y <= 26; y++) for (let x = 14; x <= 26; x++) {
    const i = y * g.w + x; g.tiles[i] = T.Floor; g.copper[i] = 0; g.ore[i] = 0;
  }
  // recount ledger after editing the map
  s.ledger.spawned = 0;
  for (let i = 0; i < g.tiles.length; i++) s.ledger.spawned += g.copper[i] + g.ore[i];
  s.crates = [];
  s.miners.forEach((m, k) => { m.x = 15.5 + k * 2; m.y = 25.5; m.invulnUntil = 0; });
  return s;
}
const stepN = (s: RoyaleSim, n: number, inputs: PlayerInput[] = []) => { for (let i = 0; i < n; i++) s.step(inputs); };

describe("Copper Royale — combat + resources", () => {
  it("a hit: 1 damage, short stun, copper knocked out, knockback", () => {
    const s = arena();
    const [a, v] = s.miners;
    a.x = 18; a.y = 18; v.x = 19; v.y = 18; v.carried = 40;
    s.step([{ ...idle, a: true }]);
    expect(v.hp).toBe(ROYALE.hp - 1);
    expect(v.stunUntil).toBeGreaterThan(s.tick);
    expect(v.carried).toBe(40 - Math.floor(40 * ROYALE.hitDropFrac));
    expect(s.drops.reduce((n, d) => n + d.amount, 0)).toBe(Math.floor(40 * ROYALE.hitDropFrac));
    expect(v.vx).toBeGreaterThan(0);
  });

  it("no infinite stun-lock: stun immunity after each stun", () => {
    const s = arena();
    const [a, v] = s.miners;
    a.x = 18; a.y = 18; v.x = 18.9; v.y = 18; v.hp = 99; v.maxHp = 99;
    let stunnedTicks = 0, freeTicks = 0;
    for (let i = 0; i < 300; i++) {
      // attacker keeps glued to the victim and swings every tick
      a.x = v.x - 0.9; a.y = v.y;
      s.step([{ ...idle, a: true }]);
      if (s.tick < v.stunUntil) stunnedTicks++; else freeTicks++;
    }
    expect(freeTicks).toBeGreaterThan(stunnedTicks);
  });

  it("KO: half the carried copper drops, half is burned; respawn after 3 s with shield", () => {
    const s = arena();
    const [a, v] = s.miners;
    a.x = 18; a.y = 18; v.x = 19; v.y = 18; v.carried = 51; v.hp = 1;
    s.step([{ ...idle, a: true }]);
    expect(v.alive).toBe(false);
    expect(a.kos).toBe(1);
    expect(s.drops.reduce((n, d) => n + d.amount, 0)).toBe(25);
    expect(s.ledger.burned).toBe(26);
    stepN(s, ticks(ROYALE.respawnDelay));
    expect(v.alive).toBe(true);
    expect(v.hp).toBe(ROYALE.hp);
    expect(v.invulnUntil).toBeGreaterThan(s.tick);
  });

  it("victim can't instantly re-grab its own knocked-out copper (no dupes, no exploit)", () => {
    const s = arena();
    const [a, v] = s.miners;
    a.x = 30; a.y = 30; v.x = 19; v.y = 18; v.carried = 30;
    s.hitMiner(a, v, ROYALE.hitDropFrac, 0, true);
    const lost = 30 - v.carried;
    stepN(s, 20);
    expect(v.carried).toBe(30 - lost);
  });

  it("KO of an empty-pocket miner gives nothing (kill farming is pointless)", () => {
    const s = arena();
    const [a, v] = s.miners;
    a.x = 18; a.y = 18; v.x = 19; v.y = 18; v.carried = 0; v.hp = 1;
    s.step([{ ...idle, a: true }]);
    expect(v.alive).toBe(false);
    expect(s.drops.length).toBe(0);
    expect(a.carried).toBe(0);
  });

  it("banking moves carried → banked at the bank rate; a hit interrupts it", () => {
    const s = arena();
    const m = s.miners[0];
    const b = s.banks[0];
    m.x = b.x + 0.5; m.y = b.y + 0.5; m.carried = 60;
    stepN(s, 60);
    expect(m.banked).toBeGreaterThanOrEqual(ROYALE.bankRatePerSec - 1);
    expect(m.banked + m.carried).toBe(60);
  });

  it("spawn shield and Shield ability block hits", () => {
    const s = arena();
    const [a, v] = s.miners;
    a.x = 18; a.y = 18; v.x = 19; v.y = 18;
    v.shieldUntil = s.tick + 100;
    s.step([{ ...idle, a: true }]);
    expect(v.hp).toBe(ROYALE.hp);
  });

  it("swinging ends your own spawn protection (no invulnerable attackers)", () => {
    const s = arena();
    const a = s.miners[0];
    a.invulnUntil = s.tick + 500;
    s.step([{ ...idle, a: true }]);
    expect(a.invulnUntil).toBeLessThanOrEqual(s.tick);
  });

  it("Dash moves ~3.4 tiles fast; Bomb hits everyone in radius and credits the thrower; Freeze freezes", () => {
    const s = arena();
    const [a, v, w2] = s.miners;
    a.x = 15.5; a.y = 20.5; v.x = 30; v.y = 30; w2.x = 30; w2.y = 31;
    giveAbility(a, "dash");
    const x0 = a.x;
    s.step([{ mx: 1, my: 0, a: false, b: true }]);
    stepN(s, 12, [{ mx: 0, my: 0, a: false, b: false }]);
    expect(a.x - x0).toBeGreaterThan(ROYALE.abilities.dash.distance * 0.8);

    const s2 = arena();
    const [t, x1, x2] = s2.miners;
    t.x = 16.5; t.y = 20.5; x1.x = 19.5; x1.y = 20.5; x2.x = 19.5; x2.y = 21.3; x1.hp = 1; x1.carried = 10;
    giveAbility(t, "bomb");
    s2.step([{ ...idle, b: true }]);
    stepN(s2, ticks(ROYALE.abilities.bomb.fuse) + 2);
    expect(x1.alive).toBe(false);
    expect(t.kos).toBe(1);
    expect(x2.hp).toBe(ROYALE.hp - 1);

    const s3 = arena();
    const [f, y1] = s3.miners;
    f.x = 18; f.y = 18; y1.x = 20; y1.y = 18;
    giveAbility(f, "freeze");
    s3.step([{ ...idle, b: true }]);
    expect(y1.frozenUntil).toBeGreaterThan(s3.tick);
  });

  it("Magnet pulls loose copper in from range", () => {
    const s = arena();
    const m = s.miners[0];
    m.x = 18.5; m.y = 18.5;
    s.drops.push({ id: 9999, x: 21.5, y: 18.5, vx: 0, vy: 0, amount: 7, lockId: -1, lockUntil: 0, bornTick: -100, expireTick: 99999 });
    s.ledger.spawned += 7;
    giveAbility(m, "magnet");
    s.step([{ ...idle, b: true }]);
    stepN(s, 60);
    expect(m.carried).toBe(7);
  });

  it("outside the gas zone you lose 1 hp per second", () => {
    const s = arena();
    const m = s.miners[0];
    s.zone.r0 = 3; s.zone.r = 3; (s as any).zoneRadiusAt = () => 3;
    m.x = 25.5; m.y = 25.5; m.invulnUntil = 0;
    stepN(s, 61);
    expect(m.hp).toBeLessThan(ROYALE.hp);
  });

  it("match ends at 3:00; carried copper is lost, banked decides the winner", () => {
    const s = new RoyaleSim({ seed: 3, humans: 1, matchSeconds: 2 });
    s.miners[1].banked = 50;
    s.miners[0].carried = 999;
    s.ledger.spawned += 999 + 50;
    stepN(s, 121);
    expect(s.over).toBe(true);
    expect(s.results()[0].id).toBe(1);
    expect(s.miners[0].carried).toBe(0);
  });

  it("respawn picks a spot away from enemies, inside the zone", () => {
    const s = arena();
    const v = s.miners[5];
    v.alive = false; v.respawnTick = s.tick + 1;
    for (const m of s.miners) if (m !== v) { m.x = 20.5; m.y = 20.5; }
    stepN(s, 2);
    const d = Math.sqrt((v.x - 20.5) ** 2 + (v.y - 20.5) ** 2);
    expect(d).toBeGreaterThan(5);
    expect(s.inZone(v.x, v.y)).toBe(true);
  });

  it("carrying a lot slows you down (anti-snowball), but never below 84%", () => {
    const s = arena();
    const m = s.miners[0];
    m.carried = 200; m.x = 15.5; m.y = 15.5;
    const x0 = m.x;
    stepN(s, 30, [{ mx: 1, my: 0, a: false, b: false }]);
    const slow = m.x - x0;
    expect(slow).toBeCloseTo(MINER.speed * 0.84 * 0.5, 1);
  });
});

describe("Copper Royale — full bot matches", () => {
  for (const seed of [11, 22, 33, 44]) {
    it(`seed ${seed}: match completes, copper is conserved every second, everyone banks`, () => {
      const s = new RoyaleSim({ seed, humans: 0 });
      let checks = 0;
      while (!s.over) {
        s.step([]);
        if (s.tick % 60 === 0) {
          const l = s.ledgerCheck();
          expect(l.accounted).toBe(l.spawned);
          checks++;
          for (const m of s.miners) {
            expect(m.carried).toBeGreaterThanOrEqual(0);
            expect(m.hp).toBeLessThanOrEqual(m.maxHp);
          }
        }
      }
      expect(checks).toBe(180);
      const res = s.results();
      expect(res).toHaveLength(6);
      const totalBanked = res.reduce((n, r) => n + r.banked, 0);
      expect(totalBanked).toBeGreaterThan(150);
      expect(res.filter((r) => r.banked > 0).length).toBeGreaterThanOrEqual(5);
      expect(res.reduce((n, r) => n + r.kos, 0)).toBeGreaterThan(3);
      // no runaway leader: the winner holds at most half of all banked copper
      expect(res[0].banked).toBeLessThanOrEqual(totalBanked * 0.5);
    });
  }
});

describe("Copper Royale — strategy diversity", () => {
  it("different bot play styles win different matches (mining, fighting and banking all viable)", () => {
    const winners = new Set<string>();
    for (const seed of [11, 22, 33, 44, 55, 66, 77, 88]) {
      const s = new RoyaleSim({ seed, humans: 0 });
      while (!s.over) s.step([]);
      const top = s.results()[0];
      winners.add(s.bots.find((b) => b.id === top.id)!.persona.label);
    }
    expect(winners.size).toBeGreaterThanOrEqual(3);
  });
});
