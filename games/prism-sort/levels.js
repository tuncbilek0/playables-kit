/**
 * levels.js — deterministic level generation for Prism Sort.
 *
 * Every level is built from a seeded PRNG, so level 37 is identical for every
 * player on every device, and we never have to ship a level table.
 *
 * A random shuffle is NOT always solvable, so each candidate is run through a
 * solver before it is accepted. The solver's solution length becomes the
 * level's par, which drives the star rating.
 */
(function (global) {
  'use strict';

  var CAP = 4; // balls per tube — the genre standard

  // --- rules ---------------------------------------------------------------

  function topOf(tube) {
    return tube.length ? tube[tube.length - 1] : -1;
  }

  /** How many identical balls sit on top of `tube`. */
  function runLength(tube) {
    if (!tube.length) return 0;
    var c = topOf(tube);
    var n = 0;
    for (var i = tube.length - 1; i >= 0 && tube[i] === c; i--) n++;
    return n;
  }

  function isComplete(tube) {
    if (tube.length !== CAP) return false;
    for (var i = 1; i < CAP; i++) if (tube[i] !== tube[0]) return false;
    return true;
  }

  function isUniform(tube) {
    for (var i = 1; i < tube.length; i++) if (tube[i] !== tube[0]) return false;
    return true;
  }

  /**
   * Can we pour from tube a to tube b?
   * Pouring a uniform stack into an empty tube is legal but pointless, so it is
   * rejected — this prunes the search space hard and stops the hint system
   * from suggesting nonsense.
   */
  function canPour(state, a, b) {
    if (a === b) return false;
    var src = state[a],
      dst = state[b];
    if (!src.length) return false;
    if (dst.length >= CAP) return false;
    if (isComplete(src)) return false;
    if (!dst.length) {
      // Moving a whole uniform stack to another empty tube achieves nothing.
      if (isUniform(src)) return false;
      return true;
    }
    return topOf(src) === topOf(dst);
  }

  /** Number of balls that would actually move. */
  function pourCount(state, a, b) {
    var space = CAP - state[b].length;
    return Math.min(runLength(state[a]), space);
  }

  function applyPour(state, a, b) {
    var n = pourCount(state, a, b);
    var c = topOf(state[a]);
    for (var i = 0; i < n; i++) {
      state[a].pop();
      state[b].push(c);
    }
    return n;
  }

  function isSolved(state) {
    for (var i = 0; i < state.length; i++) {
      var t = state[i];
      if (t.length === 0) continue;
      if (!isComplete(t)) return false;
    }
    return true;
  }

  function cloneState(state) {
    var out = new Array(state.length);
    for (var i = 0; i < state.length; i++) out[i] = state[i].slice();
    return out;
  }

  /**
   * Canonical key. Tubes are interchangeable, so we sort their string forms —
   * this collapses a huge number of symmetric states into one and is the single
   * biggest win for solver speed.
   */
  function keyOf(state) {
    var parts = new Array(state.length);
    for (var i = 0; i < state.length; i++) parts[i] = state[i].join(',');
    parts.sort();
    return parts.join('|');
  }

  // --- solver --------------------------------------------------------------

  /**
   * Depth-first search with a visited set and a greedy move ordering.
   * Returns an array of [from, to] moves, or null.
   *
   * `budget` caps explored nodes so a pathological seed can never hang the
   * main thread during startup.
   */
  function solve(initial, budget, rng) {
    budget = budget || 90000;
    var visited = Object.create(null);
    var path = [];
    var explored = 0;
    var maxDepth = 240;
    // A little noise in the move ordering makes repeated runs explore
    // different branches, which is how the build step finds a short solution
    // (see tools/gen-levels.mjs) instead of just the first one.
    var jitter = rng ? 26 : 0;

    function scoreMove(state, a, b) {
      // Prefer moves that finish a tube, then moves that empty one, then moves
      // that pour onto a matching colour. Cheap heuristics, big speedup.
      var n = pourCount(state, a, b);
      var s = 0;
      if (state[b].length + n === CAP && (state[b].length === 0 || topOf(state[b]) === topOf(state[a]))) {
        var wouldComplete = true;
        for (var i = 0; i < state[b].length; i++) {
          if (state[b][i] !== topOf(state[a])) {
            wouldComplete = false;
            break;
          }
        }
        if (wouldComplete) s += 100;
      }
      if (n === state[a].length) s += 40; // empties the source
      if (state[b].length > 0) s += 12; // stacking beats opening a new tube
      s += n * 3;
      if (jitter) s += rng() * jitter;
      return s;
    }

    function dfs(state, depth) {
      if (explored++ > budget) return false;
      if (depth > maxDepth) return false;
      if (isSolved(state)) return true;

      var k = keyOf(state);
      if (visited[k]) return false;
      visited[k] = 1;

      var moves = [];
      for (var a = 0; a < state.length; a++) {
        if (!state[a].length) continue;
        for (var b = 0; b < state.length; b++) {
          if (canPour(state, a, b)) moves.push([a, b, scoreMove(state, a, b)]);
        }
      }
      if (!moves.length) return false;
      moves.sort(function (x, y) {
        return y[2] - x[2];
      });

      for (var i = 0; i < moves.length; i++) {
        var next = cloneState(state);
        applyPour(next, moves[i][0], moves[i][1]);
        path.push([moves[i][0], moves[i][1]]);
        if (dfs(next, depth + 1)) return true;
        path.pop();
      }
      return false;
    }

    return dfs(cloneState(initial), 0) ? path.slice() : null;
  }

  /**
   * Best next move from the current state, for the hint button.
   * Runs a fresh, smaller search so hints stay correct after the player has
   * wandered off the original solution path.
   */
  function hint(state) {
    var sol = solve(state, 30000);
    if (sol && sol.length) return sol[0];

    // Fallback: any legal move that completes or stacks, so the button is never
    // dead even if the search budget runs out.
    var best = null,
      bestScore = -1;
    for (var a = 0; a < state.length; a++) {
      for (var b = 0; b < state.length; b++) {
        if (!canPour(state, a, b)) continue;
        var s = (state[b].length ? 10 : 0) + pourCount(state, a, b);
        if (s > bestScore) {
          bestScore = s;
          best = [a, b];
        }
      }
    }
    return best;
  }

  /** True when no legal move exists and the board is not solved. */
  function isStuck(state) {
    if (isSolved(state)) return false;
    for (var a = 0; a < state.length; a++) {
      for (var b = 0; b < state.length; b++) {
        if (canPour(state, a, b)) return false;
      }
    }
    return true;
  }

  // --- difficulty curve ----------------------------------------------------

  /**
   * colors/empties per level. Ramps colour count first (visual complexity),
   * then squeezes free tubes (real difficulty), with periodic "breather"
   * levels so the curve is not a straight wall.
   */
  function shapeFor(level) {
    var colors, empties;

    if (level <= 3) {
      colors = 3;
      empties = 2;
    } else if (level <= 8) {
      colors = 4;
      empties = 2;
    } else if (level <= 14) {
      colors = 5;
      empties = 2;
    } else if (level <= 22) {
      colors = 6;
      empties = 2;
    } else if (level <= 32) {
      colors = 7;
      empties = 2;
    } else if (level <= 45) {
      colors = 8;
      empties = 2;
    } else if (level <= 60) {
      colors = 9;
      empties = 2;
    } else {
      colors = Math.min(12, 9 + Math.floor((level - 60) / 18));
      empties = 2;
    }

    // Difficulty spikes add a colour rather than removing a tube. Dropping to
    // one spare tube makes a large board frequently unsolvable, so the spike
    // has to come from width, not from starving the player of space.
    if (level >= 25 && level % 5 === 0) colors = Math.min(12, colors + 1);
    // Breather right after each spike.
    if (level >= 26 && level % 5 === 1) empties = 3;

    return { colors: colors, empties: empties };
  }

  /**
   * Build level `n`. Deterministic: same n -> same board, always.
   * @returns {{tubes: number[][], colors: number, par: number, level: number}}
   */
  /** "01a,2b,," -> [[0,1,10],[2,11],[],[]] */
  function decodeBoard(str) {
    var parts = str.split(',');
    var tubes = [];
    for (var i = 0; i < parts.length; i++) {
      var t = [];
      for (var j = 0; j < parts[i].length; j++) t.push(parseInt(parts[i].charAt(j), 36));
      tubes.push(t);
    }
    return tubes;
  }

  function encodeBoard(tubes) {
    var parts = [];
    for (var i = 0; i < tubes.length; i++) {
      var s = '';
      for (var j = 0; j < tubes[i].length; j++) s += tubes[i][j].toString(36);
      parts.push(s);
    }
    return parts.join(',');
  }

  function build(n) {
    // Campaign levels are baked at build time (tools/gen-levels.mjs): the
    // board is already known solvable and its par is the shortest solution
    // found across many randomized searches, so startup does zero solving.
    var table = global.LEVEL_DATA;
    if (table && table.boards && table.boards[n - 1]) {
      var tubes = decodeBoard(table.boards[n - 1]);
      var colors = 0;
      for (var i = 0; i < tubes.length; i++) if (tubes[i].length) colors++;
      // Count distinct colours properly (a tube may be mixed).
      var seen = {};
      for (var a = 0; a < tubes.length; a++) {
        for (var b = 0; b < tubes[a].length; b++) seen[tubes[a][b]] = 1;
      }
      colors = Object.keys(seen).length;
      return {
        level: n,
        tubes: tubes,
        colors: colors,
        empties: tubes.length - colors,
        par: table.pars[n - 1]
      };
    }
    return generate(n);
  }

  /** Runtime generation — used for endless levels past the baked table. */
  function generate(n) {
    var shape = shapeFor(n);
    var colors = shape.colors;
    var empties = shape.empties;

    // Try a handful of seeds; accept the first solvable board whose solution is
    // long enough to be interesting for its size. If a whole round fails, give
    // the board one more spare tube and try again — a slightly easier real
    // level always beats the degenerate fallback.
    for (var attempt = 0; attempt < 120; attempt++) {
      if (attempt > 0 && attempt % 40 === 0) empties++;
      var rng = Core.makeRng(n * 7919 + attempt * 104729 + 12345);

      var pool = [];
      for (var c = 0; c < colors; c++) {
        for (var k = 0; k < CAP; k++) pool.push(c);
      }
      Core.M.shuffle(pool, rng);

      var tubes = [];
      for (var i = 0; i < colors; i++) {
        tubes.push(pool.slice(i * CAP, i * CAP + CAP));
      }
      for (var e = 0; e < empties; e++) tubes.push([]);

      // Reject boards that start already-solved or hand out free completions.
      var freebies = 0;
      for (var t = 0; t < tubes.length; t++) if (isComplete(tubes[t])) freebies++;
      if (freebies > 0) continue;

      var sol = solve(tubes, 60000);
      if (!sol) continue;

      // Too-short solutions feel like filler; require some substance once the
      // board is big enough to support it.
      var minMoves = Math.max(4, colors + Math.floor(n / 6));
      if (sol.length < minMoves && attempt % 40 < 34) continue;

      return {
        level: n,
        tubes: tubes,
        colors: colors,
        empties: empties,
        par: sol.length
      };
    }

    // Guaranteed-solvable fallback: solved tubes with one pair swapped.
    var safe = [];
    for (var q = 0; q < colors; q++) {
      safe.push([q, q, q, q]);
    }
    for (var z = 0; z < empties; z++) safe.push([]);
    safe[0].pop();
    safe[colors].push(0);
    return { level: n, tubes: safe, colors: colors, empties: empties, par: 2 };
  }

  global.Levels = {
    CAP: CAP,
    build: build,
    generate: generate,
    encodeBoard: encodeBoard,
    decodeBoard: decodeBoard,
    shapeFor: shapeFor,
    solve: solve,
    hint: hint,
    canPour: canPour,
    pourCount: pourCount,
    applyPour: applyPour,
    isSolved: isSolved,
    isComplete: isComplete,
    isStuck: isStuck,
    topOf: topOf,
    runLength: runLength,
    cloneState: cloneState
  };
})(window);
