// Mine Wars balance simulator: N bot-only matches with RANDOM line-ups
// (professions and behaviours drawn per miner, so a team can have two Haulers
// or no Guard). Reports, per profession and per behaviour: how often the team
// of a miner with it won, average final copper, KOs and deaths. Also the side
// (Blue/Red) win rate — the map is mirrored, so it should stay near 50%.
import { MineWarsSim } from "../src/sim/modes/minewars";
import { mulberry32 } from "../src/sim/core/rng";
import { PROFESSIONS, type BotDifficulty, type BotRole, type Profession } from "../src/sim/tuning";

type Acc = { n: number; wins: number; ties: number; final: number; kos: number; deaths: number; invested: number };
const acc = () => ({ n: 0, wins: 0, ties: 0, final: 0, kos: 0, deaths: 0, invested: 0 });

export function mineWarsBalance(n: number, difficulty: BotDifficulty) {
  const roles: BotRole[] = ["farmer", "raider", "guard"];
  const byProf: Record<string, Acc> = {}, byRole: Record<string, Acc> = {};
  const side = [0, 0, 0]; // blue, red, tie
  let ledgerOk = true, totalMs = 0, ticks = 0, chestSum = 0, leftInVeins = 0;
  for (let i = 0; i < n; i++) {
    const r = mulberry32(9000 + i);
    const professions: Profession[] = Array.from({ length: 6 }, () => PROFESSIONS[r.int(PROFESSIONS.length)]);
    const rl: BotRole[] = Array.from({ length: 6 }, () => roles[r.int(roles.length)]);
    const sim = new MineWarsSim({ seed: 31337 + i * 7, humans: 0, professions, roles: rl, difficulty });
    const t0 = performance.now();
    while (!sim.over) {
      sim.step([]);
      if (sim.tick % 600 === 0 && !sim.copperLedger().ok) ledgerOk = false;
    }
    totalMs += performance.now() - t0; ticks += sim.tick;
    if (!sim.copperLedger().ok) ledgerOk = false;
    const res = sim.results();
    side[res.winner < 0 ? 2 : res.winner]++;
    chestSum += res.rows.reduce((a, x) => a + x.share, 0);
    leftInVeins += sim.copperLedger().veins;
    for (const row of res.rows) {
      for (const [map, key] of [[byProf, row.prof], [byRole, row.role || "?"]] as [Record<string, Acc>, string][]) {
        const a = (map[key] ||= acc());
        a.n++;
        if (res.winner === row.team) a.wins++;
        if (res.winner < 0) a.ties++;
        a.final += row.final; a.kos += row.kos; a.deaths += row.deaths; a.invested += row.invested;
      }
    }
    process.stdout.write(`\r  match ${i + 1}/${n}  blue ${side[0]} · red ${side[1]} · draw ${side[2]}   `);
  }
  const pct = (a: number, b: number) => (b ? ((a / b) * 100).toFixed(1) + "%" : "-");
  const table = (title: string, map: Record<string, Acc>) => {
    console.log(`\n${title}`);
    console.log("  name         n    win-rate   avg final  avg KO  avg down  avg invested");
    for (const [k, a] of Object.entries(map).sort((x, y) => y[1].wins / y[1].n - x[1].wins / x[1].n)) {
      console.log(`  ${k.padEnd(11)} ${String(a.n).padStart(3)}   ${pct(a.wins, a.n).padStart(7)}   ${(a.final / a.n).toFixed(0).padStart(9)}  ${(a.kos / a.n).toFixed(1).padStart(6)}  ${(a.deaths / a.n).toFixed(1).padStart(8)}  ${(a.invested / a.n).toFixed(0).padStart(12)}`);
    }
  };
  console.log(`\n\nMine Wars balance — ${n} matches, bots "${difficulty}", random line-ups`);
  console.log(`  sides: Blue ${pct(side[0], n)} · Red ${pct(side[1], n)} · draw ${pct(side[2], n)}`);
  console.log(`  avg war chest paid out: ${(chestSum / n).toFixed(0)} · copper left in veins at the end: ${(leftInVeins / n).toFixed(0)}`);
  console.log(`  copper ledger: ${ledgerOk ? "OK in every match" : "BROKEN"} · ${(totalMs / ticks).toFixed(3)} ms per tick`);
  table("By profession (win-rate = the miner's team won)", byProf);
  table("By bot behaviour", byRole);
}
