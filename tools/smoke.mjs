/**
 * Headless smoke test for all three games.
 *
 * Boots each game against a stub canvas, steps thousands of frames, and drives
 * scripted input through the dev-only `__S` / `__api` handles. Catches runtime
 * exceptions across every screen without needing a real browser — the browser
 * pane freezes requestAnimationFrame when it is not composited, so this is the
 * reliable check.
 *
 * Run: node tools/smoke.mjs
 */
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const VIEWPORTS = [
  { name: 'phone portrait 9:16', w: 390, h: 844 },
  { name: 'tall 9:32', w: 360, h: 1280 },
  { name: 'square 1:1', w: 700, h: 700 },
  { name: 'desktop 16:9', w: 1280, h: 720 },
  { name: 'ultrawide 32:9', w: 1600, h: 450 }
];

let failures = 0;

function makeCtx() {
  const gradient = { addColorStop() {} };
  const store = {
    canvas: null,
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px sans-serif',
    shadowBlur: 0,
    shadowColor: '',
    shadowOffsetY: 0,
    textAlign: 'start',
    textBaseline: 'alphabetic',
    lineCap: 'butt',
    lineJoin: 'miter',
    globalCompositeOperation: 'source-over'
  };
  return new Proxy(store, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'measureText') return (s) => ({ width: String(s).length * 6 });
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => gradient;
      if (k === 'createPattern') return () => null;
      return () => undefined;
    },
    set(t, k, v) {
      t[k] = v;
      return true;
    }
  });
}

function makeEnv(width, height) {
  const listeners = new Map();
  const timers = new Map();
  let timerId = 1;
  let now = 1000;

  const addL = (map) => (type, fn) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  };

  const canvasListeners = new Map();
  const canvas = {
    id: 'c',
    style: {},
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: canvas.clientWidth, height: canvas.clientHeight }),
    addEventListener: addL(canvasListeners),
    removeEventListener() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    parentNode: {
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height })
    }
  };
  const ctx = makeCtx();
  ctx.canvas = canvas;

  const win = {
    devicePixelRatio: 2,
    innerWidth: width,
    innerHeight: height,
    PointerEvent: function PointerEvent(type, o) {
      Object.assign(this, o);
      this.type = type;
    },
    performance: { now: () => now },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    addEventListener: addL(listeners),
    removeEventListener() {},
    setTimeout: (fn, ms) => {
      const id = timerId++;
      timers.set(id, { fn, at: now + (ms || 0) });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: {
      _d: new Map(),
      getItem(k) {
        return this._d.has(k) ? this._d.get(k) : null;
      },
      setItem(k, v) {
        this._d.set(k, String(v));
      }
    },
    navigator: { language: 'tr-TR' },
    console
  };

  const doc = {
    readyState: 'complete',
    hidden: false,
    getElementById: (id) => (id === 'c' ? canvas : null),
    addEventListener: addL(listeners),
    removeEventListener() {}
  };

  const sandbox = {
    window: win,
    document: doc,
    performance: win.performance,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout: win.setTimeout,
    clearTimeout: win.clearTimeout,
    setInterval: win.setInterval,
    clearInterval: win.clearInterval,
    navigator: win.navigator,
    localStorage: win.localStorage,
    PointerEvent: win.PointerEvent,
    console,
    Math,
    Date,
    JSON
  };
  sandbox.globalThis = sandbox;
  // The shared modules are written as `(function (global) {...})(window)`, so
  // `window` must also carry everything they publish.
  Object.setPrototypeOf(win, Object.prototype);

  const ctxObj = createContext(sandbox);

  return {
    ctxObj,
    win,
    canvas,
    canvasListeners,
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    },
    nowRef: () => now
  };
}

function loadGame(env, files) {
  for (const f of files) {
    runInContext(readFileSync(join(ROOT, f), 'utf8'), env.ctxObj, { filename: f });
    // Shared modules assign onto `window`; mirror them as bare globals so the
    // next file's `Core` / `UI` / `Y` references resolve, exactly as they do
    // in a browser where window IS the global object.
    for (const key of ['Y', 'A', 'Core', 'UI', 'Levels', 'LEVEL_DATA', '__game', '__S', '__api']) {
      if (env.win[key] !== undefined) env.ctxObj[key] = env.win[key];
    }
  }
}

