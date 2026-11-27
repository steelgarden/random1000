// Random1000 engine: rules, exact strategy solver, and bot moves.
//
// Pure TypeScript with no Node dependencies, so the same file can be reused
// unchanged by a future React Native / Expo (or web) front end.
//
// Rules: nine digits 0-9 are drawn one at a time, uniformly and independently.
// Each must be placed immediately in an empty cell of a 3x3 grid and never
// moves. Each row is a 3-digit number (leading zeros allowed). The score is
// |row1 + row2 + row3 - 1000|; lower is better.
//
// Key observation: the final sum is 100*H + 10*T + U where H, T, U are the
// column sums. Which row a digit goes in is irrelevant, so a position is fully
// described by (empty hundreds slots, empty tens slots, empty units slots,
// partial sum). That is 64 * 2998 states, small enough to solve exactly by
// backward induction, giving the true optimal policy for any terminal cost.

export const TARGET = 1000;
export const COL_VALUE: readonly number[] = [100, 10, 1];
export const COL_NAMES: readonly string[] = ["hundreds", "tens", "units"];
export const MAX_SUM = 2997;
export const MAX_DISTANCE = MAX_SUM - TARGET; // 1997

export type Cell = number | null;
export type Board = Cell[][]; // board[row][col], col 0 = hundreds

// ---------------------------------------------------------------- board ----

export function newBoard(): Board {
  return [
    [null, null, null],
    [null, null, null],
    [null, null, null],
  ];
}

export function cloneBoard(b: Board): Board {
  return b.map((row) => row.slice());
}

export function boardSum(b: Board): number {
  let s = 0;
  for (const row of b) for (let c = 0; c < 3; c++) s += (row[c] ?? 0) * COL_VALUE[c];
  return s;
}

export function rowValue(row: Cell[]): number {
  return (row[0] ?? 0) * 100 + (row[1] ?? 0) * 10 + (row[2] ?? 0);
}

export function distance(sum: number): number {
  return Math.abs(sum - TARGET);
}

/** Number of empty cells in each column: [hundreds, tens, units]. */
export function emptySlots(b: Board): [number, number, number] {
  const e: [number, number, number] = [0, 0, 0];
  for (const row of b) for (let c = 0; c < 3; c++) if (row[c] === null) e[c]++;
  return e;
}

export function isFull(b: Board): boolean {
  return b.every((row) => row.every((v) => v !== null));
}

export function topEmptyRow(b: Board, col: number): number {
  for (let r = 0; r < 3; r++) if (b[r][col] === null) return r;
  return -1;
}

export function place(b: Board, row: number, col: number, digit: number): void {
  if (b[row][col] !== null) throw new Error(`cell ${row},${col} is occupied`);
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) throw new Error(`bad digit ${digit}`);
  b[row][col] = digit;
}

// --------------------------------------------------------------- solver ----

const NS = MAX_SUM + 1;
const key = (h: number, t: number, u: number, s: number): number => ((h * 4 + t) * 4 + u) * NS + s;
const maxAdd = (h: number, t: number, u: number): number => 9 * (100 * h + 10 * t + u);

/**
 * A solved strategy: cost[key(h,t,u,s)] is the expected terminal cost from a
 * state *before* the next digit is drawn, assuming optimal play thereafter.
 */
export interface Strategy {
  readonly name: string;
  readonly description: string;
  readonly cost: Float64Array;
}

/** Solve exactly for the policy minimising E[terminalCost(finalSum)]. */
export function solve(name: string, description: string, terminalCost: (sum: number) => number): Strategy {
  const cost = new Float64Array(64 * NS).fill(NaN);
  for (let r = 0; r <= 9; r++) {
    for (let h = 0; h <= 3; h++) {
      for (let t = 0; t <= 3; t++) {
        const u = r - h - t;
        if (u < 0 || u > 3) continue;
        // Only partial sums that can still be completed without overflow are reachable.
        const lim = MAX_SUM - maxAdd(h, t, u);
        for (let s = 0; s <= lim; s++) {
          if (r === 0) {
            cost[key(0, 0, 0, s)] = terminalCost(s);
            continue;
          }
          let total = 0;
          for (let d = 0; d <= 9; d++) {
            let best = Infinity;
            if (h > 0) best = Math.min(best, cost[key(h - 1, t, u, s + 100 * d)]);
            if (t > 0) best = Math.min(best, cost[key(h, t - 1, u, s + 10 * d)]);
            if (u > 0) best = Math.min(best, cost[key(h, t, u - 1, s + d)]);
            total += best;
          }
          cost[key(h, t, u, s)] = total / 10;
        }
      }
    }
  }
  return { name, description, cost };
}

/** Expected cost of placing digit d in column col (Infinity if that column is full). */
function colCost(cost: Float64Array, h: number, t: number, u: number, s: number, d: number, col: number): number {
  if (col === 0) return h > 0 ? cost[key(h - 1, t, u, s + 100 * d)] : Infinity;
  if (col === 1) return t > 0 ? cost[key(h, t - 1, u, s + 10 * d)] : Infinity;
  return u > 0 ? cost[key(h, t, u - 1, s + d)] : Infinity;
}

