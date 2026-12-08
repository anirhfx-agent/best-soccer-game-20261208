/* ============================================================================
   SUPER STRIKERS 5v5 — a browser soccer game. No network, no assets, no libs.
   Canvas 960x600, 5-a-side, keyboard + mouse, 2-minute matches, full-time stats.
   All randomness comes from a seeded PRNG so scripted scenes are reproducible.
   ============================================================================ */
'use strict';

/* ---------- seeded RNG (mulberry32) ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- constants ---------- */
const W = 960, H = 600;
const PITCH = { x0: 46, y0: 42, x1: 914, y1: 558 };   // playable area
const GOAL_HALF = 78;                                 // goal mouth half-height
const GOAL_DEPTH = 26;
const MATCH_SECONDS = 120;
const DT = 1 / 60;
const PLAYER_R = 15;
const BALL_R = 7;
const DIFFS = [
  { name: 'AMATEUR',     cpuSpeed: 0.86, cpuReact: 0.55, cpuShot: 0.42, cpuErr: 46 },
  { name: 'PRO',         cpuSpeed: 0.97, cpuReact: 0.80, cpuShot: 0.60, cpuErr: 30 },
  { name: 'WORLD CLASS', cpuSpeed: 1.08, cpuReact: 1.00, cpuShot: 0.74, cpuErr: 18 },
];

/* ---------- DOM ---------- */
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const el = (id) => document.getElementById(id);
const scoreHomeEl = el('scoreHome'), scoreAwayEl = el('scoreAway'), clockEl = el('clock');
const menuEl = el('menu'), ftEl = el('fulltime'), pauseEl = el('pause');
const goalBannerEl = el('goalBanner'), goalScorerEl = el('goalScorer');

/* ---------- game state ---------- */
let rng = mulberry32(1337);
let state = 'menu';            // menu | playing | goal | fulltime | paused
let prevState = 'playing';
let difficulty = 1;
let clock = MATCH_SECONDS;
let score = [0, 0];
let players = [];
let ball = { x: W / 2, y: H / 2, vx: 0, vy: 0, owner: null, lastTouch: -1 };
let controlled = null;         // the blue player the human drives
let goalTimer = 0;
let concededTeam = 1;      // team that concedes kicks off next
let kickoffFlash = 0;
let kickoffFlashText = '';
let particles = [];
let muted = false;
let chargeStart = 0;           // space-hold shot charging (performance.now ms)
let stats = null;
let matchSeed = 1337;

function freshStats() {
  return {
    shots: [0, 0], onTarget: [0, 0], saves: [0, 0],
    possTime: [0, 0], scorers: [], // {min, name, team}
  };
}
stats = freshStats();

/* ---------- audio (tiny WebAudio blips, no files) ---------- */
let audioCtx = null;
function beep(freq, dur, type, vol) {
  if (muted) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type || 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(vol || 0.12, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + dur);
  } catch (e) { /* audio is a garnish, never a failure */ }
}
const sfxKick = () => beep(180, 0.08, 'triangle', 0.10);
const sfxGoal = () => { beep(523, 0.16, 'square', 0.10); setTimeout(() => beep(659, 0.16, 'square', 0.10), 130); setTimeout(() => beep(784, 0.3, 'square', 0.12), 260); };
const sfxWhistle = () => { beep(2200, 0.18, 'square', 0.07); setTimeout(() => beep(2200, 0.28, 'square', 0.07), 220); };

/* ---------- input ---------- */
const keys = {};
let mouse = { x: 0, y: 0, clicked: false, clickX: 0, clickY: 0 };
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  if (e.repeat) return;
  keys[k] = true;
  if (k === ' ' && state === 'playing' && !chargeStart) chargeStart = performance.now();
  if (k === 'x' || k === 'k') tryPass();
  if (k === 'p' || k === 'escape') togglePause();
  if (k === 'm') muted = !muted;
  if (k === 'enter' && state === 'menu') startMatch();
  if (k === 'r' && state === 'fulltime') startMatch();
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  keys[k] = false;
  if (k === ' ' && chargeStart) { releaseShot(); chargeStart = 0; }
});
canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) * (W / r.width);
  mouse.y = (e.clientY - r.top) * (H / r.height);
});
canvas.addEventListener('mousedown', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.clickX = (e.clientX - r.left) * (W / r.width);
  mouse.clickY = (e.clientY - r.top) * (H / r.height);
  mouse.clicked = true;
  if (state === 'playing') shootAt(mouse.clickX, mouse.clickY, 660);
});

