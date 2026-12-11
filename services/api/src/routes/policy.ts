// SPDX-License-Identifier: AGPL-3.0-or-later
// Workspace policies (E4): read by every client, changed by admins.
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { NEEDS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { currentWorkspace } from "../lib/workspace-access.js";
import { DEFAULT_POLICY, Policy, type PolicyStore } from "../policy/store.js";

const Stored = Policy.extend({ updated_at: z.iso.datetime().nullable() });

export const policyRoutes =
  (db: Db, store: PolicyStore): FastifyPluginAsyncZod =>
  async (app) => {
    const tags = ["workspace"];

    app.get(
      "/v1/policy",
      {
        config: { scope: "workspace:read" },
        schema: {
          tags,
          summary: "The policy that applies to the caller",
          description:
            "What the workspace allows: clients read this at start-up and honour it (hide " +
            "features that are off, skip blocked apps). Anyone in the workspace, and keys with " +
            "`workspace:read`, can read it. Without a workspace everything is allowed.",
          response: { 200: Policy },
        },
      },
      async (request) => {
        const ws = request.principal.workspaceId;
        return ws ? await store.get(ws) : DEFAULT_POLICY;
      },
    );

    app.get(
      "/v1/workspace/policy",
      {
        schema: {
          tags,
          summary: "Policy of the workspace, with when it last changed",
          response: { 200: Stored },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: true, can: NEEDS.policy });
        return {
          ...(await store.get(ws.id)),
          updated_at: (await store.updatedAt(ws.id))?.toISOString() ?? null,
        };
      },
    );

    app.put(
      "/v1/workspace/policy",
      {
        schema: {
          tags,
          summary: "Change the workspace's policy",
          description:
            "Replaces the whole policy; omitted fields return to their defaults. The engine " +
            "allowlist and `cloud_history` are enforced by the server; the other fields are " +
            "for clients to honour. Needs `policy:manage`. Recorded as `workspace.policy_updated`.",
          body: Policy,
          response: { 200: Stored },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: true, can: NEEDS.policy });
        const previous = await store.get(ws.id);
        const at = await store.set(ws.id, request.body);
        await request.audit("workspace.policy_updated", {
          workspaceId: ws.id,
          target: { type: "workspace", id: ws.id },
          metadata: { policy: request.body, previous_policy: previous },
        });
        return { ...request.body, updated_at: at.toISOString() };
      },
    );
  };
