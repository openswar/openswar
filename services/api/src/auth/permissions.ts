// SPDX-License-Identifier: AGPL-3.0-or-later
// What each workspace role may do (E1). Better Auth owns membership, invitations and role
// records; this adds the OpenSwar-specific permissions and checks them for our own routes.
// Owners and admins have all of them, members none, and workspaces can define custom roles
// (stored by Better Auth in `organization_role`) with any subset.
import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from "better-auth/plugins/organization/access";
import { and, eq, gte } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { member, organizationRole, workspaceGroup, workspaceGroupMember } from "../db/schema.js";

/** OpenSwar's permissions: resource → actions. */
export const SWAR_STATEMENTS = {
  apiKey: ["manage"],
  serviceAccount: ["manage"],
  webhook: ["manage"],
  auditLog: ["read"],
  privacy: ["manage"],
  group: ["manage"],
  policy: ["manage"],
} as const;

export const statements = { ...defaultStatements, ...SWAR_STATEMENTS } as const;
export const ac = createAccessControl(statements);

export const roles = {
  owner: ac.newRole({ ...ownerAc.statements, ...SWAR_STATEMENTS }),
  admin: ac.newRole({ ...adminAc.statements, ...SWAR_STATEMENTS }),
  member: ac.newRole({ ...memberAc.statements }),
};

export type Need = {
  [R in keyof typeof SWAR_STATEMENTS]: { resource: R; action: (typeof SWAR_STATEMENTS)[R][number] };
}[keyof typeof SWAR_STATEMENTS];

export const NEEDS = {
  apiKeys: { resource: "apiKey", action: "manage" },
  serviceAccounts: { resource: "serviceAccount", action: "manage" },
  webhooks: { resource: "webhook", action: "manage" },
  auditLog: { resource: "auditLog", action: "read" },
  privacy: { resource: "privacy", action: "manage" },
  groups: { resource: "group", action: "manage" },
  policy: { resource: "policy", action: "manage" },
} as const satisfies Record<string, Need>;

type Granted = Readonly<Record<string, readonly string[] | undefined>>;

/** Permissions granted by a member's role (Better Auth stores several as "a,b"). */
export async function permissionsOf(
  db: Db,
  workspaceId: string,
  role: string | null,
): Promise<Granted[]> {
  const out: Granted[] = [];
  for (const name of (role ?? "").split(",").map((r) => r.trim())) {
    if (!name) continue;
    if (name in roles) {
      out.push(roles[name as keyof typeof roles].statements as Granted);
      continue;
    }
    const [custom] = await db
      .select({ permission: organizationRole.permission })
      .from(organizationRole)
      .where(and(eq(organizationRole.organizationId, workspaceId), eq(organizationRole.role, name)))
      .limit(1);
    if (!custom) continue; // a role that was deleted grants nothing
    try {
      out.push(JSON.parse(custom.permission) as Granted);
    } catch {
      // unreadable permissions grant nothing
    }
  }
  return out;
}

/** Roles a user holds through the workspace's groups. */
export async function groupRoles(db: Db, workspaceId: string, userId: string): Promise<string[]> {
  const rows = await db
    .select({ role: workspaceGroup.role })
    .from(workspaceGroupMember)
    .innerJoin(workspaceGroup, eq(workspaceGroup.id, workspaceGroupMember.groupId))
    // Only groups joined during the current membership: someone who left or was removed
    // and came back (by invitation or through SSO) does not get old group roles back.
    .innerJoin(
      member,
      and(
        eq(member.organizationId, workspaceGroup.organizationId),
        eq(member.userId, workspaceGroupMember.userId),
        gte(workspaceGroupMember.addedAt, member.createdAt),
      ),
    )
    .where(
      and(eq(workspaceGroup.organizationId, workspaceId), eq(workspaceGroupMember.userId, userId)),
    );
  return rows.map((r) => r.role);
}

export async function memberCan(
  db: Db,
  workspaceId: string,
  role: string | null,
  need: Need,
): Promise<boolean> {
  return (await permissionsOf(db, workspaceId, role)).some((g) =>
    g[need.resource]?.includes(need.action),
  );
}

/** All roles a user holds in a workspace: their member role plus their groups' roles. */
export async function rolesOf(db: Db, workspaceId: string, userId: string): Promise<string> {
  const [m] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, workspaceId), eq(member.userId, userId)))
    .limit(1);
  if (!m) return "";
  return [m.role, ...(await groupRoles(db, workspaceId, userId))].join(",");
}

/**
 * The first permission in `role` that the user's own roles do not cover, or null when they
 * may grant it. Stops people handing out more than they hold.
 */
export async function ungrantable(
  db: Db,
  workspaceId: string,
  userId: string,
  role: string,
): Promise<string | null> {
  const held = await rolesOf(db, workspaceId, userId);
  if (!held) return "membership";
  // Every member has the built-in member permissions, whatever custom role they hold.
  const mine = await permissionsOf(db, workspaceId, `member,${held}`);
  for (const granted of await permissionsOf(db, workspaceId, role)) {
    for (const [resource, actions] of Object.entries(granted)) {
      for (const action of actions ?? []) {
        if (!mine.some((g) => g[resource]?.includes(action))) return `${resource}:${action}`;
      }
    }
  }
  return null;
}