/* ---------- teams & formations ---------- */
function formation(team) {
  // 5-a-side: GK, 2 DF, 1 MF, 1 FW. Home (0) attacks right, away (1) attacks left.
  const dir = team === 0 ? 1 : -1;
  const cx = team === 0 ? PITCH.x0 : PITCH.x1;
  const spots = [
    { role: 'GK', x: cx + dir * 26, y: H / 2 },
    { role: 'DF', x: cx + dir * 190, y: H / 2 - 130 },
    { role: 'DF', x: cx + dir * 190, y: H / 2 + 130 },
    { role: 'MF', x: W / 2 - dir * 150, y: H / 2 },
    { role: 'FW', x: W / 2 - dir * 40, y: H / 2 },
  ];
  return spots;
}
const NAMES = [
  ['R. Vega', 'M. Okafor', 'T. Lindt', 'J. Prado', 'K. Sato'],
  ['D. Crane', 'P. Novak', 'S. Haddad', 'L. Ferraro', 'A. Diallo'],
];
function makePlayers() {
  players = [];
  for (let t = 0; t < 2; t++) {
    const spots = formation(t);
    for (let i = 0; i < 5; i++) {
      players.push({
        team: t, role: spots[i].role, num: i + 1, name: NAMES[t][i],
        x: spots[i].x, y: spots[i].y, hx: spots[i].x, hy: spots[i].y,
        vx: 0, vy: 0, face: t === 0 ? 0 : Math.PI,
        speed: spots[i].role === 'GK' ? 235 : 250,
        tackleCd: 0, dive: 0, diveVx: 0, diveVy: 0, stun: 0,
      });
    }
  }
  controlled = players[4]; // home FW starts as the controlled player
}
function teamPlayers(t) { return players.filter((p) => p.team === t); }
function opponentGoalX(team) { return team === 0 ? PITCH.x1 : PITCH.x0; }
function ownGoalX(team) { return team === 0 ? PITCH.x0 : PITCH.x1; }

