"use strict";
/* Pixel Cup Soccer — 5-a-side arcade soccer, written from scratch.
   Top-down canvas game. You control the Red Strikers (left to right);
   the Blue Bolts are AI. First to the most goals when the clock hits 90:00 wins.
   No network, no assets: everything is drawn and sounded in code. */

// ---------------------------------------------------------------- constants
const W = 960, H = 600;
const PITCH = { x: 56, y: 64, w: 848, h: 472 };      // inner pitch rect
const GOAL = { half: 52, depth: 26 };               // goal mouth half-height, net depth
const BALL_R = 7;
const PLAYER_R = 15;
const MATCH_LEN_DEFAULT = 120;                      // real seconds for a full match

const DIFFS = {
  amateur: { ai: 0.82, gk: 0.75, react: 0.55, label: "Amateur" },
  pro:     { ai: 1.00, gk: 1.00, react: 0.80, label: "Pro" },
  world:   { ai: 1.14, gk: 1.20, react: 1.00, label: "World Class" },
};

// Formation home spots, relative to each team's own half (attacking right for home).
// [x, y] in pitch fractions; GK / DF / MF / FW.
const FORMATION = [
  { role: "GK", x: 0.045, y: 0.50, num: 1 },
  { role: "DF", x: 0.24,  y: 0.24, num: 2 },
  { role: "DF", x: 0.24,  y: 0.76, num: 3 },
  { role: "MF", x: 0.46,  y: 0.50, num: 8 },
  { role: "FW", x: 0.66,  y: 0.50, num: 9 },
];

// ---------------------------------------------------------------- state
const S = {
  phase: "menu",          // menu | play | celebrate | paused | fulltime
  difficulty: "pro",
  matchLen: MATCH_LEN_DEFAULT,
  time: 0,                // real seconds elapsed in the match
  score: [0, 0],          // [home, away]
  shots: [0, 0],
  onTarget: [0, 0],
  possTime: [0, 0],       // seconds of possession per team
  lastTouch: 0,           // team index of last touch
  players: [],
  ball: { x: 0, y: 0, vx: 0, vy: 0, lastKick: -1 },
  controlled: null,       // the home player the human drives
  keys: {},
  mouse: { x: 0, y: 0, down: false },
  charge: 0,              // shot charge 0..1 while Space held
  charging: false,
  looseT: 0,              // after a tackle the ball is loose: nobody controls it
  tackleCd: 0,            // human tackle cooldown
  celebrateT: 0,
  bannerT: 0,
  shake: 0,
  particles: [],
  message: "",
  soundOn: true,
  switchT: 0,
  kickoffT: 0,
  helpT: 0,
  winner: -1,
};

const $ = (id) => document.getElementById(id);
const canvas = $("game");
const ctx = canvas.getContext("2d");

