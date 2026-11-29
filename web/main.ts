import "./style.css";
import {
  type Board,
  type Candidate,
  type Strategy,
  COL_NAMES,
  PAIR,
  TARGET,
  adaptiveDuelMove,
  bestPick,
  boardSum,
  botMove,
  buildBots,
  distance,
  drawDigit,
  emptySlots,
  makeRng,
  makeSharedDuelist,
  moveCosts,
  newBoard,
  pickCosts,
  place,
  rowValue,
  solve,
} from "../src/engine.ts";
import { makePick2Duelist } from "../src/pick2.ts";
import { countsOf, duelistLevelMove, poolMove } from "../src/pool.ts";

declare const __BUILD__: string; // set by vite.config.ts: commit and build date

// ------------------------------------------------------------ settings ----

type Opponent = "steady" | "duelist" | "human";
type Mode = "own" | "pick2" | "all" | "shared";
interface Settings {
  opponent: Opponent;
  first: boolean;
  mode: Mode;
  /** Duelist's strength in All 18 (1-5); see LEVELS in src/pool.ts. */
  level: number;
}
type Record3 = { win: number; loss: number; tie: number }; // for "human": win = Player 1, loss = Player 2
type Tally = Record<Opponent, Record3>;

const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(`random1000:${key}`);
      return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, value: unknown): void {
    try {
      localStorage.setItem(`random1000:${key}`, JSON.stringify(value));
    } catch {
      /* private mode etc. */
    }
  },
};

const DEFAULT_LEVEL = 2;
const MODES: readonly Mode[] = ["own", "pick2", "all", "shared"];
const OPPONENTS: readonly Opponent[] = ["steady", "duelist", "human"];
function loadSettings(): Settings {
  // Older versions stored { bot, shared }.
  const s = store.get<Record<string, unknown>>("settings", {});
  const opponent = (OPPONENTS as readonly unknown[]).includes(s.opponent) ? (s.opponent as Opponent) : s.bot === "duelist" ? "duelist" : "steady";
  const mode = (MODES as readonly unknown[]).includes(s.mode) ? (s.mode as Mode) : s.shared ? "shared" : "own";
  const level = [1, 2, 3, 4, 5].includes(s.level as number) ? (s.level as number) : DEFAULT_LEVEL;
  return { opponent, first: s.first !== false, mode, level };
}
let settings: Settings = loadSettings();
const hasLevels = (s: { opponent: Opponent; mode: Mode }) => s.opponent === "duelist" && s.mode === "all";
const zero = () => ({ win: 0, loss: 0, tie: 0 });
let tally: Tally = store.get("tally", { steady: zero(), duelist: zero(), human: zero() });

// ---------------------------------------------------------------- dom ----

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const setupScreen = $("setup");
const gameScreen = $("game");
const form = $<HTMLFormElement>("setup-form");
const tilesEl = $("tiles");
const LETTERS = "abcdefghi";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, reducedMotion ? ms / 3 : ms));

interface BoardView {
  cells: HTMLButtonElement[];
  rowVals: HTMLElement[];
}

function buildBoard(container: HTMLElement): BoardView {
  container.innerHTML = "";
  for (const label of ["100s", "10s", "1s", ""]) {
    const h = document.createElement("div");
    h.className = "colhead";
    h.textContent = label;
    container.append(h);
  }
  const cells: HTMLButtonElement[] = [];
  const rowVals: HTMLElement[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `cell col${c}`;
      b.dataset.idx = String(r * 3 + c);
      cells.push(b);
      container.append(b);
    }
    const rv = document.createElement("div");
    rv.className = "rowval";
    rowVals.push(rv);
    container.append(rv);
  }
  return { cells, rowVals };
}

// Panel A is "You" (or Player 1): bottom on phones, left on laptops. Panel B is the opponent.
const views = { a: buildBoard($("board-human")), b: buildBoard($("board-bot")) };

// --------------------------------------------------------------- state ----

interface Review {
  round: number;
  digit: number;
  col: number;
  loss: number;
  bestDigit: number;
  bestCol: number;
}
interface Player {
  id: "a" | "b";
  name: string;
  human: boolean;
  board: Board;
  last: number | null;
  reviews: Review[];
}
interface GameState {
  mode: Mode;
  players: [Player, Player]; // [a, b]
  active: Player | null;
  tiles: (number | null)[]; // what the active player may choose from (null = already taken, All 18 only)
  selected: number | null; // chosen tile index
  freshTile: number | null; // index of a newly drawn tile, for the animation
  over: boolean;
}

