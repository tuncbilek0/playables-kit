/**
 * Prism Sort — colour-sorting puzzle.
 *
 * Loop: pour balls between tubes until each tube holds one colour.
 * Meta: stars per level (based on par), coins, and three rewarded-ad boosts.
 */
(function (global) {
  'use strict';

  var M = Core.M,
    E = Core.E,
    D = Core.D,
    L = Levels;

  // Hard-coded reward ids. Must be stable and contain no user data.
  var REWARD = {
    doubleCoins: 'prism-sort-double-coins-v1',
    extraTube: 'prism-sort-extra-tube-v1',
    hintPack: 'prism-sort-hint-pack-v1',
    undoPack: 'prism-sort-undo-pack-v1',
    revive: 'prism-sort-unstuck-v1'
  };

  var FINAL_LEVEL = 120; // after this we announce the ending, then go endless

  var COST = { hint: 30, tube: 60 };

  // Distinguishable across the common colour-vision deficiencies; the optional
  // symbol overlay covers the rest.
  var PALETTE = [
    '#ff4d6d',
    '#4dd4ff',
    '#ffd93d',
    '#6bdf7c',
    '#b56bff',
    '#ff9f45',
    '#3f7dfb',
    '#ff6fd8',
    '#2ee6c4',
    '#c9d64f',
    '#f56464',
    '#8f9bff'
  ];

  var SYMBOLS = ['circle', 'square', 'triangle', 'diamond', 'cross', 'hex', 'ring', 'star', 'wedge', 'bar', 'dot3', 'arc'];

  // --- state ----------------------------------------------------------------

  var game, backdrop, modal, toasts, popups, reward;
  var save = {
    v: 1,
    level: 1,
    coins: 120,
    stars: {},
    muted: false,
    symbols: false,
    seen: false
  };

  var S = {
    screen: 'loading', // loading | home | play
    level: 1,
    tubes: [],
    par: 0,
    colors: 0,
    moves: 0,
    selected: -1,
    history: [],
    flying: [],
    tubeRects: [],
    extraTubes: 0,
    hintMove: null,
    hintGlow: 0,
    won: false,
    winT: 0,
    loadProgress: 0,
    shakeTube: -1,
    shakeT: 0,
    completedPulse: {},
    introT: 0
  };

  var buttons = {};
  var homeButtons = {};

  // --- persistence ----------------------------------------------------------

  function serialize() {
    return JSON.stringify(save);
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
      save.symbols = !!o.symbols;
      save.seen = !!o.seen;
    } catch (e) {
      Y.logWarning('save parse failed');
    }
  }

  function persist(immediate) {
    Y.save(serialize(), 'main', immediate ? 0 : 700);
  }

  function totalStars() {
    var n = 0;
    for (var k in save.stars) if (Object.prototype.hasOwnProperty.call(save.stars, k)) n += save.stars[k];
    return n;
  }

  // --- level flow -----------------------------------------------------------

  function loadLevel(n) {
    var data = L.build(n);
    // A level load must always start from a clean UI. Beyond hiding an open
    // card, pending tweens have to go: the win card is opened by a delayed
    // tween, so restarting during the win animation would pop a stale card
    // over the fresh level and freeze it.
    game.tweens.clear();
    modal.hide();
    game.setModalPause(false);
    S.level = n;
    S.tubes = data.tubes;
    S.par = data.par;
    S.colors = data.colors;
    S.moves = 0;
    S.selected = -1;
    S.history = [];
    S.flying.length = 0;
    S.extraTubes = 0;
    S.hintMove = null;
    S.hintGlow = 0;
    S.won = false;
    S.winT = 0;
    S.completedPulse = {};
    S.introT = 0;
    S.screen = 'play';
    game.particles.clear();
    popups.clear();
    layout();
  }

  function starsFor(moves, par) {
    if (moves <= par) return 3;
    if (moves <= Math.ceil(par * 1.45)) return 2;
    return 1;
  }

  function onWin() {
    if (S.won) return;
    S.won = true;
    S.winT = 0;
    S.selected = -1;

    var stars = starsFor(S.moves, S.par);
    var prev = save.stars[S.level] || 0;
    if (stars > prev) save.stars[S.level] = stars;

    var baseCoins = 12 + stars * 6;
    S.pendingCoins = baseCoins;
    S.pendingStars = stars;
    S.doubled = false;

    if (S.level >= save.level) save.level = Math.min(S.level + 1, 9999);
    persist(true);
    Y.sendScore(totalStars());

    A.play('win');
    game.flash(0.4, '#ffe9a8');
    game.shake(0.5);
    confetti();

    // Let the win animation land before the card appears.
    game.tweens.add({
      dur: 0.85,
      onDone: function () {
        showWinModal();
      }
    });
  }

  function confetti() {
    var W = game.w;
    for (var i = 0; i < 90; i++) {
      game.particles.spawn({
        x: M.rand(0, W),
        y: M.rand(-game.h * 0.25, 0),
        vx: M.rand(-60, 60),
        vy: M.rand(90, 260),
        ay: 120,
        ttl: M.rand(1.4, 2.6),
        r: M.rand(game.unit * 0.6, game.unit * 1.5),
        color: M.pick(PALETTE),
        shape: Math.random() < 0.5 ? 'square' : 'circle',
        spin: M.rand(-9, 9),
        drag: 0.99,
        fade: 'none'
      });
    }
  }

  // --- moves ----------------------------------------------------------------

  function pushHistory() {
    // extraTubes travels with the snapshot: undoing past an "add tube" must
    // restore the tube COUNT too, or the layout keeps a rect for a tube that
    // no longer exists.
    S.history.push({ tubes: L.cloneState(S.tubes), moves: S.moves, extraTubes: S.extraTubes });
    if (S.history.length > 200) S.history.shift();
  }

  function doPour(from, to) {
    var n = L.pourCount(S.tubes, from, to);
    if (n <= 0) return false;

    pushHistory();
    var color = L.topOf(S.tubes[from]);
    var startIndex = S.tubes[to].length;

    L.applyPour(S.tubes, from, to);
    S.moves++;
    S.hintMove = null;

    var srcRect = S.tubeRects[from];
    var dstRect = S.tubeRects[to];
    for (var i = 0; i < n; i++) {
      // Each ball leaves from the source's mouth and lands in sequence.
      S.flying.push({
        color: color,
        destTube: to,
        destIndex: startIndex + i,
        t: -i * 0.055,
        dur: 0.3,
        fromX: srcRect ? srcRect.x + srcRect.w / 2 : 0,
        fromY: srcRect ? srcRect.y : 0,
        arc: M.rand(-1, 1)
      });
    }

    A.play('pick');
    game.tweens.add({
      delay: 0.22,
      dur: 0.01,
      onDone: function () {
        A.play('drop');
      }
    });

    // Celebrate a finished tube the moment it completes.
    if (L.isComplete(S.tubes[to])) {
      game.tweens.add({
        delay: 0.3,
        dur: 0.01,
        onDone: function () {
          if (!S.tubeRects[to]) return;
          var r = S.tubeRects[to];
          S.completedPulse[to] = 1;
          A.play('combo', Object.keys(S.completedPulse).length);
          game.particles.burst(r.x + r.w / 2, r.y + r.h * 0.5, 22, {
            color: PALETTE[color % PALETTE.length],
            speedMin: 50,
            speedMax: 220,
            ttlMin: 0.4,
            ttlMax: 0.9,
            rMin: game.unit * 0.4,
            rMax: game.unit * 1.1,
            glow: game.unit * 2,
            gravity: 120
          });
          popups.push(r.x + r.w / 2, r.y + r.h * 0.35, 'Tamam!', PALETTE[color % PALETTE.length], 0.8);
          game.shake(0.22);
        }
      });
    }

    if (L.isSolved(S.tubes)) {
      game.tweens.add({
        delay: 0.36,
        dur: 0.01,
        onDone: onWin
      });
    } else {
      // Only warn about a dead end once the animation has settled.
      game.tweens.add({
        delay: 0.4,
        dur: 0.01,
        onDone: function () {
          if (!S.won && L.isStuck(S.tubes)) showStuckModal();
        }
      });
    }
    persist();
    return true;
  }

  function undo() {
    if (!S.history.length || S.won) return;
    var prev = S.history.pop();
    S.tubes = prev.tubes;
    S.moves = prev.moves;
    S.extraTubes = prev.extraTubes || 0;
    S.selected = -1;
    S.flying.length = 0;
    S.completedPulse = {};
    S.hintMove = null;
    layout(); // tube count may have changed; rects must follow
    A.play('whoosh');
    persist();
  }

  function addExtraTube() {
    if (S.extraTubes >= 2) {
      toasts.push('Bu bölümde daha fazla tüp yok', '#ff9a8d');
      return false;
    }
    pushHistory();
    S.tubes.push([]);
    S.extraTubes++;
    S.selected = -1;
    layout();
    A.play('powerup');
    game.flash(0.22, '#8dffb0');
    toasts.push('+1 tüp eklendi', '#8dffb0');
    persist();
    return true;
  }

  function useHint() {
    if (S.won) return;
    var mv = L.hint(S.tubes);
    if (!mv) {
      toasts.push('Hamle kalmadı', '#ff9a8d');
      return false;
    }
    S.hintMove = mv;
    S.hintGlow = 1;
    S.selected = -1;
    A.play('powerup');
    return true;
  }

  function tapTube(i) {
    if (S.won || S.flying.length) return;
    var t = S.tubes[i];
    if (!t) return; // rects and state can only disagree for one frame, but never crash

    if (S.selected === -1) {
      if (!t.length) {
        A.play('deny');
        return;
      }
      if (L.isComplete(t)) {
        A.play('deny');
        bump(i);
        return;
      }
      S.selected = i;
      A.play('pick');
      return;
    }

    if (S.selected === i) {
      S.selected = -1;
      A.play('tap');
      return;
    }

    if (L.canPour(S.tubes, S.selected, i)) {
      var from = S.selected;
      S.selected = -1;
      doPour(from, i);
    } else {
      // Re-select if the new tube is a valid source; otherwise show a refusal.
      if (t.length && !L.isComplete(t)) {
        S.selected = i;
        A.play('pick');
      } else {
        A.play('deny');
        bump(i);
        S.selected = -1;
      }
    }
  }

  function bump(i) {
    S.shakeTube = i;
    S.shakeT = 0.32;
  }

  // --- layout ---------------------------------------------------------------
  // Recomputed on every resize. Tube rects are the single source of truth for
  // both drawing and hit-testing, so the two can never drift apart.

  function layout() {
    if (!game) return;
    var W = game.w,
      H = game.h,
      u = game.unit;

    var n = S.tubes.length;
    if (!n) return;

    var headerH = u * 13;
    var footerH = u * 14;
    var padX = u * 4;
    var availW = W - padX * 2;
    var availH = H - headerH - footerH;

    // Pick the row count that maximises tube size for the current aspect ratio.
    var best = null;
    for (var rows = 1; rows <= 4; rows++) {
      var perRow = Math.ceil(n / rows);
      var gapX = u * 2.2;
      var gapY = u * 3.4;
      // The drawn gap is max(u * 1.8, tubeW * 0.28) (see below), so the width
      // budget has to hold for both the fixed and the proportional gap.
      // Using only the fixed gap let wide rows (10+ tubes in landscape)
      // overflow the screen edges.
      var tw = Math.min(
        (availW - gapX * (perRow - 1)) / perRow,
        availW / (perRow + 0.28 * (perRow - 1))
      );
      var th = (availH - gapY * (rows - 1)) / rows;
      // A tube is ~3.1x taller than wide (4 balls + neck + padding).
      var byW = tw;
      var byH = th / 3.1;
      var size = Math.min(byW, byH);
      if (size <= 0) continue;
      var score = size;
      // Slight preference for fewer rows when it costs nothing, and never make
      // a row so wide that tubes get hair-thin.
      if (rows > 1) score *= 0.995;
      if (!best || score > best.score) {
        best = { rows: rows, perRow: perRow, size: size, gapX: gapX, gapY: gapY, score: score };
      }
    }
    if (!best) {
      // Degenerate viewport: fall back to a single row rather than keeping
      // stale rects from the previous layout.
      best = { rows: 1, perRow: n, size: Math.max(1, availW / n), gapX: u, gapY: u };
    }

    var tubeW = Math.min(best.size, u * 16);
    var tubeH = tubeW * 3.1;
    var gapX2 = Math.max(u * 1.8, tubeW * 0.28);
    var gapY2 = u * 3.2;

    var rowsTotal = Math.ceil(n / best.perRow);
    var totalH = rowsTotal * tubeH + (rowsTotal - 1) * gapY2;
    var startY = headerH + (availH - totalH) / 2;

    S.tubeRects = [];
    for (var i = 0; i < n; i++) {
      var row = Math.floor(i / best.perRow);
      var inRow = i % best.perRow;
      // Last row may be short — centre it instead of left-aligning.
      var countThisRow = Math.min(best.perRow, n - row * best.perRow);
      var rowW = countThisRow * tubeW + (countThisRow - 1) * gapX2;
      var startX = (W - rowW) / 2;
      S.tubeRects.push({
        x: startX + inRow * (tubeW + gapX2),
        y: startY + row * (tubeH + gapY2),
        w: tubeW,
        h: tubeH
      });
    }

    S.ballR = tubeW * 0.38;
    S.headerH = headerH;
    S.footerH = footerH;
  }

  // --- drawing --------------------------------------------------------------

  function ballCenter(rect, index) {
    var pad = rect.w * 0.12;
    var slotH = (rect.h - pad * 2) / L.CAP;
    return {
      x: rect.x + rect.w / 2,
      y: rect.y + rect.h - pad - slotH * (index + 0.5)
    };
  }

  function drawSymbol(g, kind, x, y, r, color) {
    g.save();
    g.globalAlpha = 0.5;
    g.fillStyle = color;
    g.strokeStyle = color;
    g.lineWidth = r * 0.22;
    g.translate(x, y);
    var s = r * 0.5;
    if (kind === 'circle') {
      g.beginPath();
      g.arc(0, 0, s * 0.7, 0, Math.PI * 2);
      g.fill();
    } else if (kind === 'square') {
      g.fillRect(-s * 0.6, -s * 0.6, s * 1.2, s * 1.2);
    } else if (kind === 'triangle') {
      g.beginPath();
      g.moveTo(0, -s * 0.8);
      g.lineTo(s * 0.75, s * 0.6);
      g.lineTo(-s * 0.75, s * 0.6);
      g.closePath();
      g.fill();
    } else if (kind === 'diamond') {
      g.beginPath();
      g.moveTo(0, -s * 0.85);
      g.lineTo(s * 0.7, 0);
      g.lineTo(0, s * 0.85);
      g.lineTo(-s * 0.7, 0);
      g.closePath();
      g.fill();
    } else if (kind === 'cross') {
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(-s * 0.6, -s * 0.6);
      g.lineTo(s * 0.6, s * 0.6);
      g.moveTo(s * 0.6, -s * 0.6);
      g.lineTo(-s * 0.6, s * 0.6);
      g.stroke();
    } else if (kind === 'hex') {
      g.beginPath();
      for (var i = 0; i < 6; i++) {
        var a = (i / 6) * Math.PI * 2;
        var px = Math.cos(a) * s * 0.78,
          py = Math.sin(a) * s * 0.78;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.closePath();
      g.fill();
    } else if (kind === 'ring') {
      g.beginPath();
      g.arc(0, 0, s * 0.68, 0, Math.PI * 2);
      g.stroke();
    } else if (kind === 'star') {
      D.star(g, 0, 0, s * 0.9, s * 0.4, 5, 0);
      g.fill();
    } else if (kind === 'wedge') {
      g.beginPath();
      g.moveTo(0, 0);
      g.arc(0, 0, s * 0.85, -0.6, 0.6);
      g.closePath();
      g.fill();
    } else if (kind === 'bar') {
      g.fillRect(-s * 0.8, -s * 0.22, s * 1.6, s * 0.44);
    } else if (kind === 'dot3') {
      for (var d = -1; d <= 1; d++) {
        g.beginPath();
        g.arc(d * s * 0.55, 0, s * 0.22, 0, Math.PI * 2);
        g.fill();
      }
    } else if (kind === 'arc') {
      g.beginPath();
      g.arc(0, s * 0.2, s * 0.7, Math.PI, 0);
      g.stroke();
    }
    g.restore();
  }

  function drawBall(g, x, y, r, colorIndex, lift) {
    var color = PALETTE[colorIndex % PALETTE.length];
    if (lift) {
      g.save();
      g.globalAlpha = 0.35;
      g.shadowColor = color;
      g.shadowBlur = r * 1.2;
      g.fillStyle = color;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
    D.orb(g, x, y, r, color);
    if (save.symbols) {
      drawSymbol(g, SYMBOLS[colorIndex % SYMBOLS.length], x, y, r, 'rgba(10,12,25,0.85)');
    }
  }

  function drawTube(g, i) {
    var rect = S.tubeRects[i];
    if (!rect) return;
    var tube = S.tubes[i];
    var u = game.unit;

    var ox = 0;
    if (S.shakeTube === i && S.shakeT > 0) {
      ox = Math.sin(S.shakeT * 60) * u * 0.9 * (S.shakeT / 0.32);
    }

    var selected = S.selected === i;
    var hinted = S.hintMove && (S.hintMove[0] === i || S.hintMove[1] === i) && S.hintGlow > 0;
    var complete = L.isComplete(tube);

    g.save();
    g.translate(ox, 0);

    var r = rect.w * 0.42;

    // glass body
    g.save();
    if (complete) {
      var pc = PALETTE[tube[0] % PALETTE.length];
      g.shadowColor = pc;
      g.shadowBlur = u * 2.4 * (0.6 + (S.completedPulse[i] || 0) * 0.8);
    } else if (selected) {
      g.shadowColor = '#ffffff';
      g.shadowBlur = u * 2;
    } else if (hinted) {
      g.shadowColor = '#ffd75e';
      g.shadowBlur = u * 3 * S.hintGlow;
    }
    var grd = g.createLinearGradient(rect.x, 0, rect.x + rect.w, 0);
    grd.addColorStop(0, 'rgba(255,255,255,0.14)');
    grd.addColorStop(0.35, 'rgba(255,255,255,0.05)');
    grd.addColorStop(1, 'rgba(255,255,255,0.11)');
    g.fillStyle = grd;
    D.roundRect(g, rect.x, rect.y, rect.w, rect.h, r);
    g.fill();
    g.restore();

    // clip balls to the glass
    g.save();
    D.roundRect(g, rect.x, rect.y, rect.w, rect.h, r);
    g.clip();

    var ballR = S.ballR;
    for (var b = 0; b < tube.length; b++) {
      // Skip balls still in the air.
      var inFlight = false;
      for (var f = 0; f < S.flying.length; f++) {
        if (S.flying[f].destTube === i && S.flying[f].destIndex === b) {
          inFlight = true;
          break;
        }
      }
      if (inFlight) continue;

      var c = ballCenter(rect, b);
      var lift = 0;
      // The top run of the selected tube floats to show what will pour.
      if (selected && b >= tube.length - L.runLength(tube)) {
        lift = Math.sin(game.time * 4) * ballR * 0.1 - ballR * 0.35;
      }
      drawBall(g, c.x, c.y + lift, ballR, tube[b], selected && lift !== 0);
    }
    g.restore();

    // glass rim + highlight
    g.strokeStyle = complete
      ? D.alpha(PALETTE[tube[0] % PALETTE.length], 0.85)
      : selected
      ? 'rgba(255,255,255,0.85)'
      : hinted
      ? D.alpha('#ffd75e', 0.4 + 0.5 * S.hintGlow)
      : 'rgba(255,255,255,0.3)';
    g.lineWidth = Math.max(1.4, u * (complete || selected ? 0.42 : 0.28));
    D.roundRect(g, rect.x, rect.y, rect.w, rect.h, r);
    g.stroke();

    // vertical sheen
    g.save();
    g.globalAlpha = 0.5;
    var sheen = g.createLinearGradient(rect.x + rect.w * 0.16, 0, rect.x + rect.w * 0.3, 0);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.35)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = sheen;
    D.roundRect(g, rect.x + rect.w * 0.14, rect.y + rect.h * 0.05, rect.w * 0.18, rect.h * 0.9, rect.w * 0.09);
    g.fill();
    g.restore();

    // completion tick
    if (complete) {
      var pulse = S.completedPulse[i] || 0;
      g.save();
      g.globalAlpha = 0.85;
      var ty = rect.y - u * 2.2;
      var tr = u * 1.9 * (1 + pulse * 0.4);
      g.fillStyle = PALETTE[tube[0] % PALETTE.length];
      g.beginPath();
      g.arc(rect.x + rect.w / 2, ty, tr, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = '#0d1026';
      g.lineWidth = Math.max(1.2, tr * 0.24);
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(rect.x + rect.w / 2 - tr * 0.42, ty);
      g.lineTo(rect.x + rect.w / 2 - tr * 0.08, ty + tr * 0.36);
      g.lineTo(rect.x + rect.w / 2 + tr * 0.46, ty - tr * 0.38);
      g.stroke();
      g.restore();
    }

    // hint arrow
    if (hinted) {
      g.save();
      g.globalAlpha = S.hintGlow;
      var isSrc = S.hintMove[0] === i;
      var ay = rect.y - u * 3.6 + Math.sin(game.time * 5) * u * 0.5;
      g.fillStyle = '#ffd75e';
      g.beginPath();
      if (isSrc) {
        g.moveTo(rect.x + rect.w / 2, ay + u * 2);
        g.lineTo(rect.x + rect.w / 2 - u * 1.5, ay - u * 0.6);
        g.lineTo(rect.x + rect.w / 2 + u * 1.5, ay - u * 0.6);
      } else {
        g.moveTo(rect.x + rect.w / 2, ay - u * 0.6);
        g.lineTo(rect.x + rect.w / 2 - u * 1.5, ay + u * 2);
        g.lineTo(rect.x + rect.w / 2 + u * 1.5, ay + u * 2);
      }
      g.closePath();
      g.fill();
      g.restore();
    }

    g.restore();
  }

  function drawFlying(g) {
    for (var i = 0; i < S.flying.length; i++) {
      var f = S.flying[i];
      if (f.t < 0) continue;
      var rect = S.tubeRects[f.destTube];
      if (!rect) continue;
      var target = ballCenter(rect, f.destIndex);
      var k = M.clamp(f.t / f.dur, 0, 1);

      // Rise out of the source, travel across, drop in.
      var liftY = f.fromY - game.unit * 5;
      var x, y;
      if (k < 0.42) {
        var k1 = k / 0.42;
        x = f.fromX;
        y = M.lerp(f.fromY, liftY, E.quadOut(k1));
      } else {
        var k2 = (k - 0.42) / 0.58;
        x = M.lerp(f.fromX, target.x, E.quadInOut(k2));
        var peak = Math.min(liftY, rect.y - game.unit * 5);
        y = M.lerp(liftY, target.y, E.quadIn(k2));
        y -= Math.sin(k2 * Math.PI) * game.unit * 3;
        if (y > target.y) y = target.y;
        if (peak < 0) y = Math.max(y, peak);
      }
      drawBall(g, x, y, S.ballR, f.color, true);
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

    D.text(g, 'Bölüm ' + S.level, W / 2, h * 0.38, { size: u * 5.2, color: '#fff' });
    D.text(g, S.moves + ' hamle  ·  hedef ' + S.par, W / 2, h * 0.72, {
      size: u * 3.2,
      color: 'rgba(255,255,255,0.6)',
      weight: '600'
    });

    // coin purse, right aligned
    var cx = W - u * 6;
    var cy = h * 0.42;
    UI.drawIcon(g, 'coin', cx, cy, u * 4.4, '#ffd75e');
    D.text(g, String(save.coins), cx - u * 3.2, cy, {
      size: u * 4,
      color: '#ffd75e',
      align: 'right'
    });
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
        // Interstitial at a natural break, with the game already paused.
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
        D.text(g, isFinal ? 'Tüm bölümler bitti!' : 'Bölüm tamam!', cw / 2, u * 11, {
          size: u * 7,
          color: '#fff',
          glow: '#3ecf8e',
          glowSize: u * 3
        });

        // stars pop in one at a time
        var sy = u * 26;
        var sr = u * 7;
        for (var i = 0; i < 3; i++) {
          var earned = i < stars;
          var appear = M.clamp((t - 0.15 - i * 0.16) * 5, 0, 1);
          var pop = E.backOut(appear);
          var sx = cw / 2 + (i - 1) * sr * 2.3;
          g.save();
          g.translate(sx, sy);
          g.scale(0.4 + pop * 0.6, 0.4 + pop * 0.6);
          if (earned) {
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

        D.text(g, S.moves + ' hamlede bitirdin', cw / 2, u * 38, {
          size: u * 3.8,
          color: 'rgba(255,255,255,0.72)',
          weight: '600'
        });
        if (isFinal) {
          D.text(g, 'Bundan sonrası sonsuz — bölümler üretilmeye devam edecek.', cw / 2, u * 44, {
            size: u * 2.9,
            color: 'rgba(255,255,255,0.5)',
            weight: '600'
          });
        }

        var coinText = '+' + (S.doubled ? coins * 2 : coins);
        var iconX = cw / 2 - u * 5;
        UI.drawIcon(g, 'coin', iconX, u * 50, u * 5.5, '#ffd75e');
        D.text(g, coinText, cw / 2 + u * 1.5, u * 50, {
          size: u * 5.5,
          color: '#ffd75e',
          align: 'left'
        });
      }
    });
  }

  function showStuckModal() {
    A.play('lose');
    var btnTube = new UI.Button({
      label: 'Fazladan tüp al',
      icon: 'ad',
      color: '#ffb300',
      textColor: '#241a00',
      pulse: true,
      onClick: function () {
        reward.request(
          REWARD.revive,
          'Ödül videosu yükleniyor…',
          function () {
            modal.hide();
            addExtraTube();
          },
          function () {
            toasts.push('Video tamamlanmadı', '#ff9a8d');
          }
        );
      }
    });
    var btnUndo = new UI.Button({
      label: 'Son hamleyi geri al',
      icon: 'undo',
      color: '#5b6bff',
      onClick: function () {
        modal.hide();
        undo();
      }
    });
    var btnRestart = new UI.Button({
      label: 'Bölümü yeniden başlat',
      icon: 'restart',
      style: 'ghost',
      color: '#aab4ff',
      onClick: function () {
        modal.hide();
        loadLevel(S.level);
      }
    });

    modal.show({
      accent: '#ff9a8d',
      buttons: [btnTube, btnUndo, btnRestart],
      dismissable: false,
      tall: true,
      render: function (g, cw, ch, u) {
        D.text(g, 'Hamle kalmadı', cw / 2, u * 13, { size: u * 6.4, color: '#fff' });
        D.text(g, 'Takıldın, ama çıkış yolu var:', cw / 2, u * 22, {
          size: u * 3.6,
          color: 'rgba(255,255,255,0.7)',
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
    var btnSymbols = new UI.Button({
      label: save.symbols ? 'Semboller: Açık' : 'Semboller: Kapalı',
      style: 'ghost',
      color: '#aab4ff',
      onClick: function () {
        save.symbols = !save.symbols;
        btnSymbols.label = save.symbols ? 'Semboller: Açık' : 'Semboller: Kapalı';
        persist(true);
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
      buttons: [btnResume, btnRestart, btnSymbols, btnSound, btnHome],
      dismissable: true,
      tall: true,
      onDismiss: function () {
        game.setModalPause(false);
      },
      render: function (g, cw, ch, u) {
        D.text(g, 'Duraklatıldı', cw / 2, u * 10, { size: u * 6, color: '#fff' });
      }
    });
  }

  var levelsSinceAd = 0;
  function maybeInterstitial(nextLevel, done) {
    levelsSinceAd++;
    // Natural break only, and never in the first few levels — a new player who
    // gets an ad at level 2 churns.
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

  // --- home screen ----------------------------------------------------------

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
      u = game.unit;

    // Animated logo: three orbs settling into a tube.
    var cy = H * 0.3;
    var t = game.time;
    for (var i = 0; i < 4; i++) {
      var a = t * 0.8 + i * 1.5;
      var x = W / 2 + Math.cos(a) * u * (11 + i * 2);
      var y = cy + Math.sin(a * 1.3) * u * 5;
      g.save();
      g.globalAlpha = 0.9;
      D.orb(g, x, y, u * 3.4, PALETTE[i]);
      g.restore();
    }

    D.text(g, 'PRISM SORT', W / 2, H * 0.45, {
      size: Math.min(u * 11, W * 0.15),
      color: '#fff',
      glow: '#6c8cff',
      glowSize: u * 5
    });
    D.text(g, 'Renkleri ayır, tüpleri tamamla', W / 2, H * 0.545, {
      size: u * 3.6,
      color: 'rgba(255,255,255,0.65)',
      weight: '600'
    });

    var stars = totalStars();
    if (stars > 0) {
      var sx = W / 2 - u * 4;
      g.save();
      g.fillStyle = '#ffd75e';
      D.star(g, sx, H * 0.58, u * 2.6, u * 1.1, 5, 0);
      g.fill();
      g.restore();
      D.text(g, String(stars), sx + u * 4, H * 0.58, { size: u * 4.4, color: '#ffd75e', align: 'left' });
    }

    var bw = Math.min(W * 0.72, u * 52);
    var bh = u * 10;
    homeButtons.play.setRect(W / 2 - bw / 2, H * 0.68, bw, bh);
    homeButtons.replay.setRect(W / 2 - bw / 2, H * 0.68 + bh + u * 2.6, bw, bh * 0.82);
    homeButtons.sound.setRect(W - u * 11, u * 4, u * 8, u * 8);

    homeButtons.play.draw(g, t);
    homeButtons.replay.draw(g, t);
    homeButtons.sound.draw(g, t);
  }

  // --- level select ---------------------------------------------------------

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
    var pad = u * 5;
    var gap = u * 2;
    var cw = Math.min((W - pad * 2 - gap * (cols - 1)) / cols, u * 14);
    var ch = cw;
    var gridW = cols * cw + (cols - 1) * gap;
    var gridH = rows * ch + (rows - 1) * gap;
    var gx = (W - gridW) / 2;
    var gy = Math.max(u * 16, (H - gridH) / 2 - u * 4);

    selectRects = [];
    for (var i = 0; i < perPage; i++) {
      var n = page * perPage + i + 1;
      var col = i % cols;
      var row = Math.floor(i / cols);
      var x = gx + col * (cw + gap);
      var y = gy + row * (ch + gap);
      var unlocked = n <= save.level;
      var st = save.stars[n] || 0;

      selectRects.push({ x: x, y: y, w: cw, h: ch, level: n, unlocked: unlocked });

      g.save();
      g.globalAlpha = unlocked ? 1 : 0.3;
      g.fillStyle = unlocked ? (st ? 'rgba(62,207,142,0.2)' : 'rgba(108,140,255,0.18)') : 'rgba(255,255,255,0.05)';
      D.roundRect(g, x, y, cw, ch, cw * 0.22);
      g.fill();
      g.strokeStyle = unlocked ? (st ? 'rgba(62,207,142,0.6)' : 'rgba(108,140,255,0.5)') : 'rgba(255,255,255,0.1)';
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

    // pager
    var by = gy + gridH + u * 5;
    if (!buttons.selPrev) {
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
    buttons.selPrev.setRect(W / 2 - u * 16, by, u * 8, u * 8);
    buttons.selNext.setRect(W / 2 + u * 8, by, u * 8, u * 8);
    buttons.selBack.setRect(u * 3, u * 4, u * 8, u * 8);
    buttons.selPrev.enabled = page > 0;

    g.save();
    g.translate(buttons.selPrev.x + buttons.selPrev.w / 2, buttons.selPrev.y + buttons.selPrev.h / 2);
    g.rotate(Math.PI);
    g.translate(-(buttons.selPrev.x + buttons.selPrev.w / 2), -(buttons.selPrev.y + buttons.selPrev.h / 2));
    buttons.selPrev.draw(g, game.time);
    g.restore();
    buttons.selNext.draw(g, game.time);
    buttons.selBack.draw(g, game.time);

    D.text(g, page * perPage + 1 + ' – ' + (page + 1) * perPage, W / 2, by + u * 4, {
      size: u * 3.4,
      color: 'rgba(255,255,255,0.6)',
      weight: '600'
    });
  }

  // --- footer actions -------------------------------------------------------

  function buildPlayButtons() {
    buttons.pause = new UI.Button({
      icon: 'pause',
      style: 'icon',
      color: '#2a3158',
      onClick: showPauseModal
    });
    buttons.undo = new UI.Button({
      icon: 'undo',
      label: 'Geri',
      color: '#4a5490',
      onClick: undo
    });
    buttons.hint = new UI.Button({
      icon: 'hint',
      label: String(COST.hint),
      color: '#5b6bff',
      onClick: function () {
        if (save.coins >= COST.hint) {
          if (useHint()) {
            save.coins -= COST.hint;
            persist(true);
          }
        } else {
          // No coins? Offer the ad instead of a dead end.
          reward.request(
            REWARD.hintPack,
            'İpucu için video…',
            function () {
              useHint();
            },
            function () {
              toasts.push('Video tamamlanmadı', '#ff9a8d');
            }
          );
        }
      }
    });
    buttons.tube = new UI.Button({
      icon: 'plus',
      label: String(COST.tube),
      color: '#c46bff',
      onClick: function () {
        if (S.extraTubes >= 2) {
          toasts.push('Bu bölümde daha fazla tüp yok', '#ff9a8d');
          return;
        }
        if (save.coins >= COST.tube) {
          if (addExtraTube()) {
            save.coins -= COST.tube;
            persist(true);
          }
        } else {
          reward.request(
            REWARD.extraTube,
            'Ek tüp için video…',
            function () {
              addExtraTube();
            },
            function () {
              toasts.push('Video tamamlanmadı', '#ff9a8d');
            }
          );
        }
      }
    });
    buttons.restart = new UI.Button({
      icon: 'restart',
      style: 'icon',
      color: '#2a3158',
      onClick: function () {
        loadLevel(S.level);
      }
    });
  }

  function layoutPlayButtons() {
    var W = game.w,
      H = game.h,
      u = game.unit;
    var fh = S.footerH;
    var y = H - fh + u * 1.5;
    var bh = u * 9;

    buttons.pause.setRect(u * 3, u * 3.5, u * 7.5, u * 7.5);
    buttons.restart.setRect(u * 12, u * 3.5, u * 7.5, u * 7.5);

    var bw = Math.min(u * 22, (W - u * 10) / 3);
    var gap = u * 2;
    var total = bw * 3 + gap * 2;
    var sx = (W - total) / 2;

    buttons.undo.setRect(sx, y, bw, bh);
    buttons.hint.setRect(sx + bw + gap, y, bw, bh);
    buttons.tube.setRect(sx + (bw + gap) * 2, y, bw, bh);

    buttons.undo.enabled = S.history.length > 0 && !S.won;
    buttons.hint.enabled = !S.won;
    buttons.tube.enabled = !S.won && S.extraTubes < 2;

    // Show the ad icon when the player cannot afford the coin price — the CTA
    // must be honest about what it will do.
    buttons.hint.icon = save.coins >= COST.hint ? 'hint' : 'ad';
    buttons.hint.label = save.coins >= COST.hint ? String(COST.hint) : 'İzle';
    buttons.hint.color = save.coins >= COST.hint ? '#5b6bff' : '#ffb300';
    buttons.hint.textColor = save.coins >= COST.hint ? '#fff' : '#241a00';

    buttons.tube.icon = save.coins >= COST.tube ? 'plus' : 'ad';
    buttons.tube.label = save.coins >= COST.tube ? String(COST.tube) : 'İzle';
    buttons.tube.color = save.coins >= COST.tube ? '#c46bff' : '#ffb300';
    buttons.tube.textColor = save.coins >= COST.tube ? '#fff' : '#241a00';
  }

  // --- main loop ------------------------------------------------------------

  function update(dt) {
    toasts.update(dt);
    popups.update(dt);
    reward.update(dt);

    if (S.screen === 'loading') {
      S.loadProgress = Math.min(1, S.loadProgress + dt * 1.6);
      return;
    }

    var modalActive = modal.update(game, dt);

    if (S.shakeT > 0) S.shakeT = Math.max(0, S.shakeT - dt);
    if (S.hintGlow > 0) S.hintGlow = Math.max(0, S.hintGlow - dt * 0.28);
    for (var key in S.completedPulse) {
      if (Object.prototype.hasOwnProperty.call(S.completedPulse, key)) {
        S.completedPulse[key] = Math.max(0, S.completedPulse[key] - dt * 2);
      }
    }

    // Advance in-flight balls even during a modal-free frame only.
    if (!game.modalPause) {
      for (var i = S.flying.length - 1; i >= 0; i--) {
        var f = S.flying[i];
        f.t += dt;
        if (f.t >= f.dur) {
          var rect = S.tubeRects[f.destTube];
          if (rect) {
            var c = ballCenter(rect, f.destIndex);
            game.particles.burst(c.x, c.y, 5, {
              color: PALETTE[f.color % PALETTE.length],
              speedMin: 20,
              speedMax: 70,
              ttlMin: 0.18,
              ttlMax: 0.4,
              rMin: game.unit * 0.25,
              rMax: game.unit * 0.6,
              gravity: 180
            });
          }
          S.flying.splice(i, 1);
        }
      }
    }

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

    // play
    S.introT = Math.min(1, S.introT + dt * 2);
    layoutPlayButtons();

    var consumed = false;
    consumed = buttons.pause.update(game.input, dt) || consumed;
    consumed = buttons.restart.update(game.input, dt) || consumed;
    consumed = buttons.undo.update(game.input, dt) || consumed;
    consumed = buttons.hint.update(game.input, dt) || consumed;
    consumed = buttons.tube.update(game.input, dt) || consumed;

    if (game.input.wasKey('Escape') && !S.won) showPauseModal();
    if (game.input.wasKey('KeyZ')) undo();

    if (!consumed && game.input.released && !S.won && !S.flying.length) {
      var hitCount = Math.min(S.tubeRects.length, S.tubes.length);
      for (var t = 0; t < hitCount; t++) {
        var tr = S.tubeRects[t];
        // Generous vertical padding: a tube is a thin target on a phone.
        var padY = game.unit * 2;
        if (game.input.over(tr.x, tr.y - padY, tr.w, tr.h + padY * 2)) {
          tapTube(t);
          break;
        }
      }
    }
  }

  function draw(g) {
    backdrop.draw(g, game);

    if (S.screen === 'loading') {
      UI.drawLoader(g, game, S.loadProgress, 'PRISM SORT', '#6c8cff');
      return;
    }

    if (S.screen === 'home') {
      drawHome(g);
    } else if (S.screen === 'select') {
      drawSelect(g);
    } else {
      for (var i = 0; i < S.tubes.length; i++) {
        // Stagger the tubes in on level start.
        var appear = M.clamp((S.introT - i * 0.03) * 2.2, 0, 1);
        if (appear <= 0) continue;
        g.save();
        g.globalAlpha = appear;
        var rect = S.tubeRects[i];
        if (rect) {
          g.translate(0, (1 - E.backOut(appear)) * game.unit * 6);
        }
        drawTube(g, i);
        g.restore();
      }
      drawFlying(g);
      game.particles.draw(g);
      popups.draw(g, game.unit);
      drawHeader(g);

      buttons.pause.draw(g, game.time);
      buttons.restart.draw(g, game.time);
      buttons.undo.draw(g, game.time);
      buttons.hint.draw(g, game.time);
      buttons.tube.draw(g, game.time);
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
      resize: function () {
        layout();
      },
      maxParticles: 600
    });

    backdrop = new UI.Backdrop(['#1b2145', '#0a0c1e', '#3a5bd9', '#7b3ad9', '#2ab3d9']);
    modal = new UI.Modal();
    toasts = new UI.Toasts();
    popups = new UI.Popups();
    reward = new UI.RewardFlow(game);

    game.onPauseChange = function (paused) {
      // The SDK pause already froze the loop; this keeps our own UI honest.
      if (paused && S.screen === 'play' && !modal.open && !S.won) {
        // Nothing to draw while hard-paused, but ensure we resume into a
        // deliberate state rather than mid-drag.
        S.selected = S.selected;
      }
    };

    // Dev-only inspection handle for the smoke test in tools/. Never exposed
    // inside Playables.
    if (!Y.inPlayables) {
      global.__S = S;
      global.__api = { loadLevel: loadLevel, save: save };
    }

    buildHomeButtons();
    buildPlayButtons();

    // First frame is on screen as soon as the loop starts.
    game.start();
    requestAnimationFrame(function () {
      Y.firstFrameReady();
    });

    // Any pointer/key unlocks audio (browsers require a gesture).
    var unlock = function () {
      A.unlock();
      if (!save.muted) A.startMusic('calm');
    };
    canvas.addEventListener('pointerdown', unlock, { once: true });
    canvas.addEventListener('touchstart', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });

    Y.load('main').then(function (str) {
      deserialize(str);
      A.setUserMuted(save.muted);
      homeButtons.sound.icon = save.muted ? 'mute' : 'sound';
      homeButtons.play.label = save.level > 1 ? 'Devam et · Bölüm ' + save.level : 'Başla';

      // Hold the loader briefly so it never flashes, then hand over.
      var wait = Math.max(0, 0.6 - S.loadProgress);
      game.tweens.add({
        dur: wait + 0.35,
        onDone: function () {
          S.loadProgress = 1;
          S.screen = 'home';
          // gameReady() must not fire while a loading screen is up.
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
