// SPDX-License-Identifier: AGPL-3.0-or-later
// Workspace privacy settings (history retention) and the jobs that enforce them (E7).
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { generation, organization, workspacePrivacy } from "../db/schema.js";
import type { BlobStore } from "../storage/blob-store.js";

const CACHE_MS = 30_000;
const BATCH = 200;

export class PrivacyStore {
  private readonly cache = new Map<string, { days: number | null; at: number }>();

  constructor(
    private readonly db: Db,
    private readonly blobs?: BlobStore,
  ) {}

  /** History retention: null = keep, 0 = keep nothing, N = delete after N days. */
  async retentionDays(workspaceId: string): Promise<number | null> {
    const hit = this.cache.get(workspaceId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.days;
    const [row] = await this.db
      .select({ days: workspacePrivacy.historyRetentionDays })
      .from(workspacePrivacy)
      .where(eq(workspacePrivacy.workspaceId, workspaceId))
      .limit(1);
    const days = row?.days ?? null;
    this.cache.set(workspaceId, { days, at: Date.now() });
    return days;
  }

  async setRetentionDays(workspaceId: string, days: number | null): Promise<Date> {
    const [row] = await this.db
      .insert(workspacePrivacy)
      .values({ workspaceId, historyRetentionDays: days })
      .onConflictDoUpdate({
        target: workspacePrivacy.workspaceId,
        set: { historyRetentionDays: days, updatedAt: sql`now()` },
      })
      .returning({ updatedAt: workspacePrivacy.updatedAt });
    this.cache.delete(workspaceId);
    return row?.updatedAt ?? new Date();
  }

  async updatedAt(workspaceId: string): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: workspacePrivacy.updatedAt })
      .from(workspacePrivacy)
      .where(eq(workspacePrivacy.workspaceId, workspaceId))
      .limit(1);
    return row?.at ?? null;
  }

  /** Deletes the given generations (files first, then rows); returns how many rows went. */
  private async remove(rows: { id: string; storageKey: string }[]): Promise<number> {
    if (!rows.length) return 0;
    if (this.blobs) {
      const blobs = this.blobs;
      await Promise.all(rows.map((r) => blobs.delete(r.storageKey)));
    }
    await this.db.delete(generation).where(
      inArray(
        generation.id,
        rows.map((r) => r.id),
      ),
    );
    return rows.length;
  }

  /**
   * Deletes history items older than their workspace's retention (all workspaces, or one).
   * With zero retention every existing item goes.
   */
  async prune(now = new Date(), only?: string): Promise<number> {
    const policies = await this.db
      .select({ ws: workspacePrivacy.workspaceId, days: workspacePrivacy.historyRetentionDays })
      .from(workspacePrivacy)
      .where(
        only
          ? eq(workspacePrivacy.workspaceId, only)
          : sql`${workspacePrivacy.historyRetentionDays} is not null`,
      );
    let removed = 0;
    for (const { ws, days } of policies) {
      if (days === null) continue;
      const cutoff = new Date(now.getTime() - days * 86_400_000);
      for (;;) {
        const rows = await this.db
          .select({ id: generation.id, storageKey: generation.storageKey })
          .from(generation)
          .where(and(eq(generation.workspaceId, ws), lt(generation.createdAt, cutoff)))
          .limit(BATCH);
        removed += await this.remove(rows);
        if (rows.length < BATCH) break;
      }
    }
    return removed;
  }

  /** Deletes a workspace with everything in it, including stored audio. */
  async deleteWorkspace(workspaceId: string): Promise<void> {
    for (;;) {
      const rows = await this.db
        .select({ id: generation.id, storageKey: generation.storageKey })
        .from(generation)
        .where(eq(generation.workspaceId, workspaceId))
        .limit(BATCH);
      await this.remove(rows);
      if (rows.length < BATCH) break;
    }
    this.cache.delete(workspaceId);
    await this.db.delete(organization).where(eq(organization.id, workspaceId));
  }
}
