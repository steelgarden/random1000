// Prints exact statistics for the solved strategies and head-to-head results.
// Usage: node src/analyze.ts [--games N]
import { parseArgs } from "node:util";
import {
  type Board,
  type Strategy,
  boardSum,
  botMove,
  distance,
  distanceDistribution,
  drawDigit,
  duelStrategy,
  emptySlots,
  headToHeadScore,
  makeRng,
  mean,
  newBoard,
  place,
  solve,
  steadyStrategy,
  topEmptyRow,
} from "./engine.ts";

const { values } = parseArgs({ options: { games: { type: "string", default: "200000" } } });
const GAMES = Number(values.games);

const t0 = performance.now();
const steady = steadyStrategy();
const steadyDist = distanceDistribution(steady);
const duelist = duelStrategy("Duelist", steadyDist);
const duelDist = distanceDistribution(duelist);
// One more round of best response, to see whether it keeps improving.
const duelist2 = duelStrategy("Duelist-2", duelDist);
const duel2Dist = distanceDistribution(duelist2);
// Baseline: place digits in uniformly random empty cells (terminal cost irrelevant).
const randomBot = solve("Random", "random empty cell", () => 0);
const ms = performance.now() - t0;

function summary(name: string, d: Float64Array): string {
  const cum = (k: number) => d.slice(0, k + 1).reduce((a, b) => a + b, 0);
  let median = 0;
  for (let acc = 0; acc < 0.5; median++) acc += d[median];
  return [
    name.padEnd(10),
    `E[dist]=${mean(d).toFixed(3).padStart(7)}`,
    `P(=1000)=${(100 * d[0]).toFixed(2).padStart(5)}%`,
    `P(<=5)=${(100 * cum(5)).toFixed(1).padStart(5)}%`,
    `P(<=20)=${(100 * cum(20)).toFixed(1).padStart(5)}%`,
    `median=${median - 1}`,
  ].join("  ");
}

console.log(`Solved 4 strategies exactly in ${ms.toFixed(0)} ms.\n`);
console.log("Exact final-distance statistics (single player):");
console.log(" " + summary("Steady", steadyDist));
console.log(" " + summary("Duelist", duelDist));
console.log(" " + summary("Duelist-2", duel2Dist));

const pct = (x: number) => `${(100 * x).toFixed(2)}%`;
console.log("\nHead-to-head, independent digits (exact; score = win + tie/2):");
console.log(`  Duelist   vs Steady   : ${pct(headToHeadScore(duelDist, steadyDist))}`);
console.log(`  Duelist-2 vs Duelist  : ${pct(headToHeadScore(duel2Dist, duelDist))}`);
console.log(`  Duelist-2 vs Steady   : ${pct(headToHeadScore(duel2Dist, steadyDist))}`);

// Shared digits: both players get the same digit each round, so outcomes are
// correlated and we must simulate.
function randomMove(b: Board, rng: () => number): { row: number; col: number } {
  const [h, t, u] = emptySlots(b);
  const cols = [0, 1, 2].filter((c) => [h, t, u][c] > 0);
  const col = cols[Math.floor(rng() * cols.length)];
  return { row: topEmptyRow(b, col), col };
}
function simulateShared(a: Strategy, b: Strategy, games: number, seed: number) {
  const rng = makeRng(seed);
  let win = 0, tie = 0;
  for (let g = 0; g < games; g++) {
    const ba = newBoard(), bb = newBoard();
    for (let i = 0; i < 9; i++) {
      const d = drawDigit(rng);
      for (const [strat, board] of [[a, ba], [b, bb]] as const) {
        const m = strat === randomBot ? randomMove(board, rng) : botMove(strat, board, d);
        place(board, m.row, m.col, d);
      }
    }
    const da = distance(boardSum(ba)), db = distance(boardSum(bb));
    if (da < db) win++;
    else if (da === db) tie++;
  }
  return { score: (win + tie / 2) / games, tie: tie / games };
}

console.log(`\nHead-to-head, shared digits (simulated, ${GAMES.toLocaleString()} games):`);
for (const [a, b] of [[duelist, steady], [duelist2, duelist], [steady, randomBot]] as const) {
  const r = simulateShared(a, b, GAMES, 12345);
  console.log(`  ${a.name.padEnd(9)} vs ${b.name.padEnd(9)}: score ${pct(r.score)}  (ties ${pct(r.tie)})`);
}