/* ---------- match flow ---------- */
function resetPositions(kickoffTeam) {
  makePlayers();
  const fw = teamPlayers(kickoffTeam).find((p) => p.role === 'FW');
  ball.x = W / 2; ball.y = H / 2; ball.vx = 0; ball.vy = 0;
  ball.owner = fw; ball.lastTouch = kickoffTeam;
  fw.x = W / 2 - (kickoffTeam === 0 ? 24 : -24); fw.y = H / 2;
  const mf = teamPlayers(kickoffTeam).find((p) => p.role === 'MF');
  mf.x = W / 2 - (kickoffTeam === 0 ? 70 : -70); mf.y = H / 2 + 40;
  players.forEach((p) => { p.vx = 0; p.vy = 0; p.tackleCd = 0; p.dive = 0; p.stun = 0; });
  controlled = kickoffTeam === 0 ? fw : players[4];
  updateControlled();
}
function startMatch() {
  rng = mulberry32(matchSeed);
  score = [0, 0];
  clock = MATCH_SECONDS;
  stats = freshStats();
  particles = [];
  goalBannerEl.classList.add('hidden');
  menuEl.classList.add('hidden');
  ftEl.classList.add('hidden');
  pauseEl.classList.add('hidden');
  resetPositions(0);
  state = 'playing';
  kickoffFlash = 1.6; kickoffFlashText = 'KICK OFF!';
  sfxWhistle();
  updateHUD();
}
function endMatch() {
  state = 'fulltime';
  sfxWhistle();
  const possTotal = Math.max(1, stats.possTime[0] + stats.possTime[1]);
  const possH = Math.round((stats.possTime[0] / possTotal) * 100);
  el('stShotsH').textContent = stats.shots[0];
  el('stShotsA').textContent = stats.shots[1];
  el('stOnH').textContent = stats.onTarget[0];
  el('stOnA').textContent = stats.onTarget[1];
  el('stSavH').textContent = stats.saves[0];
  el('stSavA').textContent = stats.saves[1];
  el('stPosH').textContent = possH + '%';
  el('stPosA').textContent = (100 - possH) + '%';
  const res = el('ftResult');
  if (score[0] > score[1]) { res.textContent = 'YOU WIN!'; res.className = 'win'; }
  else if (score[0] < score[1]) { res.textContent = 'YOU LOSE'; res.className = 'lose'; }
  else { res.textContent = 'DRAW'; res.className = 'draw'; }
  el('ftScore').textContent = 'AZURE ' + score[0] + ' — ' + score[1] + ' CRIMSON';
  el('scorers').innerHTML = stats.scorers.length
    ? 'Goals: ' + stats.scorers.map((g) => g.min + '′ ' + g.name + ' (' + (g.team === 0 ? 'AZU' : 'CRI') + ')').join(' · ')
    : 'No goals — a defensive masterclass.';
  ftEl.classList.remove('hidden');
}
function togglePause() {
  if (state === 'playing') { prevState = 'playing'; state = 'paused'; pauseEl.classList.remove('hidden'); }
  else if (state === 'paused') { state = 'playing'; pauseEl.classList.add('hidden'); }
}
function goalScored(team) {
  score[team]++;
  concededTeam = 1 - team;
  const scorer = teamPlayers(team).find((p) => p.role === 'FW');
  stats.scorers.push({ min: Math.min(90, Math.floor((MATCH_SECONDS - clock) / MATCH_SECONDS * 90) + 1), name: scorer ? scorer.name : 'Unknown', team });
  state = 'goal';
  goalTimer = 2.6;
  goalScorerEl.textContent = (scorer ? scorer.name : '') + ' scores for ' + (team === 0 ? 'AZURE!' : 'CRIMSON!');
  goalBannerEl.classList.remove('hidden');
  burst(ball.x, ball.y, team === 0 ? '#2f7de1' : '#e13b3b');
  sfxGoal();
  updateHUD();
}
function burst(x, y, color) {
  for (let i = 0; i < 70; i++) {
    const a = rng() * Math.PI * 2, sp = 60 + rng() * 260;
    particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, life: 0.9 + rng() * 0.7, color: rng() < 0.5 ? color : '#ffd640', size: 3 + rng() * 4 });
  }
}
function updateHUD() {
  scoreHomeEl.textContent = score[0];
  scoreAwayEl.textContent = score[1];
  const t = Math.max(0, Math.ceil(clock));
  const mm = String(Math.floor(t / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  clockEl.textContent = mm + ':' + ss;
  clockEl.classList.toggle('low', clock <= 15 && state === 'playing');
}
function updateControlled() {
  if (state !== 'playing') return;
  // Human always drives the blue player nearest the ball (auto-switch).
  const blues = teamPlayers(0);
  let best = blues[0], bd = Infinity;
  for (const p of blues) {
    const d = (p.x - ball.x) ** 2 + (p.y - ball.y) ** 2;
    if (d < bd) { bd = d; best = p; }
  }
  if (ball.owner && ball.owner.team === 0) best = ball.owner;
  controlled = best;
}

/* ---------- player actions ---------- */
function tryPass() {
  if (state !== 'playing' || !ball.owner || ball.owner.team !== 0) return;
  const from = ball.owner;
  const mates = teamPlayers(0).filter((p) => p !== from);
  // Best pass: teammate most forward and best aligned with where we face.
  let best = null, bestScore = -Infinity;
  for (const m of mates) {
    const dx = m.x - from.x, dy = m.y - from.y;
    const dist = Math.hypot(dx, dy) || 1;
    const align = (dx * Math.cos(from.face) + dy * Math.sin(from.face)) / dist;
    const forward = (m.x - from.x) * 1; // home attacks right
    const sc = align * 1.2 + forward / 400 - dist / 900;
    if (sc > bestScore) { bestScore = sc; best = m; }
  }
  if (!best) return;
  const lead = 0.22;
  const tx = best.x + best.vx * lead, ty = best.y + best.vy * lead;
  const dx = tx - ball.x, dy = ty - ball.y, d = Math.hypot(dx, dy) || 1;
  ball.owner = null;
  ball.vx = (dx / d) * 540; ball.vy = (dy / d) * 540;
  ball.lastTouch = 0;
  sfxKick();
}
function releaseShot() {
  if (state !== 'playing' || !ball.owner || ball.owner.team !== 0) return;
  const held = Math.min(0.8, (performance.now() - chargeStart) / 1000);
  const power = 430 + held * 430; // 430..774
  shootAt(opponentGoalX(0), H / 2 + (ball.owner.y - H / 2) * 0.35, power);
}
function shootAt(tx, ty, power) {
  if (state !== 'playing' || !ball.owner || ball.owner.team !== 0) return;
  const from = ball.owner;
  const dx = tx - ball.x, dy = ty - ball.y, d = Math.hypot(dx, dy) || 1;
  const err = (rng() - 0.5) * 26;
  const ang = Math.atan2(dy, dx) + (err / d);
  ball.owner = null;
  ball.vx = Math.cos(ang) * power; ball.vy = Math.sin(ang) * power;
  ball.lastTouch = 0;
  stats.shots[0]++;
  // On target? does the line cross the goal mouth?
  const gx = opponentGoalX(0);
  if (Math.sign(gx - ball.x) === Math.sign(Math.cos(ang))) {
    const tHit = (gx - ball.x) / Math.cos(ang);
    const yHit = ball.y + Math.sin(ang) * tHit;
    if (Math.abs(yHit - H / 2) < GOAL_HALF) stats.onTarget[0]++;
  }
  sfxKick();
}
function tryTackle(defender) {
  if (!ball.owner || ball.owner.team === defender.team || defender.tackleCd > 0) return;
  const carrier = ball.owner;
  const d = Math.hypot(defender.x - carrier.x, defender.y - carrier.y);
  if (d > 30) return;
  defender.tackleCd = 0.9;
  if (rng() < 0.55) {
    // Steal: ball pops loose toward the tackler's goal side.
    const popA = Math.atan2(defender.y - carrier.y, defender.x - carrier.x);
    ball.owner = null;
    ball.vx = Math.cos(popA) * 190; ball.vy = Math.sin(popA) * 190;
    ball.lastTouch = defender.team;
    carrier.stun = 0.25;
    sfxKick();
  } else {
    defender.stun = 0.3; // mistimed tackle: tackler stumbles
  }
}

/* ---------- movement helpers ---------- */
function clampToPitch(p) {
  p.x = Math.max(PITCH.x0 + PLAYER_R, Math.min(PITCH.x1 - PLAYER_R, p.x));
  p.y = Math.max(PITCH.y0 + PLAYER_R, Math.min(PITCH.y1 - PLAYER_R, p.y));
}
function movePlayer(p, tx, ty, speedMul, dt) {
  const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy);
  if (d < 4) { p.vx *= 0.8; p.vy *= 0.8; return; }
  const sp = p.speed * (speedMul || 1);
  const want = Math.min(sp, d * 6);
  p.vx += ((dx / d) * want - p.vx) * Math.min(1, dt * 10);
  p.vy += ((dy / d) * want - p.vy) * Math.min(1, dt * 10);
  p.face = Math.atan2(p.vy, p.vx);
}
function separatePlayers() {
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i], b = players[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy), min = PLAYER_R * 2 - 2;
      if (d > 0.01 && d < min) {
        const push = (min - d) / 2, nx = dx / d, ny = dy / d;
        a.x -= nx * push; a.y -= ny * push;
        b.x += nx * push; b.y += ny * push;
      }
    }
  }
}

