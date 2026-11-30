# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-01

First public release.

### Added

- Shared kit: Playables SDK adapter, game loop with hard pause, unit-based scaling, input, tweens, particles, procedural audio, UI and rewarded-ad flow
- Three complete games: Prism Sort (120 levels), Neon Breaker (100 levels) and Cube Blast (100 levels), each with endless mode
- Single-file build and zip packaging for submission
- Headless smoke test with balance bots, run in CI on Ubuntu and Windows

### Fixed

- Prism Sort: wide levels (10 or more tubes) ran off the screen edges in landscape, because the tube size was computed with a smaller gap than the one drawn. A new test checks every tube stays on screen at five aspect ratios.

### Security

- The development server now listens on `127.0.0.1` only instead of every network interface.