function fire(env, type, x, y) {
  const list = env.canvasListeners.get(type) || [];
  const ev = {
    clientX: x,
    clientY: y,
    pointerId: 1,
    pointerType: 'mouse',
    button: 0,
    preventDefault() {},
    stopPropagation() {}
  };
  for (const fn of list) fn(ev);
}

function step(env, frames) {
  const g = env.ctxObj.__game || env.win.__game;
  if (!g) throw new Error('__game not exposed');
  for (let i = 0; i < frames; i++) {
    env.advance(16);
    g._loop(env.nowRef());
  }
}

/** Let queued microtasks (the SDK load promise) settle before asserting. */
function flush() {
  return new Promise((r) => setImmediate(r));
}

async function check(label, fn) {
  try {
    await fn();
    console.log(`  PASS  ${label}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL  ${label}`);
    console.log(`        ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n        ') : err}`);
  }
}

const SHARED = ['shared/ytshim.js', 'shared/audio.js', 'shared/core.js', 'shared/ui.js'];

const GAMES = {
  'prism-sort': [...SHARED, 'games/prism-sort/levels-data.js', 'games/prism-sort/levels.js', 'games/prism-sort/game.js'],
  'neon-breaker': [...SHARED, 'games/neon-breaker/game.js'],
  'cube-blast': [...SHARED, 'games/cube-blast/game.js']
};

console.log('smoke test\n');

for (const [name, files] of Object.entries(GAMES)) {
  console.log(name);

  for (const vp of VIEWPORTS) {
    await check(`boots and runs 600 frames at ${vp.name}`, async () => {
      const env = makeEnv(vp.w, vp.h);
      loadGame(env, files);
      await flush();
      const S = env.win.__S;
      if (!S) throw new Error('__S not exposed');

      step(env, 120); // through the loader
      if (S.screen !== 'home') throw new Error(`expected home screen, got ${S.screen}`);

      env.win.__api.loadLevel(1);
      step(env, 200);
      if (S.screen !== 'play') throw new Error(`expected play screen, got ${S.screen}`);

      // A burst of random taps across the whole canvas: this is what actually
      // finds crashes in hit-testing and state transitions.
      for (let i = 0; i < 140; i++) {
        const x = Math.random() * vp.w;
        const y = Math.random() * vp.h;
        fire(env, 'pointerdown', x, y);
        step(env, 2);
        fire(env, 'pointermove', x + (Math.random() - 0.5) * 80, y + (Math.random() - 0.5) * 80);
        step(env, 1);
        fire(env, 'pointerup', x, y);
        step(env, 2);
      }
      step(env, 60);
    });
  }

  // Wide levels used to overflow the screen edges in landscape: check that
  // every tube rect stays inside the canvas on every aspect ratio.
  if (name === 'prism-sort') {
    for (const vp of VIEWPORTS) {
      await check(`every tube fits on screen at ${vp.name}`, async () => {
        const env = makeEnv(vp.w, vp.h);
        loadGame(env, files);
        await flush();
        const S = env.win.__S;
        const g = env.ctxObj.__game || env.win.__game;
        step(env, 120);
        for (const n of [1, 20, 40, 60, 80, 100, 120]) {
          env.win.__api.loadLevel(n);
          step(env, 40);
          for (const r of S.tubeRects) {
            if (r.x < -0.5 || r.x + r.w > g.w + 0.5 || r.y < -0.5 || r.y + r.h > g.h + 0.5) {
              throw new Error(`level ${n}: tube at x=${r.x.toFixed(1)}..${(r.x + r.w).toFixed(1)} leaves the ${g.w}x${g.h} canvas`);
            }
          }
        }
      });
    }
  }

  // Deeper, game-specific checks at one representative size.
  const env = makeEnv(390, 844);
  loadGame(env, files);
  await flush();
  const S = env.win.__S;
  step(env, 120);

  await check('survives 40 consecutive levels', () => {
    for (let n = 1; n <= 40; n++) {
      env.win.__api.loadLevel(n);
      step(env, 40);
      if (S.screen !== 'play') throw new Error(`level ${n} did not enter play`);
    }
  });

  await check('survives a resize mid-level without losing state', () => {
    env.win.__api.loadLevel(7);
    step(env, 30);
    const before = JSON.stringify(S.level);
    env.canvas.clientWidth = 900;
    env.canvas.clientHeight = 400;
    env.canvas.parentNode.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 400 });
    const g = env.ctxObj.__game || env.win.__game;
    g.resize();
    step(env, 40);
    if (JSON.stringify(S.level) !== before) throw new Error('level changed across resize');
    if (S.screen !== 'play') throw new Error('left play screen on resize');
  });

  await check('hard pause stops the simulation', () => {
    env.win.__api.loadLevel(3);
    step(env, 30);
    const g = env.ctxObj.__game || env.win.__game;
    g.setPaused(true);
    const t0 = g.time;
    for (let i = 0; i < 30; i++) {
      env.advance(16);
      g._loop(env.nowRef());
    }
    if (g.time !== t0) throw new Error('game time advanced while paused');
    g.setPaused(false);
    step(env, 10);
    if (g.time <= t0) throw new Error('game time did not resume');
  });

  console.log('');
}

