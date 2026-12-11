# ADR-0006: Hosting model

- Status: accepted · Date: 2026-12-04

## Decision

Launch as local + self-hosted. Architect for an official hosted instance later: multi-tenant data isolation (Postgres RLS by workspace), usage metering from day one, and a pluggable billing module (off by default).
