// Maze generation and pathfinding for Lantern of the Sunken Vault.
// Pure functions, seeded so a depth can be replayed exactly (and screenshotted).

export const NORTH = 1;
export const EAST = 2;
export const SOUTH = 4;
export const WEST = 8;

export const DIRS = [
  { bit: NORTH, opposite: SOUTH, dx: 0, dy: -1, name: 'north' },
  { bit: EAST, opposite: WEST, dx: 1, dy: 0, name: 'east' },
  { bit: SOUTH, opposite: NORTH, dx: 0, dy: 1, name: 'south' },
  { bit: WEST, opposite: EAST, dx: -1, dy: 0, name: 'west' },
];

/** Deterministic PRNG (mulberry32): same seed, same vault, every run. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rng) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/**
 * Generate a maze of cols x rows cells. Each cell is a bitmask of standing walls.
 * A recursive-backtracker carves a perfect maze, then `braid` fraction of the
 * remaining interior walls are knocked through so the vault has loops to flee
 * through (a perfect maze has exactly one route; a hunted lantern-bearer
 * deserves a second way round).
 */
export function generateMaze(cols, rows, rng, braid = 0.09) {
  const cells = new Uint8Array(cols * rows).fill(NORTH | EAST | SOUTH | WEST);
  const visited = new Uint8Array(cols * rows);
  const stack = [[0, 0]];
  visited[0] = 1;
  while (stack.length > 0) {
    const [cx, cy] = stack[stack.length - 1];
    const options = [];
    for (const dir of DIRS) {
      const nx = cx + dir.dx;
      const ny = cy + dir.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      if (visited[ny * cols + nx]) continue;
      options.push({ dir, nx, ny });
    }
    if (options.length === 0) {
      stack.pop();
      continue;
    }
    const { dir, nx, ny } = options[Math.floor(rng() * options.length)];
    cells[cy * cols + cx] &= ~dir.bit;
    cells[ny * cols + nx] &= ~dir.opposite;
    visited[ny * cols + nx] = 1;
    stack.push([nx, ny]);
  }
  // Braid: open extra loops, never on the outer rim.
  const extra = Math.floor(cols * rows * braid);
  for (let i = 0; i < extra; i++) {
    const cx = 1 + Math.floor(rng() * (cols - 2));
    const cy = 1 + Math.floor(rng() * (rows - 2));
    const dir = DIRS[Math.floor(rng() * DIRS.length)];
    const nx = cx + dir.dx;
    const ny = cy + dir.dy;
    cells[cy * cols + cx] &= ~dir.bit;
    cells[ny * cols + nx] &= ~dir.opposite;
  }
  return { cols, rows, cells };
}

export function hasWall(maze, cx, cy, bit) {
  if (cx < 0 || cy < 0 || cx >= maze.cols || cy >= maze.rows) return true;
  return (maze.cells[cy * maze.cols + cx] & bit) !== 0;
}

/** Open neighbours of a cell, as [x, y] pairs. */
export function neighbours(maze, cx, cy) {
  const out = [];
  for (const dir of DIRS) {
    if (hasWall(maze, cx, cy, dir.bit)) continue;
    const nx = cx + dir.dx;
    const ny = cy + dir.dy;
    if (nx >= 0 && ny >= 0 && nx < maze.cols && ny < maze.rows) out.push([nx, ny]);
  }
  return out;
}

/** Breadth-first distances from one cell to every reachable cell (-1 = none). */
export function distancesFrom(maze, sx, sy) {
  const dist = new Int32Array(maze.cols * maze.rows).fill(-1);
  const queue = [[sx, sy]];
  dist[sy * maze.cols + sx] = 0;
  for (let head = 0; head < queue.length; head++) {
    const [cx, cy] = queue[head];
    for (const [nx, ny] of neighbours(maze, cx, cy)) {
      if (dist[ny * maze.cols + nx] !== -1) continue;
      dist[ny * maze.cols + nx] = dist[cy * maze.cols + cx] + 1;
      queue.push([nx, ny]);
    }
  }
  return dist;
}

/** Shortest cell path from (sx, sy) to (tx, ty), inclusive, or null. */
export function findPath(maze, sx, sy, tx, ty) {
  if (sx === tx && sy === ty) return [[sx, sy]];
  const prev = new Int32Array(maze.cols * maze.rows).fill(-2);
  const queue = [[sx, sy]];
  prev[sy * maze.cols + sx] = -1;
  for (let head = 0; head < queue.length; head++) {
    const [cx, cy] = queue[head];
    if (cx === tx && cy === ty) break;
    for (const [nx, ny] of neighbours(maze, cx, cy)) {
      if (prev[ny * maze.cols + nx] !== -2) continue;
      prev[ny * maze.cols + nx] = cy * maze.cols + cx;
      queue.push([nx, ny]);
    }
  }
  if (prev[ty * maze.cols + tx] === -2) return null;
  const path = [];
  let at = ty * maze.cols + tx;
  while (at !== -1) {
    path.push([at % maze.cols, Math.floor(at / maze.cols)]);
    at = prev[at];
  }
  return path.reverse();
}

/** The cell farthest (by corridor) from a start cell: where the gate belongs. */
export function farthestCell(maze, sx, sy) {
  const dist = distancesFrom(maze, sx, sy);
  let best = [sx, sy];
  let bestDist = 0;
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      const d = dist[y * maze.cols + x];
      if (d > bestDist) {
        bestDist = d;
        best = [x, y];
      }
    }
  }
  return { cell: best, distance: bestDist, dist };
}

/**
 * Pick `count` well-spread hiding places for the sun shards: far from the
 * entrance, far from the gate, and far from each other, so a run is a tour of
 * the whole vault rather than a beeline.
 */
export function placeShards(maze, start, gate, count, rng) {
  const fromStart = distancesFrom(maze, start[0], start[1]);
  const fromGate = distancesFrom(maze, gate[0], gate[1]);
  const candidates = [];
  for (let y = 0; y < maze.rows; y++) {
    for (let x = 0; x < maze.cols; x++) {
      const dStart = fromStart[y * maze.cols + x];
      const dGate = fromGate[y * maze.cols + x];
      if (dStart < 6 || dGate < 4) continue;
      candidates.push({ x, y, score: Math.min(dStart, dGate) + rng() * 6 });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of candidates) {
    if (picked.length >= count) break;
    const tooClose = picked.some((p) => Math.abs(p.x - c.x) + Math.abs(p.y - c.y) < 7);
    if (!tooClose) picked.push(c);
  }
  // A cramped depth may not space them ideally; fill from what remains.
  for (const c of candidates) {
    if (picked.length >= count) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return picked.map((c) => [c.x, c.y]);
}
