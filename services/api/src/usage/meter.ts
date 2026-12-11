// SPDX-License-Identifier: AGPL-3.0-or-later
// Turns metered requests into usage events.
//
// HTTP routes opt in with `config: { meter: "<kind>" }` and describe what they did by setting
// `request.usage`; an onResponse hook records the event once the response (including any
// streamed body) has finished. WebSocket sessions call `UsageMeter.record` themselves.
import type { FastifyInstance, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import type { Principal } from "../auth/principal.js";
import type { UsageKind, UsageStore } from "./store.js";

export interface RequestUsage {
  model: string;
  engineId: string | null;
  characters: number;
  audioSeconds: number;
  /** Background work: recorded when it finishes, not with this request. */
  deferred?: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    usage: RequestUsage | null;
  }
  interface FastifyContextConfig {
    meter?: UsageKind;
  }
}

/** Workspace and actor of a principal, or null when usage is not attributable (local/static). */
export function usageOwner(p: Principal) {
  if (p.kind === "user" && p.workspaceId) {
    return { workspaceId: p.workspaceId, userId: p.userId, apiKeyId: null };
  }
  if (p.kind === "api_key") return { workspaceId: p.workspaceId, userId: null, apiKeyId: p.keyId };
  return null;
}

export class UsageMeter {
  constructor(readonly store: UsageStore) {}

  record(
    request: FastifyRequest,
    kind: UsageKind,
    usage: Partial<RequestUsage>,
    status: number,
    latencyMs: number,
  ) {
    // `principal` is unset when the request failed before authentication.
    const owner = request.principal ? usageOwner(request.principal) : null;
    if (!owner) return;
    this.store.record({
      id: request.id,
      ts: new Date(Date.now() - latencyMs),
      ...owner,
      kind,
      model: usage.model ?? "",
      engineId: usage.engineId ?? null,
      characters: usage.characters ?? 0,
      audioSeconds: usage.audioSeconds ?? 0,
      status,
      latencyMs,
    });
  }
}

export const usagePlugin = fp<{ meter?: UsageMeter }>(
  async (app: FastifyInstance, { meter }) => {
    app.decorateRequest("usage", null);
    if (!meter) return;
    app.addHook("onResponse", async (request, reply) => {
      const kind = request.routeOptions.config.meter;
      if (!kind || request.usage?.deferred) return;
      meter.record(request, kind, request.usage ?? {}, reply.statusCode, reply.elapsedTime);
    });
    app.addHook("onClose", async () => meter.store.close());
  },
  { name: "swar-usage" },
);