/* ---------- AI ---------- */
function aiThink(p, dt) {
  const d = DIFFS[difficulty];
  const myGoal = ownGoalX(p.team), oppGoal = opponentGoalX(p.team);
  const hasBall = ball.owner === p;
  const myTeamHasBall = ball.owner && ball.owner.team === p.team;
  const ballLoose = !ball.owner;
  const ballDist = Math.hypot(ball.x - p.x, ball.y - p.y);

  if (p.role === 'GK') {
    // Goalkeeper: hold the line, track the ball, dive at danger, collect loose balls.
    const guardX = myGoal + (p.team === 0 ? 34 : -34);
    let tx = guardX, ty = H / 2 + (ball.y - H / 2) * 0.45;
    const danger = Math.abs(ball.x - myGoal) < 190 && Math.abs(ball.vx) > 120 &&
      Math.sign(ball.vx) === (p.team === 0 ? -1 : 1);
    if (danger && p.dive <= 0) {
      p.dive = 0.45; p.diveVx = (ball.x - p.x) * 4.2; p.diveVy = (ball.y - p.y) * 4.2;
    }
    if (ballLoose && ballDist < 130 && Math.abs(ball.x - myGoal) < 170) { tx = ball.x; ty = ball.y; }
    if (p.dive > 0) { p.x += p.diveVx * dt; p.y += p.diveVy * dt; p.dive -= dt; }
    else movePlayer(p, tx, ty, 1, dt);
    return;
  }

  if (hasBall) {
    // Dribble upfield, shoot in range, pass when pressured.
    const distGoal = Math.hypot(oppGoal - p.x, H / 2 - p.y);
    const pressured = teamPlayers(1 - p.team).some((o) => Math.hypot(o.x - p.x, o.y - p.y) < 42);
    if (p.team === 1 && distGoal < 270 && rng() < d.cpuShot * dt * 3) {
      cpuShoot(p, d);
      return;
    }
    if (pressured && rng() < 0.5 * dt * 8) { cpuPass(p); return; }
    const tx = oppGoal + (p.team === 0 ? -40 : 40);
    const ty = H / 2 + Math.sin((p.x + p.y) * 0.01) * 60;
    movePlayer(p, tx, ty, 0.92, dt);
    return;
  }

  if (myTeamHasBall) {
    // Support: push into space ahead of the ball, keep shape.
    const dir = p.team === 0 ? 1 : -1;
    const tx = p.hx + dir * 90 + (ball.x - W / 2) * 0.25;
    const ty = p.hy + (ball.y - H / 2) * 0.35;
    movePlayer(p, tx, ty, 0.85, dt);
    return;
  }

  // Defending: nearest presses, second covers, rest hold shape.
  const mates = teamPlayers(p.team).filter((q) => q.role !== 'GK');
  const sorted = mates.slice().sort((a, b) =>
    Math.hypot(a.x - ball.x, a.y - ball.y) - Math.hypot(b.x - ball.x, b.y - ball.y));
  const rank = sorted.indexOf(p);
  if (rank === 0) {
    movePlayer(p, ball.x, ball.y, d.cpuSpeed, dt);
    if (ball.owner) tryTackle(p);
  } else if (rank === 1) {
    const gx = myGoal + (p.team === 0 ? 120 : -120);
    movePlayer(p, (ball.x + gx) / 2, (ball.y + H / 2) / 2, 0.9, dt);
  } else {
    const dir = p.team === 0 ? 1 : -1;
    movePlayer(p, p.hx + dir * 40, p.hy + (ball.y - H / 2) * 0.2, 0.8, dt);
  }
}
function cpuShoot(p, d) {
  const gx = opponentGoalX(p.team);
  const aimY = H / 2 + (rng() - 0.5) * (GOAL_HALF * 2 - 30);
  const dx = gx - ball.x, dy = aimY - ball.y, dist = Math.hypot(dx, dy) || 1;
  const err = (rng() - 0.5) * d.cpuErr;
  const ang = Math.atan2(dy, dx) + (err / dist);
  const power = 560 + rng() * 190;
  ball.owner = null;
  ball.vx = Math.cos(ang) * power; ball.vy = Math.sin(ang) * power;
  ball.lastTouch = p.team;
  stats.shots[p.team]++;
  const tHit = (gx - ball.x) / Math.cos(ang);
  const yHit = ball.y + Math.sin(ang) * tHit;
  if (Math.abs(yHit - H / 2) < GOAL_HALF) stats.onTarget[p.team]++;
  sfxKick();
}
function cpuPass(p) {
  const mates = teamPlayers(p.team).filter((q) => q !== p && q.role !== 'GK');
  if (!mates.length) return;
  const m = mates[Math.floor(rng() * mates.length)];
  const dx = m.x - ball.x, dy = m.y - ball.y, dist = Math.hypot(dx, dy) || 1;
  ball.owner = null;
  ball.vx = (dx / dist) * 520; ball.vy = (dy / dist) * 520;
  ball.lastTouch = p.team;
  sfxKick();
}

