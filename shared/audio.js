/**
 * audio.js — procedural sound. Every effect is synthesized with WebAudio at
 * runtime, so the bundle ships zero audio files and makes zero network
 * requests (Playables cert error #4).
 *
 * YouTube owns the mute switch: we mirror ytgame.system.isAudioEnabled() and
 * never let an in-game toggle override it while it is off.
 */
(function (global) {
  'use strict';

  var ctx = null;
  var master = null;
  var musicBus = null;
  var sfxBus = null;
  var started = false;
  var userMuted = false;
  var sdkEnabled = true;
  var musicTimer = 0;
  var musicStep = 0;
  var currentSong = null;

  function ensure() {
    if (ctx) return ctx;
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0;
      master.connect(ctx.destination);

      musicBus = ctx.createGain();
      musicBus.gain.value = 0.34;
      musicBus.connect(master);

      sfxBus = ctx.createGain();
      sfxBus.gain.value = 0.9;
      sfxBus.connect(master);
    } catch (e) {
      ctx = null;
    }
    return ctx;
  }

  function audible() {
    return sdkEnabled && !userMuted;
  }

  function applyGain(immediate) {
    if (!master || !ctx) return;
    var target = audible() ? 1 : 0;
    var now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    if (immediate) master.gain.setValueAtTime(target, now);
    else master.gain.linearRampToValueAtTime(target, now + 0.12);
  }

  /** A short enveloped oscillator — the building block for most effects. */
  function tone(opts) {
    if (!ensure() || !audible()) return;
    var t0 = ctx.currentTime + (opts.delay || 0);
    var dur = opts.dur || 0.12;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();

    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(opts.freq, t0);
    if (opts.to && opts.to !== opts.freq) {
      if (opts.glide === 'exp') osc.frequency.exponentialRampToValueAtTime(Math.max(1, opts.to), t0 + dur);
      else osc.frequency.linearRampToValueAtTime(opts.to, t0 + dur);
    }

    var peak = opts.gain == null ? 0.25 : opts.gain;
    var attack = opts.attack == null ? 0.008 : opts.attack;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), t0 + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    var node = osc;
    if (opts.filter) {
      var biq = ctx.createBiquadFilter();
      biq.type = opts.filter;
      biq.frequency.setValueAtTime(opts.filterFreq || 1200, t0);
      if (opts.filterTo) biq.frequency.linearRampToValueAtTime(opts.filterTo, t0 + dur);
      biq.Q.value = opts.q == null ? 1 : opts.q;
      node.connect(biq);
      node = biq;
    }
    node.connect(gain);
    gain.connect(opts.bus === 'music' ? musicBus : sfxBus);

    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  /** Filtered white noise — impacts, whooshes, pours. */
  function noise(opts) {
    if (!ensure() || !audible()) return;
    var t0 = ctx.currentTime + (opts.delay || 0);
    var dur = opts.dur || 0.15;
    var frames = Math.max(1, Math.floor(ctx.sampleRate * dur));
    var buf = ctx.createBuffer(1, frames, ctx.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < frames; i++) {
      // Slight low-pass via averaging keeps it from sounding like pure hiss.
      data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
    }

    var src = ctx.createBufferSource();
    src.buffer = buf;

    var biq = ctx.createBiquadFilter();
    biq.type = opts.filter || 'bandpass';
    biq.frequency.setValueAtTime(opts.freq || 900, t0);
    if (opts.to) biq.frequency.exponentialRampToValueAtTime(Math.max(1, opts.to), t0 + dur);
    biq.Q.value = opts.q == null ? 1.2 : opts.q;

    var gain = ctx.createGain();
    var peak = opts.gain == null ? 0.2 : opts.gain;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), t0 + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(biq);
    biq.connect(gain);
    gain.connect(sfxBus);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  // Equal-tempered helper: semitones above A3 (220Hz).
  function note(semi) {
    return 220 * Math.pow(2, semi / 12);
  }

  var SFX = {
    tap: function () {
      tone({ type: 'sine', freq: 620, to: 780, dur: 0.07, gain: 0.16, glide: 'exp' });
    },
    pick: function () {
      tone({ type: 'triangle', freq: 440, to: 660, dur: 0.1, gain: 0.2, glide: 'exp' });
      noise({ freq: 2600, to: 1400, dur: 0.06, gain: 0.05 });
    },
    drop: function () {
      tone({ type: 'sine', freq: 330, to: 180, dur: 0.14, gain: 0.22, glide: 'exp' });
      noise({ freq: 700, to: 300, dur: 0.1, gain: 0.08 });
    },
    deny: function () {
      tone({ type: 'square', freq: 190, to: 140, dur: 0.14, gain: 0.1, filter: 'lowpass', filterFreq: 900 });
    },
    /** Rising arpeggio — pitch climbs with the combo count. */
    combo: function (step) {
      var s = Math.min(step || 0, 11);
      var base = 4 + s * 2;
      tone({ type: 'triangle', freq: note(base), dur: 0.11, gain: 0.2 });
      tone({ type: 'sine', freq: note(base + 7), dur: 0.16, gain: 0.14, delay: 0.045 });
      tone({ type: 'sine', freq: note(base + 12), dur: 0.2, gain: 0.1, delay: 0.09 });
    },
    clear: function () {
      noise({ freq: 400, to: 3200, dur: 0.3, gain: 0.12, filter: 'bandpass', q: 0.8 });
      tone({ type: 'triangle', freq: note(12), to: note(24), dur: 0.26, gain: 0.16, glide: 'exp' });
    },
    hit: function (power) {
      var p = power == null ? 1 : power;
      noise({ freq: 1400 + 500 * p, to: 500, dur: 0.05 + 0.03 * p, gain: 0.1 * p });
      tone({ type: 'square', freq: 260 + 90 * p, to: 130, dur: 0.05, gain: 0.07 * p, filter: 'lowpass', filterFreq: 1400 });
    },
    bounce: function (pitch) {
      tone({ type: 'sine', freq: 480 + (pitch || 0) * 40, to: 300, dur: 0.05, gain: 0.09, glide: 'exp' });
    },
    coin: function () {
      tone({ type: 'square', freq: note(19), dur: 0.06, gain: 0.1 });
      tone({ type: 'square', freq: note(26), dur: 0.14, gain: 0.09, delay: 0.055 });
    },
    star: function (index) {
      var i = index || 0;
      tone({ type: 'triangle', freq: note(12 + i * 4), dur: 0.18, gain: 0.2 });
      tone({ type: 'sine', freq: note(24 + i * 4), dur: 0.3, gain: 0.12, delay: 0.03 });
    },
    win: function () {
      var seq = [0, 4, 7, 12, 16, 19];
      for (var i = 0; i < seq.length; i++) {
        tone({ type: 'triangle', freq: note(seq[i]), dur: 0.35, gain: 0.16, delay: i * 0.075 });
        tone({ type: 'sine', freq: note(seq[i] + 12), dur: 0.4, gain: 0.08, delay: i * 0.075 + 0.02 });
      }
    },
    lose: function () {
      var seq = [7, 4, 0, -5];
      for (var i = 0; i < seq.length; i++) {
        tone({ type: 'triangle', freq: note(seq[i]), dur: 0.3, gain: 0.14, delay: i * 0.13, filter: 'lowpass', filterFreq: 1400 });
      }
    },
    whoosh: function () {
      noise({ freq: 300, to: 2400, dur: 0.22, gain: 0.07, filter: 'bandpass', q: 0.6 });
    },
    reward: function () {
      var seq = [0, 7, 12, 19, 24];
      for (var i = 0; i < seq.length; i++) {
        tone({ type: 'square', freq: note(seq[i]), dur: 0.22, gain: 0.11, delay: i * 0.06 });
      }
      noise({ freq: 600, to: 4000, dur: 0.45, gain: 0.07, filter: 'bandpass', q: 0.7, delay: 0.05 });
    },
    powerup: function () {
      tone({ type: 'sawtooth', freq: note(0), to: note(24), dur: 0.3, gain: 0.1, glide: 'exp', filter: 'lowpass', filterFreq: 800, filterTo: 4000 });
    }
  };

  // --- background music -----------------------------------------------------
  // A short generative loop: a bass root, a pad fifth, and an arpeggio that
  // walks a scale. Cheap, non-repetitive enough to sit under a puzzle game.

  var SONGS = {
    calm: { root: -5, scale: [0, 2, 4, 7, 9, 12, 14, 16], bpm: 88, wave: 'sine', pad: true },
    drive: { root: -7, scale: [0, 3, 5, 7, 10, 12, 15, 17], bpm: 122, wave: 'triangle', pad: false },
    bright: { root: -3, scale: [0, 2, 4, 5, 7, 9, 11, 12], bpm: 104, wave: 'triangle', pad: true }
  };

  function musicTick() {
    if (!currentSong || !audible()) return;
    var song = SONGS[currentSong] || SONGS.calm;
    var beat = musicStep % 16;

    if (beat === 0 || beat === 8) {
      tone({ type: 'sine', freq: note(song.root - 12), dur: 0.7, gain: 0.16, bus: 'music', attack: 0.04 });
    }
    if (song.pad && beat === 0) {
      tone({ type: 'sine', freq: note(song.root + 7), dur: 1.6, gain: 0.05, bus: 'music', attack: 0.4 });
      tone({ type: 'sine', freq: note(song.root + 12), dur: 1.6, gain: 0.04, bus: 'music', attack: 0.5 });
    }
    // Arpeggio on offbeats, with a couple of rests so it breathes.
    if (beat % 2 === 0 && beat !== 6 && beat !== 14) {
      var idx = (musicStep * 3 + Math.floor(musicStep / 16)) % song.scale.length;
      tone({
        type: song.wave,
        freq: note(song.root + song.scale[idx]),
        dur: 0.26,
        gain: 0.055,
        bus: 'music',
        attack: 0.02
      });
    }
    musicStep++;
  }

  var A = {
    /** Must be called from a user gesture — browsers block autoplay otherwise. */
    unlock: function () {
      if (!ensure()) return;
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      started = true;
      applyGain(true);
    },

    play: function (name, arg) {
      if (!started) return;
      var fn = SFX[name];
      if (fn) fn(arg);
    },

    startMusic: function (song) {
      currentSong = song || 'calm';
      if (!ensure()) return;
      if (musicTimer) return;
      var s = SONGS[currentSong] || SONGS.calm;
      var interval = 60000 / s.bpm / 4; // sixteenth notes
      musicStep = 0;
      musicTimer = setInterval(musicTick, interval);
    },

    stopMusic: function () {
      if (musicTimer) {
        clearInterval(musicTimer);
        musicTimer = 0;
      }
      currentSong = null;
    },

    /** Duck music under a modal or an ad. */
    duck: function (on) {
      if (!musicBus || !ctx) return;
      var now = ctx.currentTime;
      musicBus.gain.cancelScheduledValues(now);
      musicBus.gain.setValueAtTime(musicBus.gain.value, now);
      musicBus.gain.linearRampToValueAtTime(on ? 0.07 : 0.34, now + 0.25);
    },

    /** The player's own toggle. Cannot un-mute while the SDK says muted. */
    setUserMuted: function (muted) {
      userMuted = !!muted;
      applyGain(false);
    },

    isUserMuted: function () {
      return userMuted;
    },

    /** Driven by ytgame.system.onAudioEnabledChange — authoritative. */
    setSdkEnabled: function (enabled) {
      sdkEnabled = enabled !== false;
      applyGain(false);
    },

    isAudible: audible,

    suspend: function () {
      if (ctx && ctx.state === 'running') ctx.suspend().catch(function () {});
    },

    resume: function () {
      if (ctx && ctx.state === 'suspended' && started) ctx.resume().catch(function () {});
    }
  };

  global.A = A;
})(window);
