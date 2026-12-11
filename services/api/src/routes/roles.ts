// SPDX-License-Identifier: AGPL-3.0-or-later
// Roles and the permissions they grant (E1). Custom roles are created and changed with
// Better Auth's organization endpoints (`/api/auth/organization/create-role` and friends);
// this lists what exists so clients can render it.
import { and, count, eq, like, or } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { roles, SWAR_STATEMENTS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { member, organizationRole } from "../db/schema.js";
import { currentWorkspace } from "../lib/workspace-access.js";

const Permissions = z.record(z.string(), z.array(z.string()));

export const roleRoutes =
  (db: Db): FastifyPluginAsyncZod =>
  async (app) => {
    app.get(
      "/v1/roles",
      {
        config: { scope: "workspace:read" },
        schema: {
          tags: ["workspace"],
          summary: "Roles of the workspace and the permissions they grant",
          description:
            "Built-in roles (owner, admin, member) and the workspace's custom roles, with how " +
            "many members hold each. `permissions` lists every OpenSwar permission a custom role " +
            "can include. Create, change and delete custom roles with Better Auth's " +
            "`/api/auth/organization/create-role`, `update-role` and `delete-role` (owners and admins).",
          response: {
            200: z.object({
              permissions: z.array(
                z.object({ resource: z.string(), actions: z.array(z.string()) }),
              ),
              roles: z.array(
                z.object({
                  name: z.string(),
                  builtin: z.boolean(),
                  permissions: Permissions,
                  members: z.number().int(),
                }),
              ),
            }),
          },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        const held = async (name: string) => {
          const [row] = await db
            .select({ n: count() })
            .from(member)
            .where(
              and(
                eq(member.organizationId, ws.id),
                // Better Auth stores several roles as "a,b".
                or(
                  eq(member.role, name),
                  like(member.role, `${name},%`),
                  like(member.role, `%,${name}`),
                  like(member.role, `%,${name},%`),
                ),
              ),
            );
          return row?.n ?? 0;
        };
        const swar = Object.keys(SWAR_STATEMENTS);
        const ours = (all: Record<string, readonly string[] | undefined>) =>
          Object.fromEntries(
            swar.filter((r) => all[r]?.length).map((r) => [r, [...(all[r] ?? [])]]),
          );
        const builtin = await Promise.all(
          (Object.keys(roles) as (keyof typeof roles)[]).map(async (name) => ({
            name,
            builtin: true,
            permissions: ours(roles[name].statements),
            members: await held(name),
          })),
        );
        const custom = await db
          .select({ role: organizationRole.role, permission: organizationRole.permission })
          .from(organizationRole)
          .where(eq(organizationRole.organizationId, ws.id));
        return {
          permissions: Object.entries(SWAR_STATEMENTS).map(([resource, actions]) => ({
            resource,
            actions: [...actions],
          })),
          roles: [
            ...builtin,
            ...(await Promise.all(
              custom.map(async (c) => ({
                name: c.role,
                builtin: false,
                permissions: ours(JSON.parse(c.permission)),
                members: await held(c.role),
              })),
            )),
          ],
        };
      },
    );
  };
