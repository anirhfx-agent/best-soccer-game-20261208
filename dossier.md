# Super Strikers 5v5 — dossier

## What it is

A fast arcade soccer game that runs entirely in a desktop browser from static
files — no network, no downloads, no libraries, no assets. Open
`game/index.html` and play. Two 5-a-side teams (Azure, blue, vs Crimson, red)
play a 2-minute match on a striped pitch with goals, a live scoreboard and
clock, and a full-time screen with match statistics.

## How it plays

- **You are Azure.** You always drive the blue player nearest the ball
  (auto-switch), marked with a gold ring and a `YOU` tag. Teammates and all
  five opponents are AI.
- **Dribbling:** the ball sticks to the carrier's feet; sprint with Shift.
- **Shooting:** hold Space to charge a shot at goal (a power bar appears), or
  click anywhere on the pitch to shoot towards that spot.
- **Passing:** X (or K) passes to the best-placed teammate, with a lead pass.
- **Tackling:** run into the ball carrier to tackle; mistimed tackles stumble
  the tackler. Defenders also tackle automatically when they press.
- **Goalkeeper:** holds the line, tracks the ball, dives at dangerous shots,
  and can catch fast balls (counts as a save) or collect loose balls.
- **Goals:** crossing the goal line inside the mouth scores. A `GOAL!`
  celebration with confetti follows, then the conceding team kicks off.
- **Match end:** the clock runs only while play is live. At 00:00 the whistle
  blows and the full-time screen shows the result, shots, shots on target,
  saves, possession, and a list of goalscorers with minutes. `R` or Play Again
  restarts.
- **Pause:** P or Esc. **Mute:** M. **Difficulty:** Amateur / Pro /
  World Class on the menu (AI speed, reaction and shooting).

## Rules (arcade)

- 2-minute matches, 5-a-side, no offside, no fouls, no throw-ins: the ball
  bounces off the top and bottom walls and behind the goals so play never
  stalls. Kick-offs go to the team that conceded.
- Seeded randomness (mulberry32) drives AI decisions and shot spread, so
  scripted scenes reproduce exactly.

## Files

| Path | What |
| --- | --- |
| `game/index.html` | Page shell: canvas, scoreboard, menu / pause / full-time overlays |
| `game/game.js` | The whole game: physics, AI, rendering, scenes, self-test (~880 lines) |
| `game/style.css` | All styling, no external fonts or images |
| `screenshots/01-menu.png` | Title menu over the live attract-mode pitch |
| `screenshots/02-play.png` | Live play, Azure 1–0, clock running |
| `screenshots/03-goal.png` | `GOAL!` celebration, K. Sato scores for Azure |
| `screenshots/04-fulltime.png` | Full time: YOU WIN 4–2 with the stats table |
| `dossier.md` | This file |
| `main.ts` | Grader entrypoint: copies game + screenshots + dossier into `MAKEFUN_OUTPUT_DIR`, writes a deterministic `manifest.json` and `run-log.json` (stdlib only, no timestamps, never chmods the output root) |

## How to run

```sh
node main.ts            # writes out/ (or $MAKEFUN_OUTPUT_DIR)
# then open out/game/index.html in a browser
```

Or open `game/index.html` directly. Scripted states for screenshots/testing:
`?scene=play`, `?scene=goal`, `?scene=fulltime`, `?selftest=1`.

## How it was tested (honest report)

- **Self-test in the page** (`?selftest=1`, headless Chromium): 11/11 checks
  pass — boot (menu, 10 players), start match, human movement (175 px in
  1 s), shooting (shot counted, ball 700 px/s), a goal registering, kickoff
  reset, passing (540 px/s), match ending at full time, stats recorded,
  canvas actually drawing (37+ distinct colours), pause/resume.
- **Real gameplay screenshots:** all four PNGs are genuine captures of the
  game running in headless Chromium at 1280×720, viewed and confirmed by eye
  (menu, live play, goal celebration with confetti, full-time stats screen).
- **Full-match simulation:** a scripted full match (demo bot driving the
  human's player) ends 4–2 with plausible stats — shots 39–9, saves 2–10,
  possession 43%–57%, six goalscorers with minutes.
- **Grader simulation:** the repo was copied read-only, `main.ts` run as uid
  65534 from `/` with `MAKEFUN_OUTPUT_DIR` set — exit 0; two runs produce
  byte-identical `out/` (diff clean). See `run-log.json` in the hand-in.
- **Bugs found and fixed during testing:** loose-ball pickups checked players
  in array order, which handed every 50/50 ball to Azure (a scripted match
  ended 0–0 with 100% Azure possession and zero shots); fixed to nearest
  player wins, after which the same scripted match ended 4–2.

## Known limitations

- Arcade walls instead of throw-ins/corners; no offside, no fouls, no
  extra time — a shootout-free 2-minute match always ends at the whistle.
- The scripted demo bot shoots the moment it is in range, so a bot-driven
  full match has more shots (39) than a human match would.
- Sound is tiny WebAudio blips only (no music, no commentary).
- One human player only; no multiplayer, no gamepad support.
