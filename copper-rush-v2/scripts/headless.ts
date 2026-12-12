// Headless soak: run Copper Royale matches with 6 bots and print stats.
import { RoyaleSim } from "../src/sim/modes/royale";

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
