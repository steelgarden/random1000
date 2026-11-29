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
  assert.ok(Math.abs(positionCost(steady, b) - 2.5) < 1e-12); // sum 996+d: mean |d-4| = (4+3+2+1+0+1+2+3+4+5)/10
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

test("shared-stream Duelist's win chance matches brute force over real boards", async () => {
  const { makeSharedDuelist } = await import("../src/engine.ts");
  const sd = makeSharedDuelist(steady);
  const score = (a: Board, b: Board) => {
    const x = distance(boardSum(a)), y = distance(boardSum(b));
    return x < y ? 1 : x === y ? 0.5 : 0;
  };
  // Win chance after both have placed this round's digit; opp follows Steady's policy.
  const brute = (me: Board, opp: Board): number => {
    const empties: [number, number][] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) if (me[r][c] === null) empties.push([r, c]);
    if (empties.length === 0) return score(me, opp);
    let total = 0;
    for (let d = 0; d <= 9; d++) total += bestAfter(me, opp, d, empties);
    return total / 10;
  };
  const bestAfter = (me: Board, opp: Board, d: number, empties: [number, number][]) => {
    const o2 = cloneBoard(opp);
    const om = botMove(steady, o2, d);
    place(o2, om.row, om.col, d);
    let best = -1;
    for (const [r, c] of empties) {
      const m2 = cloneBoard(me);
      place(m2, r, c, d);
      best = Math.max(best, brute(m2, o2));
    }
    return best;
  };
  const rng = makeRng(9);
  for (let trial = 0; trial < 8; trial++) {
    const me = newBoard(), opp = newBoard();
    for (let i = 0; i < 6; i++) {
      const d = drawDigit(rng);
      for (const b of [opp, me]) {
        const m = botMove(steady, b, d);
        place(b, m.row, m.col, d);
      }
    }
    const d = drawDigit(rng);
    const empties: [number, number][] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) if (me[r][c] === null) empties.push([r, c]);
    assert.ok(Math.abs(sd.move(me, opp, d).winChance - bestAfter(me, opp, d, empties)) < 1e-5);
  }
});

test("pair offer model: 45 distinct pairs, and choosing from two beats one random digit", async () => {
  const { PAIR, solve, bestPick } = await import("../src/engine.ts");
  assert.equal(PAIR.offers.length, 45);
  assert.ok(Math.abs(PAIR.offers.reduce((a, o) => a + o.p, 0) - 1) < 1e-12);
  assert.ok(PAIR.offers.every((o) => o.digits[0] !== o.digits[1]));
  const sp = solve("pair", "", distance, PAIR);
  const e2 = mean(distanceDistribution(sp));
  assert.ok(e2 < positionCost(steady, newBoard()) / 3, `pair E[dist] ${e2}`);
  // With 996 placed and only a units cell left, take the 4 to land on 1000 exactly.
  const b: Board = [
    [3, 3, 3],
    [3, 3, 3],
    [3, 3, null],
  ];
  assert.deepEqual(bestPick(sp, b, [7, 4]), { tile: 1, row: 2, col: 2 });
});

test("All 18 bots only take tiles that are left, and Duelist's endgame finds the forced win", async () => {
  const { poolMove, countsOf } = await import("../src/pool.ts");
  // One cell each left; tiles 4 and 9. Bot (996 so far) must take the 4 to reach 1000,
  // leaving the 9 for the opponent (who is on 991 + units).
  const me: Board = [
    [3, 3, 3],
    [3, 3, 3],
    [3, 3, null],
  ];
  const opp: Board = [
    [3, 3, 3],
    [3, 3, 3],
    [3, 2, null],
  ];
  const counts = countsOf([9, 4]);
  for (const kind of ["steady", "duelist"] as const) {
    const m = poolMove(kind, steady, me, opp, counts);
    assert.deepEqual({ digit: m.digit, row: m.row, col: m.col }, { digit: 4, row: 2, col: 2 });
  }
  // From a random deal, every move takes an available tile into an empty cell.
  const rng = makeRng(3);
  const tiles = Array.from({ length: 18 }, () => drawDigit(rng));
  const c = countsOf(tiles);
  const A = newBoard(), B = newBoard();
  for (let i = 0; i < 9; i++) {
    for (const [x, y] of [[A, B], [B, A]] as const) {
      const m = poolMove("duelist", steady, x, y, c);
      assert.ok(c[m.digit] > 0 && x[m.row][m.col] === null);
      c[m.digit]--;
      place(x, m.row, m.col, m.digit);
    }
  }
  assert.ok(c.every((n) => n === 0));
});

