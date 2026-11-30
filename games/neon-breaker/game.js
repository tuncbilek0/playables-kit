/**
 * Neon Breaker — aim a stream of balls at a descending wall of bricks.
 *
 * Loop: drag to aim, release to fire. Balls bounce until they all land, then
 * the wall drops one row. Clear the wall before it reaches the launch line.
 * Meta: stars from turns remaining, coins, rewarded revive / extra balls.
 */
(function (global) {
  'use strict';

  var M = Core.M,
    E = Core.E,
    D = Core.D;

  var REWARD = {
    revive: 'neon-breaker-revive-v1',
    extraBalls: 'neon-breaker-extra-balls-v1',
    doubleCoins: 'neon-breaker-double-coins-v1'
  };

  var FINAL_LEVEL = 100;
  var COLS = 7;
  var ROWS = 11; // playfield height in cells; bricks lose at the last row
  var BALL_SPEED = 118; // in units/sec (1 unit = 1% of the short edge)
  var MAX_TURN_TIME = 11; // seconds before we start fast-forwarding

  var COST = { balls: 80 };

  /**
   * Colour by absolute hp, not by hp relative to the level's maximum: the
   * player should learn that cyan is always cheap and red is always expensive,
   * instead of the scale shifting under them every level.
   */
  function brickColor(hp) {
    if (hp <= 2) return '#4dd4ff';
    if (hp <= 5) return '#6bdf7c';
    if (hp <= 10) return '#ffd93d';
    if (hp <= 20) return '#ff9f45';
    if (hp <= 40) return '#ff6fd8';
    return '#ff4d6d';
  }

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
    bricks: [], // {col,row,hp,maxHp,type,shake,dead,deadT,scale}
    balls: [],
    pickups: [], // {col,row,type}
    ballCount: 1,
    ballsWaiting: 0,
    ballsLanded: 0,
    landX: 0, // where the first returning ball touched down
    launchX: 0,
    state: 'aim', // aim | fire | resolve | over
    aiming: false,
    aimAngle: -Math.PI / 2,
    turn: 0,
    turnsLeft: 0,
    turnTime: 0,
    speedMul: 1,
    pendingBalls: 0, // collected this turn, added after it ends
    loadProgress: 0,
    introT: 0,
    won: false,
    revived: false,
    board: null,
    comboCount: 0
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

  // --- level generation -----------------------------------------------------

  /**
   * Deterministic wall for level n. Difficulty comes from three dials:
   * how many rows, how dense each row is, and how much hp a brick carries.
   */
  function buildLevel(n) {
    var rng = Core.makeRng(n * 2654435761 + 97);

    // Balance model: damage per turn is roughly ballCount x 3 hits, and the
    // number of turns is (ROWS - 1 - lowestRow). Ball count therefore has to
    // scale with total wall hp, or the level becomes arithmetically
    // unwinnable. tools/smoke.mjs simulates a bot to keep this honest.
    var rows = M.clamp(2 + Math.floor(n / 9), 2, 5);
    var density = M.clamp(0.4 + n * 0.008, 0.4, 0.72);
    var baseHp = 1 + Math.floor(n / 7);
    var hpSpread = 1 + Math.floor(n / 12);
    var startBalls = M.clamp(3 + Math.floor(n / 3), 3, 36);

    var bricks = [];
    var pickups = [];
    var maxHp = 1;

    for (var r = 0; r < rows; r++) {
      var rowCells = [];
      for (var c = 0; c < COLS; c++) {
        if (rng() < density) rowCells.push(c);
      }
      // Never ship an empty row — it wastes a turn of descent.
      if (!rowCells.length) rowCells.push(Math.floor(rng() * COLS));

      for (var i = 0; i < rowCells.length; i++) {
        var hp = baseHp + Math.floor(rng() * hpSpread);
        // Occasional tough brick to give the wall texture.
        if (rng() < 0.12) hp = Math.round(hp * 1.8);
        hp = Math.max(1, hp);
        maxHp = Math.max(maxHp, hp);

        var type = 'normal';
        if (rng() < 0.07 && n > 5) type = 'bomb';

        bricks.push({
          col: rowCells[i],
          row: r,
          hp: hp,
          maxHp: hp,
          type: type,
          shake: 0,
          dead: false,
          deadT: 0,
          spawn: 0
        });
      }

      // One or two ball pickups per level keep the ball count climbing.
      var free = [];
      for (var c2 = 0; c2 < COLS; c2++) {
        if (rowCells.indexOf(c2) === -1) free.push(c2);
      }
      if (free.length && rng() < 0.55) {
        pickups.push({ col: free[Math.floor(rng() * free.length)], row: r, taken: false, spawn: 0 });
      }
    }

    // Everything starts pushed to the top of the field.
    for (var b = 0; b < bricks.length; b++) bricks[b].row += 0;

    return {
      level: n,
      bricks: bricks,
      pickups: pickups,
      maxHp: maxHp,
      startBalls: startBalls,
      rows: rows
    };
  }

  function lowestRow() {
    var lo = -1;
    for (var i = 0; i < S.bricks.length; i++) {
      if (!S.bricks[i].dead) lo = Math.max(lo, S.bricks[i].row);
    }
    for (var j = 0; j < S.pickups.length; j++) {
      if (!S.pickups[j].taken) lo = Math.max(lo, S.pickups[j].row);
    }
    return lo;
  }

  function turnsRemaining() {
    var lo = lowestRow();
    if (lo < 0) return 99;
    return ROWS - 1 - lo;
  }

  function loadLevel(n) {
    var data = buildLevel(n);
    // A level load must always start from a clean UI. Beyond hiding an open
    // card, pending tweens have to go: the win card is opened by a delayed
    // tween, so restarting during the win animation would pop a stale card
    // over the fresh level and freeze it.
    game.tweens.clear();
    modal.hide();
    game.setModalPause(false);
    S.level = n;
    S.board = data;
    S.bricks = data.bricks;
    S.pickups = data.pickups;
    S.ballCount = data.startBalls;
    S.balls = [];
    S.state = 'aim';
    S.aiming = false;
    S.aimAngle = -Math.PI / 2;
    S.turn = 0;
    S.turnTime = 0;
    S.speedMul = 1;
    S.pendingBalls = 0;
    S.won = false;
    S.revived = false;
    S.introT = 0;
    S.comboCount = 0;
    S.screen = 'play';
    game.particles.clear();
    popups.clear();
    layout();
    S.launchX = game.w / 2;
    S.landX = S.launchX;
    S.turnsLeft = turnsRemaining();
  }

  // --- layout ---------------------------------------------------------------

  function layout() {
    if (!game) return;
    var W = game.w,
      H = game.h,
      u = game.unit;

    var headerH = u * 12;
    var footerH = u * 12;

    // The field is a COLS x ROWS grid. Fit it into the space between header and
    // footer, centred, preserving square cells at every aspect ratio.
    var availW = W - u * 4;
    var availH = H - headerH - footerH - u * 8; // room for the launcher lane
    var cell = Math.min(availW / COLS, availH / ROWS);

    var fieldW = cell * COLS;
    var fieldH = cell * ROWS;

    S.cell = cell;
    S.fieldX = (W - fieldW) / 2;
    S.fieldY = headerH + Math.max(0, (availH - fieldH) / 2);
    S.fieldW = fieldW;
    S.fieldH = fieldH;
    S.floorY = S.fieldY + fieldH;
    S.headerH = headerH;
    S.footerH = footerH;
    S.ballR = Math.max(2, cell * 0.11);

    S.launchX = M.clamp(S.launchX || W / 2, S.fieldX + S.ballR, S.fieldX + fieldW - S.ballR);
    S.landX = M.clamp(S.landX || W / 2, S.fieldX + S.ballR, S.fieldX + fieldW - S.ballR);
  }

  function brickRect(b) {
    var pad = S.cell * 0.06;
    return {
      x: S.fieldX + b.col * S.cell + pad,
      y: S.fieldY + b.row * S.cell + pad,
      w: S.cell - pad * 2,
      h: S.cell - pad * 2
    };
  }

  // --- firing ---------------------------------------------------------------

  function fire() {
    if (S.state !== 'aim') return;
    S.state = 'fire';
    S.balls = [];
    S.ballsWaiting = S.ballCount;
    S.ballsLanded = 0;
    S.landX = -1;
    S.turnTime = 0;
    S.speedMul = 1;
    S.fireTimer = 0;
    S.comboCount = 0;
    A.play('whoosh');
  }

  function spawnBall() {
    var speed = BALL_SPEED * game.unit;
    S.balls.push({
      x: S.launchX,
      y: S.floorY - S.ballR - 1,
      vx: Math.cos(S.aimAngle) * speed,
      vy: Math.sin(S.aimAngle) * speed,
      trail: [],
      stuckT: 0
    });
    S.ballsWaiting--;
    A.play('bounce', S.ballCount - S.ballsWaiting);
  }

  /** Bricks descend one row; game over if anything reaches the floor row. */
  function endTurn() {
    S.turn++;
    S.ballCount += S.pendingBalls;
    S.pendingBalls = 0;

    if (aliveBricks() === 0) {
      onWin();
      return;
    }

    for (var i = 0; i < S.bricks.length; i++) {
      if (!S.bricks[i].dead) S.bricks[i].row++;
    }
    for (var j = 0; j < S.pickups.length; j++) {
      if (!S.pickups[j].taken) S.pickups[j].row++;
    }

    S.turnsLeft = turnsRemaining();
    S.launchX = S.landX >= 0 ? S.landX : S.launchX;
    S.state = 'aim';

    if (S.turnsLeft <= 0) {
      onLose();
    } else if (S.turnsLeft <= 2) {
      game.shake(0.35);
      A.play('deny');
      toasts.push('Dikkat! Duvar yaklaşıyor', '#ff9a8d');
    }
    persist();
  }

  function aliveBricks() {
    var n = 0;
    for (var i = 0; i < S.bricks.length; i++) if (!S.bricks[i].dead) n++;
    return n;
  }

  function damageBrick(b, amount, hitX, hitY) {
    b.hp -= amount;
    b.shake = 1;
    S.comboCount++;

    var col = brickColor(b.hp);
    game.particles.burst(hitX, hitY, 4, {
      color: col,
      speedMin: 30,
      speedMax: 140,
      ttlMin: 0.15,
      ttlMax: 0.35,
      rMin: game.unit * 0.2,
      rMax: game.unit * 0.5,
      gravity: 60,
      shape: 'spark'
    });
    A.play('hit', M.clamp(amount / 3, 0.4, 1.4));

    if (b.hp <= 0) {
      b.dead = true;
      b.deadT = 0;
      var r = brickRect(b);
      var cx = r.x + r.w / 2,
        cy = r.y + r.h / 2;

      game.particles.burst(cx, cy, 16, {
        color: col,
        speedMin: 50,
        speedMax: 230,
        ttlMin: 0.3,
        ttlMax: 0.7,
        rMin: game.unit * 0.25,
        rMax: game.unit * 0.8,
        gravity: 260,
        glow: game.unit * 1.5,
        shape: 'square'
      });
      game.shake(0.14);

      if (b.type === 'bomb') explode(b);
      if (S.comboCount > 0 && S.comboCount % 8 === 0) {
        popups.push(cx, cy, S.comboCount + 'x', '#ffd75e', 1.1);
        A.play('combo', Math.floor(S.comboCount / 8));
      }
    }
  }

  function explode(bomb) {
    var r = brickRect(bomb);
    var cx = r.x + r.w / 2,
      cy = r.y + r.h / 2;
    game.particles.burst(cx, cy, 30, {
      color: ['#ffd93d', '#ff9f45', '#ff4d6d'],
      speedMin: 80,
      speedMax: 380,
      ttlMin: 0.3,
      ttlMax: 0.8,
      rMin: game.unit * 0.3,
      rMax: game.unit * 1.2,
      gravity: 200,
      glow: game.unit * 2
    });
    game.shake(0.55);
    game.flash(0.25, '#ffd93d');
    A.play('powerup');

    for (var i = 0; i < S.bricks.length; i++) {
      var o = S.bricks[i];
      if (o.dead || o === bomb) continue;
      if (Math.abs(o.col - bomb.col) <= 1 && Math.abs(o.row - bomb.row) <= 1) {
        var orr = brickRect(o);
        damageBrick(o, 999, orr.x + orr.w / 2, orr.y + orr.h / 2);
      }
    }
  }

  // --- physics --------------------------------------------------------------

  /**
   * Circle vs axis-aligned rect. Resolves by pushing the ball to the nearest
   * surface and reflecting the matching velocity component.
   * Returns the contact point, or null.
   */
  function collideRect(ball, r) {
    var cx = M.clamp(ball.x, r.x, r.x + r.w);
    var cy = M.clamp(ball.y, r.y, r.y + r.h);
    var dx = ball.x - cx;
    var dy = ball.y - cy;
    var d2 = dx * dx + dy * dy;
    var rad = S.ballR;

    if (d2 > rad * rad) return null;

    if (d2 > 0.0001) {
      // Hit a face or a corner from outside.
      var d = Math.sqrt(d2);
      var nx = dx / d,
        ny = dy / d;
      ball.x += nx * (rad - d);
      ball.y += ny * (rad - d);
      var dot = ball.vx * nx + ball.vy * ny;
      ball.vx -= 2 * dot * nx;
      ball.vy -= 2 * dot * ny;
    } else {
      // Centre is inside the rect: push out along the shallowest axis.
      var left = ball.x - r.x;
      var right = r.x + r.w - ball.x;
      var top = ball.y - r.y;
      var bottom = r.y + r.h - ball.y;
      var min = Math.min(left, right, top, bottom);
      if (min === left) {
        ball.x = r.x - rad;
        ball.vx = -Math.abs(ball.vx);
      } else if (min === right) {
        ball.x = r.x + r.w + rad;
        ball.vx = Math.abs(ball.vx);
      } else if (min === top) {
        ball.y = r.y - rad;
        ball.vy = -Math.abs(ball.vy);
      } else {
        ball.y = r.y + r.h + rad;
        ball.vy = Math.abs(ball.vy);
      }
    }
    return { x: cx, y: cy };
  }

  function stepBalls(dt) {
    var speed = BALL_SPEED * game.unit;
    var left = S.fieldX + S.ballR;
    var right = S.fieldX + S.fieldW - S.ballR;
    var top = S.fieldY + S.ballR;

    for (var i = S.balls.length - 1; i >= 0; i--) {
      var b = S.balls[i];

      // Substep so a fast ball cannot tunnel through a brick.
      var move = Math.sqrt(b.vx * b.vx + b.vy * b.vy) * dt;
      var steps = M.clamp(Math.ceil(move / (S.cell * 0.32)), 1, 12);
      var sdt = dt / steps;

      for (var s = 0; s < steps; s++) {
        b.x += b.vx * sdt;
        b.y += b.vy * sdt;

        if (b.x < left) {
          b.x = left;
          b.vx = Math.abs(b.vx);
          A.play('bounce', 0);
        } else if (b.x > right) {
          b.x = right;
          b.vx = -Math.abs(b.vx);
          A.play('bounce', 1);
        }
        if (b.y < top) {
          b.y = top;
          b.vy = Math.abs(b.vy);
          A.play('bounce', 2);
        }

        // Only test bricks near the ball — the wall can be 50+ bricks.
        var bc = Math.floor((b.x - S.fieldX) / S.cell);
        var br = Math.floor((b.y - S.fieldY) / S.cell);
        for (var k = 0; k < S.bricks.length; k++) {
          var brick = S.bricks[k];
          if (brick.dead) continue;
          if (Math.abs(brick.col - bc) > 1 || Math.abs(brick.row - br) > 1) continue;
          var hit = collideRect(b, brickRect(brick));
          if (hit) damageBrick(brick, 1, hit.x, hit.y);
        }

        for (var p = 0; p < S.pickups.length; p++) {
          var pk = S.pickups[p];
          if (pk.taken) continue;
          var px = S.fieldX + (pk.col + 0.5) * S.cell;
          var py = S.fieldY + (pk.row + 0.5) * S.cell;
          if (M.dist(b.x, b.y, px, py) < S.cell * 0.3 + S.ballR) {
            pk.taken = true;
            S.pendingBalls++;
            A.play('coin');
            popups.push(px, py, '+1', '#8dffb0', 0.9);
            game.particles.burst(px, py, 14, {
              color: '#8dffb0',
              speedMin: 40,
              speedMax: 170,
              ttlMin: 0.25,
              ttlMax: 0.6,
              rMin: game.unit * 0.2,
              rMax: game.unit * 0.6,
              glow: game.unit * 1.6
            });
          }
        }

        if (b.y > S.floorY - S.ballR) {
          // Landed. The first ball down sets next turn's launch position.
          if (S.landX < 0) S.landX = M.clamp(b.x, left, right);
          S.balls.splice(i, 1);
          S.ballsLanded++;
          A.play('tap');
          break;
        }
      }

      if (S.balls.indexOf(b) === -1) continue;

      // Anti-stall. Two traps exist: a near-horizontal ball ping-ponging
      // between the side walls, and a near-vertical one bouncing between the
      // ceiling and a brick. Both need a nudge off the axis.
      if (Math.abs(b.vy) < speed * 0.16) {
        b.stuckT += dt;
        if (b.stuckT > 0.55) {
          b.vy += (b.vy >= 0 ? 1 : -1) * speed * 0.3;
          b.stuckT = 0;
        }
      } else if (Math.abs(b.vx) < speed * 0.1) {
        b.stuckT += dt;
        if (b.stuckT > 0.55) {
          b.vx += (b.vx >= 0 ? 1 : -1) * speed * 0.25;
          b.stuckT = 0;
        }
      } else {
        b.stuckT = 0;
      }

      // Hard guarantee that a turn ends. Past the grace period every ball is
      // pulled downward, and past the hard limit it is simply brought home.
      // Without this, one pathological trajectory hangs the whole game.
      if (S.turnTime > MAX_TURN_TIME * 1.8) {
        b.vy += speed * dt * 2.2;
      }
      if (S.turnTime > MAX_TURN_TIME * 2.6) {
        b.y = S.floorY;
      }

      // Re-normalise so speed never drifts from repeated reflections.
      var sp = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (sp > 0.001) {
        b.vx = (b.vx / sp) * speed;
        b.vy = (b.vy / sp) * speed;
      }

      b.trail.push(b.x, b.y);
      if (b.trail.length > 14) b.trail.splice(0, 2);
    }
  }

  // --- win / lose -----------------------------------------------------------

  function onWin() {
    if (S.won) return;
    S.won = true;
    S.state = 'over';

    var left = turnsRemaining();
    var ratio = S.board.rows > 0 ? M.clamp(left / (ROWS - 1), 0, 1) : 0;
    var stars = ratio > 0.6 ? 3 : ratio > 0.35 ? 2 : 1;

    var prev = save.stars[S.level] || 0;
    if (stars > prev) save.stars[S.level] = stars;
    if (S.level >= save.level) save.level = Math.min(S.level + 1, 9999);

    S.pendingStars = stars;
    S.pendingCoins = 15 + stars * 7;
    S.doubled = false;

    persist(true);
    Y.sendScore(totalStars());

    A.play('win');
    game.flash(0.45, '#8dffb0');
    game.shake(0.6);
    for (var i = 0; i < 70; i++) {
      game.particles.spawn({
        x: M.rand(0, game.w),
        y: M.rand(-game.h * 0.2, 0),
        vx: M.rand(-50, 50),
        vy: M.rand(110, 280),
        ay: 130,
        ttl: M.rand(1.3, 2.4),
        r: M.rand(game.unit * 0.5, game.unit * 1.4),
        color: M.pick(['#4dd4ff', '#6bdf7c', '#ffd93d', '#ff9f45', '#ff4d6d']),
        shape: Math.random() < 0.5 ? 'square' : 'circle',
        spin: M.rand(-8, 8),
        drag: 0.99,
        fade: 'none'
      });
    }

    game.tweens.add({ dur: 0.8, onDone: showWinModal });
  }

  function onLose() {
    S.state = 'over';
    A.play('lose');
    game.shake(0.8);
    game.flash(0.3, '#ff4d6d');
    game.tweens.add({ dur: 0.5, onDone: showLoseModal });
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
        D.text(g, isFinal ? 'Duvar yıkıldı! Son bölüm!' : 'Duvar yıkıldı!', cw / 2, u * 11, {
          size: u * (isFinal ? 5.4 : 7),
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

        D.text(g, S.turn + ' atışta temizledin', cw / 2, u * 38, {
          size: u * 3.8,
          color: 'rgba(255,255,255,0.72)',
          weight: '600'
        });
        if (isFinal) {
          D.text(g, 'Bölümler burada bitiyor — sonsuz mod devam ediyor.', cw / 2, u * 43.5, {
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

  function showLoseModal() {
    var btnRevive = new UI.Button({
      label: 'Devam et',
      icon: 'ad',
      color: '#ffb300',
      textColor: '#241a00',
      pulse: true,
      enabled: !S.revived,
      onClick: function () {
        reward.request(
          REWARD.revive,
          'Devam etmek için video…',
          function () {
            modal.hide();
            revive();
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
        S.screen = 'home';
      }
    });

    modal.show({
      accent: '#ff4d6d',
      buttons: S.revived ? [btnRetry, btnHome] : [btnRevive, btnRetry, btnHome],
      dismissable: false,
      tall: true,
      render: function (g, cw, ch, u) {
        D.text(g, 'Duvar seni geçti', cw / 2, u * 13, { size: u * 6, color: '#fff' });
        D.text(g, S.revived ? 'Bu bölümde bir kez devam ettin.' : 'Video izleyip duvarı geri itebilirsin.', cw / 2, u * 22, {
          size: u * 3.4,
          color: 'rgba(255,255,255,0.7)',
          weight: '600'
        });
        D.text(g, 'Bölüm ' + S.level + ' · ' + S.turn + ' atış', cw / 2, u * 28, {
          size: u * 3.2,
          color: 'rgba(255,255,255,0.45)',
          weight: '600'
        });
      }
    });
  }

  /** Push the wall back up and hand the player a few extra balls. */
  function revive() {
    S.revived = true;
    var push = 3;
    for (var i = 0; i < S.bricks.length; i++) {
      if (!S.bricks[i].dead) S.bricks[i].row = Math.max(0, S.bricks[i].row - push);
    }
    for (var j = 0; j < S.pickups.length; j++) {
      if (!S.pickups[j].taken) S.pickups[j].row = Math.max(0, S.pickups[j].row - push);
    }
    S.ballCount += 3;
    S.turnsLeft = turnsRemaining();
    S.state = 'aim';
    A.play('powerup');
    game.flash(0.35, '#8dffb0');
    toasts.push('Duvar geri itildi · +3 top', '#8dffb0');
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

  // --- drawing --------------------------------------------------------------

  function drawField(g) {
    var u = game.unit;

    // field frame
    g.save();
    g.fillStyle = 'rgba(8,11,28,0.55)';
    D.roundRect(g, S.fieldX, S.fieldY, S.fieldW, S.fieldH, u * 1.6);
    g.fill();
    g.strokeStyle = 'rgba(120,150,255,0.22)';
    g.lineWidth = Math.max(1, u * 0.22);
    D.roundRect(g, S.fieldX, S.fieldY, S.fieldW, S.fieldH, u * 1.6);
    g.stroke();
    g.restore();

    // danger zone: the row the wall must not reach
    var dangerY = S.fieldY + (ROWS - 1) * S.cell;
    g.save();
    g.globalAlpha = 0.16 + Math.sin(game.time * 3) * 0.06;
    g.fillStyle = '#ff4d6d';
    g.fillRect(S.fieldX, dangerY, S.fieldW, S.cell);
    g.restore();
    g.save();
    g.setLineDash([u * 1.2, u * 1.2]);
    g.strokeStyle = 'rgba(255,77,109,0.55)';
    g.lineWidth = Math.max(1, u * 0.24);
    g.beginPath();
    g.moveTo(S.fieldX, dangerY);
    g.lineTo(S.fieldX + S.fieldW, dangerY);
    g.stroke();
    g.restore();
  }

  function drawBricks(g) {
    var u = game.unit;
    for (var i = 0; i < S.bricks.length; i++) {
      var b = S.bricks[i];
      if (b.dead) continue;

      var r = brickRect(b);
      var col = brickColor(b.hp);
      var shake = b.shake > 0 ? Math.sin(b.shake * 40) * u * 0.5 * b.shake : 0;

      g.save();
      g.translate(shake, 0);

      // Descent animation: bricks slide into their new row.
      var slide = (1 - M.clamp(S.slideT || 1, 0, 1)) * S.cell;
      g.translate(0, -slide);

      var grd = g.createLinearGradient(r.x, r.y, r.x, r.y + r.h);
      grd.addColorStop(0, D.shade(col, 0.25));
      grd.addColorStop(1, D.shade(col, -0.3));
      g.fillStyle = grd;
      g.shadowColor = col;
      g.shadowBlur = u * 1.2;
      D.roundRect(g, r.x, r.y, r.w, r.h, r.w * 0.18);
      g.fill();
      g.shadowBlur = 0;

      // inner highlight
      g.globalAlpha = 0.22;
      g.fillStyle = '#fff';
      D.roundRect(g, r.x + r.w * 0.1, r.y + r.h * 0.1, r.w * 0.8, r.h * 0.3, r.w * 0.12);
      g.fill();
      g.globalAlpha = 1;

      if (b.type === 'bomb') {
        g.strokeStyle = 'rgba(10,12,25,0.7)';
        g.lineWidth = Math.max(1.4, r.w * 0.07);
        g.beginPath();
        g.arc(r.x + r.w / 2, r.y + r.h / 2, r.w * 0.3, 0, Math.PI * 2);
        g.stroke();
        for (var a = 0; a < 6; a++) {
          var ang = (a / 6) * Math.PI * 2 + game.time;
          g.beginPath();
          g.moveTo(r.x + r.w / 2 + Math.cos(ang) * r.w * 0.34, r.y + r.h / 2 + Math.sin(ang) * r.w * 0.34);
          g.lineTo(r.x + r.w / 2 + Math.cos(ang) * r.w * 0.42, r.y + r.h / 2 + Math.sin(ang) * r.w * 0.42);
          g.stroke();
        }
      } else {
        D.text(g, String(b.hp), r.x + r.w / 2, r.y + r.h / 2, {
          size: r.h * (b.hp > 99 ? 0.34 : 0.44),
          color: 'rgba(12,14,30,0.9)',
          shadow: false
        });
      }
      g.restore();
    }

    // pickups
    for (var p = 0; p < S.pickups.length; p++) {
      var pk = S.pickups[p];
      if (pk.taken) continue;
      var px = S.fieldX + (pk.col + 0.5) * S.cell;
      var py = S.fieldY + (pk.row + 0.5) * S.cell;
      var pr = S.cell * 0.22;
      var bob = Math.sin(game.time * 3 + p) * u * 0.4;

      g.save();
      g.translate(0, bob);
      g.strokeStyle = '#8dffb0';
      g.lineWidth = Math.max(1.5, pr * 0.22);
      g.shadowColor = '#8dffb0';
      g.shadowBlur = u * 1.8;
      g.beginPath();
      g.arc(px, py, pr, 0, Math.PI * 2);
      g.stroke();
      g.shadowBlur = 0;
      g.beginPath();
      g.moveTo(px - pr * 0.45, py);
      g.lineTo(px + pr * 0.45, py);
      g.moveTo(px, py - pr * 0.45);
      g.lineTo(px, py + pr * 0.45);
      g.stroke();
      g.restore();
    }
  }

  function drawBalls(g) {
    for (var i = 0; i < S.balls.length; i++) {
      var b = S.balls[i];

      // trail
      g.save();
      g.strokeStyle = 'rgba(160,200,255,0.3)';
      g.lineWidth = S.ballR * 1.1;
      g.lineCap = 'round';
      g.beginPath();
      for (var t = 0; t < b.trail.length; t += 2) {
        if (t === 0) g.moveTo(b.trail[t], b.trail[t + 1]);
        else g.lineTo(b.trail[t], b.trail[t + 1]);
      }
      g.stroke();
      g.restore();

      g.save();
      g.shadowColor = '#9fd4ff';
      g.shadowBlur = S.ballR * 3;
      g.fillStyle = '#eaf4ff';
      g.beginPath();
      g.arc(b.x, b.y, S.ballR, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
  }

  /** Dotted aim line with one reflection preview off the side walls. */
  function drawAim(g) {
    if (S.state !== 'aim' || !S.aiming) return;
    var u = game.unit;
    var left = S.fieldX + S.ballR;
    var right = S.fieldX + S.fieldW - S.ballR;
    var top = S.fieldY + S.ballR;

    var x = S.launchX;
    var y = S.floorY - S.ballR - 1;
    var dx = Math.cos(S.aimAngle);
    var dy = Math.sin(S.aimAngle);

    var maxLen = S.fieldH * 1.25;
    var stepLen = u * 2.2;
    var travelled = 0;
    var bounces = 0;
    var dotIndex = 0;

    g.save();
    while (travelled < maxLen && bounces < 2) {
      x += dx * stepLen;
      y += dy * stepLen;
      travelled += stepLen;

      if (x < left) {
        x = left;
        dx = -dx;
        bounces++;
      } else if (x > right) {
        x = right;
        dx = -dx;
        bounces++;
      }
      if (y < top) break;

      // Stop the preview at the first brick it would touch.
      var blocked = false;
      for (var k = 0; k < S.bricks.length; k++) {
        var br = S.bricks[k];
        if (br.dead) continue;
        var r = brickRect(br);
        if (x > r.x - S.ballR && x < r.x + r.w + S.ballR && y > r.y - S.ballR && y < r.y + r.h + S.ballR) {
          blocked = true;
          break;
        }
      }
      if (blocked) break;

      dotIndex++;
      if (dotIndex % 2) continue;
      var fade = 1 - travelled / maxLen;
      g.globalAlpha = fade * 0.75;
      g.fillStyle = bounces ? '#9fd4ff' : '#ffffff';
      g.beginPath();
      g.arc(x, y, u * 0.5, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }

  function drawLauncher(g) {
    var u = game.unit;
    var y = S.floorY - S.ballR - 1;

    if (S.state === 'aim') {
      g.save();
      g.shadowColor = '#9fd4ff';
      g.shadowBlur = u * 2;
      g.fillStyle = '#eaf4ff';
      g.beginPath();
      g.arc(S.launchX, y, S.ballR * 1.15, 0, Math.PI * 2);
      g.fill();
      g.restore();

      D.text(g, 'x' + S.ballCount, S.launchX, y + u * 3.6, {
        size: u * 3.4,
        color: '#9fd4ff',
        weight: '700'
      });
    }

    // floor line
    g.save();
    g.strokeStyle = 'rgba(160,200,255,0.3)';
    g.lineWidth = Math.max(1, u * 0.3);
    g.beginPath();
    g.moveTo(S.fieldX, S.floorY);
    g.lineTo(S.fieldX + S.fieldW, S.floorY);
    g.stroke();
    g.restore();

    // balls still queued to launch
    if (S.state === 'fire' && S.ballsWaiting > 0) {
      g.save();
      g.globalAlpha = 0.55;
      g.fillStyle = '#eaf4ff';
      g.beginPath();
      g.arc(S.launchX, y, S.ballR, 0, Math.PI * 2);
      g.fill();
      g.restore();
      D.text(g, 'x' + S.ballsWaiting, S.launchX, y + u * 3.6, {
        size: u * 3,
        color: 'rgba(159,212,255,0.7)',
        weight: '700'
      });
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

    D.text(g, 'Bölüm ' + S.level, W / 2, h * 0.36, { size: u * 5, color: '#fff' });

    var warn = S.turnsLeft <= 2;
    D.text(g, S.turnsLeft + ' sıra kaldı  ·  ' + aliveBricks() + ' tuğla', W / 2, h * 0.72, {
      size: u * 3.1,
      color: warn ? '#ff8f9f' : 'rgba(255,255,255,0.6)',
      weight: '600'
    });

    var cx = W - u * 6;
    UI.drawIcon(g, 'coin', cx, h * 0.4, u * 4.2, '#ffd75e');
    D.text(g, String(save.coins), cx - u * 3.1, h * 0.4, { size: u * 3.8, color: '#ffd75e', align: 'right' });
  }

  // --- home -----------------------------------------------------------------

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

    // Decorative bouncing ball over a small brick wall.
    var rowY = H * 0.26;
    for (var i = 0; i < 5; i++) {
      var bw = u * 7,
        bh = u * 4;
      var bx = W / 2 - (5 * bw) / 2 + i * bw;
      var col = ['#ff4d6d', '#ff9f45', '#ffd93d', '#6bdf7c', '#4dd4ff'][i];
      g.save();
      g.shadowColor = col;
      g.shadowBlur = u * 1.5;
      g.fillStyle = col;
      D.roundRect(g, bx + u * 0.4, rowY, bw - u * 0.8, bh, u * 0.8);
      g.fill();
      g.restore();
    }
    var ballY = rowY + u * 12 + Math.abs(Math.sin(t * 2.2)) * -u * 5;
    g.save();
    g.shadowColor = '#9fd4ff';
    g.shadowBlur = u * 3;
    g.fillStyle = '#eaf4ff';
    g.beginPath();
    g.arc(W / 2 + Math.sin(t * 1.1) * u * 10, ballY, u * 1.8, 0, Math.PI * 2);
    g.fill();
    g.restore();

    D.text(g, 'NEON BREAKER', W / 2, H * 0.47, {
      size: Math.min(u * 9.5, W * 0.135),
      color: '#fff',
      glow: '#4dd4ff',
      glowSize: u * 5
    });
    D.text(g, 'Nişan al, duvarı yık', W / 2, H * 0.545, {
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

    var bw2 = Math.min(W * 0.72, u * 52);
    var bh2 = u * 10;
    homeButtons.play.setRect(W / 2 - bw2 / 2, H * 0.7, bw2, bh2);
    homeButtons.replay.setRect(W / 2 - bw2 / 2, H * 0.7 + bh2 + u * 2.6, bw2, bh2 * 0.82);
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
      g.fillStyle = unlocked ? (st ? 'rgba(62,207,142,0.2)' : 'rgba(77,212,255,0.16)') : 'rgba(255,255,255,0.05)';
      D.roundRect(g, x, y, cw, ch, cw * 0.22);
      g.fill();
      g.strokeStyle = unlocked ? (st ? 'rgba(62,207,142,0.6)' : 'rgba(77,212,255,0.5)') : 'rgba(255,255,255,0.1)';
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
    buttons.speed = new UI.Button({
      label: '2x',
      style: 'pill',
      color: '#4a5490',
      onClick: function () {
        S.speedMul = S.speedMul >= 3 ? 1 : S.speedMul >= 2 ? 3 : 2;
        buttons.speed.label = S.speedMul + 'x';
      }
    });
    buttons.extraBalls = new UI.Button({
      icon: 'plus',
      label: '+3 top',
      color: '#c46bff',
      onClick: function () {
        if (save.coins >= COST.balls) {
          save.coins -= COST.balls;
          S.ballCount += 3;
          persist(true);
          A.play('powerup');
          toasts.push('+3 top', '#8dffb0');
        } else {
          reward.request(
            REWARD.extraBalls,
            '+3 top için video…',
            function () {
              S.ballCount += 3;
              A.play('powerup');
              toasts.push('+3 top', '#8dffb0');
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
      H = game.h,
      u = game.unit;
    buttons.pause.setRect(u * 3, u * 3.5, u * 7.5, u * 7.5);
    buttons.restart.setRect(u * 12, u * 3.5, u * 7.5, u * 7.5);

    var y = H - S.footerH + u * 1.5;
    buttons.extraBalls.setRect(W / 2 - u * 14, y, u * 28, u * 8.5);
    buttons.speed.setRect(W - u * 12, y + u * 0.5, u * 9, u * 7.5);
    buttons.speed.visible = S.state === 'fire';
    buttons.extraBalls.visible = S.state === 'aim';

    buttons.extraBalls.icon = save.coins >= COST.balls ? 'plus' : 'ad';
    buttons.extraBalls.label = save.coins >= COST.balls ? '+3 top · ' + COST.balls : '+3 top · İzle';
    buttons.extraBalls.color = save.coins >= COST.balls ? '#c46bff' : '#ffb300';
    buttons.extraBalls.textColor = save.coins >= COST.balls ? '#fff' : '#241a00';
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

    var modalActive = modal.update(game, dt);

    for (var i = 0; i < S.bricks.length; i++) {
      if (S.bricks[i].shake > 0) S.bricks[i].shake = Math.max(0, S.bricks[i].shake - dt * 5);
    }
    if (S.slideT != null && S.slideT < 1) S.slideT = Math.min(1, S.slideT + dt * 6);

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
    consumed = buttons.speed.update(game.input, dt) || consumed;
    consumed = buttons.extraBalls.update(game.input, dt) || consumed;

    if (game.input.wasKey('Escape') && S.state !== 'over') showPauseModal();

    if (S.state === 'aim' && !consumed) {
      handleAim();
    }

    if (S.state === 'fire') {
      S.turnTime += dt;
      // Auto fast-forward so a huge ball count never means a long wait.
      var mul = S.speedMul;
      if (S.turnTime > MAX_TURN_TIME) mul = Math.max(mul, 3);

      S.fireTimer += dt * mul;
      var interval = 0.075;
      while (S.ballsWaiting > 0 && S.fireTimer >= interval) {
        S.fireTimer -= interval;
        spawnBall();
      }

      // Fixed physics step keeps behaviour identical at any frame rate.
      var step = 1 / 120;
      var budget = dt * mul;
      var guard = 0;
      while (budget > 0 && guard++ < 40) {
        var h = Math.min(step, budget);
        stepBalls(h);
        budget -= h;
      }

      if (S.ballsWaiting === 0 && S.balls.length === 0) {
        S.slideT = 0;
        endTurn();
      }
    }
  }

  function handleAim() {
    var input = game.input;
    var originY = S.floorY - S.ballR - 1;

    if (input.down) {
      // Aim from the launcher toward the pointer; clamp away from horizontal
      // so a shot can never travel forever along the floor.
      var dx = input.x - S.launchX;
      var dy = input.y - originY;
      if (dy > -game.unit * 2) dy = -game.unit * 2;
      var ang = Math.atan2(dy, dx);
      var minA = -Math.PI + 0.2;
      var maxA = -0.2;
      S.aimAngle = M.clamp(ang, minA, maxA);
      S.aiming = true;
    } else if (S.aiming && input.released) {
      S.aiming = false;
      fire();
    }
  }

  function draw(g) {
    backdrop.draw(g, game);

    if (S.screen === 'loading') {
      UI.drawLoader(g, game, S.loadProgress, 'NEON BREAKER', '#4dd4ff');
      return;
    }

    if (S.screen === 'home') {
      drawHome(g);
    } else if (S.screen === 'select') {
      drawSelect(g);
    } else {
      drawField(g);
      drawBricks(g);
      drawAim(g);
      drawBalls(g);
      drawLauncher(g);
      game.particles.draw(g);
      popups.draw(g, game.unit);
      drawHeader(g);

      buttons.pause.draw(g, game.time);
      buttons.restart.draw(g, game.time);
      buttons.speed.draw(g, game.time);
      buttons.extraBalls.draw(g, game.time);

      if (S.state === 'aim' && S.turn === 0 && !S.aiming) {
        var u = game.unit;
        D.text(g, 'Nişan almak için sürükle, bırak ve ateşle', game.w / 2, S.floorY + u * 6.5, {
          size: u * 3.2,
          color: 'rgba(255,255,255,0.55)',
          weight: '600'
        });
      }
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

    backdrop = new UI.Backdrop(['#101a3a', '#060a1c', '#1f6fd9', '#7b3ad9', '#2ad9c4']);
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
        aim: function (a) {
          S.aimAngle = a;
        },
        fire: fire,
        aliveBricks: aliveBricks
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
      if (!save.muted) A.startMusic('drive');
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
