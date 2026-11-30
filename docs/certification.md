# YouTube Playables certification notes

How the kit meets the requirements that Playables most often rejects games for, plus the reward IDs and the game descriptions used in the interest form.

YouTube Playables is not an open upload platform: you first apply for developer access through the Playables interest form on the [Playables developer site](https://developers.google.com/youtube/gaming/playables). Once approved, games are uploaded through the Developer Portal.

## Checklist

| Requirement | Status | Where |
|---|---|---|
| Pausing really stops the game | ✅ | `core.js` → `setPaused()` cancels `requestAnimationFrame` |
| Mute is persistent and the SDK is authoritative | ✅ | `audio.js` → `setSdkEnabled()` overrides the in-game button |
| Progress is stored with `saveData` / `loadData` | ✅ | `ytshim.js`; `localStorage` only in development |
| No external assets | ✅ | All graphics procedural, all sound synthesised |
| Rewarded-ad buttons really work | ✅ | `ui.js` → `RewardFlow`; reward only on `true` |
| Orientation changes don't break the layout | ✅ | `unit`-based layout, tested at 5 aspect ratios |
| Game pauses during interstitials | ✅ | `maybeInterstitial()` calls `setModalPause(true)` first |
| No forced full screen | ✅ | The canvas takes its container's size |
| Touch **and** mouse | ✅ | `core.js` → a single `Input` abstraction |
| Esc closes modals, no `preventDefault` on it | ✅ | `ui.js` → `Modal.update()` |
| No orientation lock | ✅ | No lock in CSS; layout adapts to the ratio |
| No external links, sharing or exit buttons | ✅ | None in the UI |
| End of content is communicated | ✅ | After the last level: "switch to endless mode" screen |
| `firstFrameReady` → `gameReady` order | ✅ | `gameReady` fires after the loading screen closes |
| Accessibility: colour blindness | ✅ | Prism Sort symbol layer, in settings |
| Levels can actually be won | ✅ | `npm test` checks with two balance bots |

![Cube Blast level-complete screen: stars, coin reward, a rewarded "double the reward" button and a next-level button](screenshots/rewarded-ad-flow.jpg)

*The rewarded-ad flow: doubling the coin reward is optional, and "next level" is always available without watching an ad.*

## Reward IDs

Hard-coded and free of user data. Enter them in the Developer Portal if it asks.

**Prism Sort**
- `prism-sort-double-coins-v1`: doubles the end-of-level coin reward
- `prism-sort-extra-tube-v1`: adds an extra tube to the board
- `prism-sort-hint-pack-v1`: gives one hint
- `prism-sort-unstuck-v1`: adds a tube when no moves are left

**Neon Breaker**
- `neon-breaker-double-coins-v1`: doubles the end-of-level coin reward
- `neon-breaker-extra-balls-v1`: +3 balls
- `neon-breaker-revive-v1`: pushes the wall back 3 rows and adds 3 balls

**Cube Blast**
- `cube-blast-double-coins-v1`: doubles the end-of-level coin reward
- `cube-blast-refresh-pieces-v1`: replaces the three pieces in hand
- `cube-blast-clear-board-v1`: clears the bottom three rows and adds 6 pieces

## Game sheets

### Prism Sort
- **Genre:** puzzle, colour sorting
- **Description:** Pour mixed coloured balls between tubes until every tube holds a single colour. 120 verified levels, star ratings, hints and extra tubes.
- **Session length:** 1 to 3 minutes per level
- **Input:** tap the source tube, then the target tube

### Neon Breaker
- **Genre:** action and skill, brick breaker
- **Description:** Aim with your finger, launch a stream of balls and break the descending wall before it reaches the floor. Bomb bricks, ball pickups, fast-forward.
- **Session length:** 1 to 2 minutes per level
- **Input:** drag to aim, release to fire

### Cube Blast
- **Genre:** puzzle and strategy
- **Description:** Place blocks that arrive in threes on an 8×8 board and clear full rows and columns. Combo multiplier, line goals and a piece budget.
- **Session length:** 2 to 4 minutes per level
- **Input:** drag and drop

## Tunable defaults

- **Starting coins:** 120 in Prism Sort, 100 in the others, so a player's first help comes from coins rather than an ad
- **Interstitial frequency:** every 4 levels and never before level 4, in one line of `maybeInterstitial()`
- **Level count:** 120 in Prism Sort and 100 in the others, then endless generation. The balance bots in `npm test` report immediately when a change moves a difficulty curve.

## Known limits

- **No localisation yet.** `ytgame.system.getLanguage()` is called, but strings are Turkish. Playables lists multi-language support as "should", not "must".
- **No haptics.** Allowed but not required.
- **Not yet tested on real devices.** Logic and layout are verified headlessly at five aspect ratios; touch feel and frame rate still need a real phone. Put a `dist/` file on any static host and open it on your phone.
- **Rewarded ads not yet tested with the real SDK.** Outside Playables, `requestRewardedAd` is simulated (resolves `true` after 700 ms). Verify it in the Developer Portal's test suite once you have access.
