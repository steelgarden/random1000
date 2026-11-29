# Random1000

Each player gets their own independent stream of nine random digits (0–9), drawn one at a time. Each one must go straight into an empty cell of
your 3×3 grid, and it never moves. The three rows are 3-digit numbers (leading zeros are allowed). Get
their sum as close to 1000 as possible. The player who ends up closer wins.

## Web app (laptop and mobile)

```
npm install
npm run dev        # http://localhost:5173 with live reload
npm run build      # static site in dist/
npm run preview    # serve dist/ at http://localhost:4173
```

**Opponents:** Steady, Duelist, or **2 players** taking turns on one device.

**Digit modes:**

| Mode | Rule |
|---|---|
| Own draws | Each player draws their own random digit each turn. |
| Pick 1 of 2 | Two tiles are face up, always different digits. Take one; the other stays, and a refill (never the same digit) is drawn before the next player's turn. |
| All 18 | 18 random tiles are dealt face up at the start. Players take turns claiming any one. |
| Shared | One random digit each round; both players place it. |

Tap or click an empty cell to place your digit. In the tile modes, tap a tile first (or type its digit). On a laptop you can also type `a`–`i`. Your settings and your win/loss record are saved in the browser.

**Beta:** the `beta` branch is published at `/beta/` (https://steelgarden.github.io/random1000/beta/)
alongside `main` at the root. One workflow builds both on a push to either branch.

**Deploying to GitHub Pages:** push to a GitHub repo, then in *Settings → Pages* set *Source* to
**GitHub Actions**. `.github/workflows/deploy.yml` runs the tests, builds the site and publishes
it on every push to `main`. The build uses relative paths, so it works at any
`https://<user>.github.io/<repo>/` address.

## Text version

```
npm run play                     # play against the bot (asks whether you go 1st or 2nd)
npm run play -- --second --seed 7
npm run play -- --shared         # variant: both players get the same digit each round
npm run play -- --bot steady     # the expected-distance bot instead of the duelist
npm run analyze                  # exact strategy statistics + head-to-head sims
npm test
```

You need Node ≥ 22.18, which runs the TypeScript directly. Nothing to install.

In the game, empty cells are labelled `a`–`i`. Type a letter to place the digit, or `?` to see the
expected final distance for each column. After each game the bot reviews your moves and tells you how
much expected distance each mistake cost you.

## How the bot plays

**There is an exact solution, so no simulation or learning is needed.** The final sum is
`100·H + 10·T + U`, where H, T and U are the column sums. It doesn't matter which row a digit goes
in. So a position is just *(empty hundreds slots, empty tens slots, empty units slots, partial
sum)*: 64 × 2998 ≈ 190k states. Backward induction (an expectimax over the digit draw) gives the
provably optimal policy in about 15 ms. A test checks it against a brute-force search over real
boards.

The solver takes any terminal cost function, which gives two bots:

| Bot | Objective | E[distance] | P(exactly 1000) | P(within 20) | median |
|---|---|---|---|---|---|
| **Steady** | minimise expected distance | **116.97** | 0.57% | 22.5% | 73 |
| **Duelist** (default) | maximise P(win) vs Steady | 136.23 | 0.83% | 29.3% | 60 |

In a duel, what matters is how often you finish closer than your opponent, not your average miss.
Duelist takes more risk. It finishes near 1000 more often and accepts that some games will be
blow-outs. Head-to-head it scores **52.96%** against Steady with independent digits. It scores
50.7% with shared digits, because both boards often come out alike (41% ties). A second round
(Duelist-2, the best response to Duelist) gains only 0.09%, so one round is close to the fixed
point. For comparison, Steady scores 91.8% against a random placer.

**In the web app, Duelist adapts to your board.** Before each move it works out where you are
likely to finish from your current board, assuming you play like Steady from here, and re-solves to
beat that. It takes about 3 ms per move. In 12,000 paired games against Steady it scored 55.05%,
compared with 53.27% for blind Duelist. Head to head against blind Duelist it scored 51.65% when
moving second and 51.28% when moving first (15,000 games each, ±0.41). With shared digits your future digits are the same as its
own, which breaks that calculation, so in that mode it plays blind. Steady and the text-version
bots ignore the opponent's board. The post-game review (and the `?` hint in the text version) uses Steady
because "expected distance" is easy to read.

## Layout

- `src/engine.ts`: rules, solver, bot moves, RNG. It has no Node dependencies, so a mobile app can
  use it unchanged.
- `web/`: the web app (`index.html`, `main.ts`, `style.css`), built with Vite.
- `src/pool.ts`: the All 18 bots (lookahead and exact endgame search). The lookahead re-solves
  Steady's table for the tiles actually left, so a deal heavy in 8s and 9s is played as such. Duelist
  has levels 1-5: levels 1-4 search 1-4 moves ahead and level 5 searches 6 (alpha-beta) before each playout, and once 10
  tiles are left (level 5: 12, or 14 if quick) it searches exactly to the end. Deep searches have a
  budget and fall back to shallower ones, so no move takes long on a phone.
- `src/cli.ts`: the text interface.
- `src/analyze.ts`: exact statistics and simulations.
- `test/`: brute-force cross-check, a simulation-vs-exact check, and sanity tests.

## Next steps

- **Installable app:** add a web app manifest and service worker so the site can be added to a
  phone's home screen and played offline. A native app (Expo or Capacitor) could reuse `engine.ts` as is.
- **Fully optimal peeking:** adaptive Duelist re-plans each move but doesn't plan around what it
  will see later. Solving the joint state (both players' slots and sums) exactly would capture that.
  It's too big to tabulate from the start of a game, but feasible for the last few moves.
