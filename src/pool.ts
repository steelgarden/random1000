// Bots for the "All 18" mode: 18 digits are dealt face up and the players take
// turns claiming one and placing it. After the deal there is no chance at all,
// so this is a full-information game, and the bots play it by lookahead.
//
// - Rule of thumb ("greedy"): take the tile and column that leave the best
//   Steady value for your own board. The Steady table is re-solved for the
//   tiles actually left (as if later digits were drawn at random from them),
//   so a pool full of 8s and 9s is not treated like average digits.
// - Rollout: try each possible move, then play the rest of the game out with
//   both players using the rule of thumb, and keep the move whose playout ends
//   best. This is at least as good as the rule of thumb itself.
// - Duelist searches the next few moves (its move, your reply, its next move,
//   your next reply) assuming you play to beat it, and only then plays out, so
//   it doesn't count on one scripted line of yours. It searches the final moves
//   exactly (minimax).
import { type Board, type Candidate, type OfferModel, type Strategy, decodeKey, distance, solve, stateKey, stepKey, topEmptyRow } from "./engine.ts";

export type Counts = number[]; // counts[d] = how many d tiles are left

export function countsOf(tiles: readonly (number | null)[]): Counts {
  const c = new Array(10).fill(0);
  for (const t of tiles) if (t !== null) c[t]++;
  return c;
}

const cellsLeft = (k: number) => {
  const [h, t, u] = decodeKey(k);
  return h + t + u;
};
const openCols = (k: number) => {
  const [h, t, u] = decodeKey(k);
  const cols: number[] = [];
  if (h) cols.push(0);
  if (t) cols.push(1);
  if (u) cols.push(2);
  return cols;
};

/** Rule of thumb: the move that leaves the best Steady value for the mover. */
function greedy(cost: Float64Array, k: number, counts: Counts): [number, number] {
  let bd = -1, bc = -1, best = Infinity;
  for (let d = 0; d <= 9; d++) {
    if (!counts[d]) continue;
    for (const c of openCols(k)) {
      const v = cost[stepKey(k, c, d)];
      if (v < best) {
        best = v;
        bd = d;
        bc = c;
      }
    }
  }
  return [bd, bc];
}

/** Plays the rest of the game out with both players on the rule of thumb. Mutates counts. */
function rollout(cost: Float64Array, me: number, opp: number, counts: Counts, meToMove: boolean): [number, number] {
  while (cellsLeft(me) + cellsLeft(opp) > 0) {
    if (meToMove ? !cellsLeft(me) : !cellsLeft(opp)) meToMove = !meToMove;
    const k = meToMove ? me : opp;
    const [d, c] = greedy(cost, k, counts);
    counts[d]--;
    if (meToMove) me = stepKey(me, c, d);
    else opp = stepKey(opp, c, d);
    meToMove = !meToMove;
  }
  return [me, opp];
}

/** Steady's table for a pool: later digits drawn at random in proportion to the tiles left. */
const tableCache = new Map<string, Float64Array>();
export function poolTable(counts: Counts): Float64Array {
  const id = counts.join(",");
  let t = tableCache.get(id);
  if (!t) {
    const total = counts.reduce((a, b) => a + b, 0);
    const model: OfferModel = {
      name: `pool ${id}`,
      offers: counts.flatMap((n, d) => (n ? [{ p: n / total, digits: [d] }] : [])),
    };
    t = solve("Steady", "", distance, model).cost;
    if (tableCache.size > 50) tableCache.clear();
    tableCache.set(id, t);
  }
  return t;
}

export type PoolBotKind = "steady" | "duelist";

/** Final score from the bot's point of view. Duelist: win first, then margin. Steady: own distance only. */
function score(kind: PoolBotKind, me: number, opp: number): number {
  const a = distance(decodeKey(me)[3]);
  if (kind === "steady") return -a;
  const b = distance(decodeKey(opp)[3]);
  const outcome = a < b ? 1 : a === b ? 0.5 : 0;
  return 4000 * outcome + (b - a); // |margin| < 2000, so winning always dominates
}

/** Moves for the player on board `k`, most promising first by the rule of thumb (helps pruning). */
function orderedMoves(table: Float64Array, k: number, counts: Counts): number[] {
  const moves: number[] = [];
  const vals: number[] = [];
  for (let d = 0; d <= 9; d++) {
    if (!counts[d]) continue;
    for (const c of openCols(k)) {
      moves.push(d * 3 + c);
      vals.push(table[stepKey(k, c, d)]);
    }
  }
  const idx = moves.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
  return idx.map((i) => moves[i]);
}

/** Transposition table for the exact search: lower and upper bounds per position. */
type Bounds = Map<string, [number, number]>;

/**
 * Exact minimax over the remaining tiles (bot maximises, opponent minimises),
 * with alpha-beta pruning. Fail-soft: the result is exact inside (alpha, beta),
 * an upper bound at or below alpha and a lower bound at or above beta.
 */
