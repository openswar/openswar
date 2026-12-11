// SPDX-License-Identifier: AGPL-3.0-or-later
// Mounts Better Auth (sign-up/in/out, sessions, workspaces/invitations) at /api/auth/*.
import type { FastifyPluginAsync } from "fastify";
import { type AuditLog, auditContext } from "../audit/log.js";
import type { Auth } from "../auth/auth.js";
import type { LimitStore } from "../limits/store.js";

/** Failed password sign-ins allowed per email address in one window. */
export const SIGN_IN_FAILURES = 10;
export const SIGN_IN_WINDOW_MS = 15 * 60_000;

export const authRoutes =
  (auth: Auth, audit?: AuditLog, limits?: LimitStore): FastifyPluginAsync =>
  async (app) => {
    app.route({
      method: ["GET", "POST"],
      url: "/api/auth/*",
      config: { public: true },
      schema: { hide: true },
      async handler(request, reply) {
        const url = new URL(request.url, `${request.protocol}://${request.host}`);
        // Better Auth's own limiter keys on X-Forwarded-For, which a client can set, so
        // password guessing is also capped per account, whatever address it comes from.
        const signIn = url.pathname === "/api/auth/sign-in/email";
        const email = (request.body as { email?: unknown } | undefined)?.email;
        const failKey =
          signIn && limits && typeof email === "string"
            ? `signin-fail:${email.trim().toLowerCase().slice(0, 254)}`
            : null;
        // Counted before checking the password, atomically, so parallel guesses cannot all
        // slip past the limit; a successful sign-in gives its attempt back. The cost: someone
        // who knows an email can hold that account's password sign-in shut for a window
        // (passkeys and SSO still work), which beats unlimited guessing.
        const attempts = failKey && limits ? await limits.add(failKey, 1, SIGN_IN_WINDOW_MS) : 0;
        if (failKey && (attempts ?? 0) > SIGN_IN_FAILURES) {
          return reply.status(429).type("application/problem+json").send({
            type: "https://swar.dev/problems/too-many-requests",
            title: "Too Many Requests",
            status: 429,
            detail: "Too many failed sign-ins for this account. Try again in 15 minutes.",
          });
        }
        const headers = new Headers();
        for (const [k, v] of Object.entries(request.headers)) {
          if (typeof v === "string") headers.set(k, v);
          else if (Array.isArray(v)) for (const item of v) headers.append(k, item);
        }
        // Better Auth keys its rate limits and session addresses on the leftmost
        // X-Forwarded-For entry, which the client chooses. Hand it the address Fastify
        // resolved under SWAR_TRUST_PROXY instead.
        headers.set("x-forwarded-for", request.ip);
        // Better Auth hooks run inside this call and attribute audit events to this request.
        const res = await auditContext.run(request, () =>
          auth.handler(
            new Request(url, {
              method: request.method,
              headers,
              ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
            }),
          ),
        );
        if (failKey && limits && res.ok) await limits.add(failKey, -1, SIGN_IN_WINDOW_MS, true);
        if (audit && signIn && res.status === 401) {
          // Failed sign-ins belong to no workspace: instance operators see them.
          await audit.fromRequest(request, "auth.sign_in_failed", {
            workspaceId: null,
            actor: { type: "anonymous", id: null, label: null },
            metadata: typeof email === "string" ? { email: email.slice(0, 254) } : {},
          });
        }
        reply.status(res.status);
        for (const [k, v] of res.headers) {
          if (k.toLowerCase() !== "set-cookie") reply.header(k, v);
        }
        const cookies = res.headers.getSetCookie();
        if (cookies.length) reply.header("set-cookie", cookies);
        return reply.send(res.body ? Buffer.from(await res.arrayBuffer()) : null);
      },
    });
  };
