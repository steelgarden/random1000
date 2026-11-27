import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type Board,
  boardSum,
  botMove,
  buildBots,
  cloneBoard,
  distance,
  distanceDistribution,
  drawDigit,
  headToHeadScore,
  makeRng,
  mean,
  moveCosts,
  newBoard,
  place,
  positionCost,
  steadyStrategy,
} from "../src/engine.ts";

const steady = steadyStrategy();

/** Independent brute-force expectimax over actual boards (any empty cell, not just columns). */
function bruteForce(b: Board): number {
  const empties: [number, number][] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) if (b[r][c] === null) empties.push([r, c]);
  if (empties.length === 0) return distance(boardSum(b));
  let total = 0;
  for (let d = 0; d <= 9; d++) {
    let best = Infinity;
    for (const [r, c] of empties) {
      const nb = cloneBoard(b);
      place(nb, r, c, d);
      best = Math.min(best, bruteForce(nb));
    }
    total += best;
  }
  return total / 10;
}

test("solver matches brute-force expectimax on random positions with 3 empty cells", () => {
  const rng = makeRng(1);
  for (let trial = 0; trial < 30; trial++) {
    const b = newBoard();
    const cells = [0, 1, 2, 3, 4, 5, 6, 7, 8].sort(() => rng() - 0.5).slice(0, 6);
    for (const i of cells) place(b, Math.floor(i / 3), i % 3, drawDigit(rng));
    assert.ok(Math.abs(positionCost(steady, b) - bruteForce(b)) < 1e-9);
  }
});

test("forced last move and obvious completions", () => {
  const b: Board = [
    [3, 3, 3],
    [3, 3, 3],
    [3, 3, null],
  ];
  assert.equal(positionCost(steady, b), 2.5); // sum 996+d: mean |d-4| = (4+3+2+1+0+1+2+3+4+5)/10
  assert.deepEqual(botMove(steady, b, 7), { row: 2, col: 2 });
  // With a 9 already in hundreds, a second 9 there guarantees a sum of 1800+.
  const c = newBoard();
  place(c, 0, 0, 9);
  assert.ok(moveCosts(steady, c, 9)[0] > moveCosts(steady, c, 9)[1]);
});

test("exact distribution is a probability distribution consistent with the value function", () => {
  const dist = distanceDistribution(steady);
  const total = dist.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
  assert.ok(Math.abs(mean(dist) - positionCost(steady, newBoard())) < 1e-9);
});

test("simulated play agrees with the exact expected distance", () => {
  const rng = makeRng(42);
  const N = 40000;
  let sum = 0;
  for (let g = 0; g < N; g++) {
    const b = newBoard();
    for (let i = 0; i < 9; i++) {
      const d = drawDigit(rng);
      const m = botMove(steady, b, d);
      place(b, m.row, m.col, d);
    }
    sum += distance(boardSum(b));
  }
  const exact = positionCost(steady, newBoard());
  assert.ok(Math.abs(sum / N - exact) < 2, `sim ${sum / N} vs exact ${exact}`);
});

test("Duelist beats Steady head-to-head with independent digits", () => {
  const { steady: s, duelist } = buildBots();
  const score = headToHeadScore(distanceDistribution(duelist), distanceDistribution(s));
  assert.ok(score > 0.52);
  // and a strategy against itself scores exactly 50%
  const ds = distanceDistribution(s);
  assert.ok(Math.abs(headToHeadScore(ds, ds) - 0.5) < 1e-9);
});

test("adaptive Duelist plays to beat a finished opponent's exact score", async () => {
  const { adaptiveDuelMove, solve } = await import("../src/engine.ts");
  // Opponent finished on 1000 + 40. Best response maximises P(dist < 40) + 0.5 P(dist = 40).
  const opp: Board = [
    [3, 4, 0],
    [3, 3, 0],
    [3, 7, 0], // 340 + 330 + 370 = 1040
  ];
  const target = solve("t", "", (s) => (distance(s) < 40 ? 0 : distance(s) === 40 ? 0.5 : 1));
  const me = newBoard();
  place(me, 0, 0, 5);
  for (let d = 0; d <= 9; d++) {
    const m = adaptiveDuelMove(steady, me, opp, d);
    const costs = moveCosts(target, me, d);
    assert.ok(Math.abs(costs[m.col] - Math.min(...costs)) < 1e-12);
  }
});
