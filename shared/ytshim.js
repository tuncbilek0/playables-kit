/**
 * ytshim.js — YouTube Playables SDK adapter.
 *
 * Wraps the global `ytgame` object so games can call one stable API whether they
 * run inside Playables or in a plain browser during development. Every SDK call
 * is guarded: the certification suite rejects games that break when an SDK
 * promise rejects, so nothing here is allowed to throw.
 *
 * Docs: https://developers.google.com/youtube/gaming/playables/reference/sdk
 */
(function (global) {
  'use strict';

  var sdk = null;
  try {
    // `ytgame` is injected by https://www.youtube.com/game_api/v1
    sdk = typeof ytgame !== 'undefined' ? ytgame : null;
  } catch (e) {
    sdk = null;
  }

  var inPlayables = !!(sdk && sdk.IN_PLAYABLES_ENV);

  // --- dev-only storage fallback -------------------------------------------
  // Inside Playables we must use saveData/loadData (localStorage is not a
  // reliable store there and cert error #3 is "progress not saved"). Outside,
  // localStorage lets us iterate locally. Both are wrapped: private-mode
  // browsers throw on access.
  var DEV_KEY = 'ytplayable.dev.save';
  var memoryStore = null;

  function devLoad(slot) {
    try {
      var raw = global.localStorage.getItem(DEV_KEY + '.' + slot);
      return raw == null ? '' : raw;
    } catch (e) {
      return memoryStore == null ? '' : memoryStore;
    }
  }

  function devSave(slot, str) {
    try {
      global.localStorage.setItem(DEV_KEY + '.' + slot, str);
    } catch (e) {
      memoryStore = str;
    }
  }

  // --- save / load ----------------------------------------------------------

  var MAX_SAVE_BYTES = 3 * 1024 * 1024; // SDK limit is 3 MiB of UTF-16

  /**
   * Strip lone surrogates. saveData() requires a well-formed UTF-16 string and
   * rejects with INVALID_PARAMS otherwise. JSON of plain game state never
   * produces these, but this makes the contract explicit and safe.
   */
  function wellFormed(str) {
    return str.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/g, function (m) {
      return m.length === 2 ? m.charAt(0) : '';
    });
  }

  var saveQueue = Promise.resolve();
  var pendingSave = null;
  var saveTimer = 0;

  function flushSave(slot) {
    if (pendingSave == null) return saveQueue;
    var payload = pendingSave;
    pendingSave = null;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = 0;
    }

    saveQueue = saveQueue.then(function () {
      if (inPlayables && sdk.game && sdk.game.saveData) {
        return sdk.game.saveData(payload).catch(function (err) {
          Y.logWarning('saveData failed: ' + describeError(err));
          devSave(slot, payload); // best-effort local mirror
        });
      }
      devSave(slot, payload);
      return undefined;
    });
    return saveQueue;
  }

  function describeError(err) {
    if (!err) return 'unknown';
    if (typeof err === 'string') return err;
    if (err.errorType) return String(err.errorType);
    if (err.message) return String(err.message);
    return 'unknown';
  }

  // --- public API -----------------------------------------------------------

  var pauseHandlers = [];
  var resumeHandlers = [];
  var audioHandlers = [];
  var audioEnabled = true;
  var ready = false;
  var firstFrameSent = false;

  var Y = {
    /** True when running inside the real Playables container. */
    inPlayables: inPlayables,

    /** True when the ytgame global exists at all (SDK script loaded). */
    hasSdk: !!sdk,

    version: (sdk && sdk.SDK_VERSION) || 'dev',

    /**
     * Call once the very first rendered frame is on screen. Must precede
     * gameReady(). Safe to call more than once.
     */
    firstFrameReady: function () {
      if (firstFrameSent) return;
      firstFrameSent = true;
      try {
        if (sdk && sdk.game && sdk.game.firstFrameReady) sdk.game.firstFrameReady();
      } catch (e) {
        /* non-fatal */
      }
    },

    /**
     * Call when loading screens are gone and the player can interact.
     * Cert requires this is NOT called while a loading screen is still up.
     */
    gameReady: function () {
      if (ready) return;
      ready = true;
      try {
        if (sdk && sdk.game && sdk.game.gameReady) sdk.game.gameReady();
      } catch (e) {
        /* non-fatal */
      }
    },

    /**
     * Load the serialized save string. Always resolves — a failed load is
     * treated as "no save yet" so a first-time player is never blocked.
     * @returns {Promise<string>}
     */
    load: function (slot) {
      slot = slot || 'main';
      if (inPlayables && sdk.game && sdk.game.loadData) {
        return sdk.game
          .loadData()
          .then(function (str) {
            return typeof str === 'string' ? str : '';
          })
          .catch(function (err) {
            Y.logWarning('loadData failed: ' + describeError(err));
            return '';
          });
      }
      return Promise.resolve(devLoad(slot));
    },

    /**
     * Queue a save. Coalesces rapid calls into one write per `debounceMs` so we
     * do not hammer the SDK during a combo streak.
     * @returns {Promise<void>}
     */
    save: function (str, slot, debounceMs) {
      slot = slot || 'main';
      str = wellFormed(String(str));
      if (str.length * 2 > MAX_SAVE_BYTES) {
        Y.logError('save payload over 3MiB, dropped');
        return Promise.resolve();
      }
      pendingSave = str;
      if (debounceMs === 0) return flushSave(slot);
      if (!saveTimer) {
        saveTimer = setTimeout(function () {
          saveTimer = 0;
          flushSave(slot);
        }, debounceMs == null ? 600 : debounceMs);
      }
      return saveQueue;
    },

    /** Force any debounced save out immediately (used on pause). */
    flush: function (slot) {
      return flushSave(slot || 'main');
    },

    /**
     * Show a rewarded ad and report whether the reward was earned.
     * `rewardId` must be a hard-coded, user-data-free identifier.
     * Resolves false on any failure so callers have one code path.
     * @returns {Promise<boolean>}
     */
    rewardedAd: function (rewardId) {
      if (!inPlayables || !sdk.ads || !sdk.ads.requestRewardedAd) {
        // Dev fallback: simulate the round trip, including its latency, so the
        // UI states (requesting / granted) get exercised locally.
        return new Promise(function (resolve) {
          setTimeout(function () {
            resolve(true);
          }, 700);
        });
      }
      return sdk.ads
        .requestRewardedAd(rewardId)
        .then(function (earned) {
          return earned === true;
        })
        .catch(function (err) {
          Y.logWarning('rewardedAd failed: ' + describeError(err));
          return false;
        });
    },

    /**
     * Show an interstitial at a natural break. The caller MUST already be
     * paused — cert error #7 is "game runs during interstitial".
     * Always resolves so the caller can unconditionally resume.
     * @returns {Promise<void>}
     */
    interstitialAd: function () {
      if (!inPlayables || !sdk.ads || !sdk.ads.requestInterstitialAd) {
        return Promise.resolve();
      }
      return sdk.ads.requestInterstitialAd().catch(function (err) {
        Y.logWarning('interstitialAd failed: ' + describeError(err));
      });
    },

    /**
     * Report a single dimension of progress (we use total stars / best score).
     */
    sendScore: function (value) {
      if (!inPlayables || !sdk.engagement || !sdk.engagement.sendScore) return Promise.resolve();
      var n = Math.floor(value);
      if (!isFinite(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) return Promise.resolve();
      return sdk.engagement.sendScore({ value: n }).catch(function (err) {
        Y.logWarning('sendScore failed: ' + describeError(err));
      });
    },

    /** Current audio permission. YouTube owns this — the game must obey it. */
    isAudioEnabled: function () {
      return audioEnabled;
    },

    onAudioChange: function (fn) {
      audioHandlers.push(fn);
      return function () {
        var i = audioHandlers.indexOf(fn);
        if (i >= 0) audioHandlers.splice(i, 1);
      };
    },

    onPause: function (fn) {
      pauseHandlers.push(fn);
      return function () {
        var i = pauseHandlers.indexOf(fn);
        if (i >= 0) pauseHandlers.splice(i, 1);
      };
    },

    onResume: function (fn) {
      resumeHandlers.push(fn);
      return function () {
        var i = resumeHandlers.indexOf(fn);
        if (i >= 0) resumeHandlers.splice(i, 1);
      };
    },

    /** BCP-47 tag, e.g. "tr-TR". Never persist this in the cloud save. */
    getLanguage: function () {
      if (sdk && sdk.system && sdk.system.getLanguage) {
        return sdk.system.getLanguage().catch(function () {
          return navigator.language || 'en-US';
        });
      }
      return Promise.resolve(navigator.language || 'en-US');
    },

    logError: function (msg) {
      try {
        if (sdk && sdk.health && sdk.health.logError) sdk.health.logError(String(msg));
        else if (!inPlayables) console.error('[playables]', msg);
      } catch (e) {
        /* best-effort, rate-limited */
      }
    },

    logWarning: function (msg) {
      try {
        if (sdk && sdk.health && sdk.health.logWarning) sdk.health.logWarning(String(msg));
        else if (!inPlayables) console.warn('[playables]', msg);
      } catch (e) {
        /* best-effort, rate-limited */
      }
    }
  };

  function fire(list, arg) {
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](arg);
      } catch (e) {
        Y.logError('handler threw: ' + describeError(e));
      }
    }
  }

  // --- wire up SDK lifecycle ------------------------------------------------

  if (sdk && sdk.system) {
    try {
      if (sdk.system.isAudioEnabled) audioEnabled = sdk.system.isAudioEnabled() !== false;
    } catch (e) {
      audioEnabled = true;
    }
    try {
      if (sdk.system.onAudioEnabledChange) {
        sdk.system.onAudioEnabledChange(function (enabled) {
          audioEnabled = enabled !== false;
          fire(audioHandlers, audioEnabled);
        });
      }
    } catch (e) {
      /* ignore */
    }
    try {
      if (sdk.system.onPause) {
        sdk.system.onPause(function () {
          fire(pauseHandlers);
          Y.flush(); // short window to persist before eviction
        });
      }
      if (sdk.system.onResume) {
        sdk.system.onResume(function () {
          fire(resumeHandlers);
        });
      }
    } catch (e) {
      /* ignore */
    }
  }

  // Outside Playables, mirror the lifecycle onto page visibility so the pause
  // path is exercised (and tested) during development too.
  if (!inPlayables) {
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        fire(pauseHandlers);
        Y.flush();
      } else {
        fire(resumeHandlers);
      }
    });
  }

  global.Y = Y;
})(window);
