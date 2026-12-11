// SPDX-License-Identifier: AGPL-3.0-or-later
// Single-use tokens let a browser open one realtime session without holding an API key:
// a backend mints a token with its key and hands it to the page. A token works once, on
// one endpoint, for at most 15 minutes, and acts as its issuer limited to the `audio` scope.
import { createHash, randomBytes } from "node:crypto";
import type { LimitStore } from "../limits/store.js";
import type { Principal } from "./principal.js";

export const TOKEN_PREFIX = "swar_st_";
export const MAX_TOKEN_TTL_S = 900;

/** Token type → the one endpoint it opens and the scope it carries there. */
export const TOKEN_TYPES = {
  realtime_transcription: { path: "/v1/realtime/authorize", scope: "audio" },
  speech_stream: { path: "/v1/audio/speech/stream", scope: "audio" },
} as const;
export type TokenType = keyof typeof TOKEN_TYPES;

interface Stored {
  issuer: Principal;
}

// The type is part of the key, so a token presented at another type's endpoint is simply
// not found there, and stays usable where it belongs.
const storeKey = (type: TokenType, token: string) =>
  `token:${type}:${createHash("sha256").update(token).digest("hex")}`;

export const looksLikeToken = (value: string) => value.startsWith(TOKEN_PREFIX);

export async function mintToken(
  store: LimitStore,
  issuer: Principal,
  type: TokenType,
  ttlSeconds: number,
): Promise<{ token: string; expiresAt: Date }> {
  const token = TOKEN_PREFIX + randomBytes(24).toString("base64url");
  const stored: Stored = { issuer };
  await store.put(storeKey(type, token), JSON.stringify(stored), ttlSeconds * 1000);
  return { token, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
}

/**
 * Exchanges a token for its issuer's identity, narrowed to the token's scope. The token is
 * spent only when presented at its own endpoint; anywhere else it is rejected untouched.
 */
export async function redeemToken(
  store: LimitStore,
  token: string,
  path: string,
): Promise<Principal | null> {
  const type = (Object.keys(TOKEN_TYPES) as TokenType[]).find((t) => TOKEN_TYPES[t].path === path);
  if (!type) return null;
  const raw = await store.take(storeKey(type, token));
  if (!raw) return null;
  const { issuer } = JSON.parse(raw) as Stored;
  const target = TOKEN_TYPES[type];
  const allowed = issuer.scopes.includes("*") || issuer.scopes.includes(target.scope);
  if (!allowed) return null;
  return { ...issuer, scopes: [target.scope] } as Principal;
}

// A realtime session lease lets the gateway re-check an open transcription stream: the
// API hands one out when it authorizes the stream, and the gateway presents it to
// `/v1/realtime/renew` every minute or so. A lease is accepted nowhere else, so it cannot
// open sessions or call the API; it stays valid while it keeps being renewed, and renewal
// is refused as soon as the issuer loses access (see `stillAllowed`).
export const LEASE_PREFIX = "swar_rl_";
export const LEASE_PATH = "/v1/realtime/renew";
export const LEASE_TTL_MS = 5 * 60_000;

const leaseKey = (lease: string) => `lease:${createHash("sha256").update(lease).digest("hex")}`;

export const looksLikeLease = (value: string) => value.startsWith(LEASE_PREFIX);

export async function mintLease(store: LimitStore, principal: Principal): Promise<string> {
  const lease = LEASE_PREFIX + randomBytes(24).toString("base64url");
  await store.put(leaseKey(lease), JSON.stringify({ issuer: principal }), LEASE_TTL_MS);
  return lease;
}

/** The principal a lease stands for, renewing it; null when unknown, expired or misplaced. */
export async function renewLease(
  store: LimitStore,
  lease: string,
  path: string,
): Promise<Principal | null> {
  if (path !== LEASE_PATH) return null;
  const raw = await store.take(leaseKey(lease));
  if (!raw) return null;
  await store.put(leaseKey(lease), raw, LEASE_TTL_MS);
  return (JSON.parse(raw) as Stored).issuer;
}