test("All 18 lookahead plans for the tiles actually dealt, not average digits", async () => {
  const { poolMove, countsOf } = await import("../src/pool.ts");
  // From a real game: opponent put the 0 in hundreds; the pool is full of 8s and 9s,
  // so tens and units will add a lot and the hundreds must stay small. The old
  // lookahead (uniform digits) put the 7 in hundreds and finished 436 over.
  const opp = newBoard();
  place(opp, 0, 0, 0);
  const counts = countsOf([1, 1, 4, 4, 4, 5, 7, 8, 8, 8, 8, 8, 8, 8, 9, 9, 9]);
  const m = poolMove("duelist", steady, newBoard(), opp, counts);
  assert.ok(!(m.col === 0 && m.digit >= 5), `put ${m.digit} in hundreds`);
  // Out of playout budget, it falls back to a shallower search and still moves legally.
  const f = poolMove("duelist", steady, newBoard(), opp, counts, undefined, true, 3, 10);
  assert.equal(f.depth, 1);
  assert.ok(counts[f.digit] > 0);
  assert.equal(counts.reduce((a, b) => a + b, 0), 17);
});

test("Pick 1 of 2 Duelist's endgame search matches brute force over real boards", async () => {
  const { makePick2Duelist } = await import("../src/pick2.ts");
  const { PAIR, solve } = await import("../src/engine.ts");
  const sp = solve("pair", "", distance, PAIR);
  const empties = (b: Board) => {
    const e: [number, number][] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) if (b[r][c] === null) e.push([r, c]);
    return e;
  };
  const result = (me: Board, opp: Board) => {
    const a = distance(boardSum(me)), b = distance(boardSum(opp));
    return a < b ? 1 : a === b ? 0.5 : 0;
  };
  // Win chance for the bot with tiles {x, y} face up; bot maximises, opponent minimises, refills average.
  const value = (me: Board, opp: Board, x: number, y: number, botToMove: boolean): number => {
    if (!empties(me).length && !empties(opp).length) return result(me, opp);
    if (botToMove ? !empties(me).length : !empties(opp).length) botToMove = !botToMove;
    const mover = botToMove ? me : opp;
    let best = botToMove ? -1 : 2;
    for (const [take, keep] of [[x, y], [y, x]]) {
      for (const [r, c] of empties(mover)) {
        const nb = cloneBoard(mover);
        place(nb, r, c, take);
        const [m2, o2] = botToMove ? [nb, opp] : [me, nb];
        let v: number;
        if (!empties(m2).length && !empties(o2).length) v = result(m2, o2);
        else {
          let tot = 0;
          for (let rf = 0; rf <= 9; rf++) if (rf !== keep) tot += value(m2, o2, keep, rf, !botToMove);
          v = tot / 9;
        }
        best = botToMove ? Math.max(best, v) : Math.min(best, v);
      }
    }
    return best;
  };
  const rng = makeRng(21);
  for (let trial = 0; trial < 4; trial++) {
    const me = newBoard(), opp = newBoard();
    for (let i = 0; i < 7; i++) {
      for (const b of [me, opp]) {
        const d = drawDigit(rng);
        const m = botMove(steady, b, d);
        place(b, m.row, m.col, d);
      }
    }
    const x = drawDigit(rng);
    let y;
    do y = drawDigit(rng);
    while (y === x);
    const bot = makePick2Duelist(sp);
    const m = bot.move(me, opp, [x, y]);
    // The chosen move's value equals the brute-force optimum.
    const nb = cloneBoard(me);
    place(nb, m.row, m.col, [x, y][m.tile]);
    const keep = [x, y][1 - m.tile];
    let tot = 0;
    for (let rf = 0; rf <= 9; rf++) if (rf !== keep) tot += value(nb, opp, keep, rf, false);
    assert.ok(Math.abs(tot / 9 - value(me, opp, x, y, true)) < 1e-5);
  }
});