let bots: ReturnType<typeof buildBots> | null = null;
const getBots = () => (bots ??= buildBots());
let pairSteady: Strategy | null = null;
const getPairSteady = () => (pairSteady ??= solve("Steady", "minimises expected distance, two tiles to choose from", distance, PAIR));
let game: GameState | null = null;
let gameToken = 0; // bumps on every new game / quit so stale async loops stop
let resolveHuman: ((choice: { tile: number; idx: number }) => void) | null = null;

// -------------------------------------------------------------- render ----

function renderBoard(view: BoardView, p: Player): void {
  const g = game!;
  const myTurn = !g.over && g.active === p && p.human && g.selected !== null;
  view.cells.forEach((el, i) => {
    const r = Math.floor(i / 3), c = i % 3;
    const v = p.board[r][c];
    el.classList.toggle("filled", v !== null);
    el.classList.toggle("last", p.last === i);
    el.classList.toggle("open", myTurn && v === null);
    el.disabled = !(myTurn && v === null);
    el.tabIndex = p.human ? 0 : -1;
    if (v !== null) {
      el.textContent = String(v);
      el.setAttribute("aria-label", `${COL_NAMES[c]} digit ${v}, row ${r + 1}`);
    } else {
      el.innerHTML = "";
      if (p.human) {
        const key = document.createElement("span");
        key.className = "key";
        key.textContent = LETTERS[i];
        el.append(key);
      }
      el.setAttribute("aria-label", `Empty ${COL_NAMES[c]} cell, row ${r + 1}`);
    }
  });
  view.rowVals.forEach((el, r) => {
    const filled = p.board[r].some((v) => v !== null);
    el.textContent = filled ? String(rowValue(p.board[r])).padStart(3, "0") : "";
  });
}

function sumText(board: Board, final: boolean): string {
  const s = boardSum(board);
  if (final) return `${s} · off by ${distance(s)}`;
  const togo = TARGET - s;
  return togo >= 0 ? `${s} · ${togo} to go` : `${s} · ${-togo} over`;
}

function renderTiles(): void {
  const g = game!;
  const choosing = !g.over && !!g.active?.human && g.mode !== "own" && g.mode !== "shared";
  tilesEl.className = `tiles ${g.mode === "all" ? "pool" : g.mode === "pick2" ? "pair" : "single"}`;
  tilesEl.innerHTML = "";
  g.tiles.forEach((d, i) => {
    if (d === null) return; // taken (All 18): the sorted remainder closes up
    const t = document.createElement("button");
    t.type = "button";
    t.className = "tile";
    {
      t.textContent = String(d);
      t.classList.toggle("selected", g.selected === i && g.mode !== "own" && g.mode !== "shared");
      t.classList.toggle("selectable", choosing);
      t.classList.toggle("fresh", g.freshTile === i);
      t.disabled = !choosing;
      t.setAttribute("aria-label", `Tile ${d}`);
      t.addEventListener("click", () => {
        if (!choosing || !game) return;
        game.selected = i;
        render();
      });
    }
    tilesEl.append(t);
  });
  g.freshTile = null;
}

function render(): void {
  const g = game;
  if (!g) return;
  const [a, b] = g.players;
  renderBoard(views.a, a);
  renderBoard(views.b, b);
  $("sum-human").textContent = sumText(a.board, g.over);
  $("sum-bot").textContent = sumText(b.board, g.over);
  $("panel-human").classList.toggle("active", g.active === a);
  $("panel-bot").classList.toggle("active", g.active === b);
  renderTiles();
  if (g.active?.human && !g.over) {
    const multi = g.mode === "pick2" || g.mode === "all";
    $("turn-sub").textContent = g.selected === null ? "Tap a tile, then a cell" : multi ? "Now tap a cell" : "Tap a cell to place it";
  }
  $("turn").classList.toggle("mine", !!g.active?.human && !g.over);
}

function setTurnLabel(label: string, sub = ""): void {
  $("turn-label").textContent = label;
  $("turn-sub").textContent = sub;
}

