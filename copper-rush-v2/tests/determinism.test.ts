import { describe, it, expect } from "vitest";
import { createSim, replay, quantizeInput, type ModeConfig, type PlayerInput } from "../src/sim";
import { hashSim, scriptedInput } from "./helpers";

const configs: ModeConfig[] = [
  { mode: "classic", seed: 1234, runIndex: 3, dateKey: 20261203 },
  { mode: "deep", seed: 1234 },
  { mode: "royale", seed: 1234 },
];

function run(cfg: ModeConfig, ticks: number) {
  const sim = createSim(cfg);
  const hashes: string[] = [];
  for (let t = 0; t < ticks && !sim.over; t++) {
    sim.step([quantizeInput(scriptedInput(t))]);
    if (t % 120 === 0) hashes.push(hashSim(sim));
  }
  hashes.push(hashSim(sim));
  return hashes;
}

describe("deterministic simulation", () => {
  for (const cfg of configs) {
    it(`${cfg.mode}: same seed + same inputs → identical state every 2 s`, () => {
      expect(run(cfg, 1500)).toEqual(run(cfg, 1500));
    });
    it(`${cfg.mode}: different seed → different world`, () => {
      const other = { ...cfg, seed: 999 } as ModeConfig;
      expect(run(cfg, 200).at(-1)).not.toEqual(run(other, 200).at(-1));
    });
  }

  it("replay log reproduces a Classic run exactly", () => {
    const cfg: ModeConfig = { mode: "classic", seed: 42, runIndex: 0, dateKey: 20261203 };
    const live = createSim(cfg);
    const inputs: PlayerInput[] = [];
    for (let t = 0; t < 1900 && !live.over; t++) {
      const i = quantizeInput(scriptedInput(t));
      inputs.push(i);
      live.step([i]);
    }
    const re = replay({ config: cfg, inputs, commands: [] });
    expect(hashSim(re)).toBe(hashSim(live));
    expect((re as any).score()).toBe((live as any).score());
  });

  it("quantized input survives a JSON round trip unchanged", () => {
    const q = quantizeInput({ mx: 0.3333, my: -0.71, a: true, b: false });
    expect(JSON.parse(JSON.stringify(q))).toEqual(q);
    expect(quantizeInput(q)).toEqual(q);
  });

  it("the simulation never calls Math.random", () => {
    const orig = Math.random;
    Math.random = () => { throw new Error("Math.random used in sim"); };
    try { for (const c of configs) run(c, 400); } finally { Math.random = orig; }
  });
});
