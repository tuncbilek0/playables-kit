# Contributing to Playables Kit

Thanks for your interest! Bug reports, translations, new example games and pull requests are all welcome.

## Getting started

1. Fork the repository and clone your fork.
2. Run `npm run dev` and open <http://localhost:4173>.
3. Make your change.
4. Run `npm run check` (smoke test and build).
5. Open a pull request against `main` and fill in the template.

## Ground rules

- **No runtime dependencies and no external assets.** Graphics are drawn in code and sounds are synthesised; this is what keeps bundles around 120 KB with a single network request. Open an issue first if you think an exception is worth it.
- **Respect the certification rules** in [docs/certification.md](docs/certification.md): the hard pause, SDK-authoritative mute, `saveData` for progress, and rewards only after a successful ad.
- **Measure in units, not pixels,** so layouts work at every aspect ratio.
- **Tests:** gameplay changes should keep `npm test` green; new mechanics deserve a new check in `tools/smoke.mjs`.
- **Small, focused pull requests** are easier to review.

## Good first contributions

- English UI strings and a language table driven by `getLanguage()`
- A minimal starter template for new games
- Playing the games on a real phone and reporting touch or performance issues

Look for issues labelled `good first issue`.

## Code style

- Plain JavaScript (ES5-style IIFEs in `shared/` and `games/`, ES modules in `tools/`), no build step for development
- Two-space indentation, single quotes, semicolons

## Code of conduct

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