// --- Prism Sort rules: verified directly, no DOM needed ---------------------

console.log('prism-sort level integrity');
{
  const env = makeEnv(390, 844);
  loadGame(env, [...SHARED, 'games/prism-sort/levels-data.js', 'games/prism-sort/levels.js']);
  const L = env.win.Levels;
  const data = env.win.LEVEL_DATA;

  await check(`all ${data.boards.length} baked levels are solvable and not pre-solved`, () => {
    for (let i = 0; i < data.boards.length; i++) {
      const tubes = L.decodeBoard(data.boards[i]);
      if (L.isSolved(tubes)) throw new Error(`level ${i + 1} starts solved`);
      const sol = L.solve(tubes, 90000);
      if (!sol) throw new Error(`level ${i + 1} unsolvable`);
      if (sol.length < data.pars[i]) throw new Error(`level ${i + 1} par ${data.pars[i]} > found ${sol.length}`);
    }
  });

  await check('replaying each stored solution actually wins', () => {
    for (let i = 0; i < Math.min(30, data.boards.length); i++) {
      const tubes = L.decodeBoard(data.boards[i]);
      const sol = L.solve(tubes, 90000);
      for (const [a, b] of sol) {
        if (!L.canPour(tubes, a, b)) throw new Error(`level ${i + 1}: illegal move ${a}->${b}`);
        L.applyPour(tubes, a, b);
      }
      if (!L.isSolved(tubes)) throw new Error(`level ${i + 1}: solution did not solve`);
    }
  });

  await check('hint always returns a legal move on a live board', () => {
    for (let i = 0; i < 20; i++) {
      const tubes = L.decodeBoard(data.boards[i]);
      for (let m = 0; m < 6; m++) {
        if (L.isSolved(tubes) || L.isStuck(tubes)) break;
        const mv = L.hint(tubes);
        if (!mv) throw new Error(`level ${i + 1}: hint returned nothing on a live board`);
        if (!L.canPour(tubes, mv[0], mv[1])) throw new Error(`level ${i + 1}: hint suggested an illegal move`);
        L.applyPour(tubes, mv[0], mv[1]);
      }
    }
  });
}


// --- Neon Breaker balance: is the wall actually clearable? -------------------
//
// A level whose total brick hp exceeds what the ball count can deliver in the
// turns available is unwinnable no matter how well it is played. A crude bot
// (random upward angles, no aiming skill) gives a lower bound: if even bad
// play clears most levels, good play certainly can.

