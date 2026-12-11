---

title: Architecture overview
description: How the clients, API, workers and data stores fit together.
sidebar: { order: 1 }
---

OpenSwar runs the same code in three modes: **local** (desktop app with on-device models), **self-hosted** (Docker Compose or Kubernetes) and **hosted** (multi-tenant).

```
 Clients: Desktop (Tauri) · Web (Next.js) · Mobile · SDKs/CLI · Widget · SIP
        │ HTTPS (REST)            │ WebSocket / WebRTC               │ SIP
        ▼                          ▼                                  ▼
 ┌──────────────┐        ┌───────────────────┐               ┌──────────────┐
 │  API (TS)    │◄──────►│ Realtime gateway  │◄─────────────►│ LiveKit SFU  │
 │ Fastify+zod  │  gRPC  │ (Rust)            │   WebRTC      │ + SIP bridge │
 └──┬───┬───┬───┘        └────────┬──────────┘               └──────┬───────┘
    │   │   └──► Temporal         │ gRPC                     ┌──────▼───────┐
    │   │      (long workflows)   ▼                          │ Agent runtime│
    │   │                ┌────────────────────────────┐      └──────────────┘
    │   │                │ Inference workers (Python) │
    │   │                │ engine adapters per model  │
    │   │                └────────────────────────────┘
    ▼   ▼
 Postgres (+pgvector) · Valkey · S3-compatible storage · ClickHouse · OpenTelemetry
```

## Components

| Part              | Technology                                      | Role                                                |
| ----------------- | ----------------------------------------------- | --------------------------------------------------- |
| API               | TypeScript, Fastify, zod, Drizzle, Better Auth  | Accounts, workspaces, keys, REST endpoints, OpenAPI |
| Inference workers | Python 3.12, ONNX Runtime, CTranslate2, PyTorch | Run models behind one gRPC contract                 |
| Realtime gateway  | Rust (axum, tokio, tonic)                       | Streaming TTS/STT with backpressure                 |
| Workflows         | Temporal                                        | Dubbing, long renders, knowledge ingest             |
| Web and desktop   | React 19, Tailwind v4, Radix, Next.js, Tauri v2 | One design system for both                          |
| Data              | Postgres, Valkey, S3, ClickHouse                | State, caching and rate limits, media, analytics    |
| Observability     | OpenTelemetry, Grafana                          | Traces and metrics from every service               |

## Contracts

- **Public REST**: OpenAPI 3.1, generated from the API's zod schemas and checked for drift in CI.
- **Realtime**: AsyncAPI 3.0.
- **Internal**: protobuf/gRPC (`proto/swar/inference/v1`) between the API and workers.

## Scaling

The API and gateway are stateless and scale horizontally. Workers scale per engine pool on queue depth and GPU use, and rare engines scale to zero. Long jobs are durable Temporal workflows whose steps are cached by content hash.
