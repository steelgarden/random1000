import "./style.css";
import {
  type Board,
  type Strategy,
  COL_NAMES,
  adaptiveDuelMove,
  TARGET,
  boardSum,
  botMove,
  buildBots,
  distance,
  drawDigit,
  makeRng,
  moveCosts,
  newBoard,
  place,
  rowValue,
} from "../src/engine.ts";

// ------------------------------------------------------------ settings ----

type BotId = "steady" | "duelist";
interface Settings {
  bot: BotId;
  first: boolean;
  shared: boolean;
}
type Tally = Record<BotId, { win: number; loss: number; tie: number }>;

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

let settings: Settings = store.get("settings", { bot: "steady", first: true, shared: false });
let tally: Tally = store.get("tally", {
  steady: { win: 0, loss: 0, tie: 0 },
  duelist: { win: 0, loss: 0, tie: 0 },
});

// ---------------------------------------------------------------- dom ----

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const setupScreen = $("setup");
const gameScreen = $("game");
const form = $<HTMLFormElement>("setup-form");
const LETTERS = "abcdefghi";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, reducedMotion ? ms / 3 : ms));

interface BoardView {
  cells: HTMLButtonElement[];
  rowVals: HTMLElement[];
}

function buildBoard(container: HTMLElement, interactive: boolean): BoardView {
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
      if (!interactive) b.tabIndex = -1;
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

const humanView = buildBoard($("board-human"), true);
const botView = buildBoard($("board-bot"), false);

// --------------------------------------------------------------- state ----

interface Review {
  round: number;
  digit: number;
  col: number;
  costs: number[];
}
interface GameState {
  bot: Strategy;
  human: Board;
  comp: Board;
  lastHuman: number | null;
  lastBot: number | null;
  turn: "human" | "bot" | "over";
  digit: number | null;
  reviews: Review[];
}

let bots: ReturnType<typeof buildBots> | null = null;
const getBots = () => (bots ??= buildBots());
let game: GameState | null = null;
let gameToken = 0; // bumps on every new game / quit so stale async loops stop
let resolveHuman: ((idx: number) => void) | null = null;

// -------------------------------------------------------------- render ----

function renderBoard(view: BoardView, board: Board, last: number | null, isHuman: boolean): void {
  const g = game!;
  const myTurn = isHuman && g.turn === "human" && g.digit !== null;
  view.cells.forEach((el, i) => {
    const r = Math.floor(i / 3), c = i % 3;
    const v = board[r][c];
    el.classList.toggle("filled", v !== null);
    el.classList.toggle("last", last === i);
    el.classList.toggle("open", myTurn && v === null);
    el.disabled = !(myTurn && v === null);
    if (v !== null) {
      el.textContent = String(v);
      el.setAttribute("aria-label", `${COL_NAMES[c]} digit ${v}, row ${r + 1}`);
    } else {
      el.innerHTML = "";
      if (isHuman) {
        const key = document.createElement("span");
        key.className = "key";
        key.textContent = LETTERS[i];
        el.append(key);
      }
      el.setAttribute("aria-label", `Empty ${COL_NAMES[c]} cell, row ${r + 1}`);
    }
  });
  view.rowVals.forEach((el, r) => {
    const filled = board[r].some((v) => v !== null);
    el.textContent = filled ? String(rowValue(board[r])).padStart(3, "0") : "";
  });
}

function sumText(board: Board, final: boolean): string {
  const s = boardSum(board);
  if (final) return `${s} · off by ${distance(s)}`;
  const togo = TARGET - s;
  return togo >= 0 ? `${s} · ${togo} to go` : `${s} · ${-togo} over`;
}

function render(): void {
  const g = game;
  if (!g) return;
  const over = g.turn === "over";
  renderBoard(humanView, g.human, g.lastHuman, true);
  renderBoard(botView, g.comp, g.lastBot, false);
  $("sum-human").textContent = sumText(g.human, over);
  $("sum-bot").textContent = sumText(g.comp, over);
  $("panel-human").classList.toggle("active", g.turn === "human");
  $("panel-bot").classList.toggle("active", g.turn === "bot");
}

function setTurn(label: string, digit: number | null, sub: string, mine: boolean): void {
  $("turn-label").textContent = label;
  const d = $("turn-digit");
  d.textContent = digit === null ? "–" : String(digit);
  d.classList.remove("flip");
  void d.offsetWidth; // restart the animation
  d.classList.add("flip");
  $("turn").classList.toggle("mine", mine);
  $("turn-sub").textContent = sub;
}

function renderTally(): void {
  const t = tally[settings.bot];
  const name = settings.bot === "steady" ? "Steady" : "Duelist";
  const text = t.win + t.loss + t.tie ? `vs ${name}: ${t.win} won · ${t.loss} lost · ${t.tie} tied` : "";
  $("tally-setup").textContent = text;
  $("tally-game").textContent = text;
}

// ---------------------------------------------------------------- game ----

function waitForHuman(): Promise<number> {
  return new Promise((res) => (resolveHuman = res));
}

async function runGame(): Promise<void> {
  const token = ++gameToken;
  const b = getBots();
  const bot = settings.bot === "steady" ? b.steady : b.duelist;
  const rng = makeRng();
  game = { bot, human: newBoard(), comp: newBoard(), lastHuman: null, lastBot: null, turn: "bot", digit: null, reviews: [] };
  const g = game;

  $("bot-name").textContent = bot.name;
  $("bot-order").textContent = settings.first ? "2nd" : "1st";
  $("human-order").textContent = settings.first ? "1st" : "2nd";
  $("result").hidden = true;
  gameScreen.classList.toggle("bot-first", !settings.first);
  showScreen("game");

  const order: ("human" | "bot")[] = settings.first ? ["human", "bot"] : ["bot", "human"];
  for (let round = 1; round <= 9; round++) {
    $("round").textContent = `Round ${round} of 9`;
    const shared = settings.shared ? drawDigit(rng) : null;
    for (const who of order) {
      const digit = shared ?? drawDigit(rng);
      g.digit = digit;
      if (who === "human") {
        g.turn = "human";
        setTurn("Your digit", digit, "Tap a cell to place it", true);
        render();
        const idx = await waitForHuman();
        if (token !== gameToken) return;
        const row = Math.floor(idx / 3), col = idx % 3;
        g.reviews.push({ round, digit, col, costs: moveCosts(b.steady, g.human, digit) });
        place(g.human, row, col, digit);
        g.lastHuman = idx;
        g.turn = "bot";
        render();
        await sleep(250);
      } else {
        g.turn = "bot";
        setTurn(`${bot.name}'s digit`, digit, shared === null ? "Drawing…" : "Thinking…", false);
        render();
        await sleep(650);
        if (token !== gameToken) return;
        // Duelist adapts to your board so far. It models your remaining play as Steady's.
        // With shared digits your future digits are its own, so it plays blind instead.
        const m =
          settings.bot === "duelist" && !settings.shared
            ? adaptiveDuelMove(b.steady, g.comp, g.human, digit)
            : botMove(bot, g.comp, digit);
        place(g.comp, m.row, m.col, digit);
        g.lastBot = m.row * 3 + m.col;
        $("turn-sub").textContent = `Placed in ${COL_NAMES[m.col]}`;
        render();
        await sleep(650);
      }
      if (token !== gameToken) return;
    }
  }
  finish(g);
}

function finish(g: GameState): void {
  g.turn = "over";
  g.lastHuman = g.lastBot = null;
  render();
  setTurn("Game over", null, "", false);
  const dh = distance(boardSum(g.human)), db = distance(boardSum(g.comp));
  const outcome = dh < db ? "win" : dh > db ? "loss" : "tie";
  tally[settings.bot][outcome]++;
  store.set("tally", tally);
  renderTally();

  const title = $("result-title");
  title.textContent = outcome === "win" ? "You win!" : outcome === "loss" ? `${g.bot.name} wins` : "It's a tie";
  title.className = outcome;

  const finals = $("finals");
  finals.innerHTML = "";
  const sides: [string, Board, boolean][] = [
    ["You", g.human, dh <= db],
    [g.bot.name, g.comp, db <= dh],
  ];
  for (const [name, board, won] of sides) {
    const rows = board.map((r) => String(rowValue(r)).padStart(3, "0"));
    const s = boardSum(board);
    const el = document.createElement("div");
    el.className = "final" + (won ? " won" : "");
    el.innerHTML = `<div class="fname"></div>
      <div class="sum-lines"><span>&nbsp;&nbsp;${rows[0]}</span><span>+ ${rows[1]}</span><span>+ ${rows[2]}</span><span class="total">= ${s}</span></div>
      <div class="off">off by <strong>${distance(s)}</strong></div>`;
    el.querySelector(".fname")!.textContent = name;
    finals.append(el);
  }

  const review = $("review");
  review.innerHTML = "";
  const mistakes = g.reviews
    .map((r) => {
      const best = Math.min(...r.costs);
      return { ...r, best, bestCol: r.costs.indexOf(best), loss: r.costs[r.col] - best };
    })
    .filter((r) => r.loss > 0.05);
  const head = document.createElement("h3");
  head.textContent = "Move review";
  review.append(head);
  const p = document.createElement("p");
  p.className = "muted small";
  if (mistakes.length === 0) {
    p.textContent = "Every placement was optimal. Nicely played.";
    review.append(p);
  } else {
    const total = mistakes.reduce((a, m) => a + m.loss, 0);
    p.textContent = `Your placements gave away ${total.toFixed(1)} in expected distance from 1000, as judged by the optimal strategy:`;
    review.append(p);
    const ul = document.createElement("ul");
    for (const m of mistakes.sort((a, b) => b.loss - a.loss)) {
      const li = document.createElement("li");
      li.innerHTML = `<span class="rd">Round ${m.round}</span> <strong>${m.digit}</strong> → ${COL_NAMES[m.col]}; better: <strong>${COL_NAMES[m.bestCol]}</strong> <span class="cost">−${m.loss.toFixed(1)}</span>`;
      ul.append(li);
    }
    review.append(ul);
  }

  $("result").hidden = false;
  requestAnimationFrame(() => $("result").scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "nearest" }));
  $<HTMLButtonElement>("again").focus({ preventScroll: true });
}