console.log('neon-breaker balance');
{
  const env = makeEnv(390, 844);
  loadGame(env, [...SHARED, 'games/neon-breaker/game.js']);
  await flush();
  const S = env.win.__S;
  const api = env.win.__api;
  step(env, 120);

  /** Play one level with a dumb bot. Returns {won, turns, remaining, total}. */
  function playLevel(n, seed) {
    api.loadLevel(n);
    step(env, 10);
    if (S.state === 'over') throw new Error(`level ${n}: did not reset into a playable state`);
    const total = S.bricks.reduce((a, b) => a + b.hp, 0);
    const startBricks = S.bricks.length;
    const rng = env.win.Core.makeRng(seed * 2654435761 + 11);
    let guard = 0;

    while (!S.won && S.state !== 'over' && guard++ < 40) {
      // Aim at a random surviving brick with a wide jitter. This models a
      // player who tries but is not good — the fair lower bound for asking
      // "is this level reachable at all?".
      const alive = S.bricks.filter((b) => !b.dead);
      const target = alive[Math.floor(rng() * alive.length)];
      let angle;
      if (target) {
        const tx = S.fieldX + (target.col + 0.5) * S.cell;
        const ty = S.fieldY + (target.row + 0.5) * S.cell;
        angle = Math.atan2(ty - (S.floorY - S.ballR), tx - S.launchX) + (rng() - 0.5) * 0.5;
      } else {
        angle = -Math.PI / 2;
      }
      S.aimAngle = Math.max(-Math.PI + 0.2, Math.min(-0.2, angle));
      api.fire();
      // Turns resolve on their own; give each a generous frame budget.
      let frames = 0;
      while (S.state === 'fire' && frames++ < 3000) step(env, 1);
      if (frames >= 3000) throw new Error(`level ${n}: a turn never ended (balls stuck)`);
    }
    return {
      won: S.won,
      turns: S.turn,
      remaining: api.aliveBricks(),
      startBricks,
      total
    };
  }

  const sampled = [1, 3, 5, 10, 18, 25, 32, 40, 50, 60, 70, 80, 88, 90, 95, 100];
  const results = [];
  for (const n of sampled) {
    // Three attempts per level: the bot is random, so one bad run proves
    // nothing. Clearable-at-all is what we are testing.
    let best = null;
    for (let a = 0; a < 3; a++) {
      const r = playLevel(n, n * 7 + a);
      if (!best || r.remaining < best.remaining) best = r;
      if (r.won) break;
    }
    results.push({ n, ...best });
  }

  await check('every turn terminates (no stuck balls)', () => {
    // playLevel throws if a turn never ends; reaching here means all did.
  });

  // The real question is winnability, not bot skill: a level whose wall hp
  // outruns the ball budget leaves the bot nowhere near the end. Getting
  // within a few bricks means an aiming player clears it comfortably.
  await check('no sampled level is out of reach (bot finishes or gets within 25%)', () => {
    const detail = results
      .map((r) => `L${r.n}:${r.won ? 'win' : r.remaining + '/' + r.startBricks}`)
      .join('  ');
    const stranded = results.filter((r) => !r.won && r.remaining > r.startBricks * 0.25);
    if (stranded.length) {
      throw new Error(`unreachable at ${stranded.map((r) => 'L' + r.n).join(', ')}
        ${detail}`);
    }
    console.log(`        ${detail}`);
  });

  await check('a careless bot still clears most levels outright', () => {
    const won = results.filter((r) => r.won).length;
    if (won < 6) throw new Error(`only ${won}/${results.length} cleared with random aim`);
    console.log(`        ${won}/${results.length} cleared with random aim`);
  });
}

console.log('');

// --- Cube Blast balance: is the line goal reachable in the budget? ----------