/* ---------- human control ---------- */
let demoMode = false; // scripted scenes drive the human's player with a simple bot
function demoMove(p, dt) {
  // Stand-in for a human: dribble upfield and shoot, chase when defending.
  if (ball.owner === p) {
    const distGoal = Math.hypot(PITCH.x1 - p.x, H / 2 - p.y);
    if (distGoal < 250 && rng() < dt * 2.5) { shootAt(PITCH.x1, H / 2 + (rng() - 0.5) * 90, 640); return; }
    movePlayer(p, PITCH.x1 - 30, H / 2 + Math.sin(p.x * 0.01) * 70, 0.95, dt);
  } else if (ball.owner && ball.owner.team === 1) {
    movePlayer(p, ball.x, ball.y, 1.0, dt);
  } else {
    movePlayer(p, p.hx + 60, p.hy, 0.85, dt);
  }
}
function humanMove(p, dt) {
  let ix = 0, iy = 0;
  if (keys['w'] || keys['arrowup']) iy -= 1;
  if (keys['s'] || keys['arrowdown']) iy += 1;
  if (keys['a'] || keys['arrowleft']) ix -= 1;
  if (keys['d'] || keys['arrowright']) ix += 1;
  const sprint = keys['shift'] ? 1.35 : 1;
  const carrying = ball.owner === p;
  const mul = (carrying ? 0.88 : 1) * sprint;
  if (ix || iy) {
    const len = Math.hypot(ix, iy);
    const sp = p.speed * mul;
    p.vx += ((ix / len) * sp - p.vx) * Math.min(1, dt * 12);
    p.vy += ((iy / len) * sp - p.vy) * Math.min(1, dt * 12);
    p.face = Math.atan2(iy, ix);
  } else {
    p.vx *= 0.82; p.vy *= 0.82;
  }
  // Tackle with Space tap handled by keydown? Space is shoot; tackle is automatic
  // when the human (not carrying) runs into the carrier — handled in update().
}

/* ---------- ball physics ---------- */
function updateBall(dt) {
  if (ball.owner) {
    const o = ball.owner;
    const bx = o.x + Math.cos(o.face) * (PLAYER_R + 5);
    const by = o.y + Math.sin(o.face) * (PLAYER_R + 5);
    ball.x += (bx - ball.x) * Math.min(1, dt * 18);
    ball.y += (by - ball.y) * Math.min(1, dt * 18);
    ball.vx = 0; ball.vy = 0;
    return;
  }
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt;
  const fr = Math.pow(0.35, dt); // rolling friction
  ball.vx *= fr; ball.vy *= fr;
  if (Math.hypot(ball.vx, ball.vy) < 12) { ball.vx = 0; ball.vy = 0; }

  // Top / bottom walls: bounce (arcade rules, keeps the game flowing).
  if (ball.y < PITCH.y0 + BALL_R) { ball.y = PITCH.y0 + BALL_R; ball.vy = Math.abs(ball.vy) * 0.6; }
  if (ball.y > PITCH.y1 - BALL_R) { ball.y = PITCH.y1 - BALL_R; ball.vy = -Math.abs(ball.vy) * 0.6; }

  // Goal lines.
  const inMouth = Math.abs(ball.y - H / 2) < GOAL_HALF;
  if (ball.x < PITCH.x0 - GOAL_DEPTH) {
    if (inMouth) goalScored(1); // away scores in the left goal
    else { ball.x = PITCH.x0 - GOAL_DEPTH; ball.vx = Math.abs(ball.vx) * 0.6; }
  }
  if (ball.x > PITCH.x1 + GOAL_DEPTH) {
    if (inMouth) goalScored(0);
    else { ball.x = PITCH.x1 + GOAL_DEPTH; ball.vx = -Math.abs(ball.vx) * 0.6; }
  }

  // Pickups: the NEAREST player claims a loose ball that is slow enough.
  // (Nearest wins — checking in array order would hand every 50/50 to Azure.)
  if (!ball.owner && state === 'playing') {
    const speed = Math.hypot(ball.vx, ball.vy);
    let best = null, bestD = Infinity;
    for (const p of players) {
      const d = Math.hypot(p.x - ball.x, p.y - ball.y);
      if (d < PLAYER_R + BALL_R + 3 && d < bestD) {
        if (speed < 620 || p.role === 'GK') { best = p; bestD = d; }
      }
    }
    if (best) {
      if (best.role === 'GK' && speed >= 620 && ball.lastTouch !== best.team) stats.saves[best.team]++;
      ball.owner = best;
      ball.lastTouch = best.team;
      ball.vx = 0; ball.vy = 0;
    }
  }
}

