// Headless soak / balance simulator.
//   npm run sim                         → 3 Copper Royale matches (bots only)
//   npm run sim -- 5                    → 5 Copper Royale matches
//   npm run sim -- minewars 40 [normal] → 40 Mine Wars matches (bots only), win rate
//                                         per profession and per bot behaviour
import { RoyaleSim } from "../src/sim/modes/royale";
import { mineWarsBalance } from "./minewarsBalance";

if (process.argv[2] === "minewars") {
  mineWarsBalance(Number(process.argv[3] || 20), (process.argv[4] as "easy" | "normal" | "hard") || "normal");
  process.exit(0);
}

const n = Number(process.argv[2] || 3);
for (let s = 1; s <= n; s++) {
  const sim = new RoyaleSim({ seed: s * 7919, humans: 0 });
  const t0 = performance.now();
  const ev: Record<string, number> = {};
  while (!sim.over) {
    sim.step([]);
    for (const e of sim.events) ev[e.k] = (ev[e.k] || 0) + 1;
  }
  const ms = performance.now() - t0;
  const led = sim.ledgerCheck();
  console.log(`seed ${s * 7919}: ${sim.tick} ticks in ${ms.toFixed(0)} ms (${(ms / sim.tick).toFixed(3)} ms/tick)`);
  for (const r of sim.results()) console.log(`  #${r.rank} ${r.name.padEnd(8)} banked=${r.banked} kos=${r.kos} deaths=${r.deaths} maxCarried=${r.maxCarried}`);
  console.log("  events", JSON.stringify(ev));
  console.log("  ledger", JSON.stringify(led), led.spawned === led.accounted ? "OK" : "MISMATCH");
  const goals: Record<string, number> = {};
  for (const b of sim.bots) goals[b.persona.label] = sim.miners[b.id].banked;
}
