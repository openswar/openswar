# Contributing to OpenSwar

Thanks for helping. Please read this before you open a PR.

## Ground rules

- **DCO, not CLA.** Sign off every commit: `git commit -s` (adds `Signed-off-by:`). PRs without sign-off cannot be merged.
- **Conventional Commits** (`feat(api): …`, `fix(dictate): …`). Reference roadmap IDs, e.g. `A1.3`.
- **Contracts first.** Changes to `packages/api-schema`, `proto/` or `python/engine-sdk` interfaces need an RFC (`docs/rfcs/`) because other tracks build against them (ADR-0003).
- **Big decisions get an ADR** (`docs/adr/0000-template.md`).
- **Models:** new default engines must have commercially usable weights. The CI license gate enforces this.

## Setup

See the README. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `uv run ruff check`, `uv run pytest`, `cargo clippy`, `cargo test` before pushing.

## License of contributions

Your contribution is licensed under the license of the package you change (AGPL-3.0-or-later or Apache-2.0; see the package's manifest and `docs/adr/0001-licensing.md`).
