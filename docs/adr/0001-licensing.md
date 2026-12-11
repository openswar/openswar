# ADR-0001: Licensing

- Status: accepted · Date: 2026-12-04 · Decider: project lead (delegated the choice to the plan's recommendation)

## Decision

Two licenses, tracked per package with SPDX headers (REUSE-compliant):

- **AGPL-3.0-or-later** for the product: `apps/*`, `services/*`, `python/workers`, `deploy/*`. Root `LICENSE` is AGPL.
- **Apache-2.0** for anything others build on or embed: `packages/sdk-ts`, `packages/api-schema`, `packages/widget`, `packages/ui`, `crates/*`, `python/engine-sdk`, `python/engines/*`, `python/sdk-py`, `models/registry`.
- Docs: CC-BY-4.0.
- Contributions: DCO sign-off (no CLA).
- Model weights are not covered by our licenses. Each engine manifest records its own weights license. CI blocks non-commercial weights from being defaults (see research 03).

## Consequences

Anyone running a modified server as a service must publish their changes. SDK users, engine authors and embedders face no copyleft. Without a CLA we cannot relicense later, which we accept.
