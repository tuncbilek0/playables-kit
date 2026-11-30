/**
 * Cube Blast — drag blocks onto an 8x8 board; full rows and columns clear.
 *
 * Loop: three pieces at a time, no rotation. Place all three to get three more.
 * A level is cleared by clearing a target number of lines; it is lost when none
 * of the three remaining pieces fits anywhere.
 * Meta: stars from pieces used, coins, rewarded refresh / board-clear / 2x.
 */
(function (global) {
  'use strict';

  var M = Core.M,
    E = Core.E,
    D = Core.D;

  var REWARD = {
    refresh: 'cube-blast-refresh-pieces-v1',
    clearBoard: 'cube-blast-clear-board-v1',
    doubleCoins: 'cube-blast-double-coins-v1'
  };

  var FINAL_LEVEL = 100;
  var N = 8; // board is N x N
  var COST = { refresh: 40, bomb: 70 };

  var COLORS = ['#ff4d6d', '#4dd4ff', '#ffd93d', '#6bdf7c', '#b56bff', '#ff9f45', '#3f7dfb', '#2ee6c4'];

  /**
   * Piece shapes as row strings. No rotation in-game (that is the genre's
   * defining constraint), so every orientation we want is listed explicitly.
   * `w` is a spawn weight — small pieces need to stay common or the board
   * deadlocks constantly.
   */
  var SHAPES = [
    { g: ['X'], w: 6 },
    { g: ['XX'], w: 9 },
    { g: ['X', 'X'], w: 9 },
    { g: ['XXX'], w: 9 },
    { g: ['X', 'X', 'X'], w: 9 },
    { g: ['XXXX'], w: 6 },
    { g: ['X', 'X', 'X', 'X'], w: 6 },
    { g: ['XXXXX'], w: 3 },
    { g: ['X', 'X', 'X', 'X', 'X'], w: 3 },
    { g: ['XX', 'XX'], w: 8 },
    { g: ['XXX', 'XXX', 'XXX'], w: 2 },
    // L / J in four orientations
    { g: ['X.', 'X.', 'XX'], w: 5 },
    { g: ['XX', 'X.', 'X.'], w: 5 },
    { g: ['XX', '.X', '.X'], w: 5 },
    { g: ['.X', '.X', 'XX'], w: 5 },
    { g: ['X..', 'XXX'], w: 5 },
    { g: ['XXX', 'X..'], w: 5 },
    { g: ['..X', 'XXX'], w: 5 },
    { g: ['XXX', '..X'], w: 5 },
    // small corners
    { g: ['XX', 'X.'], w: 7 },
    { g: ['XX', '.X'], w: 7 },
    { g: ['X.', 'XX'], w: 7 },
    { g: ['.X', 'XX'], w: 7 },
    // T
    { g: ['XXX', '.X.'], w: 4 },
    { g: ['.X.', 'XXX'], w: 4 },
    { g: ['X.', 'XX', 'X.'], w: 4 },
    { g: ['.X', 'XX', '.X'], w: 4 },
    // S / Z
    { g: ['.XX', 'XX.'], w: 3 },
    { g: ['XX.', '.XX'], w: 3 },
    { g: ['X.', 'XX', '.X'], w: 3 },
    { g: ['.X', 'XX', 'X.'], w: 3 }
  ];

  // Precompute cell offsets once.
  var PIECES = SHAPES.map(function (s) {
    var cells = [];
    var w = 0;
    for (var r = 0; r < s.g.length; r++) {
      w = Math.max(w, s.g[r].length);
      for (var c = 0; c < s.g[r].length; c++) {
        if (s.g[r].charAt(c) === 'X') cells.push({ c: c, r: r });
      }
    }
    return { cells: cells, w: w, h: s.g.length, weight: s.w };
  });

  var WEIGHT_TOTAL = PIECES.reduce(function (a, p) {
    return a + p.weight;
  }, 0);

  var game, backdrop, modal, toasts, popups, reward;

  var save = {
    v: 1,
    level: 1,
    coins: 100,
    stars: {},
    muted: false,
    best: 0
  };

  var S = {
    screen: 'loading',
    level: 1,
    grid: [], // N*N of null | colorIndex
    cellAnim: [], // per-cell spawn/clear animation 0..1
    tray: [], // 3 slots of {piece, color, used}
    goal: 0,
    linesCleared: 0,
    piecesUsed: 0,
    piecesTarget: 0,
    combo: 0,
    score: 0,
    drag: null, // {slot, ox, oy, x, y}
    loadProgress: 0,
    over: false,
    won: false,
    rng: null,
    clears: [] // active clear animations
  };

  var buttons = {};
  var homeButtons = {};

  // --- persistence ----------------------------------------------------------

  function persist(immediate) {
    Y.save(JSON.stringify(save), 'main', immediate ? 0 : 700);
  }

  function deserialize(str) {
    if (!str) return;
    try {
      var o = JSON.parse(str);
      if (!o || typeof o !== 'object') return;
      save.level = Math.max(1, o.level | 0 || 1);
      save.coins = Math.max(0, o.coins | 0);
      save.stars = o.stars && typeof o.stars === 'object' ? o.stars : {};
      save.muted = !!o.muted;
      save.best = Math.max(0, o.best | 0);
    } catch (e) {
      Y.logWarning('save parse failed');
    }
  }

  function totalStars() {
    var n = 0;
    for (var k in save.stars) if (Object.prototype.hasOwnProperty.call(save.stars, k)) n += save.stars[k];
    return n;
  }

  // --- board helpers --------------------------------------------------------

  function idx(c, r) {
    return r * N + c;
  }

  function inBounds(c, r) {
    return c >= 0 && c < N && r >= 0 && r < N;
  }

  /** Can `piece` sit with its top-left cell at (c,r)? */
  function fits(piece, c, r) {
    for (var i = 0; i < piece.cells.length; i++) {
      var cc = c + piece.cells[i].c;
      var rr = r + piece.cells[i].r;
      if (!inBounds(cc, rr)) return false;
      if (S.grid[idx(cc, rr)] != null) return false;
    }
    return true;
  }

  function fitsAnywhere(piece) {
    for (var r = 0; r <= N - piece.h; r++) {
      for (var c = 0; c <= N - piece.w; c++) {
        if (fits(piece, c, r)) return true;
      }
    }
    return false;
  }

  function anyTrayFits() {
    for (var i = 0; i < S.tray.length; i++) {
      if (S.tray[i] && !S.tray[i].used && fitsAnywhere(S.tray[i].piece)) return true;
    }
    return false;
  }

  function pickPiece(rng) {
    var roll = rng() * WEIGHT_TOTAL;
    for (var i = 0; i < PIECES.length; i++) {
      roll -= PIECES[i].weight;
      if (roll <= 0) return PIECES[i];
    }
    return PIECES[0];
  }

  /**
   * Refill the tray. If nothing in a fresh set fits, reroll a few times —
   * handing a player three dead pieces feels like the game cheated, and the
   * loss should come from their own packing, not from the shuffle.
   */
  function refillTray() {
    // Always hand out a set with at least one playable piece. Three dead
    // pieces reads as the game cheating; the loss should come from how the
    // player packed the board, not from the draw. Only a board with no room
    // left at all falls through to the last candidate.
    var last = null;
    for (var attempt = 0; attempt < 24; attempt++) {
      var candidate = [];
      for (var i = 0; i < 3; i++) {
        candidate.push({
          piece: pickPiece(S.rng),
          color: Math.floor(S.rng() * COLORS.length),
          used: false,
          spawn: 0
        });
      }
      last = candidate;
      for (var j = 0; j < 3; j++) {
        if (fitsAnywhere(candidate[j].piece)) {
          S.tray = candidate;
          return;
        }
      }
    }
    S.tray = last;
  }

  // --- level ----------------------------------------------------------------

  function levelConfig(n) {
    // In this genre a run ends when nothing fits, long before a big line count
    // is reachable — so the goal has to stay inside what one session can
    // realistically produce. tools/smoke.mjs plays every sampled level with a
    // greedy bot to keep these numbers honest.
    var goal = Math.min(22, 3 + Math.floor(n * 0.22));
    var budget = Math.ceil(goal * 3.2) + 14 - Math.min(10, Math.floor(n / 10));
    var prefill = n <= 2 ? 0 : M.clamp(Math.floor(n / 6), 0, 10);
    return { goal: goal, budget: budget, prefill: prefill };
  }

  var attemptSalt = 0;

  function loadLevel(n) {
    var cfg = levelConfig(n);
    // A level load must always start from a clean UI. Beyond hiding an open
    // card, pending tweens have to go: the win card is opened by a delayed
    // tween, so restarting during the win animation would pop a stale card
    // over the fresh level and freeze it.
    game.tweens.clear();
    modal.hide();
    game.setModalPause(false);
    S.level = n;
    // Salted per attempt: with a fixed seed, one unlucky piece sequence would
    // be a permanent wall at that level for every player, forever. Retrying
    // should deal a fresh hand.
    S.rng = Core.makeRng(n * 1103515245 + 12345 + attemptSalt++ * 7919);
    S.grid = new Array(N * N);
    S.cellAnim = new Array(N * N);
    for (var i = 0; i < N * N; i++) {
      S.grid[i] = null;
      S.cellAnim[i] = 1;
    }

    // A few pre-placed blocks give later levels an immediate shape to work
    // around instead of a blank board.
    for (var p = 0; p < cfg.prefill; p++) {
      for (var t = 0; t < 30; t++) {
        var c = Math.floor(S.rng() * N);
        var r = Math.floor(S.rng() * (N - 2)) + 2;
        if (S.grid[idx(c, r)] == null) {
          S.grid[idx(c, r)] = Math.floor(S.rng() * COLORS.length);
          break;
        }
      }
    }

    S.goal = cfg.goal;
    S.piecesTarget = cfg.budget;
    S.linesCleared = 0;
    S.piecesUsed = 0;
    S.combo = 0;
    S.score = 0;
    S.drag = null;
    S.over = false;
    S.won = false;
    S.clears = [];
    S.screen = 'play';
    refillTray();
    game.particles.clear();
    popups.clear();
    layout();
  }

  // --- placement ------------------------------------------------------------

  function placePiece(slot, c, r) {
    var entry = S.tray[slot];
    var piece = entry.piece;

    for (var i = 0; i < piece.cells.length; i++) {
      var cc = c + piece.cells[i].c;
      var rr = r + piece.cells[i].r;
      S.grid[idx(cc, rr)] = entry.color;
      S.cellAnim[idx(cc, rr)] = 0; // pop-in
    }

    entry.used = true;
    S.piecesUsed++;
    A.play('drop');

    var cleared = resolveLines();

    if (!cleared) S.combo = 0;

    // Fresh tray only once all three are spent.
    var allUsed = true;
    for (var t = 0; t < S.tray.length; t++) {
      if (!S.tray[t].used) allUsed = false;
    }
    if (allUsed) refillTray();

    checkEnd();
    persist();
  }

  /** Clear any full rows/columns, score them, and animate. */
  function resolveLines() {
    var fullRows = [];
    var fullCols = [];

    for (var r = 0; r < N; r++) {
      var full = true;
      for (var c = 0; c < N; c++) {
        if (S.grid[idx(c, r)] == null) {
          full = false;
          break;
        }
      }
      if (full) fullRows.push(r);
    }
    for (var c2 = 0; c2 < N; c2++) {
      var full2 = true;
      for (var r2 = 0; r2 < N; r2++) {
        if (S.grid[idx(c2, r2)] == null) {
          full2 = false;
          break;
        }
      }
      if (full2) fullCols.push(c2);
    }

    var lines = fullRows.length + fullCols.length;
    if (!lines) return false;

    S.combo++;
    S.linesCleared += lines;

    // Score rewards clearing several lines at once and keeping a streak alive.
    var base = 10 * lines * lines;
    var comboBonus = Math.max(0, S.combo - 1) * 15;
    var gained = base + comboBonus;
    S.score += gained;

    var cells = {};
    var i, c3, r3;
    for (i = 0; i < fullRows.length; i++) {
      for (c3 = 0; c3 < N; c3++) cells[idx(c3, fullRows[i])] = 1;
    }
    for (i = 0; i < fullCols.length; i++) {
      for (r3 = 0; r3 < N; r3++) cells[idx(fullCols[i], r3)] = 1;
    }

    var keys = Object.keys(cells);
    for (i = 0; i < keys.length; i++) {
      var k = +keys[i];
      var col = COLORS[S.grid[k] % COLORS.length];
      var pos = cellCenter(k % N, Math.floor(k / N));
      S.clears.push({ x: pos.x, y: pos.y, color: col, t: 0 });
      S.grid[k] = null;
      S.cellAnim[k] = 1;

      game.particles.burst(pos.x, pos.y, 7, {
        color: col,
        speedMin: 40,
        speedMax: 200,
        ttlMin: 0.25,
        ttlMax: 0.6,
        rMin: game.unit * 0.25,
        rMax: game.unit * 0.8,
        gravity: 240,
        glow: game.unit * 1.5,
        shape: 'square'
      });
    }

    A.play('combo', S.combo);
    A.play('clear');
    game.shake(0.2 + Math.min(0.5, lines * 0.12));
    game.flash(Math.min(0.3, 0.08 * lines), '#ffffff');

    var mid = cellCenter(N / 2 - 0.5, N / 2 - 0.5);
    var label = lines > 1 ? lines + ' SIRA!' : '+' + gained;
    popups.push(mid.x, mid.y, label, lines > 1 ? '#ffd75e' : '#8dffb0', lines > 1 ? 1.5 : 1);
    if (S.combo > 1) {
      popups.push(mid.x, mid.y + game.unit * 7, 'Combo x' + S.combo, '#ff9f45', 1.1);
    }

    return true;
  }

  function checkEnd() {
    if (S.linesCleared >= S.goal) {
      onWin();
      return;
    }
    if (S.piecesUsed >= S.piecesTarget) {
      onLose('Parça hakkın bitti');
      return;
    }
    if (!anyTrayFits()) {
      onLose('Sığacak yer kalmadı');
    }
  }

  function onWin() {
    if (S.won) return;
    S.won = true;
    S.over = true;

    var ratio = M.clamp(1 - S.piecesUsed / Math.max(1, S.piecesTarget), 0, 1);
    var stars = ratio > 0.45 ? 3 : ratio > 0.2 ? 2 : 1;

    var prev = save.stars[S.level] || 0;
    if (stars > prev) save.stars[S.level] = stars;
    if (S.level >= save.level) save.level = Math.min(S.level + 1, 9999);
    if (S.score > save.best) save.best = S.score;

    S.pendingStars = stars;
    S.pendingCoins = 14 + stars * 7;
    S.doubled = false;

    persist(true);
    Y.sendScore(totalStars());

    A.play('win');
    game.flash(0.42, '#ffe9a8');
    game.shake(0.55);
    for (var i = 0; i < 80; i++) {
      game.particles.spawn({
        x: M.rand(0, game.w),
        y: M.rand(-game.h * 0.2, 0),
        vx: M.rand(-60, 60),
        vy: M.rand(100, 270),
        ay: 130,
        ttl: M.rand(1.3, 2.4),
        r: M.rand(game.unit * 0.5, game.unit * 1.4),
        color: M.pick(COLORS),
        shape: Math.random() < 0.5 ? 'square' : 'circle',
        spin: M.rand(-8, 8),
        drag: 0.99,
        fade: 'none'
      });
    }
    game.tweens.add({ dur: 0.8, onDone: showWinModal });
  }

  function onLose(reason) {
    if (S.over) return;
    S.over = true;
    S.loseReason = reason;
    A.play('lose');
    game.shake(0.6);
    game.tweens.add({ dur: 0.5, onDone: showLoseModal });
  }

  /** Rewarded continue: wipe the bottom rows so there is somewhere to play. */
  function clearSpace() {
    var cleared = 0;
    for (var r = N - 3; r < N; r++) {
      for (var c = 0; c < N; c++) {
        var k = idx(c, r);
        if (S.grid[k] != null) {
          var pos = cellCenter(c, r);
          game.particles.burst(pos.x, pos.y, 6, {
            color: COLORS[S.grid[k] % COLORS.length],
            speedMin: 40,
            speedMax: 180,
            ttlMin: 0.25,
            ttlMax: 0.6,
            rMin: game.unit * 0.25,
            rMax: game.unit * 0.7,
            gravity: 220,
            shape: 'square'
          });
          S.grid[k] = null;
          S.cellAnim[k] = 1;
          cleared++;
        }
      }
    }
    refillTray();
    S.over = false;
    S.piecesTarget += 6;
    A.play('powerup');
    game.flash(0.3, '#8dffb0');
    toasts.push('Alt sıralar temizlendi · +6 parça', '#8dffb0');
    return cleared;
  }

  // --- layout ---------------------------------------------------------------

  function layout() {
    if (!game) return;
    var W = game.w,
      H = game.h,
      u = game.unit;

    var headerH = u * 17;
    // The tray needs roughly a 5-cell-tall strip plus padding.
    var trayH = u * 22;
    var gap = u * 4;
    var availH = H - headerH - trayH - gap - u * 3;
    var availW = W - u * 6;

    var boardSize = Math.max(u * 30, Math.min(availW, availH));

    // The tray is anchored to the bottom (thumb reach) and the board sits
    // directly above it. On a tall phone that leaves a band under the header,
    // which the score panel fills — better than a dead strip below the tray.
    S.trayH = trayH;
    S.trayY = H - trayH - u * 3;
    S.boardY = Math.max(headerH + u * 3, S.trayY - gap - boardSize);
    S.boardSize = boardSize;
    S.cell = boardSize / N;
    S.boardX = (W - boardSize) / 2;
    S.headerH = headerH;
    // Space between the header and the board, if any, for the score panel.
    S.infoY = headerH;
    S.infoH = S.boardY - headerH;

    // Tray pieces are drawn at a smaller cell size so a 5-wide piece fits.
    S.trayCell = Math.min(S.cell * 0.62, ((W - u * 13) / 3 - u * 3) / 5);
  }

  function cellCenter(c, r) {
    return {
      x: S.boardX + (c + 0.5) * S.cell,
      y: S.boardY + (r + 0.5) * S.cell
    };
  }

  function traySlotRect(i) {
    // The right edge is reserved for the refresh button, so the three slots
    // share what is left rather than sliding underneath it.
    var avail = game.w - game.unit * 13;
    var slotW = avail / 3;
    return {
      x: slotW * i,
      y: S.trayY,
      w: slotW,
      h: S.trayH
    };
  }

  // --- drawing --------------------------------------------------------------

  function drawCube(g, x, y, size, color, scale, alpha) {
    if (scale <= 0.01) return;
    var s = size * scale;
    var cx = x + size / 2;
    var cy = y + size / 2;
    var pad = size * 0.06;
    var w = s - pad * 2;
    if (w <= 0) return;

    g.save();
    if (alpha != null) g.globalAlpha = alpha;

    var grd = g.createLinearGradient(cx - w / 2, cy - w / 2, cx - w / 2, cy + w / 2);
    grd.addColorStop(0, D.shade(color, 0.3));
    grd.addColorStop(1, D.shade(color, -0.28));
    g.fillStyle = grd;
    D.roundRect(g, cx - w / 2, cy - w / 2, w, w, w * 0.22);
    g.fill();

    // top-left gloss
    g.globalAlpha = (alpha == null ? 1 : alpha) * 0.28;
    g.fillStyle = '#fff';
    D.roundRect(g, cx - w / 2 + w * 0.1, cy - w / 2 + w * 0.1, w * 0.8, w * 0.3, w * 0.14);
    g.fill();

    // bottom inner shadow gives the cube depth
    g.globalAlpha = (alpha == null ? 1 : alpha) * 0.2;
    g.fillStyle = '#000';
    D.roundRect(g, cx - w / 2 + w * 0.12, cy + w * 0.16, w * 0.76, w * 0.22, w * 0.11);
    g.fill();

    g.restore();
  }

  /** Score / combo panel, shown only when the layout leaves room for it. */
  function drawInfo(g) {
    var u = game.unit;
    if (S.infoH < u * 14) return;

    var cy = S.infoY + S.infoH / 2;
    D.text(g, String(S.score), game.w / 2, cy - u * 2.2, {
      size: Math.min(u * 9, S.infoH * 0.42),
      color: '#fff',
      glow: '#b56bff',
      glowSize: u * 2.5
    });
    D.text(g, 'puan', game.w / 2, cy + u * 3.6, {
      size: u * 2.8,
      color: 'rgba(255,255,255,0.4)',
      weight: '700'
    });

    if (S.combo > 1) {
      var pulse = 1 + Math.sin(game.time * 7) * 0.06;
      g.save();
      g.translate(game.w / 2, cy + u * 8.5);
      g.scale(pulse, pulse);
      D.text(g, 'COMBO ×' + S.combo, 0, 0, {
        size: u * 3.6,
        color: '#ffd75e',
        glow: '#ff9f45',
        glowSize: u * 2
      });
      g.restore();
    }
  }

  function drawBoard(g) {
    var u = game.unit;

    g.save();
    g.fillStyle = 'rgba(8,11,28,0.5)';
    D.roundRect(g, S.boardX - u * 1.2, S.boardY - u * 1.2, S.boardSize + u * 2.4, S.boardSize + u * 2.4, u * 2.4);
    g.fill();
    g.strokeStyle = 'rgba(120,150,255,0.2)';
    g.lineWidth = Math.max(1, u * 0.22);
    D.roundRect(g, S.boardX - u * 1.2, S.boardY - u * 1.2, S.boardSize + u * 2.4, S.boardSize + u * 2.4, u * 2.4);
    g.stroke();
    g.restore();

    // empty cells
    for (var r = 0; r < N; r++) {
      for (var c = 0; c < N; c++) {
        var x = S.boardX + c * S.cell;
        var y = S.boardY + r * S.cell;
        var pad = S.cell * 0.06;
        g.fillStyle = (c + r) % 2 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(255,255,255,0.025)';
        D.roundRect(g, x + pad, y + pad, S.cell - pad * 2, S.cell - pad * 2, S.cell * 0.2);
        g.fill();
      }
    }

    // ghost preview under the dragged piece
    if (S.drag && S.dragTarget) {
      var entry = S.tray[S.drag.slot];
      var piece = entry.piece;
      var ok = S.dragTarget.valid;
      for (var i = 0; i < piece.cells.length; i++) {
        var gc = S.dragTarget.c + piece.cells[i].c;
        var gr = S.dragTarget.r + piece.cells[i].r;
        if (!inBounds(gc, gr)) continue;
        var gx = S.boardX + gc * S.cell;
        var gy = S.boardY + gr * S.cell;
        if (ok) {
          drawCube(g, gx, gy, S.cell, COLORS[entry.color % COLORS.length], 1, 0.35);
        } else {
          g.save();
          g.globalAlpha = 0.3;
          g.strokeStyle = '#ff4d6d';
          g.lineWidth = Math.max(1.5, S.cell * 0.07);
          D.roundRect(g, gx + S.cell * 0.1, gy + S.cell * 0.1, S.cell * 0.8, S.cell * 0.8, S.cell * 0.18);
          g.stroke();
          g.restore();
        }
      }

      // Highlight lines that this placement would complete.
      if (ok) {
        var preview = previewLines(piece, S.dragTarget.c, S.dragTarget.r);
        g.save();
        g.globalAlpha = 0.16 + Math.sin(game.time * 8) * 0.06;
        g.fillStyle = '#ffd75e';
        for (var pr = 0; pr < preview.rows.length; pr++) {
          g.fillRect(S.boardX, S.boardY + preview.rows[pr] * S.cell, S.boardSize, S.cell);
        }
        for (var pc = 0; pc < preview.cols.length; pc++) {
          g.fillRect(S.boardX + preview.cols[pc] * S.cell, S.boardY, S.cell, S.boardSize);
        }
        g.restore();
      }
    }

    // filled cells
    for (var r2 = 0; r2 < N; r2++) {
      for (var c2 = 0; c2 < N; c2++) {
        var k = idx(c2, r2);
        var v = S.grid[k];
        if (v == null) continue;
        var a = S.cellAnim[k];
        var scale = a >= 1 ? 1 : E.backOut(a);
        drawCube(g, S.boardX + c2 * S.cell, S.boardY + r2 * S.cell, S.cell, COLORS[v % COLORS.length], scale);
      }
    }

    // expanding rings where lines were cleared
    for (var ci = 0; ci < S.clears.length; ci++) {
      var cl = S.clears[ci];
      var k2 = M.clamp(cl.t / 0.4, 0, 1);
      g.save();
      g.globalAlpha = (1 - k2) * 0.7;
      g.strokeStyle = cl.color;
      g.lineWidth = S.cell * 0.12 * (1 - k2);
      g.beginPath();
      g.arc(cl.x, cl.y, S.cell * 0.2 + k2 * S.cell * 0.9, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }
  }

  /** Which rows/cols would be completed if `piece` landed at (c,r). */
  function previewLines(piece, c, r) {
    var occupied = {};
    for (var i = 0; i < piece.cells.length; i++) {
      occupied[idx(c + piece.cells[i].c, r + piece.cells[i].r)] = 1;
    }
    function filled(cc, rr) {
      return S.grid[idx(cc, rr)] != null || occupied[idx(cc, rr)] === 1;
    }
    var rows = [],
      cols = [];
    for (var rr2 = 0; rr2 < N; rr2++) {
      var full = true;
      for (var cc2 = 0; cc2 < N; cc2++) {
        if (!filled(cc2, rr2)) {
          full = false;
          break;
        }
      }
      if (full) rows.push(rr2);
    }
    for (var cc3 = 0; cc3 < N; cc3++) {
      var full2 = true;
      for (var rr3 = 0; rr3 < N; rr3++) {
        if (!filled(cc3, rr3)) {
          full2 = false;
          break;
        }
      }
      if (full2) cols.push(cc3);
    }
    return { rows: rows, cols: cols };
  }

  function drawTray(g) {
    var u = game.unit;
    for (var i = 0; i < S.tray.length; i++) {
      var entry = S.tray[i];
      if (!entry || entry.used) continue;
      if (S.drag && S.drag.slot === i) continue; // drawn at the cursor instead

      var slot = traySlotRect(i);
      var piece = entry.piece;
      var cs = S.trayCell;
      var pw = piece.w * cs;
      var ph = piece.h * cs;
      var ox = slot.x + (slot.w - pw) / 2;
      var oy = slot.y + (slot.h - ph) / 2;

      var dead = !fitsAnywhere(piece);
      g.save();
      if (dead) g.globalAlpha = 0.35;
      for (var k = 0; k < piece.cells.length; k++) {
        drawCube(
          g,
          ox + piece.cells[k].c * cs,
          oy + piece.cells[k].r * cs,
          cs,
          COLORS[entry.color % COLORS.length],
          1
        );
      }
      g.restore();
    }

    // the piece being dragged, lifted above the finger
    if (S.drag) {
      var e2 = S.tray[S.drag.slot];
      var p2 = e2.piece;
      var cs2 = S.cell;
      var px = S.drag.x - (p2.w * cs2) / 2;
      var py = S.drag.y - (p2.h * cs2) / 2 - game.unit * 9;
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.5)';
      g.shadowBlur = game.unit * 2;
      g.shadowOffsetY = game.unit * 1.2;
      for (var m = 0; m < p2.cells.length; m++) {
        drawCube(g, px + p2.cells[m].c * cs2, py + p2.cells[m].r * cs2, cs2, COLORS[e2.color % COLORS.length], 1, 0.95);
      }
      g.restore();
    }
  }

  function drawHeader(g) {
    var u = game.unit,
      W = game.w;
    var h = S.headerH;

    g.save();
    var grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, 'rgba(6,8,20,0.75)');
    grd.addColorStop(1, 'rgba(6,8,20,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, W, h);
    g.restore();

    D.text(g, 'Bölüm ' + S.level, W / 2, h * 0.25, { size: u * 4.6, color: '#fff' });

    // goal progress bar
    var bw = Math.min(W * 0.52, u * 44);
    var bh = u * 2.4;
    var bx = W / 2 - bw / 2;
    var by = h * 0.47;
    g.fillStyle = 'rgba(255,255,255,0.12)';
    D.roundRect(g, bx, by, bw, bh, bh / 2);
    g.fill();
    var prog = M.clamp(S.linesCleared / Math.max(1, S.goal), 0, 1);
    var pg = g.createLinearGradient(bx, 0, bx + bw, 0);
    pg.addColorStop(0, '#4dd4ff');
    pg.addColorStop(1, '#6bdf7c');
    g.fillStyle = pg;
    D.roundRect(g, bx, by, Math.max(bh, bw * prog), bh, bh / 2);
    g.fill();
    // One combined status line. Keeping the piece budget out of the top row
    // avoids colliding with the title on a narrow phone.
    var left = S.piecesTarget - S.piecesUsed;
    var status = S.linesCleared + ' / ' + S.goal + ' sıra';
    D.text(g, status, W / 2, by + bh + u * 2.6, {
      size: u * 2.9,
      color: 'rgba(255,255,255,0.65)',
      weight: '600'
    });
    var statusW = D.measure(g, status, u * 2.9, '600');
    D.text(g, '·  ' + left + ' parça', W / 2 + statusW / 2 + u * 1.4, by + bh + u * 2.6, {
      size: u * 2.9,
      color: left <= 5 ? '#ff8f9f' : 'rgba(255,255,255,0.45)',
      align: 'left',
      weight: '700'
    });

    var cx = W - u * 6;
    UI.drawIcon(g, 'coin', cx, h * 0.24, u * 4, '#ffd75e');
    D.text(g, String(save.coins), cx - u * 3, h * 0.24, { size: u * 3.6, color: '#ffd75e', align: 'right' });
  }

  // --- input ----------------------------------------------------------------

  function updatePlayInput(dt) {
    var input = game.input;

    if (S.over) return;

    if (input.pressed && !S.drag) {
      for (var i = 0; i < S.tray.length; i++) {
        var entry = S.tray[i];
        if (!entry || entry.used) continue;
        var slot = traySlotRect(i);
        if (input.over(slot.x, slot.y, slot.w, slot.h)) {
          if (!fitsAnywhere(entry.piece)) {
            A.play('deny');
            toasts.push('Bu parça hiçbir yere sığmıyor', '#ff9a8d');
            break;
          }
          S.drag = { slot: i, x: input.x, y: input.y };
          A.play('pick');
          break;
        }
      }
    }

    if (S.drag) {
      S.drag.x = input.x;
      S.drag.y = input.y;

      // Snap target: the cell under the piece's top-left, computed from the
      // lifted position so the piece is never hidden under the finger.
      var piece = S.tray[S.drag.slot].piece;
      var px = S.drag.x - (piece.w * S.cell) / 2;
      var py = S.drag.y - (piece.h * S.cell) / 2 - game.unit * 9;
      var c = Math.round((px - S.boardX) / S.cell);
      var r = Math.round((py - S.boardY) / S.cell);

      var near =
        px > S.boardX - S.cell * 1.5 &&
        px < S.boardX + S.boardSize + S.cell * 0.5 &&
        py > S.boardY - S.cell * 1.5 &&
        py < S.boardY + S.boardSize + S.cell * 0.5;

      S.dragTarget = near ? { c: c, r: r, valid: fits(piece, c, r) } : null;

      if (input.released) {
        if (S.dragTarget && S.dragTarget.valid) {
          placePiece(S.drag.slot, S.dragTarget.c, S.dragTarget.r);
        } else {
          A.play('deny');
        }
        S.drag = null;
        S.dragTarget = null;
      }
    }
  }

  // --- modals ---------------------------------------------------------------

  function showWinModal() {
    var stars = S.pendingStars;
    var coins = S.pendingCoins;
    var isFinal = S.level === FINAL_LEVEL;

    var btnNext = new UI.Button({
      label: isFinal ? 'Sonsuz moda geç' : 'Sonraki bölüm',
      icon: 'next',
      color: '#3ecf8e',
      onClick: function () {
        save.coins += S.doubled ? coins * 2 : coins;
        persist(true);
        modal.hide();
        var next = S.level + 1;
        maybeInterstitial(next, function () {
          loadLevel(next);
        });
      }
    });
    var btnDouble = new UI.Button({
      label: 'Ödülü 2x yap',
      icon: 'ad',
      color: '#ffb300',
      textColor: '#241a00',
      pulse: true,
      onClick: function () {
        if (S.doubled) return;
        reward.request(
          REWARD.doubleCoins,
          'Ödül videosu yükleniyor…',
          function () {
            S.doubled = true;
            btnDouble.enabled = false;
            btnDouble.label = 'Ödül 2x oldu!';
            btnDouble.pulse = false;
            A.play('coin');
          },
          function () {
            toasts.push('Video tamamlanmadı', '#ff9a8d');
          }
        );
      }
    });

    modal.show({
      accent: '#3ecf8e',
      buttons: isFinal ? [btnNext] : [btnDouble, btnNext],
      dismissable: false,
      tall: true,
      render: function (g, cw, ch, u, t) {
        D.text(g, isFinal ? 'Son bölüm tamam!' : 'Bölüm tamam!', cw / 2, u * 11, {
          size: u * 6.6,
          color: '#fff',
          glow: '#3ecf8e',
          glowSize: u * 3
        });
        var sy = u * 26;
        var sr = u * 7;
        for (var i = 0; i < 3; i++) {
          var appear = M.clamp((t - 0.15 - i * 0.16) * 5, 0, 1);
          var pop = E.backOut(appear);
          g.save();
          g.translate(cw / 2 + (i - 1) * sr * 2.3, sy);
          g.scale(0.4 + pop * 0.6, 0.4 + pop * 0.6);
          if (i < stars) {
            g.shadowColor = '#ffd75e';
            g.shadowBlur = u * 3;
            g.fillStyle = '#ffd75e';
          } else {
            g.fillStyle = 'rgba(255,255,255,0.13)';
          }
          D.star(g, 0, 0, sr, sr * 0.44, 5, 0);
          g.fill();
          g.restore();
        }
        D.text(g, S.linesCleared + ' sıra · ' + S.score + ' puan', cw / 2, u * 38, {
          size: u * 3.8,
          color: 'rgba(255,255,255,0.72)',
          weight: '600'
        });
        if (isFinal) {
          D.text(g, 'Bölümler bitti — sonsuz mod devam ediyor.', cw / 2, u * 43.5, {
            size: u * 2.9,
            color: 'rgba(255,255,255,0.5)',
            weight: '600'
          });
        }
        UI.drawIcon(g, 'coin', cw / 2 - u * 5, u * 50, u * 5.5, '#ffd75e');
        D.text(g, '+' + (S.doubled ? coins * 2 : coins), cw / 2 + u * 1.5, u * 50, {
          size: u * 5.5,
          color: '#ffd75e',
          align: 'left'
        });
      }
    });
  }

  var usedContinue = false;
  function showLoseModal() {
    var btnContinue = new UI.Button({
      label: 'Yer aç ve devam et',
      icon: 'ad',
      color: '#ffb300',
      textColor: '#241a00',
      pulse: true,
      enabled: !usedContinue,
      onClick: function () {
        reward.request(
          REWARD.clearBoard,
          'Devam etmek için video…',
          function () {
            usedContinue = true;
            modal.hide();
            clearSpace();
          },
          function () {
            toasts.push('Video tamamlanmadı', '#ff9a8d');
          }
        );
      }
    });
    var btnRetry = new UI.Button({
      label: 'Yeniden dene',
      icon: 'restart',
      color: '#5b6bff',
      onClick: function () {
        modal.hide();
        usedContinue = false;
        loadLevel(S.level);
      }
    });
    var btnHome = new UI.Button({
      label: 'Ana menü',
      icon: 'home',
      style: 'ghost',
      color: '#aab4ff',
      onClick: function () {
        modal.hide();
        usedContinue = false;
        S.screen = 'home';
      }
    });

    modal.show({
      accent: '#ff4d6d',
      buttons: usedContinue ? [btnRetry, btnHome] : [btnContinue, btnRetry, btnHome],
      dismissable: false,
      tall: true,
      render: function (g, cw, ch, u) {
        D.text(g, 'Bölüm bitti', cw / 2, u * 12, { size: u * 6, color: '#fff' });
        D.text(g, S.loseReason || '', cw / 2, u * 20, {
          size: u * 3.4,
          color: 'rgba(255,255,255,0.7)',
          weight: '600'
        });
        D.text(g, S.linesCleared + ' / ' + S.goal + ' sıra temizledin', cw / 2, u * 26, {
          size: u * 3.2,
          color: 'rgba(255,255,255,0.45)',
          weight: '600'
        });
      }
    });
  }

  function showPauseModal() {
    game.setModalPause(true);
    var btnResume = new UI.Button({
      label: 'Devam et',
      icon: 'play',
      color: '#3ecf8e',
      onClick: function () {
        modal.hide();
        game.setModalPause(false);
      }
    });
    var btnRestart = new UI.Button({
      label: 'Yeniden başlat',
      icon: 'restart',
      color: '#5b6bff',
      onClick: function () {
        modal.hide();
        game.setModalPause(false);
        loadLevel(S.level);
      }
    });
    var btnSound = new UI.Button({
      label: save.muted ? 'Ses: Kapalı' : 'Ses: Açık',
      style: 'ghost',
      color: '#aab4ff',
      onClick: function () {
        save.muted = !save.muted;
        A.setUserMuted(save.muted);
        btnSound.label = save.muted ? 'Ses: Kapalı' : 'Ses: Açık';
        persist(true);
      }
    });
    var btnHome = new UI.Button({
      label: 'Ana menü',
      icon: 'home',
      style: 'ghost',
      color: '#aab4ff',
      onClick: function () {
        modal.hide();
        game.setModalPause(false);
        S.screen = 'home';
      }
    });
    modal.show({
      accent: '#6c8cff',
      buttons: [btnResume, btnRestart, btnSound, btnHome],
      dismissable: true,
      tall: true,
      onDismiss: function () {
        game.setModalPause(false);
      },
      render: function (g, cw, ch, u) {
        D.text(g, 'Duraklatıldı', cw / 2, u * 10, { size: u * 6, color: '#fff' });
        D.text(g, 'Bölüm ' + S.level, cw / 2, u * 17, {
          size: u * 3.6,
          color: 'rgba(255,255,255,0.6)',
          weight: '600'
        });
      }
    });
  }

  var levelsSinceAd = 0;
  function maybeInterstitial(nextLevel, done) {
    levelsSinceAd++;
    if (levelsSinceAd >= 4 && nextLevel > 4) {
      levelsSinceAd = 0;
      game.setModalPause(true);
      Y.interstitialAd().then(function () {
        game.setModalPause(false);
        done();
      });
    } else {
      done();
    }
  }

  // --- home / select --------------------------------------------------------

  function buildHomeButtons() {
    homeButtons.play = new UI.Button({
      label: save.level > 1 ? 'Devam et · Bölüm ' + save.level : 'Başla',
      icon: 'play',
      color: '#3ecf8e',
      onClick: function () {
        A.unlock();
        loadLevel(save.level);
      }
    });
    homeButtons.replay = new UI.Button({
      label: 'Bölüm seç',
      style: 'ghost',
      color: '#aab4ff',
      onClick: function () {
        S.screen = 'select';
        S.selectPage = Math.floor((save.level - 1) / 30);
      }
    });
    homeButtons.sound = new UI.Button({
      icon: save.muted ? 'mute' : 'sound',
      style: 'icon',
      color: '#2a3158',
      onClick: function () {
        save.muted = !save.muted;
        A.setUserMuted(save.muted);
        homeButtons.sound.icon = save.muted ? 'mute' : 'sound';
        persist(true);
      }
    });
  }

  function drawHome(g) {
    var W = game.w,
      H = game.h,
      u = game.unit,
      t = game.time;

    // Animated cluster of cubes.
    var cs = u * 6;
    var pat = [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [2, 1],
      [0, 2],
      [1, 2],
      [2, 2]
    ];
    for (var i = 0; i < pat.length; i++) {
      var ph = t * 2 + i * 0.5;
      var bob = Math.sin(ph) * u * 0.9;
      drawCube(
        g,
        W / 2 - cs * 1.5 + pat[i][0] * cs,
        H * 0.2 + pat[i][1] * cs + bob,
        cs,
        COLORS[i % COLORS.length],
        0.92 + Math.sin(ph) * 0.06
      );
    }

    D.text(g, 'CUBE BLAST', W / 2, H * 0.47, {
      size: Math.min(u * 10, W * 0.15),
      color: '#fff',
      glow: '#b56bff',
      glowSize: u * 5
    });
    D.text(g, 'Blokları yerleştir, sıraları patlat', W / 2, H * 0.545, {
      size: u * 3.6,
      color: 'rgba(255,255,255,0.65)',
      weight: '600'
    });

    var stars = totalStars();
    if (stars > 0) {
      g.save();
      g.fillStyle = '#ffd75e';
      D.star(g, W / 2 - u * 4, H * 0.605, u * 2.6, u * 1.1, 5, 0);
      g.fill();
      g.restore();
      D.text(g, String(stars), W / 2, H * 0.605, { size: u * 4.4, color: '#ffd75e', align: 'left' });
    }

    var bw = Math.min(W * 0.72, u * 52);
    var bh = u * 10;
    homeButtons.play.setRect(W / 2 - bw / 2, H * 0.7, bw, bh);
    homeButtons.replay.setRect(W / 2 - bw / 2, H * 0.7 + bh + u * 2.6, bw, bh * 0.82);
    homeButtons.sound.setRect(W - u * 11, u * 4, u * 8, u * 8);
    homeButtons.play.draw(g, t);
    homeButtons.replay.draw(g, t);
    homeButtons.sound.draw(g, t);
  }

  var selectRects = [];
  function drawSelect(g) {
    var W = game.w,
      H = game.h,
      u = game.unit;
    var page = S.selectPage || 0;
    var perPage = 30;

    D.text(g, 'Bölüm seç', W / 2, u * 8, { size: u * 6, color: '#fff' });

    var cols = game.portrait ? 5 : 10;
    var rows = Math.ceil(perPage / cols);
    var gap = u * 2;
    var cw = Math.min((W - u * 10 - gap * (cols - 1)) / cols, u * 14);
    var ch = cw;
    var gridW = cols * cw + (cols - 1) * gap;
    var gridH = rows * ch + (rows - 1) * gap;
    var gx = (W - gridW) / 2;
    var gy = Math.max(u * 16, (H - gridH) / 2 - u * 4);

    selectRects = [];
    for (var i = 0; i < perPage; i++) {
      var n = page * perPage + i + 1;
      var x = gx + (i % cols) * (cw + gap);
      var y = gy + Math.floor(i / cols) * (ch + gap);
      var unlocked = n <= save.level;
      var st = save.stars[n] || 0;
      selectRects.push({ x: x, y: y, w: cw, h: ch, level: n, unlocked: unlocked });

      g.save();
      g.globalAlpha = unlocked ? 1 : 0.3;
      g.fillStyle = unlocked ? (st ? 'rgba(62,207,142,0.2)' : 'rgba(181,107,255,0.18)') : 'rgba(255,255,255,0.05)';
      D.roundRect(g, x, y, cw, ch, cw * 0.22);
      g.fill();
      g.strokeStyle = unlocked ? (st ? 'rgba(62,207,142,0.6)' : 'rgba(181,107,255,0.5)') : 'rgba(255,255,255,0.1)';
      g.lineWidth = Math.max(1, u * 0.22);
      D.roundRect(g, x, y, cw, ch, cw * 0.22);
      g.stroke();
      D.text(g, String(n), x + cw / 2, y + ch * 0.42, {
        size: cw * 0.34,
        color: unlocked ? '#fff' : 'rgba(255,255,255,0.5)'
      });
      for (var s = 0; s < 3; s++) {
        g.fillStyle = s < st ? '#ffd75e' : 'rgba(255,255,255,0.15)';
        D.star(g, x + cw / 2 + (s - 1) * cw * 0.2, y + ch * 0.74, cw * 0.08, cw * 0.035, 5, 0);
        g.fill();
      }
      g.restore();
    }

    var by = gy + gridH + u * 5;
    buttons.selPrev.setRect(W / 2 - u * 16, by, u * 8, u * 8);
    buttons.selNext.setRect(W / 2 + u * 8, by, u * 8, u * 8);
    buttons.selBack.setRect(u * 3, u * 4, u * 8, u * 8);
    buttons.selPrev.enabled = page > 0;

    g.save();
    var pc = buttons.selPrev;
    g.translate(pc.x + pc.w / 2, pc.y + pc.h / 2);
    g.rotate(Math.PI);
    g.translate(-(pc.x + pc.w / 2), -(pc.y + pc.h / 2));
    pc.draw(g, game.time);
    g.restore();
    buttons.selNext.draw(g, game.time);
    buttons.selBack.draw(g, game.time);

    D.text(g, page * perPage + 1 + ' – ' + (page + 1) * perPage, W / 2, by + u * 4, {
      size: u * 3.4,
      color: 'rgba(255,255,255,0.6)',
      weight: '600'
    });
  }

  // --- play buttons ---------------------------------------------------------

  function buildPlayButtons() {
    buttons.pause = new UI.Button({
      icon: 'pause',
      style: 'icon',
      color: '#2a3158',
      onClick: showPauseModal
    });
    buttons.restart = new UI.Button({
      icon: 'restart',
      style: 'icon',
      color: '#2a3158',
      onClick: function () {
        loadLevel(S.level);
      }
    });
    buttons.refresh = new UI.Button({
      icon: 'shuffle',
      style: 'icon',
      color: '#c46bff',
      onClick: function () {
        if (save.coins >= COST.refresh) {
          save.coins -= COST.refresh;
          refillTray();
          persist(true);
          A.play('whoosh');
          toasts.push('Parçalar yenilendi', '#c9a6ff');
        } else {
          reward.request(
            REWARD.refresh,
            'Yeni parçalar için video…',
            function () {
              refillTray();
              A.play('whoosh');
              toasts.push('Parçalar yenilendi', '#c9a6ff');
            },
            function () {
              toasts.push('Video tamamlanmadı', '#ff9a8d');
            }
          );
        }
      }
    });
    buttons.selPrev = new UI.Button({
      icon: 'next',
      style: 'icon',
      color: '#2a3158',
      onClick: function () {
        S.selectPage = Math.max(0, (S.selectPage || 0) - 1);
      }
    });
    buttons.selNext = new UI.Button({
      icon: 'next',
      style: 'icon',
      color: '#2a3158',
      onClick: function () {
        S.selectPage = (S.selectPage || 0) + 1;
      }
    });
    buttons.selBack = new UI.Button({
      icon: 'home',
      style: 'icon',
      color: '#2a3158',
      onClick: function () {
        S.screen = 'home';
      }
    });
  }

  function layoutPlayButtons() {
    var W = game.w,
      u = game.unit;
    buttons.pause.setRect(u * 3, u * 3, u * 7, u * 7);
    buttons.restart.setRect(u * 11.5, u * 3, u * 7, u * 7);
    buttons.refresh.setRect(W - u * 10, S.trayY + S.trayH * 0.5 - u * 4, u * 8, u * 8);
    buttons.refresh.visible = !S.over;
  }

  // --- loop -----------------------------------------------------------------

  function update(dt) {
    toasts.update(dt);
    popups.update(dt);
    reward.update(dt);

    if (S.screen === 'loading') {
      S.loadProgress = Math.min(1, S.loadProgress + dt * 1.6);
      return;
    }

    for (var i = 0; i < S.cellAnim.length; i++) {
      if (S.cellAnim[i] < 1) S.cellAnim[i] = Math.min(1, S.cellAnim[i] + dt * 6);
    }
    for (var c = S.clears.length - 1; c >= 0; c--) {
      S.clears[c].t += dt;
      if (S.clears[c].t > 0.4) S.clears.splice(c, 1);
    }

    var modalActive = modal.update(game, dt);
    if (modalActive || reward.state === 'requesting') return;

    if (S.screen === 'home') {
      homeButtons.play.update(game.input, dt);
      homeButtons.replay.update(game.input, dt);
      homeButtons.sound.update(game.input, dt);
      return;
    }

    if (S.screen === 'select') {
      buttons.selPrev.update(game.input, dt);
      buttons.selNext.update(game.input, dt);
      buttons.selBack.update(game.input, dt);
      if (game.input.released && !game.input.moved) {
        for (var r = 0; r < selectRects.length; r++) {
          var rr = selectRects[r];
          if (rr.unlocked && game.input.over(rr.x, rr.y, rr.w, rr.h)) {
            A.unlock();
            loadLevel(rr.level);
            break;
          }
        }
      }
      if (game.input.wasKey('Escape')) S.screen = 'home';
      return;
    }

    layoutPlayButtons();
    var consumed = false;
    consumed = buttons.pause.update(game.input, dt) || consumed;
    consumed = buttons.restart.update(game.input, dt) || consumed;
    consumed = buttons.refresh.update(game.input, dt) || consumed;

    if (game.input.wasKey('Escape') && !S.over) showPauseModal();
    if (!consumed) updatePlayInput(dt);
  }

  function draw(g) {
    backdrop.draw(g, game);

    if (S.screen === 'loading') {
      UI.drawLoader(g, game, S.loadProgress, 'CUBE BLAST', '#b56bff');
      return;
    }

    if (S.screen === 'home') {
      drawHome(g);
    } else if (S.screen === 'select') {
      drawSelect(g);
    } else {
      drawInfo(g);
      drawBoard(g);
      drawTray(g);
      game.particles.draw(g);
      popups.draw(g, game.unit);
      drawHeader(g);
      buttons.pause.draw(g, game.time);
      buttons.restart.draw(g, game.time);

      buttons.refresh.badge = save.coins >= COST.refresh ? null : null;
      buttons.refresh.icon = save.coins >= COST.refresh ? 'shuffle' : 'ad';
      buttons.refresh.draw(g, game.time);
      var u = game.unit;
      D.text(
        g,
        save.coins >= COST.refresh ? String(COST.refresh) : 'İzle',
        buttons.refresh.x + buttons.refresh.w / 2,
        buttons.refresh.y + buttons.refresh.h + u * 2.2,
        { size: u * 2.6, color: 'rgba(255,255,255,0.6)', weight: '700' }
      );
    }

    if (S.screen !== 'play') game.particles.draw(g);

    modal.draw(g, game);
    toasts.draw(g, game);
    reward.draw(g, game);
  }

  // --- boot -----------------------------------------------------------------

  function boot() {
    var canvas = document.getElementById('c');
    game = new Core.Game({
      canvas: canvas,
      update: update,
      draw: draw,
      resize: layout,
      maxParticles: 700
    });

    backdrop = new UI.Backdrop(['#2a1a45', '#0b0718', '#7b3ad9', '#d93a9e', '#3a5bd9']);
    modal = new UI.Modal();
    toasts = new UI.Toasts();
    popups = new UI.Popups();
    reward = new UI.RewardFlow(game);

    // Dev-only inspection handle for the smoke test in tools/. Never exposed
    // inside Playables.
    if (!Y.inPlayables) {
      global.__S = S;
      global.__api = {
        loadLevel: loadLevel,
        save: save,
        fits: fits,
        place: placePiece,
        N: N
      };
    }

    buildHomeButtons();
    buildPlayButtons();

    game.start();
    requestAnimationFrame(function () {
      Y.firstFrameReady();
    });

    var unlock = function () {
      A.unlock();
      if (!save.muted) A.startMusic('bright');
    };
    canvas.addEventListener('pointerdown', unlock, { once: true });
    canvas.addEventListener('touchstart', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });

    Y.load('main').then(function (str) {
      deserialize(str);
      A.setUserMuted(save.muted);
      homeButtons.sound.icon = save.muted ? 'mute' : 'sound';
      homeButtons.play.label = save.level > 1 ? 'Devam et · Bölüm ' + save.level : 'Başla';

      game.tweens.add({
        dur: Math.max(0, 0.6 - S.loadProgress) + 0.35,
        onDone: function () {
          S.loadProgress = 1;
          S.screen = 'home';
          Y.gameReady();
        }
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
