import { DeepDiveSim } from "../src/sim/modes/deepdive";
import { autoplayDeep } from "../src/sim/bots/deepAutopilot";
const n = Number(process.argv[2] || 6);
for (let s = 1; s <= n; s++) {
  const sim = new DeepDiveSim({ seed: s * 104729 });
  const floorsAt: number[] = [];
  const orig = sim.chooseUpgrade.bind(sim);
  sim.chooseUpgrade = (i: number) => { floorsAt.push(Math.round(sim.tick / 60)); orig(i); };
  const t0 = performance.now();
  autoplayDeep(sim);
  const r = sim.results();
  console.log(`seed ${s * 104729}: floor=${r.floor} victory=${r.victory} cause=${r.cause || "-"} score=${r.score} copper=${r.copper} t=${r.seconds}s floorsAt=${floorsAt.join(",")} hp=${sim.player.hp} ${(performance.now() - t0).toFixed(0)}ms syn=${r.synergies.join(",")}`);
}