/* ---------- main update ---------- */
function update(dt) {
  if (state === 'menu') {
    // Attract mode: both teams AI, ball in play behind the menu overlay.
    for (const p of players) {
      if (p.stun > 0) { p.stun -= dt; continue; }
      aiThink(p, dt);
    }
    stepPlayers(dt);
    updateBall(dt);
    return;
  }
  if (state === 'goal') {
    goalTimer -= dt;
    for (const pt of particles) { pt.life -= dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 300 * dt; }
    particles = particles.filter((pt) => pt.life > 0);
    stepPlayers(dt);
    if (goalTimer <= 0) {
      goalBannerEl.classList.add('hidden');
      resetPositions(concededTeam); // the team that conceded kicks off
      state = 'playing';
      kickoffFlash = 1.2; kickoffFlashText = 'KICK OFF!';
    }
    return;
  }
  if (state !== 'playing') return;

  clock -= dt;
  if (clock <= 0) { clock = 0; updateHUD(); endMatch(); return; }

  // Possession clock.
  if (ball.owner) stats.possTime[ball.owner.team] += dt;

  // Human + AI.
  updateControlled();
  for (const p of players) {
    if (p.tackleCd > 0) p.tackleCd -= dt;
    if (p.stun > 0) { p.stun -= dt; p.vx *= 0.9; p.vy *= 0.9; continue; }
    if (p === controlled) { if (demoMode) demoMove(p, dt); else humanMove(p, dt); }
    else aiThink(p, dt);
  }
  // Human tackle: running into the carrier steals a chunk of the time.
  if (controlled && ball.owner && ball.owner.team === 1) {
    const d = Math.hypot(controlled.x - ball.owner.x, controlled.y - ball.owner.y);
    if (d < 28) tryTackle(controlled);
  }
  stepPlayers(dt);
  updateBall(dt);
  for (const pt of particles) { pt.life -= dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 300 * dt; }
  particles = particles.filter((pt) => pt.life > 0);
  if (kickoffFlash > 0) kickoffFlash -= dt;
  updateHUD();
}
function stepPlayers(dt) {
  for (const p of players) {
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    clampToPitch(p);
    if (p.role === 'GK') {
      const gx = ownGoalX(p.team);
      p.x = Math.max(Math.min(p.x, gx + (p.team === 0 ? 70 : 0)), gx - (p.team === 1 ? 70 : 0));
    }
  }
  separatePlayers();
}