function renderTally(): void {
  const t = tally[settings.opponent];
  let text = "";
  if (t.win + t.loss + t.tie) {
    text =
      settings.opponent === "human"
        ? `2 players: Player 1 won ${t.win} · Player 2 won ${t.loss} · ${t.tie} tied`
        : `vs ${settings.opponent === "steady" ? "Steady" : "Duelist"}: ${t.win} won · ${t.loss} lost · ${t.tie} tied`;
  }
  $("tally-setup").textContent = text;
  $("tally-game").textContent = text;
}

// ------------------------------------------------------------- logging ----
//
// Every game is logged with its random seed (which reproduces the digits) and
// every move, including how the bot rated each option. The last 20 logs are
// kept in localStorage; the result screen can copy one as text.

type Unit = "win" | "dist" | "pool-duelist" | "pool-steady";
interface MoveLog {
  round: number;
  player: string;
  tiles: number[];
  digit: number;
  row: number;
  col: number;
  sumBefore: number;
  method?: string;
  unit?: Unit;
  candidates?: Candidate[];
  ms?: number;
}
interface GameLog {
  build: string;
  startedAt: string;
  mode: Mode;
  opponent: Opponent;
  level?: number;
  first: string;
  seed: number;
  moves: MoveLog[];
  result?: string;
}
const LOG_KEY = "random1000:logs";
let currentLog: GameLog | null = null;

function savedLogs(): GameLog[] {
  try {
    const v = JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function saveLog(log: GameLog): void {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify([...savedLogs().filter((l) => l.startedAt !== log.startedAt), log].slice(-20)));
  } catch {
    /* storage full or unavailable */
  }
}

const COL_SHORT = ["H", "T", "U"];
function formatValue(unit: Unit, v: number): string {
  if (unit === "win") return `${(100 * v).toFixed(2)}%`;
  if (unit === "dist") return v.toFixed(1);
  if (unit === "pool-steady") return `ends ${-v} off`;
  // All 18 Duelist score: 4000 × outcome + margin (tie is exactly 2000).
  if (v > 4000) return `wins by ${Math.round(v - 4000)}`;
  if (v < 0) return `loses by ${Math.round(-v)}`;
  return "ties";
}
const UNIT_NAME: Record<Unit, string> = {
  win: "win chance",
  dist: "expected final distance",
  "pool-duelist": "playout result",
  "pool-steady": "playout distance",
};

function formatMove(m: MoveLog): string {
  const after = m.sumBefore + [100, 10, 1][m.col] * m.digit;
  let line = `R${m.round} ${m.player.padEnd(8)} tiles ${m.tiles.join(" ")} → ${m.digit} in ${COL_NAMES[m.col]} (row ${m.row + 1}), sum ${m.sumBefore} → ${after}`;
  if (m.method) line += `\n     ${m.method}${m.ms !== undefined ? `, ${m.ms} ms` : ""}`;
  if (m.unit && m.candidates?.length) {
    const opts = m.candidates.map((c) => {
      const chosen = c.digit === m.digit && c.col === m.col ? "*" : "";
      return `${c.digit}→${COL_SHORT[c.col]} ${c.atMost ? "at best " : ""}${formatValue(m.unit!, c.value)}${chosen}`;
    });
    line += `\n     ${UNIT_NAME[m.unit]}: ${opts.join(" · ")}`;
  }
  return line;
}

function formatLog(log: GameLog): string {
  const modeName = { own: "Own draws", pick2: "Pick 1 of 2", all: "All 18", shared: "Shared" }[log.mode];
  const opp =
    log.opponent === "human"
      ? "2 players"
      : `vs ${log.opponent === "steady" ? "Steady" : "Duelist"}${log.level ? ` level ${log.level}` : ""}`;
  return [
    `Random1000 game log · build ${log.build}`,
    `${log.startedAt} · ${modeName} · ${opp} · ${log.first} moved first · seed ${log.seed}`,
    "",
    ...log.moves.map(formatMove),
    "",
    log.result ?? "(unfinished)",
  ].join("\n");
}

(window as unknown as Record<string, unknown>).random1000 = {
  /** All saved game logs (newest last). */
  logs: savedLogs,
  /** The current or most recent game log, as text. */
  lastLog: () => {
    const l = currentLog ?? savedLogs().at(-1);
    return l ? formatLog(l) : "";
  },
};

// ---------------------------------------------------------------- game ----

