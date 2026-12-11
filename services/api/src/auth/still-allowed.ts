// SPDX-License-Identifier: AGPL-3.0-or-later
// Access is checked when a request arrives, but some work outlives the request: single-use
// tokens, open WebSocket streams and queued transcription jobs. Each of those re-checks
// the caller here, so removing a member or revoking a key also stops what they started.
import type { Db } from "../db/client.js";
import { activeKeyById } from "./api-keys.js";
import type { Principal } from "./principal.js";

/**
 * True while the principal still exists in the workspace and still holds `scope` (every
 * deferred action today is audio work). Scopes are read again, not taken from the principal,
 * so narrowing a key or its service account also stops what it started.
 */
export async function stillAllowed(
  db: Db | undefined,
  principal: Principal,
  scope = "audio",
): Promise<boolean> {
  if (!db) return true;
  switch (principal.kind) {
    case "anonymous":
    case "static":
      return true;
    case "api_key": {
      const key = await activeKeyById(db, principal.keyId);
      return Boolean(key && (key.scopes.includes("*") || key.scopes.includes(scope)));
    }
    case "user": {
      if (!principal.workspaceId) return true;
      const workspaceId = principal.workspaceId;
      const row = await db.query.member.findFirst({
        columns: { id: true },
        where: (m, { and, eq }) =>
          and(eq(m.organizationId, workspaceId), eq(m.userId, principal.userId)),
      });
      return Boolean(row);
    }
  }
}
