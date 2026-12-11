// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, or, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { apiKey, member, serviceAccount } from "../db/schema.js";

export const KEY_PREFIX = "swar_sk_";

/** Scopes an API key can hold. "*" grants everything. */
export const SCOPES = [
  "*",
  "audio",
  "audit",
  "history",
  "models:read",
  "pronunciation",
  "usage",
  "voices",
  "webhooks",
  "workspace:read",
] as const;
export type Scope = (typeof SCOPES)[number];

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export function generateSecret(): string {
  // 32 base62 chars ≈ 190 bits of entropy (rejection sampling avoids modulo bias).
  let out = "";
  while (out.length < 32) {
    for (const b of randomBytes(48)) {
      if (b < 248 && out.length < 32) out += ALPHABET[b % 62];
    }
  }
  return `${KEY_PREFIX}${out}`;
}

export const hashKey = (secret: string) => createHash("sha256").update(secret).digest("hex");

export const looksLikeApiKey = (value: string) => value.startsWith(KEY_PREFIX);

/** Per-key caps, enforced on top of the workspace's limits; null = no cap. */
export interface KeyLimits {
  requestsPerMinute: number | null;
  ttsCharacters: number | null;
  sttSeconds: number | null;
}

export interface VerifiedKey {
  id: string;
  workspaceId: string;
  scopes: string[];
  serviceAccountId: string | null;
  limits: KeyLimits | null;
}

/** What a key may do: its own scopes, capped by its service account's (`*` is everything). */
export function effectiveScopes(
  key: readonly string[],
  account: readonly string[] | null,
): string[] {
  if (!account || account.includes("*")) return [...key];
  if (key.includes("*")) return [...account];
  return key.filter((s) => account.includes(s));
}

export function verifyApiKey(db: Db, secret: string, now = new Date()) {
  return lookupKey(db, eq(apiKey.hash, hashKey(secret)), now, true);
}

/**
 * Re-checks a key already accepted earlier (for a token it issued, an open stream or a
 * queued job): null once it is revoked or expired, or its owner lost access.
 */
export function activeKeyById(db: Db, id: string, now = new Date()) {
  return lookupKey(db, eq(apiKey.id, id), now, false);
}

async function lookupKey(
  db: Db,
  match: SQL,
  now: Date,
  touch: boolean,
): Promise<VerifiedKey | null> {
  const [row] = await db
    .select({
      id: apiKey.id,
      workspaceId: apiKey.workspaceId,
      scopes: apiKey.scopes,
      serviceAccountId: apiKey.serviceAccountId,
      accountScopes: serviceAccount.scopes,
      accountDisabledAt: serviceAccount.disabledAt,
      creatorMembership: member.id,
      rpm: apiKey.rateLimitRpm,
      tts: apiKey.quotaTtsCharacters,
      stt: apiKey.quotaSttSeconds,
    })
    .from(apiKey)
    .leftJoin(serviceAccount, eq(serviceAccount.id, apiKey.serviceAccountId))
    .leftJoin(
      member,
      and(eq(member.organizationId, apiKey.workspaceId), eq(member.userId, apiKey.createdBy)),
    )
    .where(
      and(match, isNull(apiKey.revokedAt), or(isNull(apiKey.expiresAt), gt(apiKey.expiresAt, now))),
    )
    .limit(1);
  if (!row) return null;
  if (row.serviceAccountId) {
    if (row.accountDisabledAt || !row.accountScopes) return null;
  } else if (!row.creatorMembership) {
    // Personal keys act for the member who made them and stop when they leave.
    return null;
  }
  // Best-effort usage timestamp; never block the request on it.
  if (touch) {
    db.update(apiKey)
      .set({ lastUsedAt: now })
      .where(eq(apiKey.id, row.id))
      .catch(() => {});
  }
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    scopes: effectiveScopes(row.scopes, row.serviceAccountId ? row.accountScopes : null),
    serviceAccountId: row.serviceAccountId,
    limits:
      row.rpm || row.tts || row.stt
        ? { requestsPerMinute: row.rpm, ttsCharacters: row.tts, sttSeconds: row.stt }
        : null,
  };
}