function waitForHuman(): Promise<{ tile: number; idx: number }> {
  return new Promise((res) => (resolveHuman = res));
}

/** Review entry for a human move, judged by Steady (not available in All 18). */
function reviewFor(mode: Mode, board: Board, tiles: (number | null)[], tile: number, col: number, round: number): Review | null {
  const digit = tiles[tile]!;
  if (mode === "all") return null;
  if (mode === "pick2") {
    const costs = pickCosts(getPairSteady(), board, tiles as number[]);
    let best = Infinity, bestDigit = digit, bestCol = col;
    costs.forEach((row, i) => row.forEach((v, c) => {
      if (v < best) {
        best = v;
        bestDigit = tiles[i]!;
        bestCol = c;
      }
    }));
    return { round, digit, col, loss: costs[tile][col] - best, bestDigit, bestCol };
  }
  const costs = moveCosts(getBots().steady, board, digit);
  const best = Math.min(...costs);
  return { round, digit, col, loss: costs[col] - best, bestDigit: digit, bestCol: costs.indexOf(best) };
}

async function runGame(): Promise<void> {
  const token = ++gameToken;
  const b = getBots();
  const mode = settings.mode;
  const pvp = settings.opponent === "human";
  const level = hasLevels(settings) ? settings.level : undefined;
  const botName = settings.opponent === "steady" ? "Steady" : level ? `Duelist L${level}` : "Duelist";
  const seed = (Math.random() * 2 ** 32) >>> 0;
  const rng = makeRng(seed);
  if (mode === "pick2") getPairSteady();
  // Exact shared-stream search, with its cache kept for this game.
  const sharedDuelist = settings.opponent === "duelist" && mode === "shared" ? makeSharedDuelist(b.steady) : null;
  // Pick 1 of 2: in the last rounds, searches every refill and reply, so it accounts for the tile it leaves.
  const pick2Duelist = settings.opponent === "duelist" && mode === "pick2" ? makePick2Duelist(getPairSteady()) : null;

  const pa: Player = { id: "a", name: pvp ? "Player 1" : "You", human: true, board: newBoard(), last: null, reviews: [] };
  const pb: Player = { id: "b", name: pvp ? "Player 2" : botName, human: pvp, board: newBoard(), last: null, reviews: [] };
  game = { mode, players: [pa, pb], active: null, tiles: [], selected: null, freshTile: null, over: false };
  const g = game;
  const aFirst = pvp || settings.first;
  const order = aFirst ? [pa, pb] : [pb, pa];
  currentLog = {
    build: __BUILD__,
    startedAt: new Date().toISOString(),
    mode,
    opponent: settings.opponent,
    level,
    first: order[0].name,
    seed,
    moves: [],
  };
  const log = currentLog;

  $("human-name").textContent = pa.name;
  $("bot-name").textContent = pb.name;
  $("human-order").textContent = aFirst ? "1st" : "2nd";
  $("bot-order").textContent = aFirst ? "2nd" : "1st";
  $("result").hidden = true;
  gameScreen.classList.toggle("pvp", pvp);
  showScreen("game");

  // Tile supply for the choosing modes.
  let pair: number[] = [];
  if (mode === "pick2") {
    const x = drawDigit(rng);
    let y;
    do y = drawDigit(rng);
    while (y === x);
    pair = [x, y];
  }
  let pool: (number | null)[] = [];
  if (mode === "all") pool = Array.from({ length: 18 }, () => drawDigit(rng)).sort((x, y) => x - y);

  for (let round = 1; round <= 9; round++) {
    $("round").textContent = `Round ${round} of 9`;
    const sharedDigit = mode === "shared" ? drawDigit(rng) : null;
    for (const p of order) {
      const opp = p === pa ? pb : pa;
      g.tiles = mode === "own" ? [drawDigit(rng)] : mode === "shared" ? [sharedDigit!] : mode === "pick2" ? pair.slice() : pool.slice();
      g.active = p;
      // A single tile (or a pool with only one distinct digit left) needs no choosing.
      const distinct = new Set(g.tiles.filter((x) => x !== null));
      g.selected = distinct.size === 1 ? g.tiles.findIndex((x) => x !== null) : null;

      let tile: number, row: number, col: number;
      let moveInfo: Pick<MoveLog, "method" | "unit" | "candidates" | "ms"> = {};
      const sumBefore = boardSum(p.board);
      if (p.human) {
        const single = mode === "own" || mode === "shared";
        const who = pvp ? `${p.name}: ` : "";
        setTurnLabel(single ? `${who}${pvp ? "your" : "Your"} digit` : `${who}${pvp ? "pick" : "Pick"} a tile`);
        render();
        const choice = await waitForHuman();
        if (token !== gameToken) return;
        tile = choice.tile;
        row = Math.floor(choice.idx / 3);
        col = choice.idx % 3;
        const rv = reviewFor(mode, p.board, g.tiles, tile, col, round);
        if (rv) p.reviews.push(rv);
        if (mode !== "all") {
          const coach = mode === "pick2" ? getPairSteady() : b.steady;
          const offered = [...new Set(g.tiles.filter((x): x is number => x !== null))];
          moveInfo = { method: "(ratings: Steady, for reference)", unit: "dist", candidates: candidatesFrom(coach, p.board, offered) };
        }
      } else {
        const single = mode === "own" || mode === "shared";
        setTurnLabel(single ? `${p.name}'s digit` : `${p.name} is choosing`, mode === "own" ? "Drawing…" : "Thinking…");
        render();
        await sleep(60); // let the tiles paint before computing
        if (token !== gameToken) return;
        const started = performance.now();
        const steadyBot = settings.opponent === "steady";
        if (mode === "all") {
          const m = steadyBot
            ? poolMove("steady", b.steady, p.board, opp.board, countsOf(pool))
            : duelistLevelMove(level ?? 5, b.steady, p.board, opp.board, countsOf(pool));
          tile = pool.indexOf(m.digit);
          ({ row, col } = m);
          moveInfo = {
            method: m.exact
              ? "exact endgame search (minimax)"
              : m.depth > 0
                ? `searches ${m.depth + 1} moves ahead, then plays out`
                : "playout lookahead",
            unit: steadyBot ? "pool-steady" : "pool-duelist",
            candidates: m.candidates,
          };
        } else if (mode === "pick2") {
          if (steadyBot) {
            const m = bestPick(getPairSteady(), p.board, pair);
            ({ tile, row, col } = m);
            moveInfo = { method: "Steady: exact expected distance (two tiles each turn)", unit: "dist", candidates: candidatesFrom(getPairSteady(), p.board, pair) };
          } else {
            const m = pick2Duelist!.move(p.board, opp.board, pair);
            ({ tile, row, col } = m);
            moveInfo = {
              method: m.exact ? "exact search over refills and replies" : "adapts to your board (ignores the tile it leaves)",
              unit: "win",
              candidates: m.candidates,
            };
          }
        } else {
          const d = g.tiles[0]!;
          // Duelist adapts to your board so far, modelling your remaining play as Steady's.
          // With shared digits, from 6 cells left it searches exactly over the digits you'll both get.
          const cellsLeft = emptySlots(p.board).reduce((x, y) => x + y, 0);
          if (steadyBot) {
            ({ row, col } = botMove(b.steady, p.board, d));
            moveInfo = { method: "Steady: exact expected distance", unit: "dist", candidates: candidatesFrom(b.steady, p.board, [d]) };
          } else {
            const exact = !!sharedDuelist && cellsLeft <= 6;
            const m = exact ? sharedDuelist!.move(p.board, opp.board, d) : adaptiveDuelMove(b.steady, p.board, opp.board, d);
            ({ row, col } = m);
            moveInfo = {
              method: exact ? "exact search over the shared digits" : "adapts to your board",
              unit: "win",
              candidates: m.candidates,
            };
          }
          tile = 0;
        }
        moveInfo.ms = Math.round(performance.now() - started);
        await sleep(Math.max(0, 590 - (performance.now() - started)));
        if (token !== gameToken) return;
        if (!single) {
          g.selected = tile;
          render();
          await sleep(350);
          if (token !== gameToken) return;
        }
      }

      const digit = g.tiles[tile]!;
      const entry: MoveLog = {
        round,
        player: p.name,
        tiles: g.tiles.filter((x): x is number => x !== null),
        digit,
        row,
        col,
        sumBefore,
        ...moveInfo,
      };
      log.moves.push(entry);
      if (!p.human) console.info(`[Random1000] ${formatMove(entry)}`);
      saveLog(log);
      place(p.board, row, col, digit);
      p.last = row * 3 + col;
      // Update the supply.
      if (mode === "pick2") {
        let r;
        do r = drawDigit(rng);
        while (r === pair[1 - tile]);
        pair[tile] = r;
        g.freshTile = tile;
      } else if (mode === "all") pool[tile] = null;
      g.tiles = mode === "pick2" ? pair.slice() : mode === "all" ? pool.slice() : g.tiles;
      g.selected = null;
      g.active = null;
      $("turn-sub").textContent = `${p.human && !pvp ? "You" : p.name} placed ${digit} in ${COL_NAMES[col]}`;
      render();
      await sleep(p.human ? 300 : 650);
      if (token !== gameToken) return;
    }
  }
  finish(g, pvp);
}

