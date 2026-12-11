// SPDX-License-Identifier: AGPL-3.0-or-later
// Groups (E1): a named set of members that share a role. A member's permissions are the
// union of their own role and the roles of their groups.
import { and, eq, inArray } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { NEEDS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import {
  member,
  organizationRole,
  user,
  workspaceGroup,
  workspaceGroupMember,
} from "../db/schema.js";
import { assertCanGrantRole, currentWorkspace, HttpError } from "../lib/workspace-access.js";

const Group = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  members: z.array(z.object({ user_id: z.string(), email: z.string() })),
});

const Body = z.object({
  name: z.string().trim().min(1).max(60),
  role: z.string().min(1).max(64).describe('A custom role, or "member"'),
  member_ids: z.array(z.string()).max(1000).default([]).describe("User ids of workspace members"),
});

export const groupRoutes =
  (db: Db): FastifyPluginAsyncZod =>
  async (app) => {
    const tags = ["workspace"];

    async function load(workspaceId: string, only?: string): Promise<z.infer<typeof Group>[]> {
      const groups = await db
        .select()
        .from(workspaceGroup)
        .where(
          only
            ? and(eq(workspaceGroup.organizationId, workspaceId), eq(workspaceGroup.id, only))
            : eq(workspaceGroup.organizationId, workspaceId),
        )
        .orderBy(workspaceGroup.name);
      if (!groups.length) return [];
      const rows = await db
        .select({ groupId: workspaceGroupMember.groupId, userId: user.id, email: user.email })
        .from(workspaceGroupMember)
        .innerJoin(user, eq(user.id, workspaceGroupMember.userId))
        .where(
          inArray(
            workspaceGroupMember.groupId,
            groups.map((g) => g.id),
          ),
        );
      return groups.map((g) => ({
        id: g.id,
        name: g.name,
        role: g.role,
        members: rows
          .filter((r) => r.groupId === g.id)
          .map((r) => ({ user_id: r.userId, email: r.email })),
      }));
    }

    /** Groups may grant "member" or a custom role, never owner or admin. */
    async function check(workspaceId: string, body: z.infer<typeof Body>) {
      if (body.role !== "member") {
        const [role] = await db
          .select({ id: organizationRole.id })
          .from(organizationRole)
          .where(
            and(
              eq(organizationRole.organizationId, workspaceId),
              eq(organizationRole.role, body.role),
            ),
          )
          .limit(1);
        if (!role) {
          throw new HttpError(400, `Role "${body.role}" is not "member" or a custom role.`);
        }
      }
      const ids = [...new Set(body.member_ids)];
      if (ids.length) {
        const found = await db
          .select({ userId: member.userId })
          .from(member)
          .where(and(eq(member.organizationId, workspaceId), inArray(member.userId, ids)));
        if (found.length !== ids.length) {
          throw new HttpError(400, "Every group member must be a member of the workspace.");
        }
      }
      return ids;
    }

    async function setMembers(groupId: string, ids: string[]) {
      await db.transaction(async (tx) => {
        await tx.delete(workspaceGroupMember).where(eq(workspaceGroupMember.groupId, groupId));
        if (ids.length) {
          await tx.insert(workspaceGroupMember).values(ids.map((userId) => ({ groupId, userId })));
        }
      });
    }

    app.get(
      "/v1/groups",
      {
        config: { scope: "workspace:read" },
        schema: {
          tags,
          summary: "Groups of the workspace",
          response: { 200: z.object({ groups: z.array(Group) }) },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: false });
        return { groups: await load(ws.id) };
      },
    );

    app.post(
      "/v1/groups",
      {
        schema: {
          tags,
          summary: "Create a group",
          description:
            "Every member of the group gets the group's role on top of their own. " +
            "Needs `group:manage`. Recorded as `group.created`.",
          body: Body,
          response: { 201: Group },
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: true, can: NEEDS.groups });
        const ids = await check(ws.id, request.body);
        await assertCanGrantRole(db, request, ws.id, request.body.role);
        const id = `grp_${crypto.randomUUID().replaceAll("-", "")}`;
        try {
          await db.insert(workspaceGroup).values({
            id,
            organizationId: ws.id,
            name: request.body.name,
            role: request.body.role,
          });
        } catch {
          throw new HttpError(409, "A group with this name already exists.");
        }
        await setMembers(id, ids);
        await request.audit("group.created", {
          workspaceId: ws.id,
          target: { type: "group", id },
          metadata: { name: request.body.name, role: request.body.role, members: ids.length },
        });
        const [group] = await load(ws.id, id);
        return reply.status(201).send(group as z.infer<typeof Group>);
      },
    );

    app.put(
      "/v1/groups/:id",
      {
        schema: {
          tags,
          summary: "Change a group's name, role or members",
          description: "Replaces the member list. Recorded as `group.updated`.",
          params: z.object({ id: z.string() }),
          body: Body,
          response: { 200: Group },
        },
      },
      async (request) => {
        const ws = await currentWorkspace(db, request, { admin: true, can: NEEDS.groups });
        const [existing] = await load(ws.id, request.params.id);
        if (!existing) throw new HttpError(404, "Group not found.");
        const ids = await check(ws.id, request.body);
        await assertCanGrantRole(db, request, ws.id, request.body.role);
        try {
          await db
            .update(workspaceGroup)
            .set({ name: request.body.name, role: request.body.role })
            .where(eq(workspaceGroup.id, existing.id));
        } catch {
          throw new HttpError(409, "A group with this name already exists.");
        }
        await setMembers(existing.id, ids);
        await request.audit("group.updated", {
          workspaceId: ws.id,
          target: { type: "group", id: existing.id },
          metadata: {
            name: request.body.name,
            role: request.body.role,
            previous_role: existing.role,
            members: ids.length,
          },
        });
        return (await load(ws.id, existing.id))[0] as z.infer<typeof Group>;
      },
    );

    app.delete(
      "/v1/groups/:id",
      {
        schema: {
          tags,
          summary: "Delete a group",
          description:
            "Members lose the permissions the group gave them. Recorded as `group.deleted`.",
          params: z.object({ id: z.string() }),
          response: { 204: z.null() },
        },
      },
      async (request, reply) => {
        const ws = await currentWorkspace(db, request, { admin: true, can: NEEDS.groups });
        const [existing] = await load(ws.id, request.params.id);
        if (!existing) throw new HttpError(404, "Group not found.");
        await db.delete(workspaceGroup).where(eq(workspaceGroup.id, existing.id));
        await request.audit("group.deleted", {
          workspaceId: ws.id,
          target: { type: "group", id: existing.id },
          metadata: { name: existing.name },
        });
        return reply.status(204).send(null);
      },
    );
  };
