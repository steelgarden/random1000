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

/**
 * Tie-breaker for the win-chance bots: among moves with the same win chance,
 * prefer the one that finishes nearer 1000. Small enough (at most 2e-6) never to
 * override a real difference in win chance.
 */
export const TIE_BREAK = 1e-9;

export type Cell = number | null;

/** How a bot rated one option: placing `digit` in column `col`. Units depend on the bot. */
export interface Candidate {
  digit: number;
  col: number;
  value: number;
  /** The search stopped once it showed this move is no better than another: value is an upper bound. */
  atMost?: boolean;
}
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

/** Compact state key for a board: (empty hundreds, tens, units slots, partial sum). */
export function stateKey(b: Board): number {
  const [h, t, u] = emptySlots(b);
  return key(h, t, u, boardSum(b));
}
export function decodeKey(k: number): [h: number, t: number, u: number, s: number] {
  const s = k % NS, rest = (k - s) / NS;
  return [rest >> 4, (rest >> 2) & 3, rest & 3, s];
}
/** Key after placing digit d in column col (caller ensures the column has room). */
export function stepKey(k: number, col: number, d: number): number {
  const [h, t, u, s] = decodeKey(k);
  return col === 0 ? key(h - 1, t, u, s + 100 * d) : col === 1 ? key(h, t - 1, u, s + 10 * d) : key(h, t, u - 1, s + d);
}

// --------------------------------------------------------- offer models ----

/**
 * What a player is offered each turn: with probability p, a choice of digits.
 * SINGLE is the basic game (one random digit). PAIR is two different random
 * digits to choose from.
 */
export interface Offer {
  readonly p: number;
  readonly digits: readonly number[];
}
export interface OfferModel {
  readonly name: string;
  readonly offers: readonly Offer[];
}
export const SINGLE: OfferModel = {
  name: "single",
  offers: Array.from({ length: 10 }, (_, d) => ({ p: 0.1, digits: [d] })),
};
export const PAIR: OfferModel = {
  name: "pair",
  offers: Array.from({ length: 10 }, (_, a) => Array.from({ length: 9 - a }, (_, i) => ({ p: 1 / 45, digits: [a, a + 1 + i] }))).flat(),
};
const maxAdd = (h: number, t: number, u: number): number => 9 * (100 * h + 10 * t + u);

/**
 * A solved strategy: cost[key(h,t,u,s)] is the expected terminal cost from a
 * state *before* the next digit is drawn, assuming optimal play thereafter.
 */
export interface Strategy {
  readonly name: string;
  readonly description: string;
  readonly cost: Float64Array;
  readonly model: OfferModel;
}

/** Solve exactly for the policy minimising E[terminalCost(finalSum)] under an offer model. */
export function solve(
  name: string,
  description: string,
  terminalCost: (sum: number) => number,
  model: OfferModel = SINGLE,
): Strategy {
  const cost = new Float64Array(64 * NS).fill(NaN);
  const m = new Float64Array(10); // best cost achievable with each digit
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
          for (let d = 0; d <= 9; d++) {
            let best = Infinity;
            if (h > 0) best = Math.min(best, cost[key(h - 1, t, u, s + 100 * d)]);
            if (t > 0) best = Math.min(best, cost[key(h, t - 1, u, s + 10 * d)]);
            if (u > 0) best = Math.min(best, cost[key(h, t, u - 1, s + d)]);
            m[d] = best;
          }
          let total = 0;
          for (const o of model.offers) {
            let best = Infinity;
            for (const d of o.digits) if (m[d] < best) best = m[d];
            total += o.p * best;
          }
          cost[key(h, t, u, s)] = total;
        }
      }
    }
  }
  return { name, description, cost, model };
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

/** Optimal (digit index, column) among the offered digits; ties go to the first found. */
function chooseMove(cost: Float64Array, h: number, t: number, u: number, s: number, digits: readonly number[]): [number, number] {
  let bi = -1, bc = -1, best = Infinity;
  for (let i = 0; i < digits.length; i++) {
    for (let c = 0; c < 3; c++) {
      const v = colCost(cost, h, t, u, s, digits[i], c);
      if (v < best - 1e-12) {
        best = v;
        bi = i;
        bc = c;
      }
    }
  }
  return [bi, bc];
}

// ------------------------------------------------------- board-level API ----

/** Best choice among offered digits: which tile (index into digits), and where. */
export function bestPick(strat: Strategy, b: Board, digits: readonly number[]): { tile: number; row: number; col: number } {
  const [h, t, u] = emptySlots(b);
  const [i, col] = chooseMove(strat.cost, h, t, u, boardSum(b), digits);
  return { tile: i, row: topEmptyRow(b, col), col };
}

