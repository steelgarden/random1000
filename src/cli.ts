// Text interface: human vs bot.
// Usage: node src/cli.ts [--first | --second] [--shared] [--bot duelist|steady] [--seed N] [--fast]
import * as readline from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  type Board,
  type Strategy,
  COL_NAMES,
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
} from "./engine.ts";

const HELP = `Random1000: place each random digit in your 3x3 grid. The three rows are
3-digit numbers; get their sum as close to 1000 as you can. Placed digits never move.

Options:
  --first / --second   go first or second (asked if omitted)
  --shared             both players get the same digit each round (default: each draws their own)
  --bot NAME           duelist (default: plays to win) or steady (plays for the smallest expected distance)
  --seed N             reproducible digits
  --fast               no pause between bot moves
In game: type a letter a-i to place the digit, ? for a hint, q to quit.`;

const { values: opts } = parseArgs({
  options: {
    first: { type: "boolean" },
    second: { type: "boolean" },
    shared: { type: "boolean" },
    bot: { type: "string", default: "duelist" },
    seed: { type: "string" },
    fast: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});
if (opts.help) {
  console.log(HELP);
  process.exit(0);
}

// ------------------------------------------------------------- styling ----
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const sgr = (code: string) => (s: string | number) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = sgr("2"), bold = sgr("1"), green = sgr("32"), yellow = sgr("33;1"), cyan = sgr("36"), red = sgr("31");
const visibleLength = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").length;
const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - visibleLength(s)));
const LETTERS = "abcdefghi";

interface Player {
  name: string;
  human: boolean;
  board: Board;
  last: { row: number; col: number } | null;
}

function boardLines(p: Player): string[] {
  const lines: string[] = [];
  for (let r = 0; r < 3; r++) {
    const cells = [0, 1, 2].map((c) => {
      const v = p.board[r][c];
      if (v === null) return p.human ? dim(LETTERS[r * 3 + c]) : dim("·");
      const isLast = p.last && p.last.row === r && p.last.col === c;
      return isLast ? yellow(v) : bold(v);
    });
    lines.push("  " + cells.join("  "));
  }
  lines.push(dim("  ───────"));
  lines.push(`  sum ${boardSum(p.board)}`);
  return lines;
}

function render(players: Player[]): void {
  const W = 26;
  const cols = players.map(boardLines);
  console.log("");
  console.log(players.map((p) => pad(cyan(p.name), W)).join(""));
  for (let i = 0; i < cols[0].length; i++) console.log(cols.map((c) => pad(c[i], W)).join(""));
}

function finalLines(p: Player): string[] {
  const rows = p.board.map((r) => String(rowValue(r)).padStart(3, "0"));
  const s = boardSum(p.board);
  return [`  ${rows[0]}`, `+ ${rows[1]}`, `+ ${rows[2]}`, `= ${bold(s)}`, `  off by ${bold(distance(s))}`];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, opts.fast ? 0 : ms));

// ----------------------------------------------------------------- game ----
const bots = buildBots();
const bot: Strategy = opts.bot === "steady" ? bots.steady : bots.duelist;
const coach = bots.steady; // used for hints and the post-game review (expected distance is easy to interpret)

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on("close", () => {
  console.log("\nBye!");
  process.exit(0);
});
const ask = (q: string) => rl.question(q).then((s) => s.trim().toLowerCase());

interface Review {
  round: number;
  digit: number;
  col: number;
  costs: number[];
}

async function humanTurn(p: Player, digit: number, round: number, reviews: Review[]): Promise<void> {
  render(players);
  for (;;) {
    const ans = await ask(`\nYour digit: ${yellow(digit)}   place it (a-i, ? hint, q quit): `);
    if (ans === "q") rl.close();
    if (ans === "?") {
      const costs = moveCosts(coach, p.board, digit);
      const best = Math.min(...costs);
      const parts = costs.map((c, i) =>
        c === Infinity ? dim(`${COL_NAMES[i]}: full`) : `${COL_NAMES[i]}: ${(c === best ? green : (x: string) => x)(c.toFixed(1))}`,
      );
      console.log(`  Expected final distance if placed in → ${parts.join("   ")}`);
      continue;
    }
    const idx = LETTERS.indexOf(ans);
    if (ans.length !== 1 || idx < 0) {
      console.log(red("  Type a single letter a-i."));
      continue;
    }
    const row = Math.floor(idx / 3), col = idx % 3;
    if (p.board[row][col] !== null) {
      console.log(red("  That cell is taken."));
      continue;
    }
    reviews.push({ round, digit, col, costs: moveCosts(coach, p.board, digit) });
    place(p.board, row, col, digit);
    p.last = { row, col };
    return;
  }
}

