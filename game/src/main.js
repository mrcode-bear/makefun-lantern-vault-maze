// Lantern of the Sunken Vault — an original timed maze game.
//
// You are the last lamplighter of a drowned vault. Each depth is a fresh maze:
// carry your lantern through the dark (the chart at right fills in as you go),
// gather the three sun shards that unseal the gate, keep clear of the cold
// wisps that steal five seconds at a touch, and get out. Every run is timed
// and counted — seconds, steps, shards, charted stone — across three depths.
//
// Controls: WASD / arrows to walk, Shift to dash, click a charted corridor to
// walk there, P pause, M sound, R restart the depth. No network, no assets:
// every stone, spark and note is drawn or synthesised by this code.

import {
  NORTH, EAST, SOUTH, WEST,
  mulberry32, generateMaze, hasWall, neighbours,
  distancesFrom, findPath, farthestCell, placeShards,
} from './maze.js';
import { VaultAudio } from './audio.js';

const W = 1280;
const H = 480;
const MAZE_W = 900; // the maze owns the left of the canvas; the chart the right
const PANEL_X = MAZE_W;
const PANEL_W = W - PANEL_X;

const DEPTHS = [
  { name: 'Depth I — The Shallows', cols: 25, rows: 13, wisps: 2, shards: 3, par: 75 },
  { name: 'Depth II — The Drowned Halls', cols: 30, rows: 16, wisps: 3, shards: 3, par: 110 },
  { name: 'Depth III — The Sunken Heart', cols: 36, rows: 19, wisps: 4, shards: 3, par: 150 },
];

const COL = {
  bg: '#07120e',
  floorA: '#1c4a38',
  floorB: '#17402f',
  floorDimA: '#143529',
  floorDimB: '#112e23',
  floorDark: '#081711',
  wall: '#2e6b57',
  wallTop: '#4fae8a',
  wallSide: '#1d4638',
  gold: '#f2c14e',
  goldBright: '#ffe9a8',
  teal: '#37d0b0',
  ink: '#e8f0e4',
  dim: '#9db8a4',
  faint: '#5f7d6a',
  panel: '#0d1a17',
  panelEdge: '#2b4a3e',
  wisp: '#a8d8ff',
  danger: '#ff8a7a',
};

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const audio = new VaultAudio();

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot'); // title | play | deep | win — stills for the dossier
const SEED = Number(params.get('seed')) || (Date.now() % 1000000000);

const game = {
  mode: 'title', // title | playing | paused | clear | victory
  seed: SEED,
  depthIndex: 0,
  depth: null,
  time: 0, // seconds on this depth, penalties included
  totalTime: 0,
  totalSteps: 0,
  score: 0,
  started: false, // the clock waits for your first step
  message: '',
  messageUntil: 0,
  buttons: [],
  hoverCell: null,
  clock: 0, // animation clock, seconds
  best: loadBest(),
  muted: false,
  showHelp: false,
};