/** Expected cost of each (tile, column) choice; Infinity where a column is full. */
export function pickCosts(strat: Strategy, b: Board, digits: readonly number[]): number[][] {
  return digits.map((d) => moveCosts(strat, b, d));
}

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
          for (const o of strat.model.offers) {
            const [i, c] = chooseMove(strat.cost, h, t, u, s, o.digits);
            const d = o.digits[i];
            const nk = c === 0 ? key(h - 1, t, u, s + 100 * d) : c === 1 ? key(h, t - 1, u, s + 10 * d) : key(h, t, u - 1, s + d);
            p[nk] += q * o.p;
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
export function duelStrategy(name: string, opponent: Float64Array, model: OfferModel = SINGLE): Strategy {
  const below = new Float64Array(opponent.length + 1);
  for (let i = 0; i < opponent.length; i++) below[i + 1] = below[i] + opponent[i];
  return solve(
    name,
    "maximises chance of beating a strong opponent",
    (s) => {
      const d = distance(s);
      return below[d] + 0.5 * opponent[d] + TIE_BREAK * d;
    },
    model,
  );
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
): { row: number; col: number; candidates: Candidate[] } {
  const plan = duelStrategy("Duelist", distanceDistribution(opponentModel, opponent));
  return { ...botMove(plan, me, digit), candidates: winChances(plan, me, [digit]) };
}

/** A duel plan's ratings as win chances (1 − cost), for logging. */
function winChances(plan: Strategy, me: Board, digits: readonly number[]): Candidate[] {
  const out: Candidate[] = [];
  digits.forEach((d) =>
    moveCosts(plan, me, d).forEach((c, col) => {
      if (Number.isFinite(c)) out.push({ digit: d, col, value: 1 - c });
    }),
  );
  return out;
}

/**
 * Adaptive Duelist for any offer model: plans against the opponent's likely
 * final distance from their current board, assuming they play like
 * `opponentModel` (whose offer model is used for both players).
 */
export function adaptiveDuelPick(
  opponentModel: Strategy,
  me: Board,
  opponent: Board,
  digits: readonly number[],
): { tile: number; row: number; col: number; candidates: Candidate[] } {
  const plan = duelStrategy("Duelist", distanceDistribution(opponentModel, opponent), opponentModel.model);
  return { ...bestPick(plan, me, digits), candidates: winChances(plan, me, digits) };
}

/**
 * Adaptive Duelist for a shared digit stream: both players get the same
 * digits. It assumes the opponent plays `opponentModel`'s policy from here on.
 * Given the digit sequence, that policy fixes the opponent's moves, so the bot
 * can compute its exact chance of winning: an expectimax over the joint state
 * (both players' slots and sums), cached across moves and games.
 */
export function makeSharedDuelist(opponentModel: Strategy) {
  const NK = 64 * NS;
  const memo = new Map<number, number>();
  const oppCost = opponentModel.cost;
  const decode = decodeKey;
  const step = stepKey;
  const oppStep = (k: number, d: number): number => {
    const [h, t, u, s] = decode(k);
    return step(k, chooseCol(oppCost, h, t, u, s, d), d);
  };
  /** Win chance (win = 1, tie = 0.5) with both players having the same number of cells left. */
  const F = (me: number, opp: number): number => {
    const [h, t, u, s] = decode(me);
    if (h + t + u === 0) {
      const a = distance(s), b = distance(decode(opp)[3]);
      return (a < b ? 1 : a === b ? 0.5 : 0) - TIE_BREAK * a;
    }
    const mk = me * NK + opp;
    const hit = memo.get(mk);
    if (hit !== undefined) return hit;
    let total = 0;
    for (let d = 0; d <= 9; d++) {
      const o2 = oppStep(opp, d);
      let best = -1;
      if (h > 0) best = Math.max(best, F(step(me, 0, d), o2));
      if (t > 0) best = Math.max(best, F(step(me, 1, d), o2));
      if (u > 0) best = Math.max(best, F(step(me, 2, d), o2));
      total += best;
    }
    const v = total / 10;
    memo.set(mk, v);
    return v;
  };
  const keyOf = stateKey;
  return {
    /**
     * Best move for `digit`. `opponent` is the opponent's board now: if it has one more
     * empty cell than ours, the opponent hasn't placed this round's digit yet.
     */
    move(me: Board, opponent: Board, digit: number): { row: number; col: number; winChance: number; candidates: Candidate[] } {
      const mk = keyOf(me);
      const myLeft = emptySlots(me).reduce((a, b) => a + b, 0);
      const oppLeft = emptySlots(opponent).reduce((a, b) => a + b, 0);
      const ok = oppLeft === myLeft ? oppStep(keyOf(opponent), digit) : keyOf(opponent);
      const [h, t, u] = emptySlots(me);
      let bestCol = -1, best = -1;
      const candidates: Candidate[] = [];
      for (let c = 0; c < 3; c++) {
        if ([h, t, u][c] === 0) continue;
        const v = F(step(mk, c, digit), ok);
        candidates.push({ digit, col: c, value: v });
        if (v > best + 1e-12) { best = v; bestCol = c; }
      }
      return { row: topEmptyRow(me, bestCol), col: bestCol, winChance: best, candidates };
    },
    cacheSize: () => memo.size,
  };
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