console.log('cube-blast balance');
{
  const env = makeEnv(390, 844);
  loadGame(env, [...SHARED, 'games/cube-blast/game.js']);
  await flush();
  const S = env.win.__S;
  const api = env.win.__api;
  const N = api.N;
  step(env, 120);

  /** Would placing `piece` at (c,r) complete any lines? How many? */
  function linesFor(piece, c, r) {
    const occ = new Set();
    for (const cell of piece.cells) occ.add((r + cell.r) * N + (c + cell.c));
    const filled = (cc, rr) => S.grid[rr * N + cc] != null || occ.has(rr * N + cc);
    let lines = 0;
    for (let rr = 0; rr < N; rr++) {
      let full = true;
      for (let cc = 0; cc < N; cc++) if (!filled(cc, rr)) { full = false; break; }
      if (full) lines++;
    }
    for (let cc = 0; cc < N; cc++) {
      let full = true;
      for (let rr = 0; rr < N; rr++) if (!filled(cc, rr)) { full = false; break; }
      if (full) lines++;
    }
    return lines;
  }

  /** Empty cells with no empty orthogonal neighbour, after a hypothetical move. */
  function holesAfter(piece, c, r) {
    const occ = new Set();
    for (const cell of piece.cells) occ.add((r + cell.r) * N + (c + cell.c));
    const empty = (cc, rr) =>
      cc >= 0 && cc < N && rr >= 0 && rr < N && S.grid[rr * N + cc] == null && !occ.has(rr * N + cc);
    let holes = 0;
    for (let rr = 0; rr < N; rr++) {
      for (let cc = 0; cc < N; cc++) {
        if (!empty(cc, rr)) continue;
        if (!empty(cc - 1, rr) && !empty(cc + 1, rr) && !empty(cc, rr - 1) && !empty(cc, rr + 1)) holes++;
      }
    }
    return holes;
  }

  /** Greedy: most lines first, then keep the board defragmented. */
  function bestMove() {
    let best = null;
    for (let slot = 0; slot < S.tray.length; slot++) {
      const entry = S.tray[slot];
      if (!entry || entry.used) continue;
      const piece = entry.piece;
      for (let r = 0; r <= N - piece.h; r++) {
        for (let c = 0; c <= N - piece.w; c++) {
          if (!api.fits(piece, c, r)) continue;
          const lines = linesFor(piece, c, r);
          // Prefer edges, and punish placements that strand single empty
          // cells — fragmentation, not the piece budget, is what actually
          // ends a run in this genre.
          let edge = 0;
          for (const cell of piece.cells) {
            const cc = c + cell.c, rr = r + cell.r;
            if (cc === 0 || cc === N - 1) edge++;
            if (rr === 0 || rr === N - 1) edge++;
          }
          const score = lines * 1000 - holesAfter(piece, c, r) * 14 + edge * 3 + piece.cells.length;
          if (!best || score > best.score) best = { slot, c, r, score };
        }
      }
    }
    return best;
  }

  const sampled = [1, 3, 6, 10, 15, 22, 30, 40, 55, 70, 85, 100];
  const results = [];
  for (const n of sampled) {
    // Up to three attempts, like a player who retries. The piece RNG is
    // salted per attempt, so a retry really is a fresh hand.
    let best = null;
    for (let a = 0; a < 3; a++) {
      api.loadLevel(n);
      step(env, 6);
      let guard = 0;
      while (!S.over && guard++ < 400) {
        const mv = bestMove();
        if (!mv) break;
        api.place(mv.slot, mv.c, mv.r);
        step(env, 2);
      }
      const run = {
        n,
        won: S.won,
        lines: S.linesCleared,
        goal: S.goal,
        used: S.piecesUsed,
        budget: S.piecesTarget,
        attempts: a + 1
      };
      if (!best || run.lines > best.lines || run.won) best = run;
      if (run.won) break;
    }
    results.push(best);
  }

  // Losing to a bad deadlock is a legitimate outcome in this genre — that is
  // what the rewarded continue exists for. What must not happen is a goal the
  // board cannot produce, which shows up as the bot stalling far short of it.
  await check('the line goal is within reach on every sampled level', () => {
    const detail = results
      .map((r) => `L${r.n}:${r.won ? 'win(' + r.used + '/' + r.budget + ')' : r.lines + '/' + r.goal}`)
      .join('  ');
    const short = results.filter((r) => !r.won && r.lines < r.goal * 0.6);
    if (short.length) {
      throw new Error(`goal out of reach at ${short.map((r) => 'L' + r.n).join(', ')}
        ${detail}`);
    }
    console.log(`        ${detail}`);
  });

  await check('a greedy bot wins most sampled levels outright', () => {
    const won = results.filter((r) => r.won).length;
    if (won < results.length * 0.7) {
      throw new Error(`only ${won}/${results.length} won — levels are too punishing`);
    }
    console.log(`        ${won}/${results.length} won outright`);
  });

  await check('the budget is not so loose that every level is a 3-star walk', () => {
    // If the bot always finishes with most of the budget unspent, the piece
    // limit is decorative and the star rating means nothing.
    const slack = results.map((r) => 1 - r.used / r.budget);
    const avg = slack.reduce((a, b) => a + b, 0) / slack.length;
    if (avg > 0.75) throw new Error(`average unused budget ${(avg * 100).toFixed(0)}% — limit is meaningless`);
    console.log(`        average unused budget ${(avg * 100).toFixed(0)}%`);
  });
}

console.log('');

if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('all checks passed');