function finish(g: GameState, pvp: boolean): void {
  g.over = true;
  g.active = null;
  g.selected = null;
  for (const p of g.players) p.last = null;
  if (g.mode === "pick2" || g.mode === "all") g.tiles = [];
  render();
  setTurnLabel("Game over");
  const [a, b] = g.players;
  const da = distance(boardSum(a.board)), db = distance(boardSum(b.board));
  const outcome = da < db ? "win" : da > db ? "loss" : "tie";
  if (currentLog) {
    currentLog.result = `Result: ${a.name} ${boardSum(a.board)} (off by ${da}) · ${b.name} ${boardSum(b.board)} (off by ${db}) · ${
      outcome === "tie" ? "tie" : `${outcome === "win" ? a.name : b.name} wins`
    }`;
    saveLog(currentLog);
    $("log-text").textContent = formatLog(currentLog);
    $("copy-log").textContent = "Copy game log";
  }
  tally[settings.opponent][outcome]++;
  store.set("tally", tally);
  renderTally();

  const title = $("result-title");
  title.textContent =
    outcome === "tie" ? "It's a tie" : pvp ? `${outcome === "win" ? a.name : b.name} wins!` : outcome === "win" ? "You win!" : `${b.name} wins`;
  title.className = pvp ? "win" : outcome;

  const finals = $("finals");
  finals.innerHTML = "";
  for (const [p, won] of [[a, da <= db], [b, db <= da]] as const) {
    const rows = p.board.map((r) => String(rowValue(r)).padStart(3, "0"));
    const s = boardSum(p.board);
    const el = document.createElement("div");
    el.className = "final" + (won ? " won" : "");
    el.innerHTML = `<div class="fname"></div>
      <div class="sum-lines"><span>&nbsp;&nbsp;${rows[0]}</span><span>+ ${rows[1]}</span><span>+ ${rows[2]}</span><span class="total">= ${s}</span></div>
      <div class="off">off by <strong>${distance(s)}</strong></div>`;
    el.querySelector(".fname")!.textContent = p.name;
    finals.append(el);
  }

  const review = $("review");
  review.innerHTML = "";
  const head = document.createElement("h3");
  head.textContent = "Move review";
  review.append(head);
  if (g.mode === "all") {
    const p = document.createElement("p");
    p.className = "muted small";
    p.textContent = "Move review isn't available in All 18 mode.";
    review.append(p);
  } else {
    for (const p of g.players.filter((x) => x.human)) review.append(reviewSection(p, pvp, g.mode));
  }

  $("result").hidden = false;
  requestAnimationFrame(() => $("result").scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "nearest" }));
  $<HTMLButtonElement>("again").focus({ preventScroll: true });
}

