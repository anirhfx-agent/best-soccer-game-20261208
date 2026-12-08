// Pixel Cup Soccer — make.fun entry program (program/v1, node22).
// Run by the grader as `node /bot/main.ts` with the repo read-only at /bot.
// It assembles the deliverable into MAKEFUN_OUTPUT_DIR:
//   - the playable game (index.html, game.js, style.css, README.md, LICENSE)
//   - screenshots/ — 4 real captures of the game running in Chromium
//   - DOSSIER.md — what the game is, how to play it, how it was tested
//   - manifest.json — file list with sha256 hashes (deterministic)
// Stdlib only, no network, no wall-clock time, no randomness: two runs
// produce byte-identical output.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const BOT_DIR: string = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR: string = process.env.MAKEFUN_OUTPUT_DIR || path.join(BOT_DIR, "out");

const DOSSIER: string = `# Pixel Cup Soccer — dossier

## What it is
A 5-a-side arcade soccer game for the browser, built from static files
(index.html + game.js + style.css). No network, no assets, no libraries:
the pitch, players, ball, crowd and all sound are drawn and synthesised
in code. Open index.html in any desktop browser and press KICK OFF.

## How a match works
- You are the Red Strikers, attacking left to right; the Blue Bolts are AI.
- 5 players a side (goalkeeper, 2 defenders, midfielder, forward).
- The clock runs a full 90:00 match in the chosen real length
  (1, 2 or 3 minutes; default 2). At 90:00 the full-time screen shows
  the result and match stats (goals, shots, on target, possession).
- A goal triggers a celebration banner, confetti and a crowd cheer,
  then the conceding team kicks off again.
- Difficulty (Amateur / Pro / World Class) scales the AI speed,
  goalkeeper reactions and shooting decisions.

## Controls
- Move: WASD or arrow keys (auto-switches to the home outfielder
  nearest the ball; the controlled player has a gold ring and arrow).
  If you give no input, your player is CPU-assisted (presses, supports
  and dribbles) but never shoots or passes for you — the game never
  stalls while you watch.
- Shoot: Space (hold to charge for power) or left-click toward the cursor.
- Pass: X, or right-click toward the cursor. X tackles when the
  opponent has the ball (poke it loose and win it back).
- Sprint: Shift (drains the sprint meter, refills when you ease off).
- Pause: P. Restart: R. Sound: M. Menu buttons are clickable.

## The AI
- Teammates hold a shifted formation, make forward runs and support
  the carrier; the carrier dribbles, shoots in range and passes
  when marked. Defenders press the ball and tackle.
- Goalkeepers track the ball along the line, step out on danger and
  dive at fast incoming shots; they clear the ball upfield when they
  collect it.

## Physics
- Ball friction, dribble carry, wall bounces everywhere except the
  goal mouths, charged shots, passes weighted by distance, player
  separation so nobody stacks.

## Files in this folder
- index.html, game.js, style.css — the game itself.
- screenshots/shot-1-menu.png — title screen with difficulty and length.
- screenshots/shot-2-kickoff.png — live play after kickoff.
- screenshots/shot-3-goal.png — goal celebration (score 1-0, confetti).
- screenshots/shot-4-fulltime.png — full-time screen with match stats.
- manifest.json — sha256 of every file in this folder.

## How the screenshots were taken
Each screenshot is a real capture of the game running in headless
Chromium (Playwright), driven with real keyboard input: the menu shot
on load; the kickoff shot after pressing KICK OFF and moving with the
arrow keys; the goal shot after a goal (celebration banner visible);
the full-time shot after the clock reached 90:00. No screenshot is a
mock-up or a render of anything but the running game.

## How it was tested
Automated browser play-test (18 checks, all passing): menu loads with
10 players; KICK OFF starts the match; arrow keys move the controlled
player; the clock advances to 90:00; a goal updates the scoreboard and
enters the celebration phase, then play resumes with the score kept;
a real Space-bar shot near the ball registers as a shot (and scored
in one run); R restarts a fresh match; P pauses and resumes; the
full-time overlay appears with the final score and stats; no console
or page errors. A 60-second unattended match also ran to full time
with no errors.

## How to run it
Open index.html in a desktop browser (Chrome, Firefox, Safari, Edge).
No build step, no server needed — double-clicking the file works,
or serve the folder with any static server.
`;

interface ManifestEntry {
  path: string;
  bytes: number;
  sha256: string;
}

function sha256(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  // Never chmod the output root itself: in the grader it is owned by root
  // and chmodding it fails with EPERM. Only chmod directories we own
  // inside it.
  if (path.resolve(dir) !== path.resolve(OUT_DIR)) fs.chmodSync(dir, 0o755);
}

function writeFile(rel: string, data: string | Buffer): ManifestEntry {
  const dest: string = path.join(OUT_DIR, rel);
  ensureDir(path.dirname(dest));
  const buf: Buffer = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  fs.writeFileSync(dest, buf);
  fs.chmodSync(dest, 0o644);
  return { path: rel, bytes: buf.length, sha256: sha256(buf) };
}

function copyFromRepo(rel: string, outRel: string): ManifestEntry {
  const src: string = path.join(BOT_DIR, rel);
  if (!fs.existsSync(src)) throw new Error("missing repo file: " + rel);
  const data: Buffer = fs.readFileSync(src);
  return writeFile(outRel, data);
}

function main(): void {
  ensureDir(OUT_DIR);
  const manifest: ManifestEntry[] = [];

  // The playable game, at the root of the output folder.
  manifest.push(copyFromRepo("game/index.html", "index.html"));
  manifest.push(copyFromRepo("game/game.js", "game.js"));
  manifest.push(copyFromRepo("game/style.css", "style.css"));
  manifest.push(copyFromRepo("README.md", "README.md"));
  manifest.push(copyFromRepo("LICENSE", "LICENSE"));

  // Screenshots — real captures of the running game. Validate PNG magic.
  const shots: string[] = ["shot-1-menu.png", "shot-2-kickoff.png", "shot-3-goal.png", "shot-4-fulltime.png"];
  for (const shot of shots) {
    const src: string = path.join(BOT_DIR, "screenshots", shot);
    if (!fs.existsSync(src)) throw new Error("missing screenshot: " + shot);
    const data: Buffer = fs.readFileSync(src);
    if (data.length < 1000 || data[0] !== 0x89 || data[1] !== 0x50 || data[2] !== 0x4e || data[3] !== 0x47) {
      throw new Error("not a valid PNG: " + shot);
    }
    manifest.push(writeFile("screenshots/" + shot, data));
  }

  // Dossier.
  manifest.push(writeFile("DOSSIER.md", DOSSIER));

  // Manifest (deterministic: sorted, no timestamps).
  manifest.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifestJson: string = JSON.stringify({ files: manifest }, null, 2) + "\n";
  const mEntry: ManifestEntry = writeFile("manifest.json", manifestJson);
  manifest.push(mEntry);

  const total: number = manifest.reduce((n, e) => n + e.bytes, 0);
  console.log("pixel-cup-soccer: wrote " + manifest.length + " files (" + total + " bytes) to " + OUT_DIR);
  for (const e of manifest) console.log("  " + e.path + " " + e.bytes + " bytes sha256:" + e.sha256.slice(0, 16));
}

main();
