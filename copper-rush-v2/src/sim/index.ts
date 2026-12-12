// Public entry of the shared simulation. No DOM, no rendering: this module is
// what a Colyseus room (or a replay validator) would import.

import { ClassicSim, type ClassicConfig } from "./modes/classic";
import { DeepDiveSim, type DeepConfig } from "./modes/deepdive";
import { RoyaleSim, type RoyaleConfig } from "./modes/royale";
import { MineWarsSim, type MineWarsConfig } from "./modes/minewars";
import { quantizeInput, type PlayerInput } from "./core/types";
import type { ShopItem } from "./tuning";

export * from "./core/types";
export * from "./core/rng";
export * from "./tuning";
export { ClassicSim, DeepDiveSim, RoyaleSim, MineWarsSim };
export type { ClassicConfig, DeepConfig, RoyaleConfig, MineWarsConfig };

export type AnySim = ClassicSim | DeepDiveSim | RoyaleSim | MineWarsSim;

export type ModeConfig =
  | ({ mode: "classic" } & ClassicConfig)
  | ({ mode: "deep" } & DeepConfig)
  | ({ mode: "royale" } & RoyaleConfig)
  | ({ mode: "minewars" } & MineWarsConfig);

export function createSim(cfg: ModeConfig): AnySim {
  switch (cfg.mode) {
    case "classic": return new ClassicSim(cfg);
    case "deep": return new DeepDiveSim(cfg);
    case "royale": return new RoyaleSim(cfg);
    case "minewars": return new MineWarsSim(cfg);
  }
}

/**
 * Replay log: (config, per-tick quantized inputs, UI commands). Enough to
 * rebuild a run bit-exactly — the basis for server-side score validation.
 */
export interface ReplayLog {
  config: ModeConfig;
  inputs: PlayerInput[]; // one per tick (single local player)
  commands: ({ tick: number; cmd: "upgrade"; arg: number } | { tick: number; cmd: "buy"; arg: ShopItem })[];
}

export function replay(log: ReplayLog): AnySim {
  const sim = createSim(log.config);
  let c = 0;
  for (let t = 0; t < log.inputs.length; t++) {
    while (c < log.commands.length && log.commands[c].tick === t) {
      const cmd = log.commands[c++];
      if (cmd.cmd === "upgrade" && sim instanceof DeepDiveSim) sim.chooseUpgrade(cmd.arg);
      if (cmd.cmd === "buy" && sim instanceof MineWarsSim) sim.buy(0, cmd.arg);
    }
    sim.step([quantizeInput(log.inputs[t])]);
  }
  return sim;
}