// ---------------------------------------------------------------- audio (WebAudio, no assets)
let AC = null;
function audio() {
  if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
  if (AC && AC.state === "suspended") AC.resume();
  return AC;
}
function tone(freq, dur, type, vol, slideTo) {
  if (!S.soundOn) return;
  const ac = audio(); if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain();
  o.type = type || "sine"; o.frequency.setValueAtTime(freq, ac.currentTime);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ac.currentTime + dur);
  g.gain.setValueAtTime(vol || 0.12, ac.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
  o.connect(g); g.connect(ac.destination);
  o.start(); o.stop(ac.currentTime + dur);
}
function noiseBurst(dur, vol) {
  if (!S.soundOn) return;
  const ac = audio(); if (!ac) return;
  const len = Math.floor(ac.sampleRate * dur);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ac.createBufferSource(); src.buffer = buf;
  const g = ac.createGain(); g.gain.setValueAtTime(vol || 0.25, ac.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
  src.connect(g); g.connect(ac.destination); src.start();
}
const sfx = {
  kick()  { tone(180, 0.09, "triangle", 0.20, 90); noiseBurst(0.05, 0.08); },
  pass()  { tone(320, 0.07, "sine", 0.12, 220); },
  bounce(){ tone(140, 0.05, "sine", 0.07); },
  goal()  { tone(523, 0.18, "square", 0.10); setTimeout(() => tone(659, 0.18, "square", 0.10), 140);
            setTimeout(() => tone(784, 0.35, "square", 0.12), 280); noiseBurst(0.9, 0.20); },
  whistle(n) { const ac = audio(); if (!S.soundOn || !ac) return;
    for (let i = 0; i < (n || 1); i++)
      setTimeout(() => tone(2200, 0.22, "square", 0.06, 1900), i * 280); },
  click() { tone(660, 0.05, "sine", 0.08); },
};

// ---------------------------------------------------------------- teams
function makePlayer(team, slot, homeX, homeY) {
  return {
    team, role: slot.role, num: slot.num,
    x: homeX, y: homeY, vx: 0, vy: 0,
    hx: homeX, hy: homeY,            // formation home spot
    speed: slot.role === "GK" ? 175 : slot.role === "FW" ? 205 : 195,
    stamina: 100, hasBall: false, diveT: 0,
  };
}
function setupTeams() {
  S.players = [];
  for (let t = 0; t < 2; t++) {
    for (const slot of FORMATION) {
      // Home attacks right; away mirrors and attacks left.
      const fx = t === 0 ? slot.x : 1 - slot.x;
      const x = PITCH.x + fx * PITCH.w;
      const y = PITCH.y + slot.y * PITCH.h;
      S.players.push(makePlayer(t, slot, x, y));
    }
  }
  S.controlled = S.players[4]; // home forward to start
}
function kickoffPositions(concededBy) {
  // Reset everyone to formation; the team that did NOT concede kicks off.
  for (const p of S.players) { p.x = p.hx; p.y = p.hy; p.vx = 0; p.vy = 0; p.stamina = 100; p.diveT = 0; }
  S.ball.x = PITCH.x + PITCH.w / 2; S.ball.y = PITCH.y + PITCH.h / 2;
  S.ball.vx = 0; S.ball.vy = 0; S.ball.lastKick = -1;
  // Kicking team: the team that conceded kicks off (home kicks off to start).
  const kickTeam = concededBy === undefined ? 0 : concededBy;
  const fw = S.players.find((p) => p.team === kickTeam && p.role === "FW");
  fw.x = S.ball.x + (kickTeam === 0 ? -22 : 22); fw.y = S.ball.y;
  S.controlled = S.players.find((p) => p.team === 0 && p.role === "FW");
  S.lastTouch = kickTeam;
}

// ---------------------------------------------------------------- input
const MOVE_KEYS = { KeyW: [0, -1], KeyA: [-1, 0], KeyS: [0, 1], KeyD: [1, 0],
  ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowRight: [1, 0] };

window.addEventListener("keydown", (e) => {
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  S.keys[e.code] = true;
  if (e.code === "KeyP" && (S.phase === "play" || S.phase === "paused")) togglePause();
  if (e.code === "KeyR" && S.phase !== "menu") startMatch();
  if (e.code === "KeyM") toggleSound();
  if (e.code === "Enter" && S.phase === "menu") startMatch();
  if (e.code === "Enter" && S.phase === "fulltime") startMatch();
  if (e.code === "Space" && S.phase === "play") { S.charging = true; S.charge = 0; }
  if (e.code === "KeyX" && S.phase === "play") {
    // X passes when you have the ball, tackles when you don't.
    if (S.lastTouch === 0 && S.controlled && ballNearPlayer(S.controlled, PLAYER_R + BALL_R + 14)) doPass();
    else tryTackle(S.controlled);
  }
});
window.addEventListener("keyup", (e) => {
  S.keys[e.code] = false;
  if (e.code === "Space" && S.phase === "play") {
    if (S.charging) doShoot(null);   // release: shoot toward goal / aim
    S.charging = false; S.charge = 0;
  }
});
function canvasPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
}
canvas.addEventListener("mousemove", (e) => { S.mouse = canvasPos(e); });
canvas.addEventListener("mousedown", (e) => {
  if (S.phase !== "play") return;
  const p = canvasPos(e);
  if (e.button === 0) doShoot(p);        // left click: shoot toward cursor
  if (e.button === 2) doPass(p);         // right click: pass toward cursor
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

$("startBtn").addEventListener("click", () => { sfx.click(); startMatch(); });
$("resumeBtn").addEventListener("click", togglePause);
$("quitBtn").addEventListener("click", () => { showMenu(); });
$("againBtn").addEventListener("click", () => { sfx.click(); startMatch(); });
$("menuBtn").addEventListener("click", () => { showMenu(); });
$("soundBtn").addEventListener("click", toggleSound);
$("difficulty").addEventListener("change", (e) => { S.difficulty = e.target.value; });
$("matchLength").addEventListener("change", (e) => { S.matchLen = +e.target.value; });

function toggleSound() {
  S.soundOn = !S.soundOn;
  $("soundBtn").textContent = S.soundOn ? "🔊 Sound on" : "🔇 Sound off";
}
function togglePause() {
  if (S.phase === "play") { S.phase = "paused"; $("pauseOv").classList.remove("hidden"); setStatus("Paused — press P to resume."); }
  else if (S.phase === "paused") { S.phase = "play"; $("pauseOv").classList.add("hidden"); setStatus("Back underway."); }
}

// ---------------------------------------------------------------- match flow
function showMenu() {
  S.phase = "menu";
  setupTeams(); kickoffPositions(undefined);
  $("menu").classList.remove("hidden");
  $("pauseOv").classList.add("hidden");
  $("fulltime").classList.add("hidden");
  $("help").classList.add("hidden");
  setStatus("Press KICK OFF to start. First to the most goals wins.");
  updateScoreboard();
}
function startMatch() {
  S.difficulty = $("difficulty").value;
  S.matchLen = +$("matchLength").value;
  S.phase = "play";
  S.time = 0; S.score = [0, 0]; S.shots = [0, 0]; S.onTarget = [0, 0];
  S.possTime = [0, 0]; S.particles = []; S.shake = 0; S.charge = 0; S.charging = false;
  S.winner = -1;
  setupTeams(); kickoffPositions(undefined);
  $("menu").classList.add("hidden");
  $("pauseOv").classList.add("hidden");
  $("fulltime").classList.add("hidden");
  $("help").classList.remove("hidden");
  S.helpT = 8; // controls hint fades away once play is underway
  showBanner("KICK OFF!", 1.1, false);
  sfx.whistle(1);
  setStatus("Match on! You are RED, attacking right. Score more than Blue.");
  updateScoreboard();
}
function gameClock() {
  // Map real seconds to a 90:00 match clock.
  const total = Math.min(S.time / S.matchLen, 1) * 90;
  const m = Math.floor(total), s = Math.floor((total - m) * 60);
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}
function updateScoreboard() {
  $("homeScore").textContent = S.score[0];
  $("awayScore").textContent = S.score[1];
  $("clock").textContent = gameClock();
  $("period").textContent = S.time < S.matchLen / 2 ? "1ST HALF" : "2ND HALF";
}
function showBanner(text, secs, isGoal) {
  const b = $("banner");
  b.textContent = text;
  b.classList.remove("hidden", "goal", "small");
  if (isGoal) b.classList.add("goal");
  if (text.length > 12) b.classList.add("small");
  S.bannerT = secs;
}
function setStatus(t) { $("status").textContent = t; }

function onGoal(team) {
  S.score[team]++;
  S.phase = "celebrate";
  S.celebrateT = 2.6;
  S.shake = 10;
  spawnConfetti(team);
  showBanner(team === 0 ? "GOAL! RED SCORES!" : "GOAL! BLUE SCORES!", 2.4, true);
  sfx.goal();
  setStatus(team === 0
    ? "GOAL! Red Strikers " + S.score[0] + "-" + S.score[1] + ". Brilliant finish!"
    : "Blue Bolts score. " + S.score[0] + "-" + S.score[1] + " — get it back!");
  updateScoreboard();
}
function endMatch() {
  S.phase = "fulltime";
  S.winner = S.score[0] > S.score[1] ? 0 : S.score[1] > S.score[0] ? 1 : -1;
  $("ftScore").textContent = S.score[0] + " - " + S.score[1];
  $("ftTitle").textContent = "FULL TIME";
  $("ftVerdict").textContent =
    S.winner === 0 ? "🏆 RED STRIKERS WIN! Champions of the Pixel Cup!" :
    S.winner === 1 ? "Blue Bolts take it this time. Rematch?" :
                     "Dead level — a draw after 90 minutes!";
  const poss = S.possTime[0] + S.possTime[1] || 1;
  const p0 = Math.round((S.possTime[0] / poss) * 100);
  $("ftStats").innerHTML =
    "<tr><th></th><th>RED</th><th>BLUE</th></tr>" +
    "<tr><td>Goals</td><td>" + S.score[0] + "</td><td>" + S.score[1] + "</td></tr>" +
    "<tr><td>Shots</td><td>" + S.shots[0] + "</td><td>" + S.shots[1] + "</td></tr>" +
    "<tr><td>On target</td><td>" + S.onTarget[0] + "</td><td>" + S.onTarget[1] + "</td></tr>" +
    "<tr><td>Possession</td><td>" + p0 + "%</td><td>" + (100 - p0) + "%</td></tr>";
  $("fulltime").classList.remove("hidden");
  sfx.whistle(3);
  setStatus("Full time: " + S.score[0] + "-" + S.score[1] + ". Press R to play again.");
}
function spawnConfetti(team) {
  const gx = team === 0 ? PITCH.x + PITCH.w : PITCH.x; // goal just scored in
  const gy = PITCH.y + PITCH.h / 2;
  const colors = team === 0 ? ["#ff5b5b", "#ffd75e", "#ffffff"] : ["#5b8cff", "#ffd75e", "#ffffff"];
  for (let i = 0; i < 90; i++) {
    S.particles.push({
      x: gx, y: gy,
      vx: (Math.random() - 0.5) * 420 + (team === 0 ? -160 : 160),
      vy: (Math.random() - 0.7) * 380,
      life: 1.4 + Math.random(), t: 0,
      c: colors[i % colors.length], s: 3 + Math.random() * 4,
    });
  }
}

// ---------------------------------------------------------------- actions
function nearestToBall(team, exclude) {
  let best = null, bd = 1e9;
  for (const p of S.players) {
    if (p.team !== team || p === exclude || p.role === "GK") continue;
    const d = Math.hypot(p.x - S.ball.x, p.y - S.ball.y);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
function ballNearPlayer(p, r) {
  return Math.hypot(p.x - S.ball.x, p.y - S.ball.y) < (r || PLAYER_R + BALL_R + 6);
}
// Human tackle: poke the ball loose from an opponent carrier. 0.5s cooldown.
function tryTackle(p) {
  if (!p || S.tackleCd > 0 || S.looseT > 0) return;
  if (S.lastTouch === p.team) return;                    // we already have it
  if (!ballNearPlayer(p, PLAYER_R + BALL_R + 10)) return;
  S.tackleCd = 0.5;
  if (Math.random() < 0.6) {
    const ang = Math.atan2(S.ball.y - p.y, S.ball.x - p.x) + (Math.random() - 0.5) * 1.4;
    S.ball.vx = Math.cos(ang) * 330; S.ball.vy = Math.sin(ang) * 330;
    S.looseT = 0.35; S.lastTouch = p.team;
    sfx.kick();
    setStatus("Tackle! Ball won back.");
  }
}
function doShoot(aimPoint) {
  const p = S.controlled;
  if (!p || !ballNearPlayer(p, PLAYER_R + BALL_R + 14)) return;
  // Aim: mouse point, else the opponent goal with a little spread.
  let tx, ty;
  if (aimPoint) { tx = aimPoint.x; ty = aimPoint.y; }
  else {
    tx = PITCH.x + PITCH.w; // right goal (home attacks right)
    ty = PITCH.y + PITCH.h / 2 + (Math.random() - 0.5) * 56;
  }
  const dx = tx - S.ball.x, dy = ty - S.ball.y;
  const d = Math.hypot(dx, dy) || 1;
  const power = 520 + S.charge * 620;   // charged shots are much faster
  S.ball.vx = (dx / d) * power;
  S.ball.vy = (dy / d) * power;
  S.ball.lastKick = 0;
  S.shots[0]++;
  if (Math.abs(ty - (PITCH.y + PITCH.h / 2)) < GOAL.half + 30) S.onTarget[0]++;
  S.lastTouch = 0;
  sfx.kick();
  S.charge = 0; S.charging = false;
  // Small follow-through: the shooter keeps running toward the goal.
  p.vx = (dx / d) * 60; p.vy = (dy / d) * 60;
}
function doPass(aimPoint) {
  const p = S.controlled;
  if (!p || !ballNearPlayer(p, PLAYER_R + BALL_R + 14)) return;
  // Pick the teammate best aligned with the aim direction (or movement).
  let dx = 1, dy = 0;
  if (aimPoint) { dx = aimPoint.x - p.x; dy = aimPoint.y - p.y; }
  else {
    for (const k in MOVE_KEYS) if (S.keys[k]) { dx = MOVE_KEYS[k][0]; dy = MOVE_KEYS[k][1]; break; }
  }
  const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
  let best = null, bs = -2;
  for (const q of S.players) {
    if (q.team !== 0 || q === p) continue;
    const vx = q.x - p.x, vy = q.y - p.y, vl = Math.hypot(vx, vy) || 1;
    const align = (vx * dx + vy * dy) / vl;
    if (align > bs) { bs = align; best = q; }
  }
  if (!best) return;
  const d = Math.hypot(best.x - S.ball.x, best.y - S.ball.y);
  const sp = Math.min(560, 260 + d * 0.9);
  S.ball.vx = ((best.x - S.ball.x) / d) * sp;
  S.ball.vy = ((best.y - S.ball.y) / d) * sp;
  S.ball.lastKick = 0;
  S.lastTouch = 0;
  sfx.pass();
  setStatus("Pass to #" + best.num + " (" + best.role + ").");
}

// ---------------------------------------------------------------- physics + AI
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

function step(dt) {
  const diff = DIFFS[S.difficulty];
  S.time += dt;
  S.possTime[S.lastTouch] += dt;

  // --- human controlled player (CPU-assisted when you give no input,
  // so the game never stalls while you watch: it presses, supports and
  // dribbles, but never shoots or passes for you)
  let humanDriving = false;
  if (S.phase === "play") {
    const p = S.controlled;
    let ix = 0, iy = 0;
    for (const k in MOVE_KEYS) if (S.keys[k]) { ix += MOVE_KEYS[k][0]; iy += MOVE_KEYS[k][1]; }
    const il = Math.hypot(ix, iy);
    humanDriving = il > 0 || S.charging;
    if (humanDriving) {
      if (il > 0) { ix /= il; iy /= il; }
      const sprint = S.keys.ShiftLeft || S.keys.ShiftRight;
      let sp = p.speed * (sprint && p.stamina > 0 ? 1.45 : 1);
      if (sprint && il > 0) p.stamina = Math.max(0, p.stamina - 34 * dt);
      else p.stamina = Math.min(100, p.stamina + 20 * dt);
      if (S.charging) { S.charge = Math.min(1, S.charge + dt / 0.55); sp *= 0.45; }
      p.vx += (ix * sp - p.vx) * Math.min(1, dt * 10);
      p.vy += (iy * sp - p.vy) * Math.min(1, dt * 10);
    } else {
      p.stamina = Math.min(100, p.stamina + 20 * dt);
      aiMove(p, dt, diff, true);
    }
  }

  // --- AI players
  for (const p of S.players) {
    if (p === S.controlled && S.phase === "play") continue;
    aiMove(p, dt, diff, false);
  }

  // --- integrate players
  for (const p of S.players) {
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.x = clamp(p.x, PITCH.x - (p.role === "GK" ? 4 : 14), PITCH.x + PITCH.w + (p.role === "GK" ? 4 : 14));
    p.y = clamp(p.y, PITCH.y + 10, PITCH.y + PITCH.h - 10);
    // Gentle separation so players don't stack.
    for (const q of S.players) {
      if (q === p) continue;
      const dx = p.x - q.x, dy = p.y - q.y, d = Math.hypot(dx, dy);
      if (d > 0 && d < PLAYER_R * 1.7) {
        const push = (PLAYER_R * 1.7 - d) * 0.5;
        p.x += (dx / d) * push; p.y += (dy / d) * push;
      }
    }
  }

  // --- ball
  const b = S.ball;
  b.x += b.vx * dt; b.y += b.vy * dt;
  b.vx *= Math.pow(0.42, dt); b.vy *= Math.pow(0.42, dt); // rolling friction
  if (Math.hypot(b.vx, b.vy) < 4) { b.vx = 0; b.vy = 0; }

  // Dribbling / ball control: a slow ball sticks to its carrier, sitting
  // just ahead of them in their direction of travel, and moves with them.
  // A fast ball (shot or pass) flies free; a goalkeeper in its path saves it.
  let closest = null, cd = 1e9;
  for (const p of S.players) {
    const d = dist(p, b);
    if (d < cd) { cd = d; closest = p; }
  }
  const bSpeed = Math.hypot(b.vx, b.vy);
  if (S.looseT > 0) S.looseT -= dt;
  if (S.tackleCd > 0) S.tackleCd -= dt;
  if (closest && cd < PLAYER_R + BALL_R + 4) {
    if (S.looseT <= 0 && bSpeed < 340) {
      const c = closest;
      let fx = 0, fy = 0;
      const cs = Math.hypot(c.vx, c.vy);
      if (cs > 30) { fx = c.vx / cs; fy = c.vy / cs; }
      else { fx = c.team === 0 ? 1 : -1; fy = 0; } // stationary: face the goal you attack
      const off = PLAYER_R + BALL_R - 3;
      b.x = c.x + fx * off;
      b.y = c.y + fy * off;
      b.vx = c.vx; b.vy = c.vy;
      if (S.lastTouch !== c.team) S.lastTouch = c.team;
    } else if (bSpeed >= 340 && closest.role === "GK") {
      // Save: kill the shot and parry it away from goal.
      b.vx = -b.vx * 0.35 + (Math.random() - 0.5) * 160;
      b.vy = (Math.random() - 0.5) * 320;
      S.lastTouch = closest.team;
      S.looseT = 0.25;
      sfx.bounce();
    }
  }

  // Walls: bounce everywhere except the goal mouths.
  const inMouth = Math.abs(b.y - (PITCH.y + PITCH.h / 2)) < GOAL.half;
  if (b.y < PITCH.y + BALL_R) { b.y = PITCH.y + BALL_R; b.vy = Math.abs(b.vy) * 0.55; sfx.bounce(); }
  if (b.y > PITCH.y + PITCH.h - BALL_R) { b.y = PITCH.y + PITCH.h - BALL_R; b.vy = -Math.abs(b.vy) * 0.55; sfx.bounce(); }
  if (b.x < PITCH.x + BALL_R && !inMouth) { b.x = PITCH.x + BALL_R; b.vx = Math.abs(b.vx) * 0.55; sfx.bounce(); }
  if (b.x > PITCH.x + PITCH.w - BALL_R && !inMouth) { b.x = PITCH.x + PITCH.w - BALL_R; b.vx = -Math.abs(b.vx) * 0.55; sfx.bounce(); }

  // Goals.
  if (b.x < PITCH.x - GOAL.depth && inMouth && S.phase === "play") onGoal(1);
  else if (b.x > PITCH.x + PITCH.w + GOAL.depth && inMouth && S.phase === "play") onGoal(0);

  // Auto-switch control to the home outfielder nearest the ball.
  S.switchT -= dt;
  if (S.switchT <= 0 && S.phase === "play") {
    S.switchT = 0.4;
    const n = nearestToBall(0);
    if (n && n !== S.controlled) S.controlled = n;
  }

  // Particles.
  for (const pt of S.particles) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 300 * dt; }
  S.particles = S.particles.filter((pt) => pt.t < pt.life);
  if (S.shake > 0) S.shake = Math.max(0, S.shake - dt * 26);

  // Match end.
  if (S.phase === "play" && S.time >= S.matchLen) endMatch();
}

function aiMove(p, dt, diff, noShoot) {
  const b = S.ball;
  const goalX = p.team === 0 ? PITCH.x : PITCH.x + PITCH.w;       // own goal
  const atkX = p.team === 0 ? PITCH.x + PITCH.w : PITCH.x;         // goal to attack
  const myGoalY = PITCH.y + PITCH.h / 2;
  let tx = p.hx, ty = p.hy, want = 0.55; // drift target + urgency

  const dBall = dist(p, b);
  const teamHasBall = S.lastTouch === p.team;
  const iAmClosest = nearestToBall(p.team, null) === p;
  const hasIt = teamHasBall && dBall < 60; // actually on the ball, not just nearest to a loose one

  if (p.role === "GK") {
    // Guard the line: track the ball's y, step out when it comes close.
    const danger = clamp((b.x - goalX) / 260, -1, 1) * (p.team === 0 ? 1 : -1);
    tx = goalX + (p.team === 0 ? 26 : -26) + Math.abs(danger) * (p.team === 0 ? 26 : -26);
    ty = clamp(myGoalY + (b.y - myGoalY) * 0.62, myGoalY - 62, myGoalY + 62);
    want = 1;
    // Dive at a fast incoming ball.
    const ballSpeed = Math.hypot(b.vx, b.vy);
    const towardGoal = p.team === 0 ? b.vx < -160 : b.vx > 160;
    if (ballSpeed > 260 && towardGoal && Math.abs(b.x - goalX) < 240 * diff.gk && p.diveT <= 0) {
      p.diveT = 0.55;
      p.vy += clamp(b.y - p.y, -1, 1) * 320 * diff.gk;
      p.vx += (p.team === 0 ? 1 : -1) * 120;
    }
    if (p.diveT > 0) { p.diveT -= dt; want = 1.6; }
  } else if (hasIt) {
    // Ball carrier: dribble toward the opponent goal, veer away from markers.
    tx = atkX; ty = myGoalY + (b.y - myGoalY) * 0.35;
    want = 0.9;
    if (!noShoot) {
      // Shoot when in range and roughly lined up.
      const distGoal = Math.abs(atkX - b.x);
      if (distGoal < 300 && Math.random() < dt * diff.react * 1.1) aiShoot(p);
      // Pass if a marker is right on top of the carrier.
      let marker = null, md = 1e9;
      for (const q of S.players) if (q.team !== p.team && q.role !== "GK") {
        const d = dist(q, b); if (d < md) { md = d; marker = q; }
      }
      if (marker && md < 46 && Math.random() < dt * diff.react * 2.2) aiPass(p);
    }
  } else if (iAmClosest) {
    // Closest to the ball: chase it down — press an opponent carrier,
    // or recover a loose ball of our own.
    tx = b.x; ty = b.y; want = 1.0;
    // Tackle: poke the ball loose from the carrier.
    if (dBall < PLAYER_R + BALL_R + 8 && S.looseT <= 0 && S.lastTouch !== p.team
        && Math.hypot(b.vx, b.vy) < 340 && Math.random() < dt * diff.react * 1.8) {
      const ang = Math.atan2(b.y - p.y, b.x - p.x) + (Math.random() - 0.5) * 1.2;
      b.vx = Math.cos(ang) * 320; b.vy = Math.sin(ang) * 320;
      S.looseT = 0.35; S.lastTouch = p.team;
      sfx.kick();
    }
  } else {
    // Off the ball: hold a shifted formation spot, support the play.
    const shift = (b.x - (PITCH.x + PITCH.w / 2)) * 0.28;
    const shiftY = (b.y - (PITCH.y + PITCH.h / 2)) * 0.22;
    tx = clamp(p.hx + (p.team === 0 ? shift : -shift), PITCH.x + 20, PITCH.x + PITCH.w - 20);
    ty = clamp(p.hy + shiftY, PITCH.y + 24, PITCH.y + PITCH.h - 24);
    want = 0.6;
    // Teammate of the carrier: make a forward run.
    if (teamHasBall && p.role === "FW") { tx = clamp(tx + (p.team === 0 ? 60 : -60), PITCH.x + 20, PITCH.x + PITCH.w - 20); want = 0.75; }
  }

  // GK clearance: if the keeper ends up with the ball, hoof it upfield.
  if (p.role === "GK" && ballNearPlayer(p, PLAYER_R + BALL_R + 6) && Math.random() < dt * 2) {
    b.vx = (p.team === 0 ? 1 : -1) * (380 + Math.random() * 120);
    b.vy = (Math.random() - 0.5) * 260;
    b.lastKick = p.team; S.lastTouch = p.team; sfx.kick();
  }

  const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy);
  if (d > 6) {
    const sp = p.speed * diff.ai * want;
    p.vx += ((dx / d) * sp - p.vx) * Math.min(1, dt * 6);
    p.vy += ((dy / d) * sp - p.vy) * Math.min(1, dt * 6);
  } else {
    p.vx *= Math.pow(0.02, dt); p.vy *= Math.pow(0.02, dt);
  }
}

function aiShoot(p) {
  const b = S.ball;
  if (!ballNearPlayer(p, PLAYER_R + BALL_R + 14)) return;
  const gx = p.team === 0 ? PITCH.x + PITCH.w : PITCH.x;
  const gy = PITCH.y + PITCH.h / 2 + (Math.random() - 0.5) * 66;
  const dx = gx - b.x, dy = gy - b.y, d = Math.hypot(dx, dy) || 1;
  const power = 540 + Math.random() * 260;
  b.vx = (dx / d) * power; b.vy = (dy / d) * power;
  b.lastKick = p.team; S.lastTouch = p.team;
  S.shots[p.team]++;
  if (Math.abs(gy - (PITCH.y + PITCH.h / 2)) < GOAL.half + 30) S.onTarget[p.team]++;
  sfx.kick();
}
function aiPass(p) {
  const b = S.ball;
  if (!ballNearPlayer(p, PLAYER_R + BALL_R + 14)) return;
  let best = null, bs = -2;
  const fwd = p.team === 0 ? 1 : -1;
  for (const q of S.players) {
    if (q.team !== p.team || q === p || q.role === "GK") continue;
    const vx = q.x - p.x, vy = q.y - p.y, vl = Math.hypot(vx, vy) || 1;
    const align = (vx * fwd) / vl + 0.35 * (1 - vl / 700);
    if (align > bs) { bs = align; best = q; }
  }
  if (!best) return;
  const d = Math.hypot(best.x - b.x, best.y - b.y) || 1;
  const sp = Math.min(520, 240 + d * 0.85);
  b.vx = ((best.x - b.x) / d) * sp; b.vy = ((best.y - b.y) / d) * sp;
  b.lastKick = p.team; S.lastTouch = p.team; sfx.pass();
}

// ---------------------------------------------------------------- rendering
function drawPitch() {
  // Grass stripes.
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 ? "#2c8f3e" : "#34a747";
    ctx.fillRect(PITCH.x + (i * PITCH.w) / 8, PITCH.y, PITCH.w / 8, PITCH.h);
  }
  // Surround / stands.
  ctx.fillStyle = "#17452a";
  ctx.fillRect(0, 0, W, PITCH.y);
  ctx.fillRect(0, PITCH.y + PITCH.h, W, H - PITCH.y - PITCH.h);
  ctx.fillRect(0, PITCH.y, PITCH.x, PITCH.h);
  ctx.fillRect(PITCH.x + PITCH.w, PITCH.y, W - PITCH.x - PITCH.w, PITCH.h);
  // Crowd dots in the stands.
  for (let i = 0; i < 260; i++) {
    const cx = (i * 97) % W, cy = ((i * 57) % 46) + 10;
    ctx.fillStyle = ["#ffd75e", "#ff8a8a", "#8ab8ff", "#eaf6ee"][(i * 7) % 4];
    ctx.fillRect(cx, cy, 4, 4);
    ctx.fillRect(cx, H - 52 + ((i * 43) % 40), 4, 4);
  }
  // Goals (nets) behind each goal line.
  for (const side of [0, 1]) {
    const gx = side === 0 ? PITCH.x - GOAL.depth : PITCH.x + PITCH.w;
    const gy = PITCH.y + PITCH.h / 2 - GOAL.half;
    ctx.fillStyle = "#eef4ff";
    ctx.fillRect(gx, gy, GOAL.depth, GOAL.half * 2);
    ctx.strokeStyle = "#9fb3c8"; ctx.lineWidth = 1;
    for (let x = gx; x <= gx + GOAL.depth; x += 7) { ctx.beginPath(); ctx.moveTo(x, gy); ctx.lineTo(x, gy + GOAL.half * 2); ctx.stroke(); }
    for (let y = gy; y <= gy + GOAL.half * 2; y += 7) { ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx + GOAL.depth, y); ctx.stroke(); }
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 4;
    ctx.strokeRect(gx, gy, GOAL.depth, GOAL.half * 2);
  }
  // Pitch markings.
  ctx.strokeStyle = "rgba(255,255,255,.85)"; ctx.lineWidth = 3;
  ctx.strokeRect(PITCH.x, PITCH.y, PITCH.w, PITCH.h);
  ctx.beginPath(); ctx.moveTo(PITCH.x + PITCH.w / 2, PITCH.y); ctx.lineTo(PITCH.x + PITCH.w / 2, PITCH.y + PITCH.h); ctx.stroke();
  ctx.beginPath(); ctx.arc(PITCH.x + PITCH.w / 2, PITCH.y + PITCH.h / 2, 62, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.arc(PITCH.x + PITCH.w / 2, PITCH.y + PITCH.h / 2, 4, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
  for (const side of [0, 1]) {
    const bx = side === 0 ? PITCH.x : PITCH.x + PITCH.w;
    const dir = side === 0 ? 1 : -1;
    ctx.strokeRect(Math.min(bx, bx + dir * 110), PITCH.y + PITCH.h / 2 - 105, 110, 210); // penalty box
    ctx.strokeRect(Math.min(bx, bx + dir * 44), PITCH.y + PITCH.h / 2 - 58, 44, 116);   // six-yard box
    ctx.beginPath(); ctx.arc(bx + dir * 78, PITCH.y + PITCH.h / 2, 3, 0, Math.PI * 2); ctx.fill();
  }
  // Goal mouths (white posts).
  for (const side of [0, 1]) {
    const gx = side === 0 ? PITCH.x : PITCH.x + PITCH.w;
    ctx.fillStyle = "#fff";
    ctx.fillRect(gx - 3, PITCH.y + PITCH.h / 2 - GOAL.half - 3, 6, 6);
    ctx.fillRect(gx - 3, PITCH.y + PITCH.h / 2 + GOAL.half - 3, 6, 6);
  }
}

function drawPlayer(p) {
  const isControlled = p === S.controlled && S.phase === "play";
  // Shadow.
  ctx.fillStyle = "rgba(0,0,0,.28)";
  ctx.beginPath(); ctx.ellipse(p.x + 2, p.y + 10, 13, 5, 0, 0, Math.PI * 2); ctx.fill();
  // Control ring + direction arrow.
  if (isControlled) {
    ctx.strokeStyle = "#ffd75e"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 6, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#ffd75e";
    ctx.beginPath(); ctx.moveTo(p.x, p.y - PLAYER_R - 16); ctx.lineTo(p.x - 7, p.y - PLAYER_R - 26); ctx.lineTo(p.x + 7, p.y - PLAYER_R - 26); ctx.closePath(); ctx.fill();
  }
  // Body.
  const body = p.team === 0 ? "#e23b3b" : "#2f6fe0";
  const trim = p.team === 0 ? "#7d1010" : "#123a7d";
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = trim; ctx.lineWidth = 3; ctx.stroke();
  // Facing tick (velocity direction).
  const sp = Math.hypot(p.vx, p.vy);
  if (sp > 30) {
    ctx.strokeStyle = "rgba(255,255,255,.9)"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x + (p.vx / sp) * (PLAYER_R + 5), p.y + (p.vy / sp) * (PLAYER_R + 5)); ctx.stroke();
  }
  // Number.
  ctx.fillStyle = "#fff"; ctx.font = "bold 12px Arial"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(String(p.num), p.x, p.y + 0.5);
  // GK gloves marker.
  if (p.role === "GK") {
    ctx.fillStyle = "#ffd75e"; ctx.font = "bold 9px Arial";
    ctx.fillText("GK", p.x, p.y - PLAYER_R - 6);
  }
}

function drawBall() {
  const b = S.ball;
  ctx.fillStyle = "rgba(0,0,0,.3)";
  ctx.beginPath(); ctx.ellipse(b.x + 2, b.y + 6, 7, 3.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath(); ctx.arc(b.x, b.y, BALL_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#222"; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.fillStyle = "#222";
  ctx.beginPath(); ctx.arc(b.x - 2, b.y - 1, 2.2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(b.x + 3, b.y + 2, 1.6, 0, Math.PI * 2); ctx.fill();
}

function draw() {
  ctx.save();
  if (S.shake > 0) ctx.translate((Math.random() - 0.5) * S.shake, (Math.random() - 0.5) * S.shake);
  drawPitch();
  // Players sorted so lower ones draw later (fake depth).
  const sorted = [...S.players].sort((a, b) => a.y - b.y);
  for (const p of sorted) drawPlayer(p);
  drawBall();
  // Particles.
  for (const pt of S.particles) {
    ctx.globalAlpha = Math.max(0, 1 - pt.t / pt.life);
    ctx.fillStyle = pt.c;
    ctx.fillRect(pt.x - pt.s / 2, pt.y - pt.s / 2, pt.s, pt.s);
  }
  ctx.globalAlpha = 1;
  // Shot charge indicator above the controlled player.
  if (S.charging && S.controlled) {
    const p = S.controlled;
    ctx.fillStyle = "rgba(0,0,0,.55)";
    ctx.fillRect(p.x - 24, p.y - PLAYER_R - 34, 48, 7);
    ctx.fillStyle = S.charge > 0.66 ? "#ff5b5b" : "#ffd75e";
    ctx.fillRect(p.x - 23, p.y - PLAYER_R - 33, 46 * S.charge, 5);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- main loop
let lastT = 0, acc = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (!lastT) lastT = t;
  let dt = (t - lastT) / 1000; lastT = t;
  if (dt > 0.1) dt = 0.1;
  if (S.bannerT > 0) {
    S.bannerT -= dt;
    if (S.bannerT <= 0) $("banner").classList.add("hidden");
  }
  if (S.phase === "play" && S.helpT > 0) {
    S.helpT -= dt;
    if (S.helpT <= 0) $("help").classList.add("hidden");
  }
  if (S.phase === "play") {
    acc += dt;
    const stepDt = 1 / 60;
    let n = 0;
    while (acc >= stepDt && n < 5) { step(stepDt); acc -= stepDt; n++; }
    if (n === 5) acc = 0;
    updateScoreboard();
    $("powerFill").style.width = Math.round(S.charge * 100) + "%";
    $("stamFill").style.width = Math.round(S.controlled ? S.controlled.stamina : 100) + "%";
  } else if (S.phase === "celebrate") {
    S.celebrateT -= dt;
    // Ball keeps rolling, players idle; particles fall.
    S.ball.x += S.ball.vx * dt; S.ball.y += S.ball.vy * dt;
    S.ball.vx *= Math.pow(0.42, dt); S.ball.vy *= Math.pow(0.42, dt);
    for (const pt of S.particles) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 300 * dt; }
    S.particles = S.particles.filter((pt) => pt.t < pt.life);
    if (S.shake > 0) S.shake = Math.max(0, S.shake - dt * 26);
    if (S.celebrateT <= 0) {
      // The team that conceded kicks off.
      kickoffPositions(S._lastScorer === 0 ? 1 : 0);
      S.phase = "play";
      showBanner("KICK OFF!", 0.9, false);
      sfx.whistle(1);
      updateScoreboard();
    }
  }
  draw();
}

// Track last scorer for kickoff (set inside onGoal via wrapper below).
const _onGoal = onGoal;

// ---------------------------------------------------------------- debug / test API (used by screenshots + play-tests)
window.SOCCER = {
  state() {
    return {
      phase: S.phase, score: [...S.score], clock: gameClock(), time: +S.time.toFixed(2),
      shots: [...S.shots], onTarget: [...S.onTarget],
      ball: { x: Math.round(S.ball.x), y: Math.round(S.ball.y),
              vx: Math.round(S.ball.vx), vy: Math.round(S.ball.vy) },
      controlled: S.controlled ? { num: S.controlled.num, x: Math.round(S.controlled.x), y: Math.round(S.controlled.y) } : null,
      players: S.players.length, difficulty: S.difficulty, matchLen: S.matchLen,
      lastTouch: S.lastTouch, looseT: +S.looseT.toFixed(2),
      positions: S.players.map((p) => ({ t: p.team, n: p.num, r: p.role, x: Math.round(p.x), y: Math.round(p.y), vx: Math.round(p.vx), vy: Math.round(p.vy) })),
    };
  },
  start(opts) {
    if (opts) {
      if (opts.difficulty) { S.difficulty = opts.difficulty; $("difficulty").value = opts.difficulty; }
      if (opts.matchLen) { S.matchLen = opts.matchLen; $("matchLength").value = String(opts.matchLen); }
    }
    startMatch();
  },
  goal(team) { if (S.phase === "play") { S._lastScorer = team; onGoal(team); } },
  setClock(sec) { S.time = sec; updateScoreboard(); },
  kickoff() { kickoffPositions(undefined); },
  press(code, down) { S.keys[code] = !!down; if (code === "Space" && down) { S.charging = true; S.charge = 0; } },
  shootAt(x, y) { doShoot({ x, y }); },
  pass() { doPass(); },
  menu() { showMenu(); },
};

// onGoal wrapper: remember who scored so kickoff goes to the conceding team.
onGoal = function (team) { S._lastScorer = team; _onGoal(team); };

// ---------------------------------------------------------------- init
setupTeams();
kickoffPositions(undefined);
showMenu();
requestAnimationFrame(frame);