test("when the result is the same either way, Duelist finishes nearer 1000", async () => {
  const { makePick2Duelist } = await import("../src/pick2.ts");
  const { PAIR, solve } = await import("../src/engine.ts");
  const sp = solve("pair", "", distance, PAIR);
  // One hundreds cell left on 709: the 6 makes 1309, the 4 makes 1109.
  const bot: Board = [
    [null, 0, 3],
    [3, 0, 3],
    [4, 0, 3],
  ];
  for (const humanRows of [
    [999, 51, 0], // 1050: Duelist loses either way
    [999, 501, 0], // 1500: Duelist wins either way
  ]) {
    const human: Board = humanRows.map((n) => String(n).padStart(3, "0").split("").map(Number));
    const m = makePick2Duelist(sp).move(bot, human, [6, 4]);
    assert.equal([6, 4][m.tile], 4);
  }
});

test("All 18 exact search (alpha-beta) agrees with plain minimax over real boards", async () => {
  const { poolMove, countsOf } = await import("../src/pool.ts");
  // Plain minimax on boards: bot maximises 4000 × outcome + margin, opponent minimises.
  const value = (me: Board, opp: Board, c: number[], botToMove: boolean): number => {
    const empty = (b: Board) => b.flatMap((row, r) => row.map((x, col) => (x === null ? [r, col] : null))).filter((x) => x !== null) as number[][];
    const em = empty(me), eo = empty(opp);
    if (!em.length && !eo.length) {
      const a = distance(boardSum(me)), b = distance(boardSum(opp));
      return 4000 * (a < b ? 1 : a === b ? 0.5 : 0) + (b - a);
    }
    if (botToMove ? !em.length : !eo.length) botToMove = !botToMove;
    const board = botToMove ? me : opp;
    let best = botToMove ? -Infinity : Infinity;
    for (let d = 0; d <= 9; d++) {
      if (!c[d]) continue;
      c[d]--;
      for (const [r, col] of botToMove ? em : eo) {
        board[r][col] = d;
        const v = value(me, opp, c, !botToMove);
        board[r][col] = null;
        best = botToMove ? Math.max(best, v) : Math.min(best, v);
      }
      c[d]++;
    }
    return best;
  };
  const rng = makeRng(11);
  for (let trial = 0; trial < 12; trial++) {
    const me = newBoard(), opp = newBoard();
    const tiles = Array.from({ length: 18 }, () => drawDigit(rng));
    const c = countsOf(tiles);
    // Play 6 random moves each, leaving 6 tiles.
    for (let i = 0; i < 12; i++) {
      const b = i % 2 ? opp : me;
      const d = tiles[i];
      c[d]--;
      const cells = b.flatMap((row, r) => row.map((x, col) => (x === null ? [r, col] : null))).filter((x) => x !== null) as number[][];
      const [r, col] = cells[Math.floor(rng() * cells.length)];
      b[r][col] = d;
    }
    const m = poolMove("duelist", steady, me, opp, c);
    assert.ok(m.exact);
    const chosen = m.candidates.find((x) => x.digit === m.digit && x.col === m.col)!;
    let best = -Infinity;
    for (let d = 0; d <= 9; d++) {
      if (!c[d]) continue;
      c[d]--;
      for (let col = 0; col < 3; col++) {
        const r = me.findIndex((row) => row[col] === null);
        if (r < 0) continue;
        me[r][col] = d;
        best = Math.max(best, value(me, opp, c, false));
        me[r][col] = null;
      }
      c[d]++;
    }
    assert.equal(chosen.value, best);
    assert.ok(!chosen.atMost);
    for (const x of m.candidates) assert.ok(x.value <= best);
  }
});

test("Duelist levels all move legally, and level 5 searches exactly from 12 tiles", async () => {
  const { duelistLevelMove, countsOf } = await import("../src/pool.ts");
  const rng = makeRng(4);
  const c = countsOf(Array.from({ length: 18 }, () => drawDigit(rng)));
  for (let level = 1; level <= 5; level++) {
    const m = duelistLevelMove(level, steady, newBoard(), newBoard(), c, Infinity);
    assert.ok(c[m.digit] > 0 && m.row === 0);
  }
  const A = newBoard(), B = newBoard();
  for (let i = 0; i < 9; i++) {
    for (const [x, y] of [[A, B], [B, A]] as const) {
      const left = c.reduce((a, b) => a + b, 0);
      const m = duelistLevelMove(5, steady, x, y, c, Infinity);
      if (left <= 12) assert.ok(m.exact);
      // With almost no time it still answers at once, with a legal move.
      const t = performance.now();
      const q = duelistLevelMove(5, steady, x, y, c, 1);
      assert.ok(performance.now() - t < 1000 && c[q.digit] > 0 && x[q.row][q.col] === null);
      c[m.digit]--;
      place(x, m.row, m.col, m.digit);
    }
  }
});