function minimax(tt: Bounds, table: Float64Array, me: number, opp: number, counts: Counts, meToMove: boolean, alpha: number, beta: number): number {
  const ml = cellsLeft(me), ol = cellsLeft(opp);
  if (ml + ol === 0) return score("duelist", me, opp);
  if (meToMove ? !ml : !ol) meToMove = !meToMove;
  spend();
  const key = `${counts.join("")}|${me}|${opp}|${meToMove ? 1 : 0}`;
  const hit = tt.get(key);
  let lo = -Infinity, hi = Infinity;
  if (hit) {
    [lo, hi] = hit;
    if (lo >= beta) return lo;
    if (hi <= alpha) return hi;
    if (lo === hi) return lo;
    alpha = Math.max(alpha, lo);
    beta = Math.min(beta, hi);
  }
  const a0 = alpha, b0 = beta;
  const k = meToMove ? me : opp;
  let best = meToMove ? -Infinity : Infinity;
  for (const mv of orderedMoves(table, k, counts)) {
    const d = (mv / 3) | 0, c = mv % 3;
    counts[d]--;
    const nk = stepKey(k, c, d);
    const v = meToMove ? minimax(tt, table, nk, opp, counts, false, alpha, beta) : minimax(tt, table, me, nk, counts, true, alpha, beta);
    counts[d]++;
    if (meToMove) {
      if (v > best) best = v;
      if (best > alpha) alpha = best;
    } else {
      if (v < best) best = v;
      if (best < beta) beta = best;
    }
    if (alpha >= beta) break;
  }
  if (best <= a0) hi = Math.min(hi, best);
  else if (best >= b0) lo = Math.max(lo, best);
  else lo = hi = best;
  tt.set(key, [lo, hi]);
  return best;
}

/**
 * Duelist's lookahead: search `depth` moves exactly (it maximises, you minimise),
 * then play the rest out by the rule of thumb. With depth 1 after its own move,
 * every reply of yours is tried, so it no longer counts on you playing one
 * scripted line.
 */
function search(table: Float64Array, me: number, opp: number, counts: Counts, meToMove: boolean, depth: number, alpha: number, beta: number): number {
  const ml = cellsLeft(me), ol = cellsLeft(opp);
  if (ml + ol === 0) return score("duelist", me, opp);
  if (meToMove ? !ml : !ol) meToMove = !meToMove;
  if (depth === 0) {
    spend();
    const [fm, fo] = rollout(table, me, opp, counts.slice(), meToMove);
    return score("duelist", fm, fo);
  }
  const k = meToMove ? me : opp;
  let best = meToMove ? -Infinity : Infinity;
  for (const mv of orderedMoves(table, k, counts)) {
    const d = (mv / 3) | 0, c = mv % 3;
    counts[d]--;
    const nk = stepKey(k, c, d);
    const v = meToMove ? search(table, nk, opp, counts, false, depth - 1, alpha, beta) : search(table, me, nk, counts, true, depth - 1, alpha, beta);
    counts[d]++;
    if (meToMove) {
      best = Math.max(best, v);
      alpha = Math.max(alpha, v);
    } else {
      best = Math.min(best, v);
      beta = Math.min(beta, v);
    }
    if (alpha >= beta) break;
  }
  return best;
}

let budget = Infinity;
let deadline = Infinity; // performance.now() past which a search gives up
let ticks = 0;
const OVER_BUDGET = new Error("over budget");
/** Counts one unit of search work; throws when the work budget or the time runs out. */
function spend(): void {
  if (--budget < 0) throw OVER_BUDGET;
  if ((++ticks & 255) === 0 && performance.now() > deadline) throw OVER_BUDGET;
}

/**
 * Moves Duelist searches after its own move before each playout: depth 3 is
 * your reply, its next move and your next reply (0 = a single playout per move).
 */
export const SEARCH_DEPTH = 5;
/** Playouts allowed for a deep search; past this it falls back to a shallower one (keeps phones responsive). */
export const PLAYOUT_BUDGET = 60000;

/** Tiles left at which Duelist always searches exactly to the end. */
export const EXACT_TILES = 12;
/** With a few more tiles left it tries the exact search, giving up past this many positions. */
export const EXACT_TRY_TILES = 14;
export const EXACT_BUDGET = 150000;

/**
 * The bot's move in "All 18" mode. It is the bot's turn; the opponent moves next.
 * `steady` supplies the rule of thumb's board values.
 */
