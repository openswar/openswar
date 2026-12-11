// SPDX-License-Identifier: AGPL-3.0-or-later
// Operator-set limits for single workspaces, stored in Postgres.
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { workspaceLimits } from "../db/schema.js";
import type { LimitOverrides } from "./plugin.js";

export interface StoredOverrides extends LimitOverrides {
  note: string | null;
  updatedAt: Date;
}

export class WorkspaceLimitStore {
  constructor(private readonly db: Db) {}

  async get(workspaceId: string): Promise<StoredOverrides | null> {
    const [row] = await this.db
      .select()
      .from(workspaceLimits)
      .where(eq(workspaceLimits.workspaceId, workspaceId))
      .limit(1);
    if (!row) return null;
    return {
      requestsPerMinute: row.requestsPerMinute,
      concurrency: row.concurrency,
      ttsCharacters: row.ttsCharacters,
      sttSeconds: row.sttSeconds,
      note: row.note,
      updatedAt: row.updatedAt,
    };
  }

  /** Replaces the workspace's overrides (every field; null = instance default). */
  async set(workspaceId: string, o: LimitOverrides & { note: string | null }): Promise<void> {
    const values = {
      requestsPerMinute: o.requestsPerMinute,
      concurrency: o.concurrency,
      ttsCharacters: o.ttsCharacters,
      sttSeconds: o.sttSeconds,
      note: o.note,
      updatedAt: new Date(),
    };
    await this.db
      .insert(workspaceLimits)
      .values({ workspaceId, ...values })
      .onConflictDoUpdate({ target: workspaceLimits.workspaceId, set: values });
  }

  /** Removes the overrides; returns whether there were any. */
  async clear(workspaceId: string): Promise<boolean> {
    const removed = await this.db
      .delete(workspaceLimits)
      .where(eq(workspaceLimits.workspaceId, workspaceId))
      .returning({ id: workspaceLimits.workspaceId });
    return removed.length > 0;
  }
}
