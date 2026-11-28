// Duelist for "Pick 1 of 2": two different tiles are face up; the mover takes one,
// the other stays for the opponent, and a refill (never equal to the tile that
// stayed) is drawn.
//
// Near the end of the game the bot searches exactly: for every refill digit and
// every reply, assuming the opponent plays to beat it (minimax over moves,
// averaging over refills). So it accounts for the tile it leaves behind.
// Earlier, the search is too large, and it falls back to `adaptiveDuelPick`,
// which plans against your board but ignores what it leaves.
import { type Board, type Candidate, type Strategy, TIE_BREAK, adaptiveDuelPick, decodeKey, distance, stateKey, stepKey, topEmptyRow } from "./engine.ts";

const NK = 64 * 2998;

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

/** Total cells left (both boards) at or below which the bot searches exactly. */
export const EXACT_CELLS = 6;

export function makePick2Duelist(pairSteady: Strategy, exactCells: number = EXACT_CELLS) {
  const memo = new Map<number, number>();

  const terminal = (me: number, opp: number) => {
    const a = distance(decodeKey(me)[3]), b = distance(decodeKey(opp)[3]);
    return (a < b ? 1 : a === b ? 0.5 : 0) - TIE_BREAK * a;
  };

  /** Bot's win chance after a move: `kept` stays face up, the refill is not yet drawn. */
  const V = (me: number, opp: number, kept: number, botToMove: boolean): number => {
    const ml = cellsLeft(me), ol = cellsLeft(opp);
    if (ml + ol === 0) return terminal(me, opp);
    if (botToMove ? !ml : !ol) botToMove = !botToMove;
    const mk = ((me * NK + opp) * 10 + kept) * 2 + (botToMove ? 1 : 0);
    const hit = memo.get(mk);
    if (hit !== undefined) return hit;
    let total = 0;
    for (let r = 0; r <= 9; r++) {
      if (r === kept) continue;
      total += D(me, opp, kept, r, botToMove);
    }
    const v = total / 9;
    memo.set(mk, v);
    return v;
  };

  /** Value with tiles {a, b} face up and the mover to choose. */
  const D = (me: number, opp: number, a: number, b: number, botToMove: boolean): number => {
    const k = botToMove ? me : opp;
    let best = botToMove ? -1 : 2;
    for (const [take, keep] of [[a, b], [b, a]]) {
      for (const c of openCols(k)) {
        const nk = stepKey(k, c, take);
        const v = botToMove ? V(nk, opp, keep, false) : V(me, nk, keep, true);
        best = botToMove ? Math.max(best, v) : Math.min(best, v);
      }
    }
    return best;
  };

  return {
    /** The bot's pick from the two face-up tiles. */
    move(
      me: Board,
      opponent: Board,
      tiles: readonly number[],
    ): { tile: number; row: number; col: number; exact: boolean; candidates: Candidate[] } {
      const mk = stateKey(me), ok = stateKey(opponent);
      if (cellsLeft(mk) + cellsLeft(ok) > exactCells) return { ...adaptiveDuelPick(pairSteady, me, opponent, tiles), exact: false };
      let bt = 0, bc = -1, best = -1;
      const candidates: Candidate[] = [];
      for (let i = 0; i < 2; i++) {
        for (const c of openCols(mk)) {
          const v = V(stepKey(mk, c, tiles[i]), ok, tiles[1 - i], false);
          candidates.push({ digit: tiles[i], col: c, value: v });
          if (v > best + 1e-12) {
            best = v;
            bt = i;
            bc = c;
          }
        }
      }
      return { tile: bt, row: topEmptyRow(me, bc), col: bc, exact: true, candidates };
    },
    cacheSize: () => memo.size,
  };
}
