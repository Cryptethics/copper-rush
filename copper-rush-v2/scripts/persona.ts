import { RoyaleSim } from "../src/sim/modes/royale";
const agg: Record<string, number[]> = {};
for (const seed of [11, 22, 33, 44, 55, 66, 77, 88]) {
  const s = new RoyaleSim({ seed, humans: 0 });
  while (!s.over) s.step([]);
  const row = s.bots.map((b) => `${b.persona.label}:${s.miners[b.id].banked}/${s.miners[b.id].kos}k/${s.miners[b.id].deaths}d`);
  console.log(seed, row.join("  "));
  for (const b of s.bots) (agg[b.persona.label] ||= []).push(s.miners[b.id].banked);
}
for (const [k, v] of Object.entries(agg)) console.log(k, (v.reduce((a, b) => a + b, 0) / v.length).toFixed(0));
