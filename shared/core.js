/**
 * core.js — shared engine: responsive canvas, a pausable loop, unified
 * pointer input, tweens, particles, camera shake, and drawing helpers.
 *
 * Playables constraints baked in here:
 *  - responsive from 9:32 to 32:9, never locks orientation (design req)
 *  - state survives resize (design req)
 *  - onPause genuinely halts the loop, no timers keep ticking (cert error #1)
 *  - touch AND mouse drive every interaction (design req)
 */
(function (global) {
  'use strict';

  // --- math ----------------------------------------------------------------

  var M = {
    clamp: function (v, lo, hi) {
      return v < lo ? lo : v > hi ? hi : v;
    },
    lerp: function (a, b, t) {
      return a + (b - a) * t;
    },
    inv: function (a, b, v) {
      return b === a ? 0 : (v - a) / (b - a);
    },
    dist: function (ax, ay, bx, by) {
      var dx = bx - ax,
        dy = by - ay;
      return Math.sqrt(dx * dx + dy * dy);
    },
    rand: function (a, b) {
      return a + Math.random() * (b - a);
    },
    randInt: function (a, b) {
      return Math.floor(a + Math.random() * (b - a + 1));
    },
    pick: function (arr) {
      return arr[Math.floor(Math.random() * arr.length)];
    },
    /** Fisher-Yates, optionally with a seeded rng for reproducible levels. */
    shuffle: function (arr, rng) {
      var r = rng || Math.random;
      for (var i = arr.length - 1; i > 0; i--) {
        var j = Math.floor(r() * (i + 1));
        var t = arr[i];
        arr[i] = arr[j];
        arr[j] = t;
      }
      return arr;
    }
  };

  /** Deterministic PRNG (mulberry32) so level N is identical for every player. */
  function makeRng(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // --- easing ---------------------------------------------------------------

  var E = {
    linear: function (t) {
      return t;
    },
    quadIn: function (t) {
      return t * t;
    },
    quadOut: function (t) {
      return t * (2 - t);
    },
    quadInOut: function (t) {
      return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
    },
    cubicOut: function (t) {
      var f = t - 1;
      return f * f * f + 1;
    },
    cubicInOut: function (t) {
      return t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1;
    },
    expoOut: function (t) {
      return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
    },
    backOut: function (t) {
      var c = 1.70158;
      var f = t - 1;
      return f * f * ((c + 1) * f + c) + 1;
    },
    backIn: function (t) {
      var c = 1.70158;
      return t * t * ((c + 1) * t - c);
    },
    elasticOut: function (t) {
      if (t === 0 || t === 1) return t;
      var p = 0.35;
      return Math.pow(2, -10 * t) * Math.sin(((t - p / 4) * (2 * Math.PI)) / p) + 1;
    },
    bounceOut: function (t) {
      var n = 7.5625,
        d = 2.75;
      if (t < 1 / d) return n * t * t;
      if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
      if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
      return n * (t -= 2.625 / d) * t + 0.984375;
    },
    /** 0 -> 1 -> 0, for one-shot pulses. */
    pulse: function (t) {
      return Math.sin(t * Math.PI);
    }
  };

  // --- tweens ---------------------------------------------------------------

  function Tweens() {
    this.list = [];
  }

  Tweens.prototype.add = function (opts) {
    var tw = {
      t: 0,
      dur: opts.dur || 0.3,
      delay: opts.delay || 0,
      ease: opts.ease || E.cubicOut,
      onUpdate: opts.onUpdate,
      onDone: opts.onDone,
      dead: false
    };
    this.list.push(tw);
    return tw;
  };

  Tweens.prototype.update = function (dt) {
    for (var i = this.list.length - 1; i >= 0; i--) {
      var tw = this.list[i];
      if (tw.dead) {
        this.list.splice(i, 1);
        continue;
      }
      if (tw.delay > 0) {
        tw.delay -= dt;
        continue;
      }
      tw.t += dt;
      var k = M.clamp(tw.t / tw.dur, 0, 1);
      if (tw.onUpdate) tw.onUpdate(tw.ease(k), k);
      if (k >= 1) {
        if (tw.onDone) tw.onDone();
        tw.dead = true;
        this.list.splice(i, 1);
      }
    }
  };

  Tweens.prototype.clear = function () {
    this.list.length = 0;
  };

  Tweens.prototype.busy = function () {
    return this.list.length > 0;
  };

  // --- particles ------------------------------------------------------------

  function Particles(max) {
    this.max = max || 600;
    this.pool = [];
    for (var i = 0; i < this.max; i++) {
      this.pool.push({ alive: false });
    }
    this.cursor = 0;
  }

  Particles.prototype.spawn = function (o) {
    // Ring buffer: when saturated the oldest particle is recycled. Keeps the
    // frame budget bounded no matter how big a combo gets.
    var p = this.pool[this.cursor];
    this.cursor = (this.cursor + 1) % this.max;
    p.alive = true;
    p.x = o.x;
    p.y = o.y;
    p.vx = o.vx || 0;
    p.vy = o.vy || 0;
    p.ax = o.ax || 0;
    p.ay = o.ay == null ? 0 : o.ay;
    p.life = 0;
    p.ttl = o.ttl || 0.6;
    p.r = o.r || 3;
    p.r2 = o.r2 == null ? 0 : o.r2;
    p.color = o.color || '#fff';
    p.shape = o.shape || 'circle';
    p.rot = o.rot || 0;
    p.spin = o.spin || 0;
    p.drag = o.drag == null ? 1 : o.drag;
    p.glow = o.glow || 0;
    p.fade = o.fade || 'out';
    return p;
  };

  /** Radial burst — the workhorse for clears, hits and pickups. */
  Particles.prototype.burst = function (x, y, count, o) {
    o = o || {};
    for (var i = 0; i < count; i++) {
      var a = o.angle == null ? Math.random() * Math.PI * 2 : o.angle + M.rand(-o.spread || -0.5, o.spread || 0.5);
      var sp = M.rand(o.speedMin || 40, o.speedMax || 180);
      this.spawn({
        x: x + M.rand(-(o.jitter || 0), o.jitter || 0),
        y: y + M.rand(-(o.jitter || 0), o.jitter || 0),
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        ay: o.gravity == null ? 260 : o.gravity,
        ttl: M.rand(o.ttlMin || 0.35, o.ttlMax || 0.8),
        r: M.rand(o.rMin || 2, o.rMax || 5),
        r2: o.r2 || 0,
        color: typeof o.color === 'function' ? o.color() : Array.isArray(o.color) ? M.pick(o.color) : o.color || '#fff',
        shape: o.shape || 'circle',
        spin: M.rand(-8, 8),
        drag: o.drag == null ? 0.92 : o.drag,
        glow: o.glow || 0
      });
    }
  };

  Particles.prototype.update = function (dt) {
    for (var i = 0; i < this.pool.length; i++) {
      var p = this.pool[i];
      if (!p.alive) continue;
      p.life += dt;
      if (p.life >= p.ttl) {
        p.alive = false;
        continue;
      }
      p.vx += p.ax * dt;
      p.vy += p.ay * dt;
      if (p.drag !== 1) {
        var d = Math.pow(p.drag, dt * 60);
        p.vx *= d;
        p.vy *= d;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
  };

  Particles.prototype.draw = function (g) {
    g.save();
    for (var i = 0; i < this.pool.length; i++) {
      var p = this.pool[i];
      if (!p.alive) continue;
      var k = p.life / p.ttl;
      var alpha = p.fade === 'in' ? k : p.fade === 'none' ? 1 : 1 - k * k;
      if (alpha <= 0.01) continue;

      g.globalAlpha = alpha;
      g.fillStyle = p.color;
      if (p.glow) {
        g.shadowColor = p.color;
        g.shadowBlur = p.glow;
      } else {
        g.shadowBlur = 0;
      }

      var r = p.r2 ? M.lerp(p.r, p.r2, k) : p.r * (1 - k * 0.45);
      if (r <= 0.2) continue;

      if (p.shape === 'circle') {
        g.beginPath();
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.fill();
      } else if (p.shape === 'square') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.fillRect(-r, -r, r * 2, r * 2);
        g.restore();
      } else if (p.shape === 'spark') {
        g.save();
        g.translate(p.x, p.y);
        g.rotate(Math.atan2(p.vy, p.vx));
        g.fillRect(-r * 2.6, -r * 0.42, r * 5.2, r * 0.84);
        g.restore();
      } else if (p.shape === 'ring') {
        g.strokeStyle = p.color;
        g.lineWidth = Math.max(1, r * 0.3);
        g.beginPath();
        g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.stroke();
      }
    }
    g.restore();
  };

  Particles.prototype.clear = function () {
    for (var i = 0; i < this.pool.length; i++) this.pool[i].alive = false;
  };

  // --- drawing helpers ------------------------------------------------------

  var D = {
    roundRect: function (g, x, y, w, h, r) {
      var rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
      g.beginPath();
      g.moveTo(x + rr, y);
      g.lineTo(x + w - rr, y);
      g.arcTo(x + w, y, x + w, y + rr, rr);
      g.lineTo(x + w, y + h - rr);
      g.arcTo(x + w, y + h, x + w - rr, y + h, rr);
      g.lineTo(x + rr, y + h);
      g.arcTo(x, y + h, x, y + h - rr, rr);
      g.lineTo(x, y + rr);
      g.arcTo(x, y, x + rr, y, rr);
      g.closePath();
    },

    /** Glossy 3D-ish orb: base gradient, top highlight, rim light. */
    orb: function (g, x, y, r, color, light) {
      var grd = g.createRadialGradient(x - r * 0.32, y - r * 0.38, r * 0.08, x, y, r * 1.05);
      grd.addColorStop(0, light || D.shade(color, 0.55));
      grd.addColorStop(0.45, color);
      grd.addColorStop(1, D.shade(color, -0.42));
      g.fillStyle = grd;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();

      // specular
      g.save();
      g.globalAlpha = 0.5;
      g.fillStyle = '#fff';
      g.beginPath();
      g.ellipse(x - r * 0.3, y - r * 0.42, r * 0.28, r * 0.19, -0.5, 0, Math.PI * 2);
      g.fill();
      g.restore();

      // rim
      g.save();
      g.globalAlpha = 0.3;
      g.strokeStyle = D.shade(color, 0.6);
      g.lineWidth = Math.max(1, r * 0.09);
      g.beginPath();
      g.arc(x, y, r * 0.93, Math.PI * 0.15, Math.PI * 0.85);
      g.stroke();
      g.restore();
    },

    /** Lighten (amt>0) or darken (amt<0) a #rrggbb color. */
    shade: function (hex, amt) {
      var c = D.parse(hex);
      var f = amt < 0 ? 0 : 255;
      var p = Math.abs(amt);
      return (
        'rgb(' +
        Math.round(M.lerp(c[0], f, p)) +
        ',' +
        Math.round(M.lerp(c[1], f, p)) +
        ',' +
        Math.round(M.lerp(c[2], f, p)) +
        ')'
      );
    },

    alpha: function (hex, a) {
      var c = D.parse(hex);
      return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
    },

    parse: function (hex) {
      if (hex.charAt(0) !== '#') {
        var m = hex.match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
        return m ? [+m[1], +m[2], +m[3]] : [255, 255, 255];
      }
      var h = hex.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var n = parseInt(h, 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    },

    /** Text with an offset shadow — readable over any background. */
    text: function (g, str, x, y, o) {
      o = o || {};
      g.save();
      g.font =
        (o.weight || '800') + ' ' + (o.size || 20) + 'px ' + (o.font || 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif');
      g.textAlign = o.align || 'center';
      g.textBaseline = o.baseline || 'middle';
      if (o.shadow !== false) {
        g.fillStyle = o.shadowColor || 'rgba(0,0,0,0.45)';
        g.fillText(str, x + (o.shadowX || 0), y + (o.shadowY || 2));
      }
      if (o.glow) {
        g.shadowColor = o.glow;
        g.shadowBlur = o.glowSize || 12;
      }
      g.fillStyle = o.color || '#fff';
      g.fillText(str, x, y);
      if (o.stroke) {
        g.lineWidth = o.strokeWidth || 3;
        g.strokeStyle = o.stroke;
        g.lineJoin = 'round';
        g.strokeText(str, x, y);
      }
      g.restore();
    },

    /** Measure with the same font stack `text` uses. */
    measure: function (g, str, size, weight) {
      g.save();
      g.font = (weight || '800') + ' ' + (size || 20) + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      var w = g.measureText(str).width;
      g.restore();
      return w;
    },

    star: function (g, x, y, rOuter, rInner, points, rot) {
      g.beginPath();
      var n = points || 5;
      for (var i = 0; i < n * 2; i++) {
        var r = i % 2 === 0 ? rOuter : rInner;
        var a = (i * Math.PI) / n - Math.PI / 2 + (rot || 0);
        var px = x + Math.cos(a) * r;
        var py = y + Math.sin(a) * r;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.closePath();
    },

    vGrad: function (g, x, y0, y1, from, to) {
      var grd = g.createLinearGradient(x, y0, x, y1);
      grd.addColorStop(0, from);
      grd.addColorStop(1, to);
      return grd;
    }
  };

  // --- input ----------------------------------------------------------------
  // One pointer abstraction over mouse + touch. Playables requires both work
  // for every interaction, so games only ever read this.

  function Input(canvas, game) {
    this.canvas = canvas;
    this.game = game;
    this.x = 0;
    this.y = 0;
    this.down = false;
    this.pressed = false; // true for the single frame of press
    this.released = false; // true for the single frame of release
    this.downX = 0;
    this.downY = 0;
    this.downTime = 0;
    this.moved = false;
    this.keys = {};
    this.keyPressed = {};
    this._bind();
  }

  Input.prototype._pos = function (clientX, clientY) {
    var rect = this.canvas.getBoundingClientRect();
    // Convert to logical (CSS-pixel) canvas space; the DPR transform is applied
    // at draw time, so logical coords are what game code works in.
    this.x = (clientX - rect.left) * (this.canvas.clientWidth / rect.width);
    this.y = (clientY - rect.top) * (this.canvas.clientHeight / rect.height);
  };

  Input.prototype._bind = function () {
    var self = this;

    function press(cx, cy) {
      self._pos(cx, cy);
      self.down = true;
      self.pressed = true;
      self.downX = self.x;
      self.downY = self.y;
      self.downTime = performance.now();
      self.moved = false;
    }
    function move(cx, cy) {
      self._pos(cx, cy);
      if (self.down && M.dist(self.x, self.y, self.downX, self.downY) > 10) self.moved = true;
    }
    function release() {
      if (!self.down) return;
      self.down = false;
      self.released = true;
    }

    // Pointer Events cover mouse, touch and pen in one path on every browser
    // Playables targets.
    if (global.PointerEvent) {
      this.canvas.addEventListener(
        'pointerdown',
        function (e) {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          // Capture keeps a drag alive outside the canvas, but it throws
          // NotFoundError if the pointer is already gone. Losing capture is
          // survivable; losing the press is not, so never let it escape.
          try {
            if (self.canvas.setPointerCapture) self.canvas.setPointerCapture(e.pointerId);
          } catch (err) {
            /* drag still works, just without capture */
          }
          press(e.clientX, e.clientY);
          e.preventDefault();
        },
        { passive: false }
      );
      this.canvas.addEventListener('pointermove', function (e) {
        move(e.clientX, e.clientY);
      });
      this.canvas.addEventListener('pointerup', function (e) {
        move(e.clientX, e.clientY);
        release();
      });
      this.canvas.addEventListener('pointercancel', release);
      this.canvas.addEventListener('pointerleave', function () {
        // Treat leaving the canvas as a release so drags never get stuck.
        release();
      });
    } else {
      this.canvas.addEventListener(
        'touchstart',
        function (e) {
          press(e.touches[0].clientX, e.touches[0].clientY);
          e.preventDefault();
        },
        { passive: false }
      );
      this.canvas.addEventListener(
        'touchmove',
        function (e) {
          move(e.touches[0].clientX, e.touches[0].clientY);
          e.preventDefault();
        },
        { passive: false }
      );
      this.canvas.addEventListener('touchend', release);
      this.canvas.addEventListener('mousedown', function (e) {
        press(e.clientX, e.clientY);
      });
      this.canvas.addEventListener('mousemove', function (e) {
        move(e.clientX, e.clientY);
      });
      window.addEventListener('mouseup', release);
    }

    // Keyboard is a SHOULD, not a MUST. Esc must close modals and we must not
    // call preventDefault on it (design req).
    window.addEventListener('keydown', function (e) {
      if (!self.keys[e.code]) self.keyPressed[e.code] = true;
      self.keys[e.code] = true;
      // Stop the page scrolling under the game for game keys only.
      if (e.code === 'Space' || e.code.indexOf('Arrow') === 0) {
        if (e.code !== 'Escape') e.preventDefault();
      }
    });
    window.addEventListener('keyup', function (e) {
      self.keys[e.code] = false;
    });
    window.addEventListener('blur', function () {
      self.keys = {};
      release();
    });

    // A long-press context menu in the middle of a drag is pure friction.
    this.canvas.addEventListener('contextmenu', function (e) {
      e.preventDefault();
    });
  };

  /** Call at the END of each frame to clear one-frame flags. */
  Input.prototype.endFrame = function () {
    this.pressed = false;
    this.released = false;
    this.keyPressed = {};
  };

  Input.prototype.wasKey = function (code) {
    return !!this.keyPressed[code];
  };

  /** Point-in-rect against the current pointer position. */
  Input.prototype.over = function (x, y, w, h) {
    return this.x >= x && this.x <= x + w && this.y >= y && this.y <= y + h;
  };

  // --- game shell -----------------------------------------------------------

  /**
   * Game(opts) — owns the canvas, the loop, and the pause contract.
   *
   * opts: { canvas, update(dt), draw(g), resize(w,h), music }
   */
  function Game(opts) {
    this.canvas = opts.canvas;
    this.g = this.canvas.getContext('2d', { alpha: false });
    this.onUpdate = opts.update;
    this.onDraw = opts.draw;
    this.onResize = opts.resize;

    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.time = 0;
    this.frame = 0;

    this.paused = false; // SDK pause (hard stop)
    this.modalPause = false; // in-game modal (also a hard stop for sim)
    this.running = false;
    this._raf = 0;
    this._last = 0;

    this.tweens = new Tweens();
    this.particles = new Particles(opts.maxParticles || 700);
    this.input = new Input(this.canvas, this);

    this.shakeAmount = 0;
    this.shakeDecay = 5;
    this.flashAmount = 0;
    this.flashColor = '#fff';

    this._bindLifecycle();
    this.resize();

    // Dev-only handle for stepping the loop by hand in a headless/offscreen
    // browser, where requestAnimationFrame never fires. Never exposed inside
    // Playables.
    if (!(global.Y && global.Y.inPlayables)) global.__game = this;

    var self = this;
    global.addEventListener('resize', function () {
      self.resize();
    });
    // Orientation change fires before the viewport settles on some devices.
    global.addEventListener('orientationchange', function () {
      setTimeout(function () {
        self.resize();
      }, 120);
    });
    if (global.visualViewport) {
      global.visualViewport.addEventListener('resize', function () {
        self.resize();
      });
    }
  }

  Game.prototype._bindLifecycle = function () {
    var self = this;
    if (global.Y) {
      global.Y.onPause(function () {
        self.setPaused(true);
      });
      global.Y.onResume(function () {
        self.setPaused(false);
      });
      global.Y.onAudioChange(function (enabled) {
        if (global.A) global.A.setSdkEnabled(enabled);
      });
      if (global.A) global.A.setSdkEnabled(global.Y.isAudioEnabled());
    }
  };

  /**
   * Hard pause. Cancels the rAF entirely — no physics, no timers, no
   * animation advances. This is what cert error #1 checks for.
   */
  Game.prototype.setPaused = function (p) {
    if (this.paused === p) return;
    this.paused = p;
    if (p) {
      if (this._raf) {
        cancelAnimationFrame(this._raf);
        this._raf = 0;
      }
      if (global.A) global.A.suspend();
      if (this.onPauseChange) this.onPauseChange(true);
    } else {
      if (global.A) global.A.resume();
      if (this.onPauseChange) this.onPauseChange(false);
      if (this.running) {
        this._last = performance.now();
        this._loop(this._last);
      }
    }
  };

  /** Soft pause for in-game modals: loop keeps drawing, sim does not advance. */
  Game.prototype.setModalPause = function (p) {
    this.modalPause = !!p;
    if (global.A) global.A.duck(!!p);
  };

  Game.prototype.resize = function () {
    var rect = this.canvas.parentNode.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));

    // Cap DPR: a 3x buffer on a large screen costs more than it returns, and
    // stability/performance is a cert category.
    var dpr = M.clamp(global.devicePixelRatio || 1, 1, 2.5);
    var budget = 2600; // max backing-store dimension
    if (w * dpr > budget) dpr = budget / w;
    if (h * dpr > budget) dpr = Math.min(dpr, budget / h);

    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);

    this.portrait = h >= w;
    this.aspect = w / h;
    // Scale factor for type and spacing: keeps a 9:16 phone and a 32:9 monitor
    // both legible without hard-coded pixel sizes.
    this.unit = Math.min(w, h) / 100;

    if (this.onResize) this.onResize(w, h);
  };

  Game.prototype.start = function () {
    if (this.running) return;
    this.running = true;
    this._last = performance.now();
    var self = this;
    this._raf = requestAnimationFrame(function (t) {
      self._loop(t);
    });
  };

  Game.prototype.stop = function () {
    this.running = false;
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
  };

  Game.prototype.shake = function (amount, decay) {
    this.shakeAmount = Math.max(this.shakeAmount, amount);
    if (decay) this.shakeDecay = decay;
  };

  Game.prototype.flash = function (amount, color) {
    this.flashAmount = Math.max(this.flashAmount, amount);
    this.flashColor = color || '#fff';
  };

  Game.prototype._loop = function (now) {
    if (this.paused || !this.running) return;

    var self = this;
    this._raf = requestAnimationFrame(function (t) {
      self._loop(t);
    });

    // Clamp dt: after a stall (tab switch, GC) a huge dt tunnels collisions
    // and teleports animations. 50ms == 20fps floor for the simulation.
    var dt = Math.min((now - this._last) / 1000, 0.05);
    this._last = now;
    if (dt <= 0) return;

    this.time += dt;
    this.frame++;

    if (!this.modalPause) {
      this.tweens.update(dt);
      this.particles.update(dt);
    }
    if (this.onUpdate) this.onUpdate(dt);

    if (this.shakeAmount > 0) {
      this.shakeAmount = Math.max(0, this.shakeAmount - this.shakeDecay * dt * this.shakeAmount - 0.05 * dt);
      if (this.shakeAmount < 0.05) this.shakeAmount = 0;
    }
    if (this.flashAmount > 0) {
      this.flashAmount = Math.max(0, this.flashAmount - dt * 3.2);
    }

    var g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.save();

    if (this.shakeAmount > 0) {
      var s = this.shakeAmount * this.unit * 0.9;
      g.translate(M.rand(-s, s), M.rand(-s, s));
    }

    if (this.onDraw) this.onDraw(g);

    g.restore();

    if (this.flashAmount > 0) {
      g.save();
      g.globalAlpha = M.clamp(this.flashAmount, 0, 1) * 0.75;
      g.fillStyle = this.flashColor;
      g.fillRect(0, 0, this.w, this.h);
      g.restore();
    }

    this.input.endFrame();
  };

  global.Core = {
    M: M,
    E: E,
    D: D,
    Game: Game,
    Input: Input,
    Tweens: Tweens,
    Particles: Particles,
    makeRng: makeRng
  };
})(window);
