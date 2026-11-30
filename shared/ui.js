/**
 * ui.js — canvas-drawn UI shared by all three games.
 *
 * Everything is drawn into the same canvas (no DOM overlays) so layout stays
 * correct at every aspect ratio and nothing can be clipped by the Playables
 * container. Buttons are sized in `unit`s (1 unit = 1% of the short edge) so
 * touch targets stay finger-sized on a phone and don't balloon on a monitor.
 */
(function (global) {
  'use strict';

  var M = Core.M,
    E = Core.E,
    D = Core.D;

  // --- Button ---------------------------------------------------------------

  function Button(opts) {
    this.label = opts.label || '';
    this.icon = opts.icon || null;
    this.onClick = opts.onClick;
    this.color = opts.color || '#3f7dfb';
    this.textColor = opts.textColor || '#fff';
    this.style = opts.style || 'solid'; // solid | ghost | pill | icon
    this.x = 0;
    this.y = 0;
    this.w = 0;
    this.h = 0;
    this.press = 0;
    this.hover = 0;
    this.enabled = opts.enabled !== false;
    this.visible = true;
    this.badge = opts.badge || null;
    this.pulse = opts.pulse || false;
    this._armed = false;
  }

  Button.prototype.setRect = function (x, y, w, h) {
    this.x = x;
    this.y = y;
    this.w = w;
    this.h = h;
    return this;
  };

  /**
   * Returns true if this button consumed a click this frame.
   * Press must start AND end inside the button — a drag that happens to end
   * over a button should not fire it.
   */
  Button.prototype.update = function (input, dt) {
    if (!this.visible || !this.enabled) {
      this.press = M.lerp(this.press, 0, dt * 14);
      this.hover = M.lerp(this.hover, 0, dt * 14);
      this._armed = false;
      return false;
    }

    var inside = input.over(this.x, this.y, this.w, this.h);
    this.hover = M.lerp(this.hover, inside && !input.down ? 1 : 0, dt * 12);

    if (input.pressed && inside) this._armed = true;
    if (!input.down && !input.released) this._armed = this._armed && false;

    var held = this._armed && input.down && inside;
    this.press = M.lerp(this.press, held ? 1 : 0, dt * 22);

    if (input.released && this._armed && inside) {
      this._armed = false;
      this.press = 1;
      if (global.A) global.A.play('tap');
      if (this.onClick) this.onClick();
      return true;
    }
    if (input.released) this._armed = false;
    return false;
  };

  Button.prototype.draw = function (g, time) {
    if (!this.visible) return;
    var squash = this.press * 0.045;
    var cx = this.x + this.w / 2;
    var cy = this.y + this.h / 2;
    var w = this.w * (1 - squash);
    var h = this.h * (1 - squash);
    var x = cx - w / 2;
    var y = cy - h / 2 + this.press * this.h * 0.03;
    var r = this.style === 'pill' || this.style === 'icon' ? h / 2 : h * 0.28;
    var alpha = this.enabled ? 1 : 0.38;

    g.save();
    g.globalAlpha = alpha;

    if (this.pulse && this.enabled) {
      // Attention ring for the rewarded-ad CTA.
      var p = (Math.sin(time * 3.4) + 1) / 2;
      g.save();
      g.globalAlpha = alpha * 0.22 * p;
      g.fillStyle = this.color;
      D.roundRect(g, x - h * 0.16, y - h * 0.16, w + h * 0.32, h + h * 0.32, r + h * 0.16);
      g.fill();
      g.restore();
    }

    if (this.style === 'ghost') {
      g.strokeStyle = D.alpha(this.color, 0.55 + this.hover * 0.35);
      g.lineWidth = Math.max(1.5, h * 0.055);
      g.fillStyle = D.alpha(this.color, 0.1 + this.hover * 0.08);
      D.roundRect(g, x, y, w, h, r);
      g.fill();
      g.stroke();
    } else {
      // Drop shadow / bottom bevel gives the button physical weight.
      var lift = (1 - this.press) * h * 0.085;
      g.fillStyle = D.shade(this.color, -0.5);
      D.roundRect(g, x, y + lift, w, h, r);
      g.fill();

      var grd = g.createLinearGradient(x, y, x, y + h);
      grd.addColorStop(0, D.shade(this.color, 0.22 + this.hover * 0.12));
      grd.addColorStop(1, D.shade(this.color, -0.14));
      g.fillStyle = grd;
      D.roundRect(g, x, y, w, h, r);
      g.fill();

      // Top gloss
      g.save();
      g.globalAlpha = alpha * 0.2;
      g.fillStyle = '#fff';
      D.roundRect(g, x + w * 0.05, y + h * 0.1, w * 0.9, h * 0.34, r * 0.6);
      g.fill();
      g.restore();
    }

    var fs = h * 0.4;
    var label = this.label;
    if (this.icon) {
      var iconSize = h * 0.42;
      if (label) {
        var tw = D.measure(g, label, fs);
        var total = iconSize + h * 0.18 + tw;
        drawIcon(g, this.icon, cx - total / 2 + iconSize / 2, cy, iconSize, this.textColor);
        D.text(g, label, cx - total / 2 + iconSize + h * 0.18, cy, {
          size: fs,
          color: this.textColor,
          align: 'left',
          shadowY: 1.5
        });
      } else {
        drawIcon(g, this.icon, cx, cy, iconSize * 1.25, this.textColor);
      }
    } else if (label) {
      D.text(g, label, cx, cy, { size: fs, color: this.textColor, shadowY: 1.5 });
    }

    if (this.badge) {
      var br = h * 0.26;
      var bx = x + w - br * 0.5;
      var by = y + br * 0.5;
      g.fillStyle = '#ff4757';
      g.beginPath();
      g.arc(bx, by, br, 0, Math.PI * 2);
      g.fill();
      D.text(g, this.badge, bx, by, { size: br * 1.1, color: '#fff', shadow: false });
    }

    g.restore();
  };

  // --- icons (all vector, no image assets) ----------------------------------

  function drawIcon(g, name, x, y, size, color) {
    var s = size / 2;
    g.save();
    g.translate(x, y);
    g.fillStyle = color || '#fff';
    g.strokeStyle = color || '#fff';
    g.lineWidth = size * 0.13;
    g.lineCap = 'round';
    g.lineJoin = 'round';

    if (name === 'play') {
      g.beginPath();
      g.moveTo(-s * 0.55, -s * 0.85);
      g.lineTo(s * 0.9, 0);
      g.lineTo(-s * 0.55, s * 0.85);
      g.closePath();
      g.fill();
    } else if (name === 'pause') {
      var bw = s * 0.34;
      D.roundRect(g, -s * 0.62, -s * 0.8, bw, s * 1.6, bw * 0.35);
      g.fill();
      D.roundRect(g, s * 0.28, -s * 0.8, bw, s * 1.6, bw * 0.35);
      g.fill();
    } else if (name === 'restart') {
      g.beginPath();
      g.arc(0, 0, s * 0.72, Math.PI * 0.45, Math.PI * 2.05);
      g.stroke();
      g.beginPath();
      g.moveTo(s * 0.18, -s * 0.95);
      g.lineTo(s * 0.72, -s * 0.5);
      g.lineTo(s * 0.06, -s * 0.24);
      g.closePath();
      g.fill();
    } else if (name === 'undo') {
      g.beginPath();
      g.arc(0, s * 0.1, s * 0.7, Math.PI * 1.1, Math.PI * 0.1, true);
      g.stroke();
      g.beginPath();
      g.moveTo(-s * 0.95, -s * 0.15);
      g.lineTo(-s * 0.3, -s * 0.35);
      g.lineTo(-s * 0.42, s * 0.35);
      g.closePath();
      g.fill();
    } else if (name === 'home') {
      g.beginPath();
      g.moveTo(0, -s * 0.9);
      g.lineTo(s * 0.95, -s * 0.02);
      g.lineTo(s * 0.62, -s * 0.02);
      g.lineTo(s * 0.62, s * 0.88);
      g.lineTo(-s * 0.62, s * 0.88);
      g.lineTo(-s * 0.62, -s * 0.02);
      g.lineTo(-s * 0.95, -s * 0.02);
      g.closePath();
      g.fill();
    } else if (name === 'sound') {
      g.beginPath();
      g.moveTo(-s * 0.85, -s * 0.3);
      g.lineTo(-s * 0.4, -s * 0.3);
      g.lineTo(0, -s * 0.8);
      g.lineTo(0, s * 0.8);
      g.lineTo(-s * 0.4, s * 0.3);
      g.lineTo(-s * 0.85, s * 0.3);
      g.closePath();
      g.fill();
      g.lineWidth = size * 0.1;
      g.beginPath();
      g.arc(s * 0.1, 0, s * 0.45, -0.9, 0.9);
      g.stroke();
      g.beginPath();
      g.arc(s * 0.1, 0, s * 0.78, -0.9, 0.9);
      g.stroke();
    } else if (name === 'mute') {
      g.beginPath();
      g.moveTo(-s * 0.85, -s * 0.3);
      g.lineTo(-s * 0.4, -s * 0.3);
      g.lineTo(0, -s * 0.8);
      g.lineTo(0, s * 0.8);
      g.lineTo(-s * 0.4, s * 0.3);
      g.lineTo(-s * 0.85, s * 0.3);
      g.closePath();
      g.fill();
      g.lineWidth = size * 0.12;
      g.beginPath();
      g.moveTo(s * 0.2, -s * 0.42);
      g.lineTo(s * 0.86, s * 0.42);
      g.moveTo(s * 0.86, -s * 0.42);
      g.lineTo(s * 0.2, s * 0.42);
      g.stroke();
    } else if (name === 'hint') {
      // lightbulb
      g.beginPath();
      g.arc(0, -s * 0.2, s * 0.58, Math.PI * 0.85, Math.PI * 0.15);
      g.closePath();
      g.fill();
      D.roundRect(g, -s * 0.3, s * 0.22, s * 0.6, s * 0.28, s * 0.1);
      g.fill();
      D.roundRect(g, -s * 0.22, s * 0.55, s * 0.44, s * 0.2, s * 0.09);
      g.fill();
    } else if (name === 'ad') {
      // play triangle inside a rounded frame = "watch video"
      D.roundRect(g, -s * 0.95, -s * 0.68, s * 1.9, s * 1.36, s * 0.34);
      g.fill();
      g.save();
      g.globalCompositeOperation = 'destination-out';
      g.beginPath();
      g.moveTo(-s * 0.22, -s * 0.36);
      g.lineTo(s * 0.44, 0);
      g.lineTo(-s * 0.22, s * 0.36);
      g.closePath();
      g.fill();
      g.restore();
    } else if (name === 'coin') {
      g.beginPath();
      g.arc(0, 0, s * 0.82, 0, Math.PI * 2);
      g.fill();
      g.save();
      g.globalCompositeOperation = 'destination-out';
      D.text(g, '$', 0, s * 0.04, { size: size * 0.72, color: '#000', shadow: false });
      g.restore();
    } else if (name === 'plus') {
      g.lineWidth = size * 0.17;
      g.beginPath();
      g.moveTo(-s * 0.7, 0);
      g.lineTo(s * 0.7, 0);
      g.moveTo(0, -s * 0.7);
      g.lineTo(0, s * 0.7);
      g.stroke();
    } else if (name === 'close') {
      g.lineWidth = size * 0.15;
      g.beginPath();
      g.moveTo(-s * 0.6, -s * 0.6);
      g.lineTo(s * 0.6, s * 0.6);
      g.moveTo(s * 0.6, -s * 0.6);
      g.lineTo(-s * 0.6, s * 0.6);
      g.stroke();
    } else if (name === 'next') {
      g.lineWidth = size * 0.16;
      g.beginPath();
      g.moveTo(-s * 0.35, -s * 0.65);
      g.lineTo(s * 0.4, 0);
      g.lineTo(-s * 0.35, s * 0.65);
      g.stroke();
    } else if (name === 'star') {
      D.star(g, 0, 0, s * 0.95, s * 0.42, 5, 0);
      g.fill();
    } else if (name === 'heart') {
      g.beginPath();
      g.moveTo(0, s * 0.75);
      g.bezierCurveTo(-s * 1.4, -s * 0.15, -s * 0.55, -s * 1.0, 0, -s * 0.35);
      g.bezierCurveTo(s * 0.55, -s * 1.0, s * 1.4, -s * 0.15, 0, s * 0.75);
      g.closePath();
      g.fill();
    } else if (name === 'shuffle') {
      g.lineWidth = size * 0.12;
      g.beginPath();
      g.moveTo(-s * 0.8, -s * 0.45);
      g.lineTo(-s * 0.2, -s * 0.45);
      g.lineTo(s * 0.45, s * 0.45);
      g.lineTo(s * 0.8, s * 0.45);
      g.moveTo(-s * 0.8, s * 0.45);
      g.lineTo(-s * 0.2, s * 0.45);
      g.lineTo(s * 0.1, s * 0.0);
      g.stroke();
      g.beginPath();
      g.moveTo(s * 0.55, s * 0.12);
      g.lineTo(s * 0.95, s * 0.45);
      g.lineTo(s * 0.55, s * 0.78);
      g.closePath();
      g.fill();
      g.beginPath();
      g.moveTo(s * 0.55, -s * 0.78);
      g.lineTo(s * 0.95, -s * 0.45);
      g.lineTo(s * 0.55, -s * 0.12);
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  // --- Modal ----------------------------------------------------------------

  /**
   * A centered card. Games push one modal at a time; `t` drives a single
   * spring-in animation so every popup in every game feels the same.
   */
  function Modal() {
    this.open = false;
    this.t = 0;
    this.content = null;
    this.buttons = [];
    this.dismissable = false;
    this.onDismiss = null;
  }

  Modal.prototype.show = function (content) {
    this.content = content;
    this.buttons = content.buttons || [];
    this.dismissable = content.dismissable !== false;
    this.onDismiss = content.onDismiss || null;
    if (!this.open) this.t = 0;
    this.open = true;
  };

  Modal.prototype.hide = function () {
    this.open = false;
  };

  Modal.prototype.update = function (game, dt) {
    var target = this.open ? 1 : 0;
    this.t = M.lerp(this.t, target, dt * 13);
    if (!this.open && this.t < 0.01) {
      this.t = 0;
      this.content = null;
      this.buttons = [];
      return false;
    }
    if (!this.open || !this.content) return this.t > 0.01;

    // Esc closes — required, and we must not preventDefault on it.
    if (this.dismissable && game.input.wasKey('Escape')) {
      this.hide();
      if (this.onDismiss) this.onDismiss();
      return true;
    }

    var consumed = false;
    for (var i = 0; i < this.buttons.length; i++) {
      if (this.buttons[i].update(game.input, dt)) consumed = true;
    }
    return true;
  };

  Modal.prototype.draw = function (g, game) {
    if (this.t <= 0.01 || !this.content) return;
    var c = this.content;
    var W = game.w,
      H = game.h,
      u = game.unit;

    // scrim
    g.save();
    g.globalAlpha = this.t * 0.72;
    g.fillStyle = '#05060f';
    g.fillRect(0, 0, W, H);
    g.restore();

    var cardW = Math.min(W * 0.9, u * 78);
    var cardH = Math.min(H * 0.86, u * (c.tall ? 96 : 74));
    var cx = W / 2;
    var pop = E.backOut(M.clamp(this.t, 0, 1));
    var cy = H / 2 + (1 - pop) * u * 12;
    var scale = 0.82 + pop * 0.18;

    g.save();
    g.globalAlpha = M.clamp(this.t * 1.4, 0, 1);
    g.translate(cx, cy);
    g.scale(scale, scale);
    g.translate(-cardW / 2, -cardH / 2);

    // card body
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.6)';
    g.shadowBlur = u * 6;
    g.shadowOffsetY = u * 2;
    var grd = g.createLinearGradient(0, 0, 0, cardH);
    grd.addColorStop(0, c.bgTop || '#242a46');
    grd.addColorStop(1, c.bgBottom || '#171b31');
    g.fillStyle = grd;
    D.roundRect(g, 0, 0, cardW, cardH, u * 4);
    g.fill();
    g.restore();

    g.strokeStyle = D.alpha(c.accent || '#6c8cff', 0.35);
    g.lineWidth = Math.max(1, u * 0.28);
    D.roundRect(g, 0, 0, cardW, cardH, u * 4);
    g.stroke();

    if (c.render) c.render(g, cardW, cardH, u, this.t);

    // Buttons are laid out by the modal so every card is consistent.
    var n = this.buttons.length;
    if (n) {
      var bh = u * 9.5;
      var gap = u * 2.2;
      var bottom = cardH - u * 4.5;
      var stackH = n * bh + (n - 1) * gap;
      var by = bottom - stackH;
      for (var i = 0; i < n; i++) {
        var b = this.buttons[i];
        var bw = cardW - u * 10;
        b.setRect(cardW / 2 - bw / 2, by + i * (bh + gap), bw, bh);
        // Buttons hit-test in screen space, so convert the card-local rect.
        b._drawLocal = true;
        b.draw(g, game.time);
      }
    }
    g.restore();

    // Second pass: place button hit rects in SCREEN space so input matches
    // what the player sees (the card is scaled and translated above).
    if (n) {
      var bh2 = u * 9.5 * scale;
      var gap2 = u * 2.2 * scale;
      var cardWs = cardW * scale;
      var cardHs = cardH * scale;
      var left = cx - cardWs / 2;
      var top = cy - cardHs / 2;
      var bottom2 = top + cardHs - u * 4.5 * scale;
      var stackH2 = n * bh2 + (n - 1) * gap2;
      var by2 = bottom2 - stackH2;
      for (var j = 0; j < n; j++) {
        var bb = this.buttons[j];
        var bw2 = cardWs - u * 10 * scale;
        bb.x = left + cardWs / 2 - bw2 / 2;
        bb.y = by2 + j * (bh2 + gap2);
        bb.w = bw2;
        bb.h = bh2;
      }
    }
  };

  // --- Toast ----------------------------------------------------------------

  function Toasts() {
    this.list = [];
  }

  Toasts.prototype.push = function (text, color) {
    this.list.push({ text: text, color: color || '#ffd75e', t: 0, ttl: 1.9 });
    if (this.list.length > 3) this.list.shift();
  };

  Toasts.prototype.update = function (dt) {
    for (var i = this.list.length - 1; i >= 0; i--) {
      this.list[i].t += dt;
      if (this.list[i].t >= this.list[i].ttl) this.list.splice(i, 1);
    }
  };

  Toasts.prototype.draw = function (g, game) {
    var u = game.unit;
    for (var i = 0; i < this.list.length; i++) {
      var t = this.list[i];
      var k = t.t / t.ttl;
      var appear = M.clamp(t.t / 0.22, 0, 1);
      var alpha = k > 0.78 ? 1 - (k - 0.78) / 0.22 : appear;
      var y = game.h * 0.26 + i * u * 8 - E.cubicOut(appear) * u * 3;

      var fs = u * 4.2;
      var tw = D.measure(g, t.text, fs);
      var pad = u * 3.2;

      g.save();
      g.globalAlpha = alpha;
      g.fillStyle = 'rgba(8,10,22,0.86)';
      D.roundRect(g, game.w / 2 - tw / 2 - pad, y - u * 3.2, tw + pad * 2, u * 6.4, u * 3.2);
      g.fill();
      g.strokeStyle = D.alpha(t.color, 0.5);
      g.lineWidth = Math.max(1, u * 0.24);
      D.roundRect(g, game.w / 2 - tw / 2 - pad, y - u * 3.2, tw + pad * 2, u * 6.4, u * 3.2);
      g.stroke();
      D.text(g, t.text, game.w / 2, y, { size: fs, color: t.color, shadow: false });
      g.restore();
    }
  };

  // --- floating score popups ------------------------------------------------

  function Popups() {
    this.list = [];
  }

  Popups.prototype.push = function (x, y, text, color, size) {
    this.list.push({ x: x, y: y, text: text, color: color || '#fff', size: size || 1, t: 0, ttl: 0.95 });
  };

  Popups.prototype.update = function (dt) {
    for (var i = this.list.length - 1; i >= 0; i--) {
      var p = this.list[i];
      p.t += dt;
      if (p.t >= p.ttl) this.list.splice(i, 1);
    }
  };

  Popups.prototype.draw = function (g, unit) {
    for (var i = 0; i < this.list.length; i++) {
      var p = this.list[i];
      var k = p.t / p.ttl;
      var pop = E.backOut(M.clamp(k / 0.3, 0, 1));
      var alpha = k > 0.6 ? 1 - (k - 0.6) / 0.4 : 1;
      g.save();
      g.globalAlpha = alpha;
      D.text(g, p.text, p.x, p.y - E.cubicOut(k) * unit * 7, {
        size: unit * 5 * p.size * (0.5 + pop * 0.5),
        color: p.color,
        stroke: 'rgba(0,0,0,0.55)',
        strokeWidth: unit * 0.55,
        glow: p.color,
        glowSize: unit * 1.6
      });
      g.restore();
    }
  };

  Popups.prototype.clear = function () {
    this.list.length = 0;
  };

  // --- rewarded-ad flow -----------------------------------------------------

  /**
   * Runs the full rewarded-ad cycle with player-visible states, which is what
   * cert error #5 ("ad button does nothing") is really about.
   *
   * The reward is granted ONLY when requestRewardedAd resolves true.
   */
  function RewardFlow(game) {
    this.game = game;
    this.state = 'idle'; // idle | requesting | granted | declined
    this.t = 0;
    this.message = '';
    this.busy = false;
  }

  RewardFlow.prototype.request = function (rewardId, label, onGranted, onDeclined) {
    if (this.busy) return;
    this.busy = true;
    this.state = 'requesting';
    this.t = 0;
    this.message = label || 'Reklam yükleniyor…';

    var self = this;
    var g = this.game;

    // Pause the simulation while the ad overlay is up (cert error #7).
    g.setModalPause(true);
    if (global.A) global.A.duck(true);

    global.Y.rewardedAd(rewardId)
      .then(function (earned) {
        self.busy = false;
        g.setModalPause(false);
        if (global.A) global.A.duck(false);
        if (earned) {
          self.state = 'granted';
          self.t = 0;
          if (global.A) global.A.play('reward');
          g.flash(0.45, '#ffe08a');
          if (onGranted) onGranted();
        } else {
          self.state = 'declined';
          self.t = 0;
          if (onDeclined) onDeclined();
        }
      })
      .catch(function () {
        // Never leave the game stuck if the SDK misbehaves.
        self.busy = false;
        self.state = 'declined';
        self.t = 0;
        g.setModalPause(false);
        if (global.A) global.A.duck(false);
        if (onDeclined) onDeclined();
      });
  };

  RewardFlow.prototype.update = function (dt) {
    if (this.state === 'idle') return;
    this.t += dt;
    if ((this.state === 'granted' || this.state === 'declined') && this.t > 1.1) {
      this.state = 'idle';
    }
  };

  RewardFlow.prototype.draw = function (g, game) {
    if (this.state === 'idle') return;
    var u = game.unit;
    var W = game.w,
      H = game.h;

    if (this.state === 'requesting') {
      g.save();
      g.globalAlpha = M.clamp(this.t * 5, 0, 1) * 0.7;
      g.fillStyle = '#05060f';
      g.fillRect(0, 0, W, H);
      g.restore();

      // spinner
      var cx = W / 2,
        cy = H / 2;
      var r = u * 6;
      g.save();
      g.translate(cx, cy - u * 4);
      g.rotate(this.t * 4.2);
      g.strokeStyle = 'rgba(255,255,255,0.16)';
      g.lineWidth = u * 1.1;
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.stroke();
      g.strokeStyle = '#ffd75e';
      g.lineCap = 'round';
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 0.75);
      g.stroke();
      g.restore();

      D.text(g, this.message, cx, cy + u * 7, { size: u * 4.4, color: '#e8ecff' });
      return;
    }

    var k = M.clamp(this.t / 1.1, 0, 1);
    var alpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : M.clamp(k * 6, 0, 1);
    var txt = this.state === 'granted' ? 'Ödül alındı!' : 'Ödül alınamadı';
    var col = this.state === 'granted' ? '#8dffb0' : '#ff9a8d';

    g.save();
    g.globalAlpha = alpha;
    var pop = E.backOut(M.clamp(this.t / 0.35, 0, 1));
    D.text(g, txt, W / 2, H * 0.42, {
      size: u * 7 * (0.6 + pop * 0.4),
      color: col,
      glow: col,
      glowSize: u * 3,
      stroke: 'rgba(0,0,0,0.5)',
      strokeWidth: u * 0.6
    });
    g.restore();
  };

  // --- shared background ----------------------------------------------------

  /**
   * Animated gradient backdrop with drifting blobs. Cheap (a handful of radial
   * gradients) and it makes a flat canvas feel alive.
   */
  function Backdrop(colors) {
    this.colors = colors || ['#1b2145', '#0d1026'];
    this.blobs = [];
    for (var i = 0; i < 5; i++) {
      this.blobs.push({
        x: Math.random(),
        y: Math.random(),
        r: M.rand(0.25, 0.55),
        sx: M.rand(-0.02, 0.02),
        sy: M.rand(-0.02, 0.02),
        c: this.colors[2 + (i % Math.max(1, this.colors.length - 2))] || '#3a5bd9',
        phase: Math.random() * 6.28
      });
    }
  }

  Backdrop.prototype.draw = function (g, game) {
    var W = game.w,
      H = game.h,
      t = game.time;

    var grd = g.createLinearGradient(0, 0, W * 0.3, H);
    grd.addColorStop(0, this.colors[0]);
    grd.addColorStop(1, this.colors[1]);
    g.fillStyle = grd;
    g.fillRect(0, 0, W, H);

    var scale = Math.max(W, H);
    g.save();
    g.globalCompositeOperation = 'lighter';
    for (var i = 0; i < this.blobs.length; i++) {
      var b = this.blobs[i];
      var bx = (b.x + Math.sin(t * 0.09 + b.phase) * 0.14) * W;
      var by = (b.y + Math.cos(t * 0.07 + b.phase * 1.3) * 0.14) * H;
      var br = b.r * scale * (0.9 + Math.sin(t * 0.21 + b.phase) * 0.1);
      var rg = g.createRadialGradient(bx, by, 0, bx, by, br);
      rg.addColorStop(0, D.alpha(b.c, 0.15));
      rg.addColorStop(1, D.alpha(b.c, 0));
      g.fillStyle = rg;
      g.fillRect(bx - br, by - br, br * 2, br * 2);
    }
    g.restore();

    // Vignette focuses attention on the board.
    var vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.78);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.5)');
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);
  };

  // --- loading screen -------------------------------------------------------

  /**
   * Playables requires gameReady() NOT be called while a loading screen is
   * visible, so the shell owns this and only signals once it's fully faded.
   */
  function drawLoader(g, game, progress, title, accent) {
    var u = game.unit,
      W = game.w,
      H = game.h;
    g.fillStyle = '#0d1026';
    g.fillRect(0, 0, W, H);

    D.text(g, title, W / 2, H / 2 - u * 8, {
      size: u * 8,
      color: '#fff',
      glow: accent || '#6c8cff',
      glowSize: u * 4
    });

    var bw = Math.min(W * 0.6, u * 50);
    var bh = u * 1.6;
    var bx = W / 2 - bw / 2;
    var by = H / 2 + u * 4;

    g.fillStyle = 'rgba(255,255,255,0.1)';
    D.roundRect(g, bx, by, bw, bh, bh / 2);
    g.fill();

    g.fillStyle = accent || '#6c8cff';
    D.roundRect(g, bx, by, Math.max(bh, bw * M.clamp(progress, 0, 1)), bh, bh / 2);
    g.fill();
  }

  global.UI = {
    Button: Button,
    Modal: Modal,
    Toasts: Toasts,
    Popups: Popups,
    RewardFlow: RewardFlow,
    Backdrop: Backdrop,
    drawIcon: drawIcon,
    drawLoader: drawLoader
  };
})(window);