/* ---------- rendering ---------- */
function drawPitch() {
  // Mow stripes.
  const stripeW = (PITCH.x1 - PITCH.x0) / 12;
  for (let i = 0; i < 12; i++) {
    ctx.fillStyle = i % 2 ? '#2c8a49' : '#34a356';
    ctx.fillRect(PITCH.x0 + i * stripeW, PITCH.y0, stripeW + 1, PITCH.y1 - PITCH.y0);
  }
  // Surround + goals (behind the line).
  ctx.fillStyle = '#1d6b38';
  ctx.fillRect(0, 0, W, PITCH.y0); ctx.fillRect(0, PITCH.y1, W, H - PITCH.y1);
  ctx.fillRect(0, PITCH.y0, PITCH.x0, PITCH.y1 - PITCH.y0);
  ctx.fillRect(PITCH.x1, PITCH.y0, W - PITCH.x1, PITCH.y1 - PITCH.y0);
  // Redraw pitch over the surround edges for crisp lines.
  ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 3;
  ctx.strokeRect(PITCH.x0, PITCH.y0, PITCH.x1 - PITCH.x0, PITCH.y1 - PITCH.y0);
  // Halfway line + centre circle + spot.
  ctx.beginPath(); ctx.moveTo(W / 2, PITCH.y0); ctx.lineTo(W / 2, PITCH.y1); ctx.stroke();
  ctx.beginPath(); ctx.arc(W / 2, H / 2, 62, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(W / 2, H / 2, 4, 0, Math.PI * 2); ctx.fill();
  // Penalty boxes + six-yard boxes + spots.
  for (const s of [0, 1]) {
    const gx = s === 0 ? PITCH.x0 : PITCH.x1;
    const dir = s === 0 ? 1 : -1;
    ctx.strokeRect(gx, H / 2 - 120, dir * 120, 240);
    ctx.strokeRect(gx, H / 2 - 62, dir * 52, 124);
    ctx.beginPath(); ctx.arc(gx + dir * 84, H / 2, 4, 0, Math.PI * 2); ctx.fill();
    // Corner arcs.
    const cx = s === 0 ? PITCH.x0 : PITCH.x1;
    ctx.beginPath(); ctx.arc(cx, PITCH.y0, 14, s === 0 ? 0 : Math.PI / 2, s === 0 ? Math.PI / 2 : Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, PITCH.y1, 14, s === 0 ? -Math.PI / 2 : Math.PI, s === 0 ? 0 : Math.PI * 1.5); ctx.stroke();
  }
  // Goals: white frame + net.
  for (const s of [0, 1]) {
    const gx = s === 0 ? PITCH.x0 : PITCH.x1;
    const dir = s === 0 ? -1 : 1;
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    ctx.fillRect(gx + (dir < 0 ? -GOAL_DEPTH : 0), H / 2 - GOAL_HALF, GOAL_DEPTH, GOAL_HALF * 2);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 4;
    ctx.strokeRect(gx + (dir < 0 ? -GOAL_DEPTH : 0), H / 2 - GOAL_HALF, GOAL_DEPTH, GOAL_HALF * 2);
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = H / 2 - GOAL_HALF + (GOAL_HALF * 2 * i) / 4;
      ctx.beginPath(); ctx.moveTo(gx + (dir < 0 ? -GOAL_DEPTH : 0), y); ctx.lineTo(gx + (dir < 0 ? 0 : GOAL_DEPTH), y); ctx.stroke();
    }
  }
}
function drawPlayers() {
  for (const p of players) {
    const isCtrl = p === controlled && state === 'playing';
    // Shadow.
    ctx.fillStyle = 'rgba(0,0,0,.28)';
    ctx.beginPath(); ctx.ellipse(p.x + 2, p.y + 4, PLAYER_R, PLAYER_R * 0.55, 0, 0, Math.PI * 2); ctx.fill();
    // Controlled ring + marker.
    if (isCtrl) {
      ctx.strokeStyle = '#ffd640'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 5, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#ffd640';
      ctx.beginPath(); ctx.moveTo(p.x, p.y - PLAYER_R - 16); ctx.lineTo(p.x - 7, p.y - PLAYER_R - 26); ctx.lineTo(p.x + 7, p.y - PLAYER_R - 26); ctx.closePath(); ctx.fill();
      ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('YOU', p.x, p.y - PLAYER_R - 30);
    }
    // Body.
    const grad = ctx.createRadialGradient(p.x - 5, p.y - 6, 3, p.x, p.y, PLAYER_R);
    const base = p.team === 0 ? '#3b8bf0' : '#ef4444';
    const dark = p.team === 0 ? '#1d5cb8' : '#b91c1c';
    grad.addColorStop(0, base); grad.addColorStop(1, dark);
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.stroke();
    // Number.
    ctx.fillStyle = '#fff'; ctx.font = 'bold 13px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(p.num), p.x, p.y + 0.5);
    // GK gloves tag.
    if (p.role === 'GK') {
      ctx.font = 'bold 9px sans-serif';
      ctx.fillText('GK', p.x, p.y + PLAYER_R + 11);
    }
  }
}
function drawBall() {
  ctx.fillStyle = 'rgba(0,0,0,.3)';
  ctx.beginPath(); ctx.ellipse(ball.x + 2, ball.y + 4, BALL_R + 1, (BALL_R + 1) * 0.55, 0, 0, Math.PI * 2); ctx.fill();
  const g = ctx.createRadialGradient(ball.x - 2, ball.y - 3, 1, ball.x, ball.y, BALL_R);
  g.addColorStop(0, '#ffffff'); g.addColorStop(1, '#cbd5e1');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#334155'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.arc(ball.x, ball.y, BALL_R, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#1e293b';
  ctx.beginPath(); ctx.arc(ball.x - 1.5, ball.y - 1, 2.2, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(ball.x + 2.5, ball.y + 2, 1.6, 0, Math.PI * 2); ctx.fill();
}
function drawParticles() {
  for (const pt of particles) {
    ctx.globalAlpha = Math.max(0, pt.life);
    ctx.fillStyle = pt.color;
    ctx.fillRect(pt.x - pt.size / 2, pt.y - pt.size / 2, pt.size, pt.size);
  }
  ctx.globalAlpha = 1;
}
function drawFlash() {
  if (kickoffFlash > 0 && (state === 'playing')) {
    ctx.globalAlpha = Math.min(1, kickoffFlash);
    ctx.font = '900 44px sans-serif'; ctx.textAlign = 'center';
    ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 12;
    ctx.fillText(kickoffFlashText, W / 2, H / 2 - 90);
    ctx.shadowBlur = 0; ctx.globalAlpha = 1;
  }
  if (chargeStart && state === 'playing' && ball.owner && ball.owner.team === 0) {
    const held = Math.min(1, (performance.now() - chargeStart) / 800);
    const bw = 180;
    ctx.fillStyle = 'rgba(0,0,0,.55)';
    ctx.fillRect(W / 2 - bw / 2 - 4, H - 34, bw + 8, 16);
    ctx.fillStyle = held < 0.66 ? '#ffd640' : '#ff5a3c';
    ctx.fillRect(W / 2 - bw / 2, H - 30, bw * held, 8);
    ctx.font = 'bold 11px sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#fff';
    ctx.fillText('SHOT POWER', W / 2, H - 40);
  }
}
function render() {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#2f8f4e';
  ctx.fillRect(0, 0, W, H);
  drawPitch();
  drawPlayers();
  drawBall();
  drawParticles();
  drawFlash();
}

/* ---------- scripted scenes (for screenshots & testing) ---------- */
const params = new URLSearchParams(location.search);
function simulate(seconds, driver) {
  // Step the engine synchronously at fixed dt. `driver` may inject input each step.
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    if (driver) driver(i * DT);
    update(DT);
    if (state === 'fulltime') break;
  }
}
function applyScene() {
  const scene = params.get('scene');
  if (!scene) return;
  matchSeed = 20261208;
  demoMode = true;
  difficulty = 1;
  if (scene === 'play') {
    startMatch();
    simulate(18);
    if (state !== 'playing') { startMatch(); simulate(10); }
  } else if (scene === 'goal') {
    startMatch();
    // The demo bot attacks; keep playing until AZURE scores (cap 120s of sim).
    // A Crimson goal just runs its celebration out and play resumes.
    let t = 0;
    while (score[0] === 0 && t < 120) {
      update(DT); t += DT;
      if (state === 'fulltime') startMatch();
    }
    if (score[0] === 0) {
      // Fallback: place the ball close to the line, off the keeper's line,
      // and smash it in faster than anyone can react.
      if (state !== 'playing') startMatch();
      ball.owner = null;
      ball.x = PITCH.x1 - 30; ball.y = H / 2 + 58; ball.vx = 900; ball.vy = 0;
      ball.lastTouch = 0;
      stats.shots[0]++; stats.onTarget[0]++;
      simulate(1.5);
    }
  } else if (scene === 'fulltime') {
    startMatch();
    simulate(MATCH_SECONDS + 5);
    if (state !== 'fulltime') { clock = 0.05; simulate(1); }
  }
}

