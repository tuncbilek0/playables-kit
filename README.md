# Playables Kit

[![CI](https://github.com/tuncbilek0/playables-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/tuncbilek0/playables-kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A dependency-free HTML5 game kit for YouTube Playables, with three complete, certification-ready example games.**

No images, no fonts, no audio files: every sprite is drawn procedurally on a canvas and every sound is synthesised with WebAudio. Each game builds into a single `index.html` of about 120 KB, and its only network request is the Playables SDK itself.

| Prism Sort | Neon Breaker | Cube Blast |
|---|---|---|
| ![Prism Sort: sorting coloured balls between tubes](docs/screenshots/prism-sort.jpg) | ![Neon Breaker: aiming a stream of balls at a descending brick wall](docs/screenshots/neon-breaker.jpg) | ![Cube Blast: placing blocks on an 8×8 board](docs/screenshots/cube-blast.jpg) |

> **Unofficial project.** Not affiliated with or endorsed by Google or YouTube. YouTube and YouTube Playables are trademarks of Google LLC.

> **UI language:** the games' interface text is currently Turkish. `ytgame.system.getLanguage()` is already wired up; an English string table is the first item on the [roadmap](#roadmap).

## The games

| Game | Genre | Levels | Highlights |
|---|---|---|---|
| **Prism Sort** | Colour-sorting puzzle | 120, then endless | Every level verified by a solver with a real par value; hints; colour-blind symbol layer |
| **Neon Breaker** | Ball-launch brick breaker | 100, then endless | Sub-stepped physics, bomb bricks, ball pickups, fast-forward |
| **Cube Blast** | 8×8 block placement | 100, then endless | Combo multiplier, line goals, piece budget, dead-piece protection |

All three include coins, stars, a level picker, rewarded-ad helpers with a coin alternative, interstitials, saved progress and mute handling that follows the SDK.

## What the kit gives you

```
shared/
  ytshim.js    Playables SDK adapter: lifecycle, save/load, ads, language; every call guarded
  core.js      game loop with a hard pause contract, unit-based scaling, touch + mouse input,
               tweens, easing, particles, seeded RNG, drawing helpers
  audio.js     procedural sound synthesis (zero audio files); SDK mute is authoritative
  ui.js        buttons, modals, toasts, and a rewarded-ad flow
  style.css    page shell
games/<game>/  game logic + index.html
tools/         dev server, build, zip, level generator, headless smoke test
```

### Design rules that keep certification happy

- **Scaling.** Everything is measured in `unit`s, where 1 unit is 1% of the short screen edge. There are no fixed pixel sizes, so layouts hold from 9:32 phones to 32:9 monitors, and game state survives a resize.
- **Pausing.** `Game.setPaused(true)` cancels `requestAnimationFrame` entirely: physics, timers and animations all stop. This is the most common certification failure.
- **Saving.** `ytgame.game.saveData` / `loadData` is the single source of truth. `localStorage` is only used outside Playables, during development.
- **Sound.** YouTube's mute switch wins: the in-game sound button cannot unmute while the SDK says audio is off.
- **Ads.** A reward is granted only when `requestRewardedAd()` resolves `true`, and every rewarded button has a coin-based alternative first.

See [docs/certification.md](docs/certification.md) for the full checklist, reward IDs and known limits.

## Quick start

Requires Node.js 18 or newer. There is nothing to install.

```bash
git clone https://github.com/tuncbilek0/playables-kit.git
cd playables-kit
npm run dev
```

Open <http://localhost:4173>; the start page links to all three games. Outside Playables the SDK script 404s harmlessly and the adapter switches to development mode (rewarded ads resolve `true` after 700 ms, saves go to `localStorage`).

| Command | What it does |
|---|---|
| `npm run dev` | Local server on `localhost:4173` |
| `npm test` | Headless smoke test (see below) |
| `npm run build` | Single-file bundles in `dist/<game>/index.html` |
| `npm run zip` | Submission packages `dist/<game>.zip` |
| `npm run check` | Test and build together |
| `npm run levels` | Regenerate the Prism Sort level table |

## Building for submission

```bash
npm run check   # tests, then builds the bundles
npm run zip     # dist/prism-sort.zip, dist/neon-breaker.zip, dist/cube-blast.zip
```

Each zip holds a single `index.html` with every script and stylesheet inlined:

| Game | Bundle size | Playables limit |
|---|---|---|
| Prism Sort | ~135 KB | 30 MB |
| Neon Breaker | ~119 KB | 30 MB |
| Cube Blast | ~116 KB | 30 MB |

The `dist/<game>/index.html` files also run on any static host, which is handy when the Playables interest form asks for a playable URL.

## Testing

`npm test` runs in plain Node with a stub canvas, with no browser and no dependence on `requestAnimationFrame`:

- **Every game, five aspect ratios** (9:16, 9:32, 1:1, 16:9, 32:9): boot, loader → home → play transitions, 140 random taps, and 600 frames without an exception
- **Every game:** 40 consecutive levels, a resize in the middle of a level without losing state, and the hard-pause contract
- **Prism Sort:** every tube stays on screen at every aspect ratio; all 120 levels are solvable, stored solutions really win, and hints always suggest a legal move
- **Balance bots,** which chase the worst bug in this genre, the level that can't be won:
  - *Neon Breaker:* an inaccurate bot plays 16 levels and must clear them or bring down 75% of the bricks. Every turn must also end; a ball bouncing forever fails the test.
  - *Cube Blast:* a greedy bot plays 12 levels three times each. The goal must be reachable and the piece budget must not be absurdly generous.

During development the bots caught a ball stuck forever, a pending victory modal that froze the game after a level load, and difficulty curves that could not be beaten. The tube-overflow check was added after wide Prism Sort levels were found running off the screen edges in landscape.

CI runs `npm run check` on Ubuntu and Windows.

## Making your own game

1. Copy one of the folders in `games/`, rename it and give it a new `<title>`.
2. Keep the script order in its `index.html`: the Playables SDK, `ytshim.js`, `audio.js`, `core.js`, `ui.js`, then your `game.js`.
3. Add the folder to the `GAMES` list in `tools/build.mjs` and `tools/zip.mjs`, and to `GAMES` in `tools/smoke.mjs` so it is tested on every aspect ratio.
4. Give every rewarded-ad button a stable reward ID, like the ones in [docs/certification.md](docs/certification.md).

## Roadmap

1. English (and multi-language) UI strings driven by `getLanguage()`
2. A minimal starter template with one screen, for new games
3. Testing on real devices: touch feel and frame rate
4. Optional haptics

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Türkçe açıklama için: [README.tr.md](README.tr.md).

## License

[MIT](LICENSE) © 2026 Ramazan Tunçbilek · [RTechOn](https://rtechon.com)
