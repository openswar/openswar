# ADR-0004: Implementation languages

- Status: accepted · Date: 2026-12-04

## Decision

- **TypeScript** for the API/control plane (Fastify + zod + Drizzle), the orchestrator (Temporal TS workers) and all UI (React 19).
- **Rust** for the desktop core, realtime gateway (axum/tokio/tonic) and mobile shared core (UniFFI).
- **Python 3.12** for inference workers, engine adapters, agent runtime and evals (managed with uv).
  Toolchains: pnpm + Turborepo, Cargo workspace, uv workspace. Inter-service contracts use OpenAPI 3.1 (public), gRPC/protobuf (internal streaming), AsyncAPI 3 (WebSocket).