async function botTurn(p: Player, digit: number, drawnNow: boolean): Promise<void> {
  if (drawnNow) {
    console.log(`\n${p.name} draws ${yellow(digit)}…`);
    await sleep(500);
  } else {
    console.log(`\n${p.name} is placing ${yellow(digit)}…`);
    await sleep(400);
  }
  const m = botMove(bot, p.board, digit);
  place(p.board, m.row, m.col, digit);
  p.last = m;
  console.log(`  → ${p.name} puts it in the ${COL_NAMES[m.col]} column.`);
  await sleep(400);
}

function showReview(reviews: Review[]): void {
  const mistakes = reviews
    .map((r) => ({ ...r, best: Math.min(...r.costs), loss: r.costs[r.col] - Math.min(...r.costs) }))
    .filter((r) => r.loss > 0.05);
  console.log(bold("\nMove review") + dim(" (expected final distance, by the optimal 'Steady' strategy)"));
  if (mistakes.length === 0) {
    console.log(green("  Every placement was optimal. Nicely played."));
    return;
  }
  let total = 0;
  for (const m of mistakes) {
    const bestCol = m.costs.indexOf(m.best);
    total += m.loss;
    console.log(
      `  Round ${m.round}: ${m.digit} → ${COL_NAMES[m.col]} (${m.costs[m.col].toFixed(1)}); ` +
        `best was ${COL_NAMES[bestCol]} (${m.best.toFixed(1)}), cost you ${red(m.loss.toFixed(1))}`,
    );
  }
  console.log(`  Total expected distance given away: ${red(total.toFixed(1))}`);
}

let players: Player[] = [];

async function playGame(humanFirst: boolean, rng: () => number): Promise<"human" | "bot" | "tie"> {
  const human: Player = { name: humanFirst ? "You (1st)" : "You (2nd)", human: true, board: newBoard(), last: null };
  const comp: Player = {
    name: `${bot.name} bot (${humanFirst ? "2nd" : "1st"})`,
    human: false,
    board: newBoard(),
    last: null,
  };
  players = humanFirst ? [human, comp] : [comp, human];
  const reviews: Review[] = [];

  for (let round = 1; round <= 9; round++) {
    const shared = opts.shared ? drawDigit(rng) : null;
    console.log(bold(`\n━━━ Round ${round} of 9 ━━━`) + (shared !== null ? `   digit: ${yellow(shared)}` : ""));
    for (const p of players) {
      const digit = shared ?? drawDigit(rng);
      if (p.human) await humanTurn(p, digit, round, reviews);
      else await botTurn(p, digit, shared === null);
    }
  }

  human.last = comp.last = null;
  console.log(bold("\n━━━ Final ━━━"));
  const cols = players.map(finalLines);
  console.log(players.map((p) => pad(cyan(p.name), 26)).join(""));
  for (let i = 0; i < cols[0].length; i++) console.log(cols.map((c) => pad(c[i], 26)).join(""));

  const dh = distance(boardSum(human.board)), db = distance(boardSum(comp.board));
  const result = dh < db ? "human" : dh > db ? "bot" : "tie";
  console.log(
    "\n" + (result === "human" ? green(bold("You win!")) : result === "bot" ? red(bold("The bot wins.")) : yellow("It's a tie.")),
  );
  showReview(reviews);
  return result;
}

async function main(): Promise<void> {
  console.log(bold("Random1000") + " — three 3-digit numbers, sum as close to 1000 as possible.");
  console.log(dim("Empty cells are labelled a-i. Rows are numbers; left column is hundreds."));
  console.log(dim(`Opponent: ${bot.name} bot (${bot.description}). Digits: ${opts.shared ? "both players get the same digit each round" : "each player draws their own"}.`));

  const seed = opts.seed !== undefined ? Number(opts.seed) : undefined;
  const rng = makeRng(seed);
  const tally = { human: 0, bot: 0, tie: 0 };

  for (;;) {
    let humanFirst: boolean;
    if (opts.first) humanFirst = true;
    else if (opts.second) humanFirst = false;
    else {
      const a = await ask("\nGo first or second? [1/2] ");
      humanFirst = a !== "2";
    }
    tally[await playGame(humanFirst, rng)]++;
    console.log(dim(`\nScore — you ${tally.human}, bot ${tally.bot}, ties ${tally.tie}`));
    const again = await ask("Play again? [Y/n] ");
    if (again === "n" || again === "q") break;
  }
  rl.close();
}

main();
