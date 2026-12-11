---

title: Contributing
description: How to propose changes to OpenSwar.
---

OpenSwar is open source: the product is AGPL-3.0-or-later and the SDKs, engines and design system are Apache-2.0.

- **Sign off your commits** (`git commit -s`). We use the [Developer Certificate of Origin](https://developercertificate.org/), not a CLA.
- **Conventional Commits** (`feat(api): ...`, `fix(web): ...`) with the roadmap id in the body (`Refs: B1.2`).
- **Contract changes** (OpenAPI, AsyncAPI, protobuf, manifest schema) need a short RFC in the pull request description.
- **New engines** need verified licenses and eval numbers.
- Keep CI green: lint, types, tests, license gate and contract drift checks run on every pull request.

See `CONTRIBUTING.md`, `SECURITY.md` and `CODE_OF_CONDUCT.md` in the repository for the details.
