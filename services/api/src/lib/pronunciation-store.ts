// SPDX-License-Identifier: AGPL-3.0-or-later
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { type PronunciationRule, pronunciationDictionary } from "../db/schema.js";
import { HttpError } from "./workspace-access.js";

/** Most dictionaries one request may apply. */
export const MAX_DICTIONARIES_PER_REQUEST = 3;

export class PronunciationStore {
  constructor(private readonly db: Db) {}

  /** Rules of `ids` in the order given (earlier dictionaries win); 404 if any is missing. */
  async rulesFor(workspaceId: string | null, ids: readonly string[]): Promise<PronunciationRule[]> {
    if (ids.length === 0) return [];
    if (!workspaceId) {
      throw new HttpError(400, "Pronunciation dictionaries need a workspace credential.");
    }
    if (ids.length > MAX_DICTIONARIES_PER_REQUEST) {
      throw new HttpError(
        400,
        `At most ${MAX_DICTIONARIES_PER_REQUEST} pronunciation dictionaries per request.`,
      );
    }
    const rows = await this.db
      .select({ id: pronunciationDictionary.id, rules: pronunciationDictionary.rules })
      .from(pronunciationDictionary)
      .where(
        and(
          eq(pronunciationDictionary.workspaceId, workspaceId),
          inArray(pronunciationDictionary.id, [...ids]),
        ),
      );
    const byId = new Map(rows.map((r) => [r.id, r.rules]));
    return ids.flatMap((id) => {
      const rules = byId.get(id);
      if (!rules) throw new HttpError(404, `Unknown pronunciation dictionary '${id}'.`);
      return rules;
    });
  }
}