function reviewSection(p: Player, pvp: boolean, mode: Mode): HTMLElement {
  const wrap = document.createElement("div");
  const mistakes = p.reviews.filter((r) => r.loss > 0.05).sort((x, y) => y.loss - x.loss);
  const para = document.createElement("p");
  para.className = "muted small";
  const who = pvp ? `${p.name}: ` : "";
  if (mistakes.length === 0) {
    para.textContent = `${who}every placement was optimal. Nicely played.`;
    wrap.append(para);
    return wrap;
  }
  const total = mistakes.reduce((x, m) => x + m.loss, 0);
  para.textContent = `${who}${pvp ? "gave" : "Your placements gave"} away ${total.toFixed(1)} in expected distance from 1000, as judged by the optimal strategy:`;
  wrap.append(para);
  const ul = document.createElement("ul");
  for (const m of mistakes) {
    const li = document.createElement("li");
    const better =
      mode === "pick2" && m.bestDigit !== m.digit ? `<strong>${m.bestDigit}</strong> → ${COL_NAMES[m.bestCol]}` : `<strong>${COL_NAMES[m.bestCol]}</strong>`;
    li.innerHTML = `<span class="rd">Round ${m.round}</span> <strong>${m.digit}</strong> → ${COL_NAMES[m.col]}; better: ${better} <span class="cost">−${m.loss.toFixed(1)}</span>`;
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

/** A Steady strategy's ratings (expected final distance) for each offered digit and open column. */
function candidatesFrom(strat: Strategy, board: Board, digits: readonly number[]): Candidate[] {
  const out: Candidate[] = [];
  for (const d of digits)
    moveCosts(strat, board, d).forEach((v, col) => {
      if (Number.isFinite(v)) out.push({ digit: d, col, value: v });
    });
  return out;
}

// -------------------------------------------------------------- events ----

function showScreen(which: "setup" | "game"): void {
  setupScreen.hidden = which !== "setup";
  gameScreen.hidden = which !== "game";
  window.scrollTo(0, 0);
}

function syncForm(): void {
  (form.elements.namedItem("opponent") as RadioNodeList).value = settings.opponent;
  (form.elements.namedItem("order") as RadioNodeList).value = settings.first ? "first" : "second";
  (form.elements.namedItem("digits") as RadioNodeList).value = settings.mode;
  $("order-field").hidden = settings.opponent === "human";
  (form.elements.namedItem("level") as RadioNodeList).value = String(settings.level);
  $("level-field").hidden = !hasLevels(settings);
}

function readForm(): void {
  const fd = new FormData(form);
  const opp = fd.get("opponent"), mode = fd.get("digits");
  settings = {
    opponent: (OPPONENTS as readonly unknown[]).includes(opp) ? (opp as Opponent) : "steady",
    first: fd.get("order") !== "second",
    mode: (MODES as readonly unknown[]).includes(mode) ? (mode as Mode) : "own",
    level: Number(fd.get("level")) || DEFAULT_LEVEL,
  };
  store.set("settings", settings);
}

form.addEventListener("change", () => {
  readForm();
  syncForm();
  renderTally();
});
form.addEventListener("submit", (e) => {
  e.preventDefault();
  readForm();
  void runGame();
});

for (const [id, view] of [["a", views.a], ["b", views.b]] as const) {
  view.cells.forEach((el) =>
    el.addEventListener("click", () => {
      const g = game;
      if (el.disabled || !resolveHuman || !g || g.active?.id !== id || g.selected === null) return;
      const r = resolveHuman;
      resolveHuman = null;
      r({ tile: g.selected, idx: Number(el.dataset.idx) });
    }),
  );
}

function quit(): void {
  gameToken++;
  resolveHuman = null;
  game = null;
  syncForm();
  renderTally();
  showScreen("setup");
}
$("quit").addEventListener("click", quit);
$("to-setup").addEventListener("click", quit);
$("again").addEventListener("click", () => void runGame());
$("copy-log").addEventListener("click", async () => {
  const text = $("log-text").textContent ?? "";
  const btn = $("copy-log");
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied ✓";
  } catch {
    // Clipboard blocked: open the log so it can be selected by hand.
    $<HTMLDetailsElement>("log-details").open = true;
    btn.textContent = "Select the log below to copy it";
  }
});

// Keyboard: 0–9 picks a tile with that digit, a–i places it on the active player's board.
document.addEventListener("keydown", (e) => {
  const g = game;
  if (gameScreen.hidden || !g || !g.active?.human || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
  if (/[0-9]/.test(e.key) && (g.mode === "pick2" || g.mode === "all")) {
    const i = g.tiles.indexOf(Number(e.key));
    if (i >= 0) {
      g.selected = i;
      render();
    }
    return;
  }
  const idx = LETTERS.indexOf(e.key.toLowerCase());
  if (idx >= 0) views[g.active.id].cells[idx].click();
});

// The beta build is served under /beta/: badge it so the two sites are easy to tell apart.
if (/\/beta\//.test(location.pathname)) {
  $("beta-badge").hidden = false;
  document.title = "Random1000 beta";
}

syncForm();
renderTally();
// Solve the strategies while the player reads the setup screen.
setTimeout(getBots, 0);