export function poolMove(
  kind: PoolBotKind,
  steady: Strategy,
  me: Board,
  opp: Board,
  counts: Counts,
  exactTiles: number = EXACT_TILES,
  poolAware = true,
  depth: number = SEARCH_DEPTH,
  playoutBudget: number = PLAYOUT_BUDGET,
  exactTryTiles: number = EXACT_TRY_TILES,
  exactBudget: number = EXACT_BUDGET,
  timeLimitMs: number = Infinity,
): { digit: number; row: number; col: number; exact: boolean; depth: number; candidates: Candidate[] } {
  const tilesLeft = counts.reduce((a, b) => a + b, 0);
  const start = performance.now();
  // Each attempt may run until its share of the time limit has passed, so a
  // shallower fallback always has time left; the final depth-1 search is quick.
  const attempt = (exact: boolean, d: number, allowance: number, share: number) => {
    budget = allowance;
    deadline = start + share * timeLimitMs;
    try {
      return searchMove(kind, steady, me, opp, counts, exact, poolAware, d);
    } catch (e) {
      if (e !== OVER_BUDGET) throw e;
      return null;
    } finally {
      budget = Infinity;
      deadline = Infinity;
    }
  };
  if (kind === "duelist") {
    const r =
      (tilesLeft <= exactTiles ? attempt(true, 0, Infinity, 0.6) : null) ??
      (tilesLeft <= exactTryTiles && tilesLeft > exactTiles ? attempt(true, 0, exactBudget, 0.4) : null) ??
      (depth > 1 ? attempt(false, depth, playoutBudget, 0.8) : null) ??
      (depth > 3 ? attempt(false, 3, playoutBudget, 1) : null);
    if (r) return r;
  }
  return searchMove(kind, steady, me, opp, counts, false, poolAware, Math.min(depth, 1));
}

/** Duelist's levels in All 18: how far it searches, and from how many tiles left it plays perfectly. */
export const LEVELS: Record<number, { depth: number; exactTiles: number; exactTryTiles: number }> = {
  1: { depth: 0, exactTiles: 10, exactTryTiles: 10 },
  2: { depth: 1, exactTiles: 10, exactTryTiles: 10 },
  3: { depth: 2, exactTiles: 10, exactTryTiles: 10 },
  4: { depth: 3, exactTiles: 10, exactTryTiles: 10 },
  5: { depth: 5, exactTiles: 12, exactTryTiles: 14 },
};

/** Time a move may take in the app before the search settles for a shallower answer. */
export const MOVE_TIME_MS = 400;

/** Duelist's move at a level (1-5). Pass timeLimitMs = Infinity for repeatable play (tests, simulations). */
export function duelistLevelMove(level: number, steady: Strategy, me: Board, opp: Board, counts: Counts, timeLimitMs: number = MOVE_TIME_MS) {
  const L = LEVELS[level] ?? LEVELS[4];
  return poolMove("duelist", steady, me, opp, counts, L.exactTiles, true, L.depth, PLAYOUT_BUDGET, L.exactTryTiles, EXACT_BUDGET, timeLimitMs);
}

function searchMove(
  kind: PoolBotKind,
  steady: Strategy,
  me: Board,
  opp: Board,
  counts: Counts,
  exact: boolean,
  poolAware: boolean,
  depth: number,
): { digit: number; row: number; col: number; exact: boolean; depth: number; candidates: Candidate[] } {
  const mk = stateKey(me), ok = stateKey(opp);
  const tt: Bounds = new Map();
  const table = poolAware ? poolTable(counts) : steady.cost;
  const searching = exact || (kind === "duelist" && depth > 0);
  let bd = -1, bc = -1, best = -Infinity;
  const candidates: Candidate[] = [];
  for (const mv of orderedMoves(table, mk, counts)) {
    const d = (mv / 3) | 0, c = mv % 3;
    const nk = stepKey(mk, c, d);
    const rest = counts.slice(); // the search restores counts, except when it aborts
    rest[d]--;
    let v: number;
    // Searches only need to show a move beats the best so far; a worse one gets an upper bound.
    if (exact) v = minimax(tt, table, nk, ok, rest, false, best, Infinity);
    else if (searching) v = search(table, nk, ok, rest, false, depth, best, Infinity);
    else {
      const [fm, fo] = rollout(table, nk, ok, rest, false);
      v = score(kind, fm, fo);
    }
    const bound = searching && v <= best;
    candidates.push(bound ? { digit: d, col: c, value: v, atMost: true } : { digit: d, col: c, value: v });
    if (v > best) {
      best = v;
      bd = d;
      bc = c;
    }
  }
  return { digit: bd, row: topEmptyRow(me, bc), col: bc, exact, depth: exact || kind !== "duelist" ? 0 : depth, candidates };
}

/** The rule of thumb on its own (a baseline for testing). */
export function poolGreedyMove(steady: Strategy, me: Board, counts: Counts): { digit: number; row: number; col: number } {
  const [d, c] = greedy(steady.cost, stateKey(me), counts);
  return { digit: d, row: topEmptyRow(me, c), col: c };
}