/* ---------- self-test (?selftest=1) ---------- */
function runSelfTest() {
  const out = { checks: {}, pass: true };
  const check = (name, ok, detail) => {
    out.checks[name] = { ok: !!ok, detail: detail || '' };
    if (!ok) out.pass = false;
  };
  try {
    // 1. Boot state.
    check('boot', state === 'menu' && players.length === 10, 'state=' + state + ' players=' + players.length);
    // 2. Start a match.
    startMatch();
    check('start', state === 'playing' && ball.owner && ball.owner.team === 0, 'state=' + state);
    // 3. Human movement changes position.
    const px0 = controlled.x, py0 = controlled.y;
    keys['d'] = true; keys['s'] = true;
    simulate(1.0);
    keys['d'] = false; keys['s'] = false;
    check('move', Math.hypot(controlled.x - px0, controlled.y - py0) > 40,
      'moved=' + Math.hypot(controlled.x - px0, controlled.y - py0).toFixed(1) + 'px');
    // 4. Shooting works: give the carrier the ball and shoot.
    const carrier = controlled;
    ball.owner = carrier; ball.x = carrier.x; ball.y = carrier.y;
    const shotsBefore = stats.shots[0];
    shootAt(PITCH.x1, H / 2, 700);
    check('shoot', stats.shots[0] === shotsBefore + 1 && Math.hypot(ball.vx, ball.vy) > 500,
      'shots=' + stats.shots[0] + ' ballSpeed=' + Math.hypot(ball.vx, ball.vy).toFixed(0));
    // 5. A goal registers.
    const scoreBefore = score[0];
    ball.owner = null; ball.x = PITCH.x1 - 40; ball.y = H / 2; ball.vx = 700; ball.vy = 0; ball.lastTouch = 0;
    simulate(1.0);
    check('goal', score[0] === scoreBefore + 1 && (state === 'goal' || state === 'playing'),
      'score=' + score[0] + ' state=' + state);
    simulate(3.0); // celebration + kickoff reset
    check('kickoff', state === 'playing' && ball.owner !== null, 'state=' + state);
    // 6. Passing works.
    ball.owner = teamPlayers(0).find((p) => p.role === 'MF');
    const ownerBefore = ball.owner;
    tryPass();
    check('pass', ball.owner === null && Math.hypot(ball.vx, ball.vy) > 400,
      'ballSpeed=' + Math.hypot(ball.vx, ball.vy).toFixed(0));
    simulate(1.2);
    // 7. The match can end.
    clock = 0.5;
    simulate(1.5);
    check('fulltime', state === 'fulltime' && !ftEl.classList.contains('hidden'),
      'state=' + state);
    check('stats', stats.shots[0] + stats.shots[1] > 0, 'shotsH=' + stats.shots[0]);
    // 8. The canvas actually drew something.
    render();
    const data = ctx.getImageData(0, 0, W, H).data;
    const colors = new Set();
    for (let i = 0; i < data.length; i += 401 * 4) colors.add(data[i] + ',' + data[i + 1] + ',' + data[i + 2]);
    check('canvas', colors.size > 12, 'distinctColors~' + colors.size);
    // 9. Pause/resume.
    startMatch();
    togglePause();
    const pausedOk = state === 'paused';
    togglePause();
    check('pause', pausedOk && state === 'playing', 'state=' + state);
  } catch (err) {
    out.error = String(err && err.stack || err);
    out.pass = false;
  }
  el('selftest-result').textContent = JSON.stringify(out);
  console.log('SELFTEST ' + JSON.stringify(out));
  return out;
}

/* ---------- boot ---------- */
makePlayers();
resetPositions(0);
state = 'menu';
menuEl.classList.remove('hidden');
el('startBtn').addEventListener('click', () => startMatch());
el('againBtn').addEventListener('click', () => startMatch());
el('menuBtn').addEventListener('click', () => {
  ftEl.classList.add('hidden');
  menuEl.classList.remove('hidden');
  state = 'menu';
  makePlayers(); resetPositions(0); state = 'menu';
  score = [0, 0]; clock = MATCH_SECONDS; stats = freshStats(); updateHUD();
});
el('resumeBtn').addEventListener('click', () => togglePause());
document.querySelectorAll('#diffRow .diff').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#diffRow .diff').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    difficulty = parseInt(btn.dataset.diff, 10);
  });
});

applyScene();
if (params.get('selftest') === '1') runSelfTest();

let last = performance.now(), acc = 0;
function frame(now) {
  const elapsed = Math.min(0.25, (now - last) / 1000);
  last = now;
  acc += elapsed;
  while (acc >= DT) { update(DT); acc -= DT; }
  render();
  requestAnimationFrame(frame);
}
updateHUD();
requestAnimationFrame(frame);


