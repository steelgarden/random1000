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

/** Exact minimax over the remaining tiles (bot maximises, opponent minimises). */
function minimax(memo: Map<string, number>, me: number, opp: number, counts: Counts, meToMove: boolean): number {
  const ml = cellsLeft(me), ol = cellsLeft(opp);
  if (ml + ol === 0) return score("duelist", me, opp);
  if (meToMove ? !ml : !ol) meToMove = !meToMove;
  const mk = `${counts.join(",")}|${me}|${opp}|${meToMove ? 1 : 0}`;
  const hit = memo.get(mk);
  if (hit !== undefined) return hit;
  let best = meToMove ? -Infinity : Infinity;
  const k = meToMove ? me : opp;
  for (let d = 0; d <= 9; d++) {
    if (!counts[d]) continue;
    counts[d]--;
    for (const c of openCols(k)) {
      const nk = stepKey(k, c, d);
      const v = meToMove ? minimax(memo, nk, opp, counts, false) : minimax(memo, me, nk, counts, true);
      best = meToMove ? Math.max(best, v) : Math.min(best, v);
    }
    counts[d]++;
  }
  memo.set(mk, best);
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
    if (--budget < 0) throw OVER_BUDGET;
    const [fm, fo] = rollout(table, me, opp, counts.slice(), meToMove);
    return score("duelist", fm, fo);
  }
  const k = meToMove ? me : opp;
  let best = meToMove ? -Infinity : Infinity;
  for (let d = 0; d <= 9; d++) {
    if (!counts[d]) continue;
    counts[d]--;
    for (const c of openCols(k)) {
      const nk = stepKey(k, c, d);
      const v = meToMove ? search(table, nk, opp, counts, false, depth - 1, alpha, beta) : search(table, me, nk, counts, true, depth - 1, alpha, beta);
      if (meToMove) {
        best = Math.max(best, v);
        alpha = Math.max(alpha, v);
      } else {
        best = Math.min(best, v);
        beta = Math.min(beta, v);
      }
      if (alpha >= beta) break;
    }
    counts[d]++;
    if (alpha >= beta) break;
  }
  return best;
}

let budget = Infinity;
const OVER_BUDGET = new Error("over budget");

/**
 * Moves Duelist searches before each playout: its own move, your reply, its next
 * move and your next reply (0 = a single playout per move, as originally).
 */
export const SEARCH_DEPTH = 3;
/** Playouts allowed for a deep search; past this it falls back to depth 1 (keeps phones responsive). */
export const PLAYOUT_BUDGET = 60000;

/** Tiles left at which Duelist switches to exact search (fast enough on a phone). */
export const EXACT_TILES = 10;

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
): { digit: number; row: number; col: number; exact: boolean; depth: number; candidates: Candidate[] } {
  const deep = kind === "duelist" && depth > 1;
  if (deep) {
    try {
      budget = playoutBudget;
      return searchMove(kind, steady, me, opp, counts, exactTiles, poolAware, depth);
    } catch (e) {
      if (e !== OVER_BUDGET) throw e;
    } finally {
      budget = Infinity;
    }
  }
  return searchMove(kind, steady, me, opp, counts, exactTiles, poolAware, Math.min(depth, 1));
}

function searchMove(
  kind: PoolBotKind,
  steady: Strategy,
  me: Board,
  opp: Board,
  counts: Counts,
  exactTiles: number,
  poolAware: boolean,
  depth: number,
): { digit: number; row: number; col: number; exact: boolean; depth: number; candidates: Candidate[] } {
  const mk = stateKey(me), ok = stateKey(opp);
  const tilesLeft = counts.reduce((a, b) => a + b, 0);
  const exact = kind === "duelist" && tilesLeft <= exactTiles;
  const memo = new Map<string, number>();
  const table = poolAware && !exact ? poolTable(counts) : steady.cost;
  let bd = -1, bc = -1, best = -Infinity;
  const candidates: Candidate[] = [];
  for (let d = 0; d <= 9; d++) {
    if (!counts[d]) continue;
    for (const c of openCols(mk)) {
      const nk = stepKey(mk, c, d);
      const rest = counts.slice(); // the search restores counts, except when it aborts
      rest[d]--;
      let v: number;
      if (exact) v = minimax(memo, nk, ok, rest, false);
      else if (kind === "duelist" && depth > 0) v = search(table, nk, ok, rest, false, depth, -Infinity, Infinity);
      else {
        const [fm, fo] = rollout(table, nk, ok, rest, false);
        v = score(kind, fm, fo);
      }
      candidates.push({ digit: d, col: c, value: v });
      if (v > best) {
        best = v;
        bd = d;
        bc = c;
      }
    }
  }
  return { digit: bd, row: topEmptyRow(me, bc), col: bc, exact, depth: exact || kind !== "duelist" ? 0 : depth, candidates };
}

/** The rule of thumb on its own (a baseline for testing). */
export function poolGreedyMove(steady: Strategy, me: Board, counts: Counts): { digit: number; row: number; col: number } {
  const [d, c] = greedy(steady.cost, stateKey(me), counts);
  return { digit: d, row: topEmptyRow(me, c), col: c };
}
