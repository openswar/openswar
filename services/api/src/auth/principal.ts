// SPDX-License-Identifier: AGPL-3.0-or-later
// Resolves who is calling and enforces per-route scopes.
//
// Routes declare `config: { public: true }` or `config: { scope: "<scope>" }`.
// Routes that declare neither still require an authenticated caller (secure default).
// Modes:
//  * local (no database, no static keys): every caller is anonymous with all scopes.
//  * otherwise: callers must present a session cookie, a workspace API key
//    (Authorization: Bearer swar_sk_… or x-api-key) or a static bootstrap key.
import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import type { Problem } from "../app.js";
import type { Db } from "../db/client.js";
import type { LimitStore } from "../limits/store.js";
import { type KeyLimits, looksLikeApiKey, type Scope, verifyApiKey } from "./api-keys.js";
import type { Auth } from "./auth.js";
import { stillAllowed } from "./still-allowed.js";
import { looksLikeLease, looksLikeToken, redeemToken, renewLease } from "./tokens.js";

export type Principal =
  | { kind: "anonymous"; workspaceId: null; scopes: readonly string[] }
  | { kind: "static"; workspaceId: null; scopes: readonly string[] }
  | {
      kind: "api_key";
      keyId: string;
      workspaceId: string;
      scopes: readonly string[];
      /** Set when the key belongs to a service account rather than a person. */
      serviceAccountId?: string | null;
      /** Caps set on this key, on top of the workspace's limits. */
      limits?: KeyLimits | null;
    }
  | { kind: "user"; userId: string; workspaceId: string | null; scopes: readonly string[] };

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal;
  }
  interface FastifyInstance {
    /** Whether a principal accepted earlier still has access (see still-allowed.ts). */
    stillAllowed(principal: Principal): Promise<boolean>;
  }
  interface FastifyContextConfig {
    public?: boolean;
    scope?: Scope;
  }
}

const ALL = ["*"] as const;
const digest = (v: string) => createHash("sha256").update(v).digest();

export function extractKey(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (header?.toLowerCase().startsWith("bearer ")) return header.slice(7).trim();
  const apiKey = request.headers["x-api-key"];
  if (typeof apiKey === "string") return apiKey.trim();
  // Browsers cannot set headers on WebSockets, so upgrades may pass ?api_key=. Plain HTTP
  // requests never accept keys in the URL, where they would end up in logs and history.
  if (request.headers.upgrade?.toLowerCase() === "websocket") {
    const query = request.query as Record<string, unknown> | undefined;
    if (typeof query?.api_key === "string") return query.api_key.trim();
    if (typeof query?.token === "string") return query.token.trim();
  }
  return undefined;
}

export function hasScope(principal: Principal, scope: Scope): boolean {
  return principal.scopes.includes("*") || principal.scopes.includes(scope);
}

function problem(reply: FastifyReply, status: 401 | 403, detail: string) {
  const body: Problem = {
    type: `https://swar.dev/problems/${status === 401 ? "unauthorized" : "forbidden"}`,
    title: status === 401 ? "Unauthorized" : "Forbidden",
    status,
    detail,
  };
  return reply.status(status).type("application/problem+json").send(body);
}

export interface PrincipalOptions {
  staticKeys: string[];
  /** URL prefixes served by third-party plugins (e.g. Swagger UI) that are public. */
  publicPrefixes: string[];
  db?: Db;
  auth?: Auth;
  /** Where single-use tokens live; without one, tokens are not accepted. */
  tokens?: LimitStore;
}

export const principalPlugin = fp<PrincipalOptions>(
  async (app, opts) => {
    const localMode = !opts.db && opts.staticKeys.length === 0;
    if (localMode) app.log.warn("no database or API keys configured: API is open (local mode)");
    const statics = opts.staticKeys.map(digest);

    // Starts as null on every request; the onRequest hook below assigns it.
    app.decorateRequest("principal", null as never);
    app.decorate("stillAllowed", (principal: Principal) => stillAllowed(opts.db, principal));
    app.addHook("onRequest", async (request, reply) => {
      const config = request.routeOptions.config;
      if (localMode) {
        request.principal = { kind: "anonymous", workspaceId: null, scopes: ALL };
      } else {
        const resolved = await resolve(request, opts, statics);
        if (resolved) request.principal = resolved;
      }
      const path = request.url.split("?")[0] ?? "";
      if (
        config.public ||
        opts.publicPrefixes.some((p) => path === p || path.startsWith(`${p}/`))
      ) {
        return;
      }
      if (!request.principal) {
        return problem(reply, 401, "Sign in, or send an API key as 'Authorization: Bearer <key>'.");
      }
      if (config.scope && !hasScope(request.principal, config.scope)) {
        return problem(reply, 403, `This credential lacks the '${config.scope}' scope.`);
      }
    });
  },
  { name: "swar-principal" },
);

// Sessions created at sign-up predate the personal workspace (Better Auth runs
// user "after" hooks once the session exists), so fall back to the first membership.
async function firstWorkspace(db: Db, userId: string): Promise<string | null> {
  const first = await db.query.member.findFirst({
    where: (m, { eq }) => eq(m.userId, userId),
    orderBy: (m, { asc }) => [asc(m.createdAt)],
  });
  return first?.organizationId ?? null;
}

async function isMember(db: Db, workspaceId: string, userId: string): Promise<boolean> {
  const row = await db.query.member.findFirst({
    columns: { id: true },
    where: (m, { and, eq }) => and(eq(m.organizationId, workspaceId), eq(m.userId, userId)),
  });
  return Boolean(row);
}

async function resolve(
  request: FastifyRequest,
  opts: PrincipalOptions,
  statics: Buffer[],
): Promise<Principal | null> {
  const key = extractKey(request);
  if (key && (looksLikeToken(key) || looksLikeLease(key))) {
    if (!opts.tokens) return null;
    const path = request.url.split("?")[0] ?? "";
    const issuer = looksLikeToken(key)
      ? await redeemToken(opts.tokens, key, path)
      : await renewLease(opts.tokens, key, path);
    // The issuer was checked when the token or lease was handed out; check again now.
    return issuer && (await stillAllowed(opts.db, issuer)) ? issuer : null;
  }
  if (key) {
    if (opts.db && looksLikeApiKey(key)) {
      const verified = await verifyApiKey(opts.db, key);
      return verified
        ? {
            kind: "api_key",
            keyId: verified.id,
            workspaceId: verified.workspaceId,
            scopes: verified.scopes,
            serviceAccountId: verified.serviceAccountId,
            limits: verified.limits,
          }
        : null;
    }
    const presented = digest(key);
    return statics.some((s) => timingSafeEqual(s, presented))
      ? { kind: "static", workspaceId: null, scopes: ALL }
      : null;
  }
  if (opts.auth && request.headers.cookie) {
    const headers = new Headers();
    headers.set("cookie", request.headers.cookie);
    const session = await opts.auth.api.getSession({ headers });
    if (session) {
      const userId = session.user.id;
      let workspaceId = session.session.activeOrganizationId ?? null;
      // A session keeps its active workspace after the user is removed from it; only
      // honour it while the membership still exists.
      if (opts.db && workspaceId && !(await isMember(opts.db, workspaceId, userId))) {
        workspaceId = null;
      }
      if (opts.db && !workspaceId) workspaceId = await firstWorkspace(opts.db, userId);
      // Without a workspace there is nothing to meter or limit usage against, so a user
      // who belongs to none (for example after being removed) may only manage their account.
      return { kind: "user", userId, workspaceId, scopes: workspaceId ? ALL : [] };
    }
  }
  return null;
}
