# Lantern of the Sunken Vault

[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/mrcode-bear/makefun-lantern-vault-maze/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/mrcode-bear/makefun-lantern-vault-maze/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

Entered in the make.fun bounty [Make the best maze game](https://make.fun/bounty/best-maze-game-20261212-1200).

An original timed maze game. You are the last lamplighter of a drowned vault:
carry your lantern through three depths of flooded stone, gather the three sun
shards that unseal each gate, keep clear of the cold wisps that steal five
seconds at a touch, and climb out into daylight. Every run is timed and
counted — seconds, steps, shards, and how much of the vault you charted.

![A run in progress: lantern light, a wisp closing in, the chart filling in](screenshots/2-play.jpg)

## How to play

Open `game/index.html` in a desktop browser (or run `node serve.ts` and open
http://localhost:8080). No network, no assets, no build step.

- **WASD / arrow keys** — walk
- **Shift** — dash (watch the stamina bar)
- **Click a charted corridor** — walk there along the shortest route
- **P** pause · **M** sound · **R** restart the depth · **H** help

The maze is dark beyond your lantern. The chart at the right fills in as you
go: stone you have seen stays drawn, and the gate is marked **EXIT** on it from
the start — the way out is worth finding, but it stays sealed until all three
sun shards are set in its sockets. A gold compass needle points to the nearest
shard, then to the open gate. Each shard makes the lantern burn wider.

Cold wisps drift the corridors and lean toward your light when it is near.
A touch costs **five seconds** and 150 points. Score also rewards a fast run
against par, and a fuller chart. Three depths — The Shallows, The Drowned
Halls, The Sunken Heart — each larger, darker and better haunted than the last.
Finish all three for a grade, from *C — Out, at last* to *S — Dawnkeeper*;
your best escape is remembered.

## How it is made

- `game/src/maze.js` — seeded maze generation (recursive backtracker, braided
  with extra loops so a hunted player has a second way round), breadth-first
  distances, shortest paths, and shard placement that spreads the hunt across
  the whole vault.
- `game/src/main.js` — the game: smooth movement with wall collision, wisp
  behaviour, lantern light and fog, the filling chart, particles, overlays,
  click-to-walk pathfinding, scoring, and the `?shot=` stills used for the
  screenshots (the same code, posed mid-run on a real walked tour).
- `game/src/audio.js` — every sound synthesised with WebAudio: footsteps,
  shard chimes, the gate grinding open, wisp sighs, dripping water over a low
  drone. No audio files.
- `main.ts` — the entry program (Node 22): copies `game/` and `screenshots/`
  to `/output` and writes `dossier.json` with `buildDossier` from
  `vendor/makefun-game.ts`, the make.fun kit's copy, unchanged.
- `serve.ts` — a tiny static server for play-testing.

Screenshots are real renders of the game in Chrome at 1280×480:
`?shot=title|play|deep|win&seed=20261212` (see `shots.json`).

## License

MIT — see [LICENSE](LICENSE).
