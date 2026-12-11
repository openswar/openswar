# ADR-0003: Deliver all tracks in parallel

- Status: accepted · Date: 2026-12-04

## Context

The plan recommended shipping dictation first. The lead chose to build everything at once.

## Decision

Phase 0 (shared foundations: contracts, engine SDK, design system, auth, CI) is still built first, because every track depends on it. After that, seven tracks run in parallel against frozen contracts (OpenAPI/AsyncAPI + engine interfaces):
A Dictate · B Voice core & API · C Production tools · D Agents · E Platform/teams/admin · F Mobile · G Ecosystem (Flows, Reader, Audio Native).
Each track keeps its own milestone gates (`docs/ROADMAP.md`).

## Consequences

More work in flight at once, so contract discipline is mandatory: a track may not change another track's contract without an RFC. Integration tests run on every merge to catch drift.
