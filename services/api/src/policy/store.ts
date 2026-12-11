// SPDX-License-Identifier: AGPL-3.0-or-later
// Workspace policies (E4): rules an admin sets for everyone in the workspace. The server
// enforces the engine allowlist and cloud history; the rest are switches that clients
// (desktop, extensions) read from `GET /v1/policy` and honour.
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { workspacePolicy } from "../db/schema.js";
import { HttpError } from "../lib/workspace-access.js";

export const Policy = z.object({
  engine_allowlist: z
    .array(z.string().min(1).max(100))
    .max(200)
    .nullable()
    .default(null)
    .describe(
      "Engines the workspace may use; null = any. When set, requests must name an approved " +
        "engine (OpenAI aliases such as `tts-1` are refused).",
    ),
  cloud_history: z
    .boolean()
    .default(true)
    .describe("false = nothing is saved to history; clients keep history on the device"),
  context_awareness: z
    .boolean()
    .default(true)
    .describe("Clients may read the active app and screen to improve dictation"),
  notes: z.boolean().default(true).describe("Clients may offer notes"),
  transforms: z.boolean().default(true).describe("Clients may offer AI text transforms"),
  mute: z.boolean().default(true).describe("Clients may mute other audio while dictating"),
  app_blocklist: z
    .array(z.string().min(1).max(200))
    .max(500)
    .default([])
    .describe("Apps (bundle ids or executable names) where clients must not dictate"),
  training_lock: z
    .boolean()
    .default(false)
    .describe("true = members cannot opt in to sharing data for model training"),
});
export type PolicyValues = z.infer<typeof Policy>;

export const DEFAULT_POLICY: PolicyValues = Policy.parse({});

const CACHE_MS = 30_000;

export class PolicyStore {
  private readonly cache = new Map<string, { policy: PolicyValues; at: number }>();

  constructor(private readonly db: Db) {}

  async get(workspaceId: string): Promise<PolicyValues> {
    const hit = this.cache.get(workspaceId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.policy;
    const [row] = await this.db
      .select({ policy: workspacePolicy.policy })
      .from(workspacePolicy)
      .where(eq(workspacePolicy.workspaceId, workspaceId))
      .limit(1);
    // Rows written by an older version fill in defaults; unreadable ones mean no policy.
    const parsed = Policy.safeParse(row?.policy ?? {});
    const policy = parsed.success ? parsed.data : DEFAULT_POLICY;
    this.cache.set(workspaceId, { policy, at: Date.now() });
    return policy;
  }

  async updatedAt(workspaceId: string): Promise<Date | null> {
    const [row] = await this.db
      .select({ at: workspacePolicy.updatedAt })
      .from(workspacePolicy)
      .where(eq(workspacePolicy.workspaceId, workspaceId))
      .limit(1);
    return row?.at ?? null;
  }

  async set(workspaceId: string, policy: PolicyValues): Promise<Date> {
    const [row] = await this.db
      .insert(workspacePolicy)
      .values({ workspaceId, policy })
      .onConflictDoUpdate({
        target: workspacePolicy.workspaceId,
        set: { policy, updatedAt: sql`now()` },
      })
      .returning({ at: workspacePolicy.updatedAt });
    this.cache.delete(workspaceId);
    return row?.at ?? new Date();
  }

  /**
   * Refuses an engine the workspace has not approved. `engineId` is undefined when the
   * caller used an alias for the default engine, which an allowlist cannot vouch for.
   */
  async assertEngine(
    workspaceId: string | null | undefined,
    engineId: string | undefined,
    model: string,
  ): Promise<void> {
    if (!workspaceId) return;
    const { engine_allowlist: allowed } = await this.get(workspaceId);
    if (!allowed) return;
    if (!engineId || !allowed.includes(engineId)) {
      throw new HttpError(
        403,
        `Your workspace policy only allows these engines: ${allowed.join(", ") || "none"}. ` +
          `"${model}" is not one of them.`,
      );
    }
  }
}