function loadBest() {
  try {
    const raw = localStorage.getItem('lantern-vault-best');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveBest() {
  try {
    localStorage.setItem('lantern-vault-best', JSON.stringify(game.best));
  } catch {
    /* private mode: the vault keeps no records, and that is fine */
  }
}

export function formatTime(seconds) {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest < 10 ? '0' : ''}${rest.toFixed(1)}`;
}

/** Small deterministic hash for stone-by-stone decoration. */
function cellHash(x, y, salt = 0) {
  let h = (x * 374761393 + y * 668265263 + salt * 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Building a depth
// ---------------------------------------------------------------------------

function buildDepth(index) {
  const spec = DEPTHS[index];
  const rng = mulberry32(game.seed + index * 1013904223);
  const maze = generateMaze(spec.cols, spec.rows, rng, 0.09);
  const start = [0, Math.floor(spec.rows / 2)];
  const { cell: gate, distance: gateDistance } = farthestCell(maze, start[0], start[1]);
  const shardCells = placeShards(maze, start, gate, spec.shards, rng);
  const tile = Math.min(MAZE_W / spec.cols, H / spec.rows);
  const ox = (MAZE_W - tile * spec.cols) / 2;
  const oy = (H - tile * spec.rows) / 2;

  const depth = {
    spec,
    maze,
    tile,
    ox,
    oy,
    start,
    gate,
    gateDistance,
    shards: shardCells.map(([x, y], i) => ({ x, y, taken: false, phase: i * 2.1 })),
    explored: new Uint8Array(spec.cols * spec.rows),
    exploredCount: 0,
    wallRects: [],
    wisps: [],
    particles: [],
    floaters: [],
    steps: 0,
    bumps: 0,
    wispHits: 0,
    gateOpen: false,
    player: {
      x: ox + (start[0] + 0.5) * tile,
      y: oy + (start[1] + 0.5) * tile,
      vx: 0,
      vy: 0,
      facing: 1,
      cellX: start[0],
      cellY: start[1],
      invulnUntil: 0,
      stamina: 1,
      walkPhase: 0,
      path: null,
      pathIndex: 0,
    },
  };
  depth.wallRects = buildWallRects(depth);
  depth.wisps = spawnWisps(depth, spec.wisps, rng);
  revealAround(depth, start[0], start[1], 3);
  return depth;
}

/** Every standing wall as a collision rectangle, thickness centred on the seam. */
function buildWallRects(depth) {
  const { maze, tile, ox, oy } = depth;
  const t = Math.max(5, tile * 0.18);
  const rects = [];
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      const px = ox + x * tile;
      const py = oy + y * tile;
      if (hasWall(maze, x, y, NORTH)) rects.push({ x: px - t / 2, y: py - t / 2, w: tile + t, h: t, horiz: true, cx: x, cy: y });
      if (hasWall(maze, x, y, WEST)) rects.push({ x: px - t / 2, y: py - t / 2, w: t, h: tile + t, horiz: false, cx: x, cy: y });
      if (x === maze.cols - 1 && hasWall(maze, x, y, EAST)) rects.push({ x: px + tile - t / 2, y: py - t / 2, w: t, h: tile + t, horiz: false, cx: x, cy: y });
      if (y === maze.rows - 1 && hasWall(maze, x, y, SOUTH)) rects.push({ x: px - t / 2, y: py + tile - t / 2, w: tile + t, h: t, horiz: true, cx: x, cy: y });
    }
  }
  return rects;
}

function spawnWisps(depth, count, rng) {
  const { maze, tile, ox, oy, start, gate } = depth;
  const dist = distancesFrom(maze, start[0], start[1]);
  const far = [];
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      if (dist[y * maze.cols + x] >= 12 && !(x === gate[0] && y === gate[1])) far.push([x, y]);
    }
  }
  const wisps = [];
  for (let i = 0; i < count && far.length > 0; i++) {
    const [cx, cy] = far[Math.floor(rng() * far.length)];
    wisps.push({
      x: ox + (cx + 0.5) * tile,
      y: oy + (cy + 0.5) * tile,
      cellX: cx,
      cellY: cy,
      targetX: cx,
      targetY: cy,
      speed: tile * (2.5 + rng() * 0.5),
      phase: rng() * Math.PI * 2,
      repathAt: 0,
      trail: [],
    });
  }
  return wisps;
}

function cellCenter(depth, cx, cy) {
  return [depth.ox + (cx + 0.5) * depth.tile, depth.oy + (cy + 0.5) * depth.tile];
}

function cellAt(depth, px, py) {
  const cx = Math.floor((px - depth.ox) / depth.tile);
  const cy = Math.floor((py - depth.oy) / depth.tile);
  if (cx < 0 || cy < 0 || cx >= depth.maze.cols || cy >= depth.maze.rows) return null;
  return [cx, cy];
}

/** The chart fills in: every cell the lantern light has touched is remembered. */
function revealAround(depth, cx, cy, radius) {
  const { maze } = depth;
  for (let y = Math.max(0, cy - radius); y <= Math.min(maze.rows - 1, cy + radius); y++) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(maze.cols - 1, cx + radius); x++) {
      if (Math.hypot(x - cx, y - cy) > radius + 0.4) continue;
      const i = y * maze.cols + x;
      if (!depth.explored[i]) {
        depth.explored[i] = 1;
        depth.exploredCount++;
      }
    }
  }
}

function startRun(fromDepth = 0) {
  game.depthIndex = fromDepth;
  game.totalTime = 0;
  game.totalSteps = 0;
  game.score = 0;
  startDepth(fromDepth);
}

function startDepth(index) {
  game.depthIndex = index;
  game.depthStartScore = game.score;
  game.depth = buildDepth(index);
  game.time = 0;
  game.started = false;
  game.mode = 'playing';
  say(`${DEPTHS[index].name} — find ${DEPTHS[index].shards} sun shards, then the gate.`);
}

/** Restarting a depth hands back the points it gave you: no shard farming. */
function restartDepth() {
  game.score = game.depthStartScore ?? game.score;
  startDepth(game.depthIndex);
}

function say(text, seconds = 4.5) {
  game.message = text;
  game.messageUntil = game.clock + seconds;
}

function shardsHeld(depth) {
  return depth.shards.filter((s) => s.taken).length;
}

function exploredPct(depth) {
  return Math.round((depth.exploredCount / (depth.maze.cols * depth.maze.rows)) * 100);
}

// ---------------------------------------------------------------------------
// Playing: movement, wisps, pickups, the gate
// ---------------------------------------------------------------------------

const keys = new Set();
let stepSoundAt = 0;

function update(dt) {
  const depth = game.depth;
  if (!depth) return;
  updateParticles(depth, dt);
  if (game.mode !== 'playing' || game.showHelp) return; // help holds the vault still

  const p = depth.player;
  const dashing = (keys.has('shift')) && p.stamina > 0.02;
  let mx = 0;
  let my = 0;
  if (keys.has('left')) mx -= 1;
  if (keys.has('right')) mx += 1;
  if (keys.has('up')) my -= 1;
  if (keys.has('down')) my += 1;

  if (mx !== 0 || my !== 0) {
    p.path = null; // hands on the lantern beat any clicked route
    const len = Math.hypot(mx, my);
    mx /= len;
    my /= len;
  } else if (p.path && p.pathIndex < p.path.length) {
    const [tx, ty] = cellCenter(depth, p.path[p.pathIndex][0], p.path[p.pathIndex][1]);
    const dx = tx - p.x;
    const dy = ty - p.y;
    const d = Math.hypot(dx, dy);
    if (d < depth.tile * 0.16) {
      p.pathIndex++;
      if (p.pathIndex >= p.path.length) p.path = null;
    } else {
      mx = dx / d;
      my = dy / d;
    }
  }

  const speed = depth.tile * (dashing && (mx || my) ? 7.6 : 4.7);
  if (dashing && (mx || my)) {
    p.stamina = Math.max(0, p.stamina - dt * 0.55);
    if (Math.random() < dt * 14) spawnParticle(depth, p.x, p.y + depth.tile * 0.3, 'dust');
  } else {
    p.stamina = Math.min(1, p.stamina + dt * 0.34);
  }

  if (mx !== 0 || my !== 0) {
    if (!game.started) game.started = true;
    const beforeX = p.x;
    const beforeY = p.y;
    moveWithCollision(depth, mx * speed * dt, my * speed * dt);
    const moved = Math.hypot(p.x - beforeX, p.y - beforeY);
    if (moved < speed * dt * 0.25 && game.clock - (p.lastBumpAt || -9) > 0.45) {
      p.lastBumpAt = game.clock;
      depth.bumps++;
      audio.bump();
    }
    if (mx !== 0) p.facing = mx > 0 ? 1 : -1;
    p.walkPhase += dt * (dashing ? 15 : 10);
    if (game.clock >= stepSoundAt) {
      stepSoundAt = game.clock + (dashing ? 0.21 : 0.31);
      audio.step(dashing);
    }
  }

  const cell = cellAt(depth, p.x, p.y);
  if (cell && (cell[0] !== p.cellX || cell[1] !== p.cellY)) {
    p.cellX = cell[0];
    p.cellY = cell[1];
    depth.steps++;
    revealAround(depth, cell[0], cell[1], 3);
  }

  if (game.started) game.time += dt;

  updateWisps(depth, dt);
  checkPickups(depth);
  checkGate(depth);
}

/** Circle against wall rectangles, resolved axis by axis so corners slide. */
function moveWithCollision(depth, dx, dy) {
  const p = depth.player;
  const r = depth.tile * 0.27;
  p.x += dx;
  resolveAxis(depth, r, 'x');
  p.y += dy;
  resolveAxis(depth, r, 'y');
  p.x = Math.max(depth.ox + r, Math.min(depth.ox + depth.maze.cols * depth.tile - r, p.x));
  p.y = Math.max(depth.oy + r, Math.min(depth.oy + depth.maze.rows * depth.tile - r, p.y));
}

function resolveAxis(depth, r, axis) {
  const p = depth.player;
  for (const rect of depth.wallRects) {
    if (p.x + r <= rect.x || p.x - r >= rect.x + rect.w) continue;
    if (p.y + r <= rect.y || p.y - r >= rect.y + rect.h) continue;
    const nearX = Math.max(rect.x, Math.min(p.x, rect.x + rect.w));
    const nearY = Math.max(rect.y, Math.min(p.y, rect.y + rect.h));
    const ddx = p.x - nearX;
    const ddy = p.y - nearY;
    const d2 = ddx * ddx + ddy * ddy;
    if (d2 >= r * r) continue;
    if (axis === 'x') {
      p.x = ddx >= 0 ? rect.x + rect.w + r : rect.x - r;
      if (d2 === 0) p.x = rect.x - r;
    } else {
      p.y = ddy >= 0 ? rect.y + rect.h + r : rect.y - r;
      if (d2 === 0) p.y = rect.y - r;
    }
  }
}

function updateWisps(depth, dt) {
  const p = depth.player;
  for (const wisp of depth.wisps) {
    const [tx, ty] = cellCenter(depth, wisp.targetX, wisp.targetY);
    const dx = tx - wisp.x;
    const dy = ty - wisp.y;
    const d = Math.hypot(dx, dy);
    if (d < depth.tile * 0.12) {
      wisp.cellX = wisp.targetX;
      wisp.cellY = wisp.targetY;
      chooseWispTarget(depth, wisp);
    } else {
      const step = Math.min(d, wisp.speed * dt);
      wisp.x += (dx / d) * step;
      wisp.y += (dy / d) * step;
    }
    wisp.trail.push([wisp.x, wisp.y]);
    if (wisp.trail.length > 16) wisp.trail.shift();

    const touching = Math.hypot(wisp.x - p.x, wisp.y - p.y) < depth.tile * 0.52;
    if (touching && game.clock >= p.invulnUntil && game.started) {
      p.invulnUntil = game.clock + 2.2;
      depth.wispHits++;
      game.time += 5;
      game.score = Math.max(0, game.score - 150);
      addFloater(depth, p.x, p.y - depth.tile * 0.7, '+5s  cold!', COL.danger);
      say('A cold wisp brushes past — five seconds, gone.');
      audio.wispHit();
      for (let i = 0; i < 16; i++) spawnParticle(depth, p.x, p.y, 'frost');
      // The wisp, spent, drifts back to the far dark.
      const dist = distancesFrom(depth.maze, p.cellX, p.cellY);
      let best = [wisp.cellX, wisp.cellY];
      let bestD = -1;
      for (let y = 0; y < depth.maze.rows; y++) {
        for (let x = 0; x < depth.maze.cols; x++) {
          if (dist[y * depth.maze.cols + x] > bestD) {
            bestD = dist[y * depth.maze.cols + x];
            best = [x, y];
          }
        }
      }
      [wisp.x, wisp.y] = cellCenter(depth, best[0], best[1]);
      wisp.cellX = wisp.targetX = best[0];
      wisp.cellY = wisp.targetY = best[1];
      wisp.trail = [];
    }
  }
}

/** Wisps drift at random, but if your lantern is near they lean toward it. */
function chooseWispTarget(depth, wisp) {
  const p = depth.player;
  const options = neighbours(depth.maze, wisp.cellX, wisp.cellY);
  if (options.length === 0) return;
  const distToPlayer = distancesFrom(depth.maze, p.cellX, p.cellY);
  const myDist = distToPlayer[wisp.cellY * depth.maze.cols + wisp.cellX];
  let choice;
  if (myDist >= 0 && myDist <= 6 && game.started && Math.random() < 0.82) {
    choice = options.reduce((a, b) =>
      distToPlayer[a[1] * depth.maze.cols + a[0]] <= distToPlayer[b[1] * depth.maze.cols + b[0]] ? a : b);
  } else {
    choice = options[Math.floor(Math.random() * options.length)];
  }
  wisp.targetX = choice[0];
  wisp.targetY = choice[1];
}

function checkPickups(depth) {
  const p = depth.player;
  for (const shard of depth.shards) {
    if (shard.taken) continue;
    const [sx, sy] = cellCenter(depth, shard.x, shard.y);
    if (Math.hypot(sx - p.x, sy - p.y) > depth.tile * 0.55) continue;
    shard.taken = true;
    const held = shardsHeld(depth);
    game.score += 300;
    addFloater(depth, sx, sy - depth.tile * 0.6, '+300', COL.goldBright);
    for (let i = 0; i < 26; i++) spawnParticle(depth, sx, sy, 'spark');
    if (held >= depth.spec.shards) {
      depth.gateOpen = true;
      say('The last shard clicks home. Somewhere, the gate grinds open — follow the light!');
      audio.gateOpen();
    } else {
      say(`Sun shard ${held} of ${depth.spec.shards}. The lantern burns brighter.`);
      audio.shard(held - 1);
    }
  }
}

function checkGate(depth) {
  const p = depth.player;
  if (p.cellX !== depth.gate[0] || p.cellY !== depth.gate[1]) return;
  if (!depth.gateOpen) {
    if (game.clock - (depth.gateWarnedAt || -9) > 3) {
      depth.gateWarnedAt = game.clock;
      say(`The gate is sealed: ${shardsHeld(depth)} of ${depth.spec.shards} sun shards set in its sockets.`);
      audio.bump();
    }
    return;
  }
  clearDepth(depth);
}

function clearDepth(depth) {
  const timeBonus = Math.max(0, Math.round((depth.spec.par - game.time) * 10));
  const chartBonus = exploredPct(depth) * 2;
  depth.result = {
    time: game.time,
    steps: depth.steps,
    bumps: depth.bumps,
    wispHits: depth.wispHits,
    charted: exploredPct(depth),
    timeBonus,
    chartBonus,
  };
  game.score += timeBonus + chartBonus;
  game.totalTime += game.time;
  game.totalSteps += depth.steps;
  if (game.depthIndex >= DEPTHS.length - 1) {
    game.mode = 'victory';
    game.grade = gradeFor(game.totalTime, game.score);
    if (!game.best || game.totalTime < game.best.time) {
      game.best = { time: game.totalTime, steps: game.totalSteps, score: game.score };
      saveBest();
    }
    audio.victory();
  } else {
    game.mode = 'clear';
    audio.clear();
  }
  for (let i = 0; i < 60; i++) {
    const [gx, gy] = cellCenter(depth, depth.gate[0], depth.gate[1]);
    spawnParticle(depth, gx, gy, 'spark');
  }
}

function gradeFor(totalTime, score) {
  const parTotal = DEPTHS.reduce((sum, d) => sum + d.par, 0);
  if (totalTime <= parTotal * 0.75 && score >= 4200) return 'S — Dawnkeeper';
  if (totalTime <= parTotal) return 'A — Lamplighter';
  if (totalTime <= parTotal * 1.45) return 'B — Wader of Halls';
  return 'C — Out, at last';
}

// ---------------------------------------------------------------------------
// Particles and floating text
// ---------------------------------------------------------------------------

function spawnParticle(depth, x, y, kind) {
  const angle = Math.random() * Math.PI * 2;
  const speed = kind === 'spark' ? 30 + Math.random() * 90 : 12 + Math.random() * 40;
  depth.particles.push({
    x, y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed - (kind === 'spark' ? 26 : 6),
    life: 0,
    maxLife: kind === 'dust' ? 0.7 : 0.9 + Math.random() * 0.6,
    kind,
    size: kind === 'spark' ? 2.4 : 3.4,
  });
  if (depth.particles.length > 420) depth.particles.splice(0, depth.particles.length - 420);
}

function addFloater(depth, x, y, text, color) {
  depth.floaters.push({ x, y, text, color, born: game.clock });
}

function updateParticles(depth, dt) {
  for (const pt of depth.particles) {
    pt.life += dt;
    pt.x += pt.vx * dt;
    pt.y += pt.vy * dt;
    pt.vy += (pt.kind === 'spark' ? -14 : 22) * dt;
    pt.vx *= 0.985;
  }
  depth.particles = depth.particles.filter((pt) => pt.life < pt.maxLife);
  depth.floaters = depth.floaters.filter((f) => game.clock - f.born < 1.6);
  // Motes drifting in the lantern light, and fireflies of dust at the gate.
  if (game.mode === 'playing' && Math.random() < dt * 7) {
    const p = depth.player;
    spawnParticle(depth, p.x + (Math.random() - 0.5) * depth.tile * 4, p.y + (Math.random() - 0.5) * depth.tile * 4, 'mote');
  }
}

// ---------------------------------------------------------------------------
// Drawing the vault
// ---------------------------------------------------------------------------

function draw() {
  game.buttons = [];
  ctx.fillStyle = COL.bg;
  ctx.fillRect(0, 0, W, H);
  const depth = game.depth;
  if (depth) {
    drawMaze(depth);
    drawPanel(depth);
  }
  if (game.mode === 'title') drawTitle();
  else if (game.mode === 'paused') drawPaused();
  else if (game.mode === 'clear') drawClear();
  else if (game.mode === 'victory') drawVictory();
  if (game.showHelp && game.mode === 'playing') drawHelp();
}

function lightAt(depth, cx, cy) {
  // 0 = unseen dark, 1 = charted memory, 2 = in the lantern's glow now.
  const p = depth.player;
  const d = Math.hypot(cx - p.cellX, cy - p.cellY);
  if (d <= 3.4) return 2;
  return depth.explored[cy * depth.maze.cols + cx] ? 1 : 0;
}

function drawMaze(depth) {
  const { maze, tile, ox, oy } = depth;
  // Water-dark backdrop with a slow sheen.
  const bg = ctx.createLinearGradient(0, 0, MAZE_W, H);
  bg.addColorStop(0, '#0a1f18');
  bg.addColorStop(0.55, '#071510');
  bg.addColorStop(1, '#0a1a20');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, MAZE_W, H);

  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      drawFloorCell(depth, x, y);
    }
  }
  drawClickedPath(depth);
  drawGate(depth);
  for (const shard of depth.shards) if (!shard.taken) drawShard(depth, shard);
  drawWalls(depth);
  for (const wisp of depth.wisps) drawWisp(depth, wisp);
  drawPlayer(depth);
  drawParticles(depth);
  drawLanternLight(depth);
  drawFloaters(depth);
  drawCompass(depth);
  drawMessage(depth);
}

function drawFloorCell(depth, x, y) {
  const { tile, ox, oy } = depth;
  const px = ox + x * tile;
  const py = oy + y * tile;
  const light = lightAt(depth, x, y);
  const checker = (x + y) % 2 === 0;
  if (light === 2) ctx.fillStyle = checker ? COL.floorA : COL.floorB;
  else if (light === 1) ctx.fillStyle = checker ? COL.floorDimA : COL.floorDimB;
  else ctx.fillStyle = COL.floorDark;
  ctx.fillRect(px, py, tile + 0.5, tile + 0.5);
  if (light === 0) return;

  const h1 = cellHash(x, y, depth.spec.cols);
  const h2 = cellHash(x, y, 77);
  ctx.save();
  ctx.globalAlpha = light === 2 ? 0.5 : 0.28;
  if (h1 < 0.16) {
    // A puddle of vault-water, catching the light.
    ctx.fillStyle = '#1d4d5c';
    ctx.beginPath();
    ctx.ellipse(px + tile * (0.3 + h2 * 0.4), py + tile * (0.35 + h1), tile * 0.3, tile * 0.16, h2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(168,216,255,0.35)';
    ctx.beginPath();
    ctx.ellipse(px + tile * (0.26 + h2 * 0.4), py + tile * (0.3 + h1), tile * 0.13, tile * 0.05, h2, 0, Math.PI * 2);
    ctx.fill();
  } else if (h1 < 0.3) {
    // Moss creeping over the flags.
    ctx.fillStyle = '#1e5c3a';
    for (let i = 0; i < 4; i++) {
      const mx = px + tile * cellHash(x, y, 100 + i);
      const my = py + tile * cellHash(x, y, 200 + i);
      ctx.beginPath();
      ctx.arc(mx, my, tile * (0.06 + cellHash(x, y, 300 + i) * 0.09), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (h1 < 0.36) {
    // A carved rune, older than the flood.
    ctx.strokeStyle = '#7fd8bd';
    ctx.lineWidth = 1.4;
    const cx = px + tile / 2;
    const cy = py + tile / 2;
    const r = tile * 0.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r * 0.8, cy + r * 0.7);
    ctx.lineTo(cx - r * 0.8, cy + r * 0.7);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.12, r * 0.22, 0, Math.PI * 2);
    ctx.stroke();
  }
  // Flagstone seams.
  ctx.globalAlpha = light === 2 ? 0.16 : 0.08;
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.strokeRect(px + 0.5, py + 0.5, tile - 1, tile - 1);
  ctx.restore();
}

function drawWalls(depth) {
  const { tile } = depth;
  for (const rect of depth.wallRects) {
    const light = Math.max(
      lightAt(depth, rect.cx, rect.cy),
      lightAt(depth, Math.min(depth.maze.cols - 1, rect.cx + (rect.horiz ? 0 : -1)), rect.cy),
      lightAt(depth, rect.cx, Math.min(depth.maze.rows - 1, rect.cy + (rect.horiz ? -1 : 0))),
    );
    ctx.save();
    if (light === 0) {
      ctx.globalAlpha = 0.24;
      ctx.fillStyle = COL.wall;
    } else if (light === 1) {
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = COL.wallSide;
    } else {
      ctx.globalAlpha = 1;
      ctx.fillStyle = COL.wall;
    }
    roundRect(rect.x, rect.y, rect.w, rect.h, Math.min(4, tile * 0.12));
    ctx.fill();
    if (light === 2) {
      // A lit top edge, so the stonework reads as raised blocks.
      ctx.fillStyle = COL.wallTop;
      if (rect.horiz) roundRect(rect.x, rect.y, rect.w, Math.max(2, rect.h * 0.38), 3);
      else roundRect(rect.x, rect.y, Math.max(2, rect.w * 0.38), rect.h, 3);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,233,168,0.10)';
      if (rect.horiz) ctx.fillRect(rect.x, rect.y + rect.h, rect.w, 3);
      else ctx.fillRect(rect.x + rect.w, rect.y, 3, rect.h);
    }
    ctx.restore();
  }
}

function roundRect(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawGate(depth) {
  const { tile } = depth;
  const [gx, gy] = cellCenter(depth, depth.gate[0], depth.gate[1]);
  const light = lightAt(depth, depth.gate[0], depth.gate[1]);
  const open = depth.gateOpen;
  const pulse = 0.5 + 0.5 * Math.sin(game.clock * 2.4);
  ctx.save();
  // The way out is worth finding: even uncharted, a faint beacon leaks out.
  const beacon = ctx.createRadialGradient(gx, gy, 2, gx, gy, tile * (open ? 3.2 : 1.7));
  beacon.addColorStop(0, open ? `rgba(255,217,110,${0.5 + pulse * 0.22})` : 'rgba(242,193,78,0.16)');
  beacon.addColorStop(1, 'rgba(242,193,78,0)');
  ctx.fillStyle = beacon;
  ctx.fillRect(gx - tile * 3.4, gy - tile * 3.4, tile * 6.8, tile * 6.8);
  if (light === 0 && !open) {
    ctx.restore();
    return;
  }
  const w = tile * 0.86;
  const h = tile * 0.98;
  const x = gx - w / 2;
  const y = gy - h / 2;
  // Stone arch.
  ctx.fillStyle = '#31594a';
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + h * 0.34);
  ctx.quadraticCurveTo(gx, y - h * 0.22, x + w, y + h * 0.34);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x + w * 0.8, y + h);
  ctx.lineTo(x + w * 0.8, y + h * 0.4);
  ctx.quadraticCurveTo(gx, y + h * 0.02, x + w * 0.2, y + h * 0.4);
  ctx.lineTo(x + w * 0.2, y + h);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = COL.wallTop;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // The doorway itself: dawn beyond, or iron bars.
  ctx.beginPath();
  ctx.moveTo(x + w * 0.2, y + h);
  ctx.lineTo(x + w * 0.2, y + h * 0.4);
  ctx.quadraticCurveTo(gx, y + h * 0.02, x + w * 0.8, y + h * 0.4);
  ctx.lineTo(x + w * 0.8, y + h);
  ctx.closePath();
  if (open) {
    const dawn = ctx.createLinearGradient(0, y, 0, y + h);
    dawn.addColorStop(0, '#fff3c4');
    dawn.addColorStop(0.6, '#f2c14e');
    dawn.addColorStop(1, '#c47b2a');
    ctx.fillStyle = dawn;
    ctx.fill();
    ctx.fillStyle = 'rgba(90,50,10,0.55)';
    ctx.beginPath(); // a far hill and a low sun, through the gate
    ctx.arc(gx, y + h * 0.46, tile * 0.13, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillStyle = '#0a1712';
    ctx.fill();
    ctx.strokeStyle = '#6d8577';
    ctx.lineWidth = Math.max(2, tile * 0.07);
    for (let i = 0; i < 4; i++) {
      const bx = x + w * (0.3 + i * 0.135);
      ctx.beginPath();
      ctx.moveTo(bx, y + h * 0.22);
      ctx.lineTo(bx, y + h);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(x + w * 0.2, y + h * 0.62);
    ctx.lineTo(x + w * 0.8, y + h * 0.62);
    ctx.stroke();
  }
  // Shard sockets along the arch: lit gold as each shard is found.
  depth.shards.forEach((shard, i) => {
    const angle = Math.PI * (0.82 - i * 0.32);
    const sx = gx + Math.cos(angle) * w * 0.42;
    const sy = y + h * 0.3 - Math.sin(angle) * h * 0.26;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(Math.PI / 4);
    const s = tile * 0.11;
    ctx.fillStyle = shard.taken ? COL.goldBright : '#22382f';
    ctx.strokeStyle = COL.gold;
    ctx.lineWidth = 1.2;
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.strokeRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  });
  // Label, so nobody mistakes the way out.
  ctx.font = `700 ${Math.max(10, tile * 0.34)}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.fillStyle = open ? COL.goldBright : COL.dim;
  ctx.fillText(open ? 'EXIT' : 'SEALED GATE', gx, y - tile * 0.14);
  ctx.restore();
}

function drawShard(depth, shard) {
  const { tile } = depth;
  const [sx, sy] = cellCenter(depth, shard.x, shard.y);
  const light = lightAt(depth, shard.x, shard.y);
  const bob = Math.sin(game.clock * 2.6 + shard.phase) * tile * 0.07;
  ctx.save();
  if (light === 0) {
    // A whisper of gold in the dark: worth finding, not yet found.
    ctx.globalAlpha = 0.35 + 0.2 * Math.sin(game.clock * 2 + shard.phase);
    ctx.fillStyle = COL.gold;
    ctx.beginPath();
    ctx.arc(sx, sy + bob, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  const glow = ctx.createRadialGradient(sx, sy + bob, 1, sx, sy + bob, tile * 1.15);
  glow.addColorStop(0, 'rgba(255,225,140,0.75)');
  glow.addColorStop(1, 'rgba(242,193,78,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(sx - tile * 1.2, sy + bob - tile * 1.2, tile * 2.4, tile * 2.4);
  ctx.translate(sx, sy + bob);
  ctx.rotate(Math.sin(game.clock * 1.8 + shard.phase) * 0.35);
  const r = tile * 0.3;
  const grad = ctx.createLinearGradient(0, -r, 0, r);
  grad.addColorStop(0, '#fff3c4');
  grad.addColorStop(0.5, COL.gold);
  grad.addColorStop(1, '#b97a1e');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(r * 0.62, 0);
  ctx.lineTo(0, r);
  ctx.lineTo(-r * 0.62, 0);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#fff8dd';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.lineTo(0, r);
  ctx.moveTo(-r * 0.62, 0);
  ctx.lineTo(r * 0.62, 0);
  ctx.strokeStyle = 'rgba(120,70,10,0.45)';
  ctx.stroke();
  ctx.restore();
}

function drawWisp(depth, wisp) {
  const { tile } = depth;
  const cell = cellAt(depth, wisp.x, wisp.y);
  if (cell && lightAt(depth, cell[0], cell[1]) === 0) return;
  ctx.save();
  // Cold trail.
  wisp.trail.forEach(([tx, ty], i) => {
    ctx.globalAlpha = (i / wisp.trail.length) * 0.16;
    ctx.fillStyle = COL.wisp;
    ctx.beginPath();
    ctx.arc(tx, ty, tile * 0.2 * (i / wisp.trail.length), 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.globalAlpha = 1;
  const flicker = Math.sin(game.clock * 9 + wisp.phase) * tile * 0.03;
  const r = tile * 0.34;
  const glow = ctx.createRadialGradient(wisp.x, wisp.y, 1, wisp.x, wisp.y, r * 2.6);
  glow.addColorStop(0, 'rgba(168,216,255,0.5)');
  glow.addColorStop(1, 'rgba(168,216,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(wisp.x - r * 2.6, wisp.y - r * 2.6, r * 5.2, r * 5.2);
  // A teardrop flame of a body, ragged at the hem.
  ctx.fillStyle = 'rgba(200,232,255,0.92)';
  ctx.beginPath();
  ctx.moveTo(wisp.x, wisp.y - r * 1.25 + flicker);
  ctx.quadraticCurveTo(wisp.x + r, wisp.y - r * 0.2, wisp.x + r * 0.78, wisp.y + r * 0.75);
  for (let i = 0; i < 4; i++) {
    const hx = wisp.x + r * (0.78 - i * 0.52);
    ctx.lineTo(hx - r * 0.26, wisp.y + r * (0.45 + 0.3 * Math.sin(game.clock * 11 + wisp.phase + i * 1.7)));
    ctx.lineTo(hx - r * 0.52, wisp.y + r * 0.78);
  }
  ctx.quadraticCurveTo(wisp.x - r, wisp.y - r * 0.2, wisp.x, wisp.y - r * 1.25 + flicker);
  ctx.fill();
  // Hollow eyes.
  ctx.fillStyle = '#12314a';
  ctx.beginPath();
  ctx.ellipse(wisp.x - r * 0.34, wisp.y - r * 0.18, r * 0.15, r * 0.24, 0, 0, Math.PI * 2);
  ctx.ellipse(wisp.x + r * 0.34, wisp.y - r * 0.18, r * 0.15, r * 0.24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawPlayer(depth) {
  const { tile } = depth;
  const p = depth.player;
  const invuln = game.clock < p.invulnUntil;
  ctx.save();
  if (invuln && Math.floor(game.clock * 12) % 2 === 0) ctx.globalAlpha = 0.45;
  const bob = Math.sin(p.walkPhase) * tile * 0.035;
  const r = tile * 0.34;
  // Shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  ctx.ellipse(p.x, p.y + r * 0.95, r * 0.85, r * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();
  // Cloak: a deep teal bell with a gold hem.
  const cloak = ctx.createLinearGradient(0, p.y - r * 1.3, 0, p.y + r);
  cloak.addColorStop(0, '#2a9d82');
  cloak.addColorStop(1, '#14604c');
  ctx.fillStyle = cloak;
  ctx.beginPath();
  ctx.moveTo(p.x, p.y - r * 1.32 + bob);
  ctx.quadraticCurveTo(p.x + r * 1.05, p.y - r * 0.3, p.x + r * 0.92, p.y + r * 0.92);
  ctx.quadraticCurveTo(p.x, p.y + r * 1.12, p.x - r * 0.92, p.y + r * 0.92);
  ctx.quadraticCurveTo(p.x - r * 1.05, p.y - r * 0.3, p.x, p.y - r * 1.32 + bob);
  ctx.fill();
  ctx.strokeStyle = COL.gold;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(p.x - r * 0.92, p.y + r * 0.92);
  ctx.quadraticCurveTo(p.x, p.y + r * 1.12, p.x + r * 0.92, p.y + r * 0.92);
  ctx.stroke();
  // Hood and face in shadow.
  ctx.fillStyle = '#155c4b';
  ctx.beginPath();
  ctx.arc(p.x, p.y - r * 0.72 + bob, r * 0.62, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#f0c8a0';
  ctx.beginPath();
  ctx.arc(p.x + p.facing * r * 0.1, p.y - r * 0.66 + bob, r * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#22382f';
  ctx.beginPath();
  ctx.arc(p.x + p.facing * r * 0.24, p.y - r * 0.7 + bob, r * 0.07, 0, Math.PI * 2);
  ctx.fill();
  // The lantern, held out toward the dark.
  const lx = p.x + p.facing * r * 1.05;
  const ly = p.y + r * 0.18 + Math.sin(p.walkPhase * 0.9) * r * 0.1;
  ctx.strokeStyle = '#8a6a2a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(p.x + p.facing * r * 0.55, p.y - r * 0.05);
  ctx.lineTo(lx, ly - r * 0.42);
  ctx.stroke();
  const flame = ctx.createRadialGradient(lx, ly, 1, lx, ly, r * 0.85);
  flame.addColorStop(0, '#fff8dd');
  flame.addColorStop(0.45, COL.gold);
  flame.addColorStop(1, 'rgba(242,193,78,0.15)');
  ctx.fillStyle = flame;
  roundRect(lx - r * 0.3, ly - r * 0.42, r * 0.6, r * 0.84, 4);
  ctx.fill();
  ctx.strokeStyle = '#6d511f';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(lx - r * 0.3, ly - r * 0.42);
  ctx.lineTo(lx + r * 0.3, ly + r * 0.42);
  ctx.moveTo(lx + r * 0.3, ly - r * 0.42);
  ctx.lineTo(lx - r * 0.3, ly + r * 0.42);
  ctx.strokeStyle = 'rgba(109,81,31,0.6)';
  ctx.stroke();
  ctx.restore();
}

function drawClickedPath(depth) {
  const p = depth.player;
  if (!p.path) return;
  ctx.save();
  ctx.fillStyle = COL.goldBright;
  for (let i = p.pathIndex; i < p.path.length; i++) {
    const [cx, cy] = cellCenter(depth, p.path[i][0], p.path[i][1]);
    const isLast = i === p.path.length - 1;
    ctx.globalAlpha = isLast ? 0.95 : 0.55;
    ctx.beginPath();
    ctx.arc(cx, cy, isLast ? depth.tile * 0.16 : depth.tile * 0.09, 0, Math.PI * 2);
    ctx.fill();
    if (isLast) {
      ctx.strokeStyle = COL.gold;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, depth.tile * 0.3 + Math.sin(game.clock * 5) * 2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawParticles(depth) {
  ctx.save();
  for (const pt of depth.particles) {
    const fade = 1 - pt.life / pt.maxLife;
    if (pt.kind === 'spark') ctx.fillStyle = `rgba(255,217,110,${fade})`;
    else if (pt.kind === 'frost') ctx.fillStyle = `rgba(168,216,255,${fade * 0.9})`;
    else if (pt.kind === 'mote') ctx.fillStyle = `rgba(255,240,200,${fade * 0.35})`;
    else ctx.fillStyle = `rgba(180,200,180,${fade * 0.4})`;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.size * fade + 0.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawLanternLight(depth) {
  const p = depth.player;
  const held = shardsHeld(depth);
  const radius = depth.tile * (5.6 + held * 0.55) * (1 + Math.sin(game.clock * 7.3) * 0.012);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, MAZE_W, H);
  ctx.clip();
  const warm = ctx.createRadialGradient(p.x, p.y, depth.tile * 0.4, p.x, p.y, radius);
  warm.addColorStop(0, 'rgba(255,214,120,0.20)');
  warm.addColorStop(0.55, 'rgba(255,190,90,0.07)');
  warm.addColorStop(1, 'rgba(255,180,80,0)');
  ctx.fillStyle = warm;
  ctx.fillRect(0, 0, MAZE_W, H);
  const dark = ctx.createRadialGradient(p.x, p.y, radius * 0.42, p.x, p.y, radius * 1.55);
  dark.addColorStop(0, 'rgba(2,8,6,0)');
  dark.addColorStop(1, 'rgba(2,8,6,0.52)');
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, MAZE_W, H);
  ctx.restore();
}

function drawFloaters(depth) {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.font = '700 17px Georgia, serif';
  for (const f of depth.floaters) {
    const age = game.clock - f.born;
    ctx.globalAlpha = Math.max(0, 1 - age / 1.6);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y - age * 34);
  }
  ctx.restore();
}

/** A small compass in the corner: gold for shards, bright for the open gate. */
function drawCompass(depth) {
  if (game.mode !== 'playing') return;
  const p = depth.player;
  const target = depth.gateOpen
    ? depth.gate
    : (depth.shards.find((s) => !s.taken) ? [depth.shards.find((s) => !s.taken).x, depth.shards.find((s) => !s.taken).y] : depth.gate);
  const [tx, ty] = cellCenter(depth, target[0], target[1]);
  const angle = Math.atan2(ty - p.y, tx - p.x);
  const cx = 44;
  const cy = H - 44;
  ctx.save();
  ctx.fillStyle = 'rgba(13,26,23,0.82)';
  ctx.strokeStyle = COL.panelEdge;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = COL.dim;
  ctx.font = '700 11px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('N', cx, cy - 19);
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.fillStyle = depth.gateOpen ? COL.goldBright : COL.gold;
  ctx.beginPath();
  ctx.moveTo(19, 0);
  ctx.lineTo(-7, -7);
  ctx.lineTo(-2, 0);
  ctx.lineTo(-7, 7);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.fillStyle = COL.dim;
  ctx.font = '12px Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText(depth.gateOpen ? 'to the gate' : 'to a shard', cx + 38, cy + 4);
  ctx.restore();
}

function drawMessage(depth) {
  if (!game.message || game.clock > game.messageUntil || game.mode !== 'playing') return;
  ctx.save();
  ctx.font = 'italic 16px Georgia, serif';
  const w = Math.min(MAZE_W - 140, ctx.measureText(game.message).width + 36);
  const x = (MAZE_W - w) / 2;
  const y = 14;
  ctx.fillStyle = 'rgba(10,24,19,0.88)';
  ctx.strokeStyle = COL.panelEdge;
  roundRect(x, y, w, 34, 17);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = COL.ink;
  ctx.textAlign = 'center';
  ctx.fillText(game.message, MAZE_W / 2, y + 22);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// The chart panel: timer, count, minimap that fills as you go
// ---------------------------------------------------------------------------

function drawPanel(depth) {
  ctx.save();
  const grad = ctx.createLinearGradient(PANEL_X, 0, W, H);
  grad.addColorStop(0, '#10231c');
  grad.addColorStop(1, '#0a1814');
  ctx.fillStyle = grad;
  ctx.fillRect(PANEL_X, 0, PANEL_W, H);
  ctx.fillStyle = COL.panelEdge;
  ctx.fillRect(PANEL_X, 0, 2, H);
  ctx.fillStyle = COL.gold;
  ctx.fillRect(PANEL_X + 2, 0, 1, H);

  const x = PANEL_X + 24;
  const innerW = PANEL_W - 48;
  ctx.textAlign = 'left';
  ctx.fillStyle = COL.goldBright;
  ctx.font = '700 21px Georgia, serif';
  ctx.fillText('Lantern of the', x, 30);
  ctx.fillText('Sunken Vault', x, 53);
  ctx.fillStyle = COL.dim;
  ctx.font = 'italic 13.5px Georgia, serif';
  ctx.fillText(depth.spec.name, x, 73);

  // The run, timed and counted, big enough to read at a glance.
  ctx.fillStyle = COL.faint;
  ctx.font = '700 11px Georgia, serif';
  ctx.fillText('TIME', x, 96);
  ctx.fillText('STEPS', x + 118, 96);
  ctx.fillText('SCORE', x + 222, 96);
  ctx.fillStyle = COL.ink;
  ctx.font = '700 30px Georgia, serif';
  ctx.fillText(formatTime(game.time), x, 124);
  ctx.fillText(String(depth.steps), x + 118, 124);
  ctx.fillText(String(game.score), x + 222, 124);
  ctx.fillStyle = COL.dim;
  ctx.font = '12px Georgia, serif';
  ctx.fillText(`par ${formatTime(depth.spec.par)}`, x, 142);
  ctx.fillText(`charted ${exploredPct(depth)}%`, x + 118, 142);
  ctx.fillText(game.best ? `best ${formatTime(game.best.time)}` : 'no escape yet', x + 222, 142);

  // Sun shards held.
  ctx.fillStyle = COL.faint;
  ctx.font = '700 11px Georgia, serif';
  ctx.fillText(depth.gateOpen ? 'THE GATE STANDS OPEN' : 'SUN SHARDS', x, 164);
  depth.shards.forEach((shard, i) => {
    const sx = x + 16 + i * 40;
    const sy = 186;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = shard.taken ? COL.gold : '#1b332a';
    ctx.strokeStyle = COL.gold;
    ctx.lineWidth = 1.6;
    const s = 17;
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.strokeRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  });
  ctx.fillStyle = COL.dim;
  ctx.font = '13px Georgia, serif';
  ctx.fillText(
    depth.gateOpen ? 'Run for the light!' : `${shardsHeld(depth)} of ${depth.spec.shards} — then the gate`,
    x + 138, 191,
  );

  // Dash stamina.
  ctx.fillStyle = COL.faint;
  ctx.font = '700 11px Georgia, serif';
  ctx.fillText('DASH', x, 212);
  ctx.fillStyle = '#1b332a';
  roundRect(x + 52, 202, innerW - 52, 9, 5);
  ctx.fill();
  ctx.fillStyle = COL.teal;
  if (depth.player.stamina > 0.01) {
    roundRect(x + 52, 202, (innerW - 52) * depth.player.stamina, 9, 5);
    ctx.fill();
  }

  drawMinimap(depth, x, 240, innerW);

  // Legend and controls, quiet at the foot of the chart.
  const ly = 240 + minimapHeight(depth, innerW) + 20;
  ctx.font = '12.5px Georgia, serif';
  ctx.fillStyle = COL.dim;
  const legend = [
    [COL.goldBright, 'you & your lantern'],
    [COL.gold, 'sun shard'],
    [COL.wisp, 'cold wisp: +5s a touch'],
  ];
  legend.forEach(([color, text], i) => {
    const lx = x + (i % 2) * 168;
    const yy = ly + Math.floor(i / 2) * 18;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(lx + 5, yy - 4, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = COL.dim;
    ctx.fillText(text, lx + 16, yy);
  });
  ctx.fillStyle = COL.faint;
  ctx.font = '12px Georgia, serif';
  ctx.fillText('WASD / arrows · Shift dash · click to walk · P pause · M sound', x, H - 12);

  // Sound and pause, clickable.
  drawSmallButton(W - 92, 16, game.muted ? 'muted' : 'sound', () => toggleMute());
  drawSmallButton(W - 92, 48, game.mode === 'paused' ? 'resume' : 'pause', () => togglePause());
  ctx.restore();
}

function minimapHeight(depth, width) {
  return Math.round(width * (depth.maze.rows / depth.maze.cols));
}

/** The chart: only stone your lantern has seen, filling in as you go. */
function drawMinimap(depth, x, y, width) {
  const { maze } = depth;
  const height = minimapHeight(depth, width);
  const cw = width / maze.cols;
  const ch = height / maze.rows;
  ctx.save();
  ctx.fillStyle = '#08130f';
  ctx.strokeStyle = COL.panelEdge;
  ctx.lineWidth = 1.5;
  roundRect(x - 5, y - 5, width + 10, height + 10, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = COL.faint;
  ctx.font = '700 11px Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText('THE CHART — fills as you go', x, y - 12);

  for (let cy = 0; cy < maze.rows; cy++) {
    for (let cx = 0; cx < maze.cols; cx++) {
      if (!depth.explored[cy * maze.cols + cx]) continue;
      const near = Math.hypot(cx - depth.player.cellX, cy - depth.player.cellY) <= 3.4;
      ctx.fillStyle = near ? '#2a6b52' : '#173b2d';
      ctx.fillRect(x + cx * cw, y + cy * ch, cw + 0.4, ch + 0.4);
    }
  }
  // Charted walls.
  ctx.strokeStyle = 'rgba(127,216,189,0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let cy = 0; cy < maze.rows; cy++) {
    for (let cx = 0; cx < maze.cols; cx++) {
      if (!depth.explored[cy * maze.cols + cx]) continue;
      const px = x + cx * cw;
      const py = y + cy * ch;
      if (hasWall(maze, cx, cy, NORTH)) { ctx.moveTo(px, py); ctx.lineTo(px + cw, py); }
      if (hasWall(maze, cx, cy, WEST)) { ctx.moveTo(px, py); ctx.lineTo(px, py + ch); }
      if (cx === maze.cols - 1 && hasWall(maze, cx, cy, EAST)) { ctx.moveTo(px + cw, py); ctx.lineTo(px + cw, py + ch); }
      if (cy === maze.rows - 1 && hasWall(maze, cx, cy, SOUTH)) { ctx.moveTo(px, py + ch); ctx.lineTo(px + cw, py + ch); }
    }
  }
  ctx.stroke();

  const dot = (cx, cy, color, r) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x + (cx + 0.5) * cw, y + (cy + 0.5) * ch, r, 0, Math.PI * 2);
    ctx.fill();
  };
  // The gate is marked on the chart from the start — the way out, worth finding.
  const [gx, gy] = depth.gate;
  ctx.save();
  ctx.translate(x + (gx + 0.5) * cw, y + (gy + 0.5) * ch);
  ctx.fillStyle = depth.gateOpen ? COL.goldBright : '#8a6a2a';
  ctx.strokeStyle = COL.gold;
  ctx.lineWidth = 1.4;
  const gs = Math.max(5, cw * 0.62);
  ctx.fillRect(-gs / 2, -gs / 2, gs, gs);
  ctx.strokeRect(-gs / 2, -gs / 2, gs, gs);
  ctx.restore();
  ctx.fillStyle = COL.gold;
  ctx.font = '700 10px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('EXIT', Math.max(x + 16, Math.min(x + width - 16, x + (gx + 0.5) * cw)), y + gy * ch - 3);
  for (const shard of depth.shards) {
    if (!shard.taken) dot(shard.x, shard.y, COL.gold, Math.max(2.6, cw * 0.3));
  }
  for (const wisp of depth.wisps) {
    if (depth.explored[wisp.cellY * maze.cols + wisp.cellX]) dot(wisp.cellX, wisp.cellY, COL.wisp, Math.max(2.4, cw * 0.27));
  }
  // You, pulsing.
  const pulse = 1 + Math.sin(game.clock * 5) * 0.25;
  dot(depth.player.cellX, depth.player.cellY, '#ffffff', Math.max(3.2, cw * 0.36) * pulse);
  dot(depth.player.cellX, depth.player.cellY, COL.goldBright, Math.max(2, cw * 0.22));
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Overlays and buttons
// ---------------------------------------------------------------------------

function drawButton(x, y, w, h, label, onClick, primary = false) {
  ctx.save();
  const hover = game.mouse && game.mouse.x >= x && game.mouse.x <= x + w && game.mouse.y >= y && game.mouse.y <= y + h;
  ctx.fillStyle = primary ? (hover ? '#ffd970' : COL.gold) : (hover ? '#1d4638' : 'rgba(21,50,40,0.92)');
  ctx.strokeStyle = primary ? '#fff3c4' : COL.panelEdge;
  ctx.lineWidth = 1.6;
  roundRect(x, y, w, h, 10);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = primary ? '#3a2703' : COL.ink;
  ctx.font = `700 ${h > 40 ? 19 : 15}px Georgia, serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + w / 2, y + h / 2 + 1);
  ctx.restore();
  game.buttons.push({ x, y, w, h, onClick });
}

function drawSmallButton(x, y, label, onClick) {
  drawButton(x, y, 68, 26, label, onClick, false);
}

function overlayPanel(w, h) {
  const x = (MAZE_W - w) / 2;
  const y = (H - h) / 2;
  ctx.save();
  ctx.fillStyle = 'rgba(4,10,8,0.55)';
  ctx.fillRect(0, 0, MAZE_W, H);
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, 'rgba(16,38,30,0.97)');
  grad.addColorStop(1, 'rgba(9,22,17,0.97)');
  ctx.fillStyle = grad;
  ctx.strokeStyle = COL.gold;
  ctx.lineWidth = 1.6;
  roundRect(x, y, w, h, 16);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(242,193,78,0.3)';
  roundRect(x + 7, y + 7, w - 14, h - 14, 12);
  ctx.stroke();
  ctx.restore();
  return [x, y];
}

function drawTitle() {
  const [x, y] = overlayPanel(620, 392);
  ctx.save();
  ctx.textAlign = 'center';
  const cx = x + 310;
  // A lantern sigil over the title.
  const glow = ctx.createRadialGradient(cx, y + 52, 2, cx, y + 52, 54);
  glow.addColorStop(0, 'rgba(255,225,140,0.85)');
  glow.addColorStop(1, 'rgba(242,193,78,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(cx - 56, y - 4, 112, 112);
  ctx.fillStyle = COL.gold;
  roundRect(cx - 13, y + 34, 26, 36, 6);
  ctx.fill();
  ctx.strokeStyle = '#6d511f';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, y + 30, 9, Math.PI, 0);
  ctx.stroke();
  ctx.fillStyle = '#fff8dd';
  ctx.beginPath();
  ctx.ellipse(cx, y + 52, 6, 10 + Math.sin(game.clock * 6) * 1.6, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = COL.goldBright;
  ctx.font = '700 40px Georgia, serif';
  ctx.fillText('Lantern of the Sunken Vault', cx, y + 116);
  ctx.fillStyle = COL.dim;
  ctx.font = 'italic 16px Georgia, serif';
  ctx.fillText('The vault flooded a century ago. Its gate still remembers the sun.', cx, y + 144);
  ctx.fillStyle = COL.ink;
  ctx.font = '16.5px Georgia, serif';
  const lines = [
    'Carry your lantern through three drowned depths. The chart fills in',
    'as you go. Gather 3 sun shards in each depth to unseal the gate,',
    'keep clear of the cold wisps — a touch steals five seconds —',
    'and get out. Every run is timed, every step counted.',
  ];
  lines.forEach((line, i) => ctx.fillText(line, cx, y + 176 + i * 23));
  ctx.fillStyle = COL.faint;
  ctx.font = '13.5px Georgia, serif';
  ctx.fillText('WASD / arrows walk · Shift dash · click a charted corridor to walk there', cx, y + 282);
  if (game.best) {
    ctx.fillStyle = COL.gold;
    ctx.fillText(`Best escape: ${formatTime(game.best.time)} · ${game.best.steps} steps · ${game.best.score} points`, cx, y + 306);
  }
  ctx.restore();
  drawButton(cx - 150, y + 322, 300, 48, 'Begin the descent', () => startRun(0), true);
}

function drawPaused() {
  const [x, y] = overlayPanel(420, 250);
  const cx = x + 210;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = COL.goldBright;
  ctx.font = '700 32px Georgia, serif';
  ctx.fillText('The lantern rests', cx, y + 62);
  ctx.fillStyle = COL.dim;
  ctx.font = 'italic 15px Georgia, serif';
  ctx.fillText(`${formatTime(game.time)} · ${game.depth.steps} steps · ${exploredPct(game.depth)}% charted`, cx, y + 94);
  ctx.restore();
  drawButton(cx - 120, y + 118, 240, 42, 'Keep walking', () => togglePause(), true);
  drawButton(cx - 120, y + 170, 240, 42, 'Restart this depth', () => restartDepth());
}

function statRows(rows, cx, startY) {
  ctx.save();
  ctx.font = '16px Georgia, serif';
  rows.forEach(([label, value], i) => {
    const yy = startY + i * 26;
    ctx.fillStyle = COL.dim;
    ctx.textAlign = 'right';
    ctx.fillText(label, cx - 14, yy);
    ctx.fillStyle = COL.ink;
    ctx.textAlign = 'left';
    ctx.fillText(value, cx + 14, yy);
  });
  ctx.restore();
}

function drawClear() {
  const depth = game.depth;
  const r = depth.result;
  const [x, y] = overlayPanel(520, 360);
  const cx = x + 260;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = COL.goldBright;
  ctx.font = '700 34px Georgia, serif';
  ctx.fillText('Through the gate!', cx, y + 58);
  ctx.fillStyle = COL.dim;
  ctx.font = 'italic 15px Georgia, serif';
  ctx.fillText(`${depth.spec.name} is behind you. Deeper water waits.`, cx, y + 86);
  ctx.restore();
  statRows([
    ['Time', `${formatTime(r.time)}  (par ${formatTime(depth.spec.par)})`],
    ['Steps', String(r.steps)],
    ['Charted', `${r.charted}% of the depth`],
    ['Wisp touches', String(r.wispHits)],
    ['Bonuses', `+${r.timeBonus} time · +${r.chartBonus} chart`],
    ['Score so far', String(game.score)],
  ], cx, y + 126);
  drawButton(cx - 150, y + 296, 300, 46, `Descend to Depth ${['I', 'II', 'III'][game.depthIndex + 1]}`, () => startDepth(game.depthIndex + 1), true);
}

function drawVictory() {
  const [x, y] = overlayPanel(560, 386);
  const cx = x + 280;
  ctx.save();
  ctx.textAlign = 'center';
  const glow = ctx.createRadialGradient(cx, y + 58, 2, cx, y + 58, 120);
  glow.addColorStop(0, 'rgba(255,225,140,0.55)');
  glow.addColorStop(1, 'rgba(242,193,78,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(cx - 130, y - 20, 260, 170);
  ctx.fillStyle = COL.goldBright;
  ctx.font = '700 38px Georgia, serif';
  ctx.fillText('Daylight!', cx, y + 66);
  ctx.fillStyle = COL.dim;
  ctx.font = 'italic 16px Georgia, serif';
  ctx.fillText('You climb out of the Sunken Vault, lantern still burning.', cx, y + 96);
  ctx.fillStyle = COL.gold;
  ctx.font = '700 24px Georgia, serif';
  ctx.fillText(game.grade || '', cx, y + 132);
  ctx.restore();
  statRows([
    ['Total time', formatTime(game.totalTime)],
    ['Total steps', String(game.totalSteps)],
    ['Final score', String(game.score)],
    ['Best escape', game.best ? formatTime(game.best.time) : '—'],
  ], cx, y + 172);
  drawButton(cx - 170, y + 296, 160, 46, 'Play again', () => {
    game.seed = (Date.now() % 1000000000) + 7;
    startRun(0);
  }, true);
  drawButton(cx + 10, y + 296, 160, 46, 'Title', () => {
    game.mode = 'title';
    game.depth = buildDepth(0);
  });
}

function drawHelp() {
  const [x, y] = overlayPanel(540, 330);
  const cx = x + 270;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = COL.goldBright;
  ctx.font = '700 28px Georgia, serif';
  ctx.fillText('How to escape', cx, y + 52);
  ctx.fillStyle = COL.ink;
  ctx.font = '16px Georgia, serif';
  const lines = [
    'Walk with WASD or the arrow keys. Hold Shift to dash.',
    'Click any corridor you have charted and you will walk there.',
    'Your lantern charts the stone around you — watch the map fill.',
    'Three sun shards unseal the gate, marked EXIT on the chart.',
    'The gold needle points to the nearest shard, then the gate.',
    'Cold wisps hunt your light: a touch costs five seconds.',
    'Faster, fuller charts and fewer touches score higher.',
  ];
  lines.forEach((line, i) => ctx.fillText(line, cx, y + 94 + i * 27));
  ctx.fillStyle = COL.faint;
  ctx.font = '13.5px Georgia, serif';
  ctx.fillText('Press H or click to close', cx, y + 306);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

const KEYMAP = {
  ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right',
  ArrowUp: 'up', KeyW: 'up',
  ArrowDown: 'down', KeyS: 'down',
  ShiftLeft: 'shift', ShiftRight: 'shift',
};

function toggleMute() {
  game.muted = audio.setMuted(!game.muted);
  say(game.muted ? 'Sound off. The vault drips on, unheard.' : 'Sound on.');
}

function togglePause() {
  if (game.mode === 'playing') game.mode = 'paused';
  else if (game.mode === 'paused') game.mode = 'playing';
}

function confirm() {
  if (game.mode === 'title') startRun(0);
  else if (game.mode === 'clear') startDepth(game.depthIndex + 1);
  else if (game.mode === 'victory') {
    game.seed = (Date.now() % 1000000000) + 7;
    startRun(0);
  } else if (game.mode === 'paused') togglePause();
}

window.addEventListener('keydown', (event) => {
  audio.wake();
  audio.startAmbient();
  if (KEYMAP[event.code]) {
    keys.add(KEYMAP[event.code]);
    if (event.code.startsWith('Arrow')) event.preventDefault();
    return;
  }
  if (event.code === 'KeyM') toggleMute();
  else if (event.code === 'KeyP' || event.code === 'Escape') togglePause();
  else if (event.code === 'KeyH') game.showHelp = !game.showHelp;
  else if (event.code === 'KeyR' && (game.mode === 'playing' || game.mode === 'paused')) restartDepth();
  else if (event.code === 'Enter' || event.code === 'Space') {
    event.preventDefault();
    confirm();
  }
});
window.addEventListener('keyup', (event) => {
  if (KEYMAP[event.code]) keys.delete(KEYMAP[event.code]);
});
window.addEventListener('blur', () => keys.clear());

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * W,
    y: ((event.clientY - rect.top) / rect.height) * H,
  };
}

canvas.addEventListener('mousemove', (event) => {
  game.mouse = canvasPoint(event);
  const depth = game.depth;
  game.hoverCell = depth && game.mouse.x < MAZE_W ? cellAt(depth, game.mouse.x, game.mouse.y) : null;
});

canvas.addEventListener('click', (event) => {
  audio.wake();
  audio.startAmbient();
  canvas.focus();
  const point = canvasPoint(event);
  game.mouse = point;
  for (const button of [...game.buttons].reverse()) {
    if (point.x >= button.x && point.x <= button.x + button.w && point.y >= button.y && point.y <= button.y + button.h) {
      audio.click();
      button.onClick();
      return;
    }
  }
  if (game.showHelp) {
    game.showHelp = false;
    return;
  }
  if (game.mode !== 'playing' || point.x >= MAZE_W) return;
  walkTo(point.x, point.y);
});

/** Click-to-walk: only to stone you have charted — the dark keeps its secrets. */
function walkTo(px, py) {
  const depth = game.depth;
  const cell = cellAt(depth, px, py);
  if (!cell) return;
  if (!depth.explored[cell[1] * depth.maze.cols + cell[0]]) {
    say('You have not charted that stone yet. Walk closer first.');
    return;
  }
  const p = depth.player;
  const path = findPath(depth.maze, p.cellX, p.cellY, cell[0], cell[1]);
  if (!path || path.length < 2) return;
  p.path = path;
  p.pathIndex = 1;
  if (!game.started) game.started = true;
  audio.click();
}

// ---------------------------------------------------------------------------
// Stills for the dossier (?shot=title|play|deep|win&seed=N)
// The same game code, posed mid-run: a real tour walked, a real chart filled.
// ---------------------------------------------------------------------------

function walkTour(depth, waypoints, fraction) {
  // Walk the true shortest tour through the waypoints, revealing as we go,
  // and stop part-way so the still shows a run in progress.
  let at = depth.start;
  const full = [];
  for (const target of waypoints) {
    const leg = findPath(depth.maze, at[0], at[1], target[0], target[1]);
    if (!leg) continue;
    full.push(...leg.slice(full.length ? 1 : 0));
    at = target;
  }
  const stop = Math.max(2, Math.floor(full.length * fraction));
  for (let i = 0; i < stop; i++) {
    revealAround(depth, full[i][0], full[i][1], 3);
  }
  const [cx, cy] = full[stop - 1];
  const p = depth.player;
  [p.x, p.y] = cellCenter(depth, cx, cy);
  p.cellX = cx;
  p.cellY = cy;
  p.facing = 1;
  depth.steps = stop + 14;
  return full;
}

function setupShot(name) {
  game.clock = 12.34; // a fixed animation phase, so stills are reproducible
  if (name === 'title') {
    game.depth = buildDepth(0);
    walkTour(game.depth, [game.depth.shards[0] && [game.depth.shards[0].x, game.depth.shards[0].y], game.depth.gate], 0.55);
    game.mode = 'title';
    game.time = 0;
    game.depth.steps = 0;
    return;
  }
  if (name === 'play') {
    game.depthIndex = 0;
    game.depth = buildDepth(0);
    const depth = game.depth;
    const first = [depth.shards[0].x, depth.shards[0].y];
    const second = [depth.shards[1].x, depth.shards[1].y];
    walkTour(depth, [first, second], 0.78);
    depth.shards[0].taken = true;
    game.time = 47.3;
    game.score = 300;
    game.started = true;
    game.mode = 'playing';
    // Pose a wisp in the lantern light, close enough to read as a threat.
    const near = neighbours(depth.maze, depth.player.cellX, depth.player.cellY)[0];
    if (near && depth.wisps[0]) {
      const wisp = depth.wisps[0];
      [wisp.x, wisp.y] = cellCenter(depth, near[0], near[1]);
      wisp.cellX = wisp.targetX = near[0];
      wisp.cellY = wisp.targetY = near[1];
      wisp.trail = Array.from({ length: 12 }, (_, i) => [wisp.x - i * 3, wisp.y + Math.sin(i) * 2]);
    }
    say('Sun shard 1 of 3. The lantern burns brighter.', 999);
    return;
  }
  if (name === 'deep') {
    game.depthIndex = 2;
    game.depth = buildDepth(2);
    const depth = game.depth;
    const cells = depth.shards.map((s) => [s.x, s.y]);
    walkTour(depth, [cells[0], cells[1], cells[2], depth.gate], 0.72);
    depth.shards[0].taken = true;
    depth.shards[1].taken = true;
    game.time = 132.6;
    game.score = 1740;
    game.started = true;
    game.mode = 'playing';
    say('Depth III — two shards set. One more, then the gate.', 999);
    return;
  }
  if (name === 'win') {
    game.depthIndex = 2;
    game.depth = buildDepth(2);
    const depth = game.depth;
    const cells = depth.shards.map((s) => [s.x, s.y]);
    walkTour(depth, [cells[0], cells[1], cells[2], depth.gate], 1);
    depth.shards.forEach((s) => { s.taken = true; });
    depth.gateOpen = true;
    const [gx, gy] = cellCenter(depth, depth.gate[0], depth.gate[1]);
    depth.player.x = gx;
    depth.player.y = gy;
    depth.player.cellX = depth.gate[0];
    depth.player.cellY = depth.gate[1];
    game.time = 118.4;
    game.totalTime = 287.5;
    game.totalSteps = 412;
    game.score = 4860;
    game.grade = gradeFor(game.totalTime, game.score);
    game.best = { time: game.totalTime, steps: game.totalSteps, score: game.score };
    game.mode = 'victory';
  }
}

// ---------------------------------------------------------------------------
// Boot and main loop
// ---------------------------------------------------------------------------

if (SHOT) {
  setupShot(SHOT);
} else {
  game.depth = buildDepth(0);
  // Behind the title, a half-charted vault glows — an invitation.
  walkTour(game.depth, [[game.depth.shards[0].x, game.depth.shards[0].y], game.depth.gate], 0.5);
  game.depth.steps = 0;
  game.mode = 'title';
}

let lastTimestamp = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - lastTimestamp) / 1000);
  lastTimestamp = now;
  if (!SHOT) {
    game.clock += dt;
    update(dt);
  }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
canvas.focus();