/** Optimal column; exact ties go to the leftmost column (deterministic). */
function chooseCol(cost: Float64Array, h: number, t: number, u: number, s: number, d: number): number {
  let bestCol = -1;
  let best = Infinity;
  for (let c = 0; c < 3; c++) {
    const v = colCost(cost, h, t, u, s, d, c);
    if (v < best - 1e-12) {
      best = v;
      bestCol = c;
    }
  }
  return bestCol;
}

// ------------------------------------------------------- board-level API ----

/** Expected final cost for each column if digit is placed there now (Infinity = full). */
export function moveCosts(strat: Strategy, b: Board, digit: number): number[] {
  const [h, t, u] = emptySlots(b);
  const s = boardSum(b);
  return [0, 1, 2].map((c) => colCost(strat.cost, h, t, u, s, digit, c));
}

export function bestColumn(strat: Strategy, b: Board, digit: number): number {
  const [h, t, u] = emptySlots(b);
  return chooseCol(strat.cost, h, t, u, boardSum(b), digit);
}

/** The bot's move: optimal column, filled top-down. */
export function botMove(strat: Strategy, b: Board, digit: number): { row: number; col: number } {
  const col = bestColumn(strat, b, digit);
  return { row: topEmptyRow(b, col), col };
}

/** Expected final cost from this board before the next digit is drawn. */
export function positionCost(strat: Strategy, b: Board): number {
  const [h, t, u] = emptySlots(b);
  return strat.cost[key(h, t, u, boardSum(b))];
}

// ------------------------------------------------------------- analysis ----

/**
 * Exact probability distribution of the final distance under a strategy,
 * from the empty board or from a given board.
 */
export function distanceDistribution(strat: Strategy, from: Board = newBoard()): Float64Array {
  const p = new Float64Array(64 * NS);
  const [h0, t0, u0] = emptySlots(from);
  p[key(h0, t0, u0, boardSum(from))] = 1;
  for (let r = h0 + t0 + u0; r >= 1; r--) {
    for (let h = 0; h <= 3; h++) {
      for (let t = 0; t <= 3; t++) {
        const u = r - h - t;
        if (u < 0 || u > 3) continue;
        const lim = MAX_SUM - maxAdd(h, t, u);
        for (let s = 0; s <= lim; s++) {
          const q = p[key(h, t, u, s)];
          if (q === 0) continue;
          for (let d = 0; d <= 9; d++) {
            const c = chooseCol(strat.cost, h, t, u, s, d);
            const nk = c === 0 ? key(h - 1, t, u, s + 100 * d) : c === 1 ? key(h, t - 1, u, s + 10 * d) : key(h, t, u - 1, s + d);
            p[nk] += q / 10;
          }
        }
      }
    }
  }
  const out = new Float64Array(MAX_DISTANCE + 1);
  for (let s = 0; s <= MAX_SUM; s++) out[distance(s)] += p[key(0, 0, 0, s)];
  return out;
}

export function mean(dist: Float64Array): number {
  let m = 0;
  for (let i = 0; i < dist.length; i++) m += i * dist[i];
  return m;
}

/** Score of A vs B when final distances are independent: P(A closer) + 0.5 P(tie). */
export function headToHeadScore(distA: Float64Array, distB: Float64Array): number {
  let below = 0; // P(B < a)
  let score = 0;
  for (let a = 0; a < distA.length; a++) {
    const pb = distB[a] ?? 0;
    score += distA[a] * (1 - below - pb + 0.5 * pb);
    below += pb;
  }
  return score;
}

// ----------------------------------------------------------- strategies ----

/** Minimises the expected final distance from 1000. */
export function steadyStrategy(): Strategy {
  return solve("Steady", "minimises expected distance from 1000", (s) => distance(s));
}

/**
 * Maximises P(win) + 0.5 P(tie) against an opponent whose final distance has
 * the given distribution (assumed independent, i.e. no peeking at their board).
 * Cost = P(lose) + 0.5 P(tie).
 */
export function duelStrategy(name: string, opponent: Float64Array): Strategy {
  const below = new Float64Array(opponent.length + 1);
  for (let i = 0; i < opponent.length; i++) below[i + 1] = below[i] + opponent[i];
  return solve(name, "maximises chance of beating a strong opponent", (s) => {
    const d = distance(s);
    return below[d] + 0.5 * opponent[d];
  });
}

/**
 * Adaptive Duelist move: re-plans against the opponent's current board. It
 * assumes the opponent plays like `opponentModel` from here on, and that their
 * future digits are independent of ours (true with separate digit streams).
 * It takes a few milliseconds per move.
 */
export function adaptiveDuelMove(
  opponentModel: Strategy,
  me: Board,
  opponent: Board,
  digit: number,
): { row: number; col: number } {
  const plan = duelStrategy("Duelist", distanceDistribution(opponentModel, opponent));
  return botMove(plan, me, digit);
}

/** Builds the bots used in play. Takes a few tens of milliseconds. */
export function buildBots(): { steady: Strategy; duelist: Strategy } {
  const steady = steadyStrategy();
  const duelist = duelStrategy("Duelist", distanceDistribution(steady));
  return { steady, duelist };
}

// ------------------------------------------------------------------ rng ----

/** Small seedable PRNG (mulberry32). */
export function makeRng(seed: number = (Math.random() * 2 ** 32) >>> 0): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function drawDigit(rng: () => number): number {
  return Math.floor(rng() * 10);
}
