// SPDX-License-Identifier: AGPL-3.0-or-later
// Resolves the caller's workspace and enforces membership for signed-in users.
import { and, eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import {
  groupRoles,
  memberCan,
  NEEDS,
  type Need,
  rolesOf,
  ungrantable,
} from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { member } from "../db/schema.js";

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

const ADMIN_ROLES = new Set(["owner", "admin"]);

export interface WorkspaceAccess {
  id: string;
  role: string | null;
}

/** Workspace of the caller; `admin` additionally requires an owner/admin user. */
export async function currentWorkspace(
  db: Db,
  request: FastifyRequest,
  opts: { admin: boolean; can?: Need },
): Promise<WorkspaceAccess> {
  const p = request.principal;
  if (!p.workspaceId) throw new HttpError(409, "No active workspace for this credential.");
  if (p.kind === "user") {
    const [m] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, p.workspaceId), eq(member.userId, p.userId)))
      .limit(1);
    if (!m) throw new HttpError(403, "You are not a member of the active workspace.");
    if (opts.can) {
      if (
        !(await memberCan(
          db,
          p.workspaceId,
          [m.role, ...(await groupRoles(db, p.workspaceId, p.userId))].join(","),
          opts.can,
        ))
      ) {
        throw new HttpError(
          403,
          `Your role in this workspace does not allow this (needs ${opts.can.resource}:${opts.can.action}).`,
        );
      }
    } else if (opts.admin && !ADMIN_ROLES.has(m.role)) {
      throw new HttpError(403, "Only workspace owners and admins can manage API keys.");
    }
    return { id: p.workspaceId, role: m.role };
  }
  if (opts.admin) throw new HttpError(403, "API keys can only be managed by a signed-in user.");
  return { id: p.workspaceId, role: null };
}

/** Workspace permissions that a key scope stands in for, because routes skip role checks for keys. */
const SCOPE_NEEDS: Record<string, Need[]> = {
  webhooks: [NEEDS.webhooks],
  audit: [NEEDS.auditLog],
  "*": [NEEDS.webhooks, NEEDS.auditLog],
};

/** Refuses when a signed-in caller would grant key scopes their own role does not cover. */
export async function assertCanGrantScopes(
  db: Db,
  request: FastifyRequest,
  workspaceId: string,
  scopes: readonly string[],
): Promise<void> {
  const p = request.principal;
  if (p.kind !== "user") return;
  const roles = await callerRoles(db, workspaceId, p.userId);
  const missing = new Set<string>();
  for (const scope of scopes) {
    for (const need of SCOPE_NEEDS[scope] ?? []) {
      if (!(await memberCan(db, workspaceId, roles, need))) missing.add(scope);
    }
  }
  if (missing.size) {
    throw new HttpError(403, `Your role cannot grant the scopes: ${[...missing].join(", ")}.`);
  }
}

/** Refuses when a signed-in caller would hand out a role with permissions they lack. */
export async function assertCanGrantRole(
  db: Db,
  request: FastifyRequest,
  workspaceId: string,
  role: string,
): Promise<void> {
  const p = request.principal;
  if (p.kind !== "user") return;
  const missing = await ungrantable(db, workspaceId, p.userId, role);
  if (missing) {
    throw new HttpError(403, `Your role cannot grant "${role}": it includes ${missing}.`);
  }
}

const callerRoles = rolesOf;