// -------------------------------------------------------------- events ----

function showScreen(which: "setup" | "game"): void {
  setupScreen.hidden = which !== "setup";
  gameScreen.hidden = which !== "game";
  window.scrollTo(0, 0);
}

function syncForm(): void {
  (form.elements.namedItem("bot") as RadioNodeList).value = settings.bot;
  (form.elements.namedItem("order") as RadioNodeList).value = settings.first ? "first" : "second";
  (form.elements.namedItem("digits") as RadioNodeList).value = settings.shared ? "shared" : "own";
}

function readForm(): void {
  const fd = new FormData(form);
  settings = {
    bot: fd.get("bot") === "duelist" ? "duelist" : "steady",
    first: fd.get("order") !== "second",
    shared: fd.get("digits") === "shared",
  };
  store.set("settings", settings);
}

form.addEventListener("change", () => {
  readForm();
  renderTally();
});
form.addEventListener("submit", (e) => {
  e.preventDefault();
  readForm();
  void runGame();
});

humanView.cells.forEach((el) =>
  el.addEventListener("click", () => {
    if (el.disabled || !resolveHuman) return;
    const r = resolveHuman;
    resolveHuman = null;
    r(Number(el.dataset.idx));
  }),
);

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

// Keyboard: a–i places the digit.
document.addEventListener("keydown", (e) => {
  if (gameScreen.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  const idx = LETTERS.indexOf(e.key.toLowerCase());
  if (idx >= 0 && e.key.length === 1) humanView.cells[idx].click();
});

syncForm();
renderTally();
// Solve the strategies while the player reads the setup screen.
setTimeout(getBots, 0);
