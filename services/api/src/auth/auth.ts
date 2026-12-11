// SPDX-License-Identifier: AGPL-3.0-or-later
// User accounts, sessions and workspaces (Better Auth). Workspaces are Better Auth
// "organizations"; every signed-up user gets a personal workspace.

import { createHash } from "node:crypto";
import { passkey } from "@better-auth/passkey";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { type Actor, type AuditEntry, type AuditLog, auditContext } from "../audit/log.js";
import type { Db } from "../db/client.js";
import {
  apiKey,
  member,
  schema,
  organization as workspace,
  workspaceGroup,
  workspaceGroupMember,
} from "../db/schema.js";
import { fetchJsonGuarded } from "../webhooks/url-guard.js";
import { ac, roles, ungrantable } from "./permissions.js";

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
  return `${base || "workspace"}-${crypto.randomUUID().slice(0, 6)}`;
}

export interface AuthOptions {
  db: Db;
  secret: string;
  baseURL: string;
  trustedOrigins: string[];
  /** WebAuthn relying party ID; defaults to the base URL's host. */
  passkeyRpId?: string;
  /** "invite": after the first account, only invited emails and SSO members may sign up. */
  signup?: "invite" | "open";
  /** Records sign-ins, sign-ups and member/invitation changes. */
  audit?: AuditLog;
}

/**
 * Writes an audit event from inside a Better Auth hook. The actor defaults to the caller of
 * the /api/auth request being handled; IP, user agent and request id come from it too.
 */
async function audit(
  log: AuditLog | undefined,
  entry: Omit<AuditEntry, "actor"> & { actor?: Actor },
): Promise<void> {
  if (!log) return;
  const request = auditContext.getStore();
  try {
    await log.write({
      ...entry,
      actor: entry.actor ?? (await log.actorOf(request?.principal)),
      ip: entry.ip ?? request?.ip ?? null,
      userAgent:
        entry.userAgent ??
        (typeof request?.headers["user-agent"] === "string"
          ? request.headers["user-agent"].slice(0, 512)
          : null),
      requestId: request?.id ?? null,
    });
  } catch (error) {
    request?.log.error({ err: error, action: entry.action }, "could not write audit event");
  }
}

const userActor = (u: { id: string; email: string }): Actor => ({
  type: "user",
  id: u.id,
  label: u.email,
});

/** Better Auth endpoints audited after they succeed. */
const AFTER_ACTIONS: Record<string, string> = {
  "/revoke-session": "auth.session_revoked",
  "/revoke-other-sessions": "auth.other_sessions_revoked",
  "/revoke-sessions": "auth.all_sessions_revoked",
  "/passkey/verify-registration": "auth.passkey_added",
  "/passkey/delete-passkey": "auth.passkey_removed",
  "/sso/register": "sso.provider_created",
  "/sso/update-provider": "sso.provider_updated",
  "/sso/delete-provider": "sso.provider_deleted",
  "/sso/verify-domain": "sso.domain_verified",
};

interface OidcRegistration {
  issuer?: string;
  organizationId?: string;
  oidcConfig?: {
    skipDiscovery?: boolean;
    discoveryEndpoint?: string;
    authorizationEndpoint?: string;
    tokenEndpoint?: string;
    jwksEndpoint?: string;
    userInfoEndpoint?: string;
  };
}

/**
 * Better Auth only runs OIDC discovery against trusted origins. Workspace admins add their own
 * identity providers, so for any other issuer OpenSwar fetches the discovery document itself
 * (public addresses only) and registers the endpoints it names.
 */
async function discoverPublicIssuer(
  body: OidcRegistration,
  isTrusted: (url: string) => boolean,
): Promise<OidcRegistration | null> {
  const config = body.oidcConfig;
  if (!config || config.skipDiscovery || !body.issuer) return null;
  const url =
    config.discoveryEndpoint ??
    `${body.issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
  if (isTrusted(url)) return null;
  let doc: Record<string, unknown>;
  try {
    doc = (await fetchJsonGuarded(url, { allowPrivate: false })) as Record<string, unknown>;
  } catch (error) {
    throw new APIError("BAD_REQUEST", {
      message: `Could not read the identity provider's discovery document: ${(error as Error).message}`,
    });
  }
  const issuer = typeof doc.issuer === "string" ? doc.issuer.replace(/\/+$/, "") : null;
  if (issuer !== body.issuer.replace(/\/+$/, "")) {
    throw new APIError("BAD_REQUEST", {
      message: "The discovery document names a different issuer.",
    });
  }
  const pick = (key: string) => (typeof doc[key] === "string" ? (doc[key] as string) : undefined);
  const endpoints = {
    authorizationEndpoint: pick("authorization_endpoint"),
    tokenEndpoint: pick("token_endpoint"),
    jwksEndpoint: pick("jwks_uri"),
    userInfoEndpoint: pick("userinfo_endpoint"),
  };
  if (!endpoints.authorizationEndpoint || !endpoints.tokenEndpoint || !endpoints.jwksEndpoint) {
    throw new APIError("BAD_REQUEST", {
      message: "The discovery document is missing the authorization, token or JWKS endpoint.",
    });
  }
  return {
    ...body,
    oidcConfig: {
      ...config,
      ...Object.fromEntries(Object.entries(endpoints).filter(([, v]) => v)),
      discoveryEndpoint: url,
      skipDiscovery: true,
    },
  };
}

/** Drops a user's group memberships in one workspace. */
async function clearGroups(db: Db, workspaceId: string, userId: string) {
  const groups = db
    .select({ id: workspaceGroup.id })
    .from(workspaceGroup)
    .where(eq(workspaceGroup.organizationId, workspaceId));
  await db
    .delete(workspaceGroupMember)
    .where(
      and(eq(workspaceGroupMember.userId, userId), inArray(workspaceGroupMember.groupId, groups)),
    );
}

/**
 * The invitation ID is what lets its holder join, and audit entries reach auditors and
 * webhooks, so they carry a one-way reference instead.
 */
export const invitationRef = (id: string) =>
  `inv_${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;

export function createAuth(opts: AuthOptions) {
  return betterAuth({
    secret: opts.secret,
    baseURL: opts.baseURL,
    basePath: "/api/auth",
    trustedOrigins: opts.trustedOrigins,
    database: drizzleAdapter(opts.db, { provider: "pg", schema }),
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    advanced: {
      database: { generateId: () => crypto.randomUUID() },
      // routes/auth.ts sets this header to the address resolved under SWAR_TRUST_PROXY.
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    plugins: [
      // TOTP authenticator apps plus single-use backup codes; enabled per user in Settings.
      twoFactor({ issuer: "OpenSwar" }),
      // Workspace single sign-on (OIDC or SAML). A provider signs people in only after its
      // email domain is proven with a DNS TXT record; they then join the workspace as members.
      sso({
        providersLimit: 20,
        domainVerification: { enabled: true, tokenPrefix: "swar-sso" },
        organizationProvisioning: { defaultRole: "member" },
        // Signatures, audience, recipient, InResponseTo (no IdP-initiated sign-in) and
        // assertion replay are checked by default. Also refuse SHA-1 and other deprecated
        // algorithms, and assertions without validity times (they could be replayed later).
        saml: { requireTimestamps: true, algorithms: { onDeprecated: "reject" } },
      }),
      // Passwordless sign-in with WebAuthn. Ceremonies are accepted from the base URL and the
      // trusted origins; the relying party ID must be the web app's host or a parent domain.
      passkey({
        rpName: "OpenSwar",
        ...(opts.passkeyRpId ? { rpID: opts.passkeyRpId } : {}),
      }),
      organization({
        // Accounts get one personal workspace at sign-up. Only the instance owner (the first
        // account) may create more: each new workspace starts with the default quotas, so
        // anyone else could escape their workspace's quota or an operator's override by
        // making another. This also keeps someone removed from every workspace from making
        // themselves a new one.
        allowUserToCreateOrganization: async (u) => {
          const first = await opts.db.query.user.findFirst({
            columns: { id: true },
            orderBy: (x, { asc }) => [asc(x.createdAt)],
          });
          return first?.id === u.id;
        },
        // OpenSwar sends no email, so nothing would ever verify an address. The invitation's
        // random ID travels only in the link the admin sends, and it must match the email.
        requireEmailVerificationOnInvitation: false,
        ac,
        roles,
        // Workspaces define custom roles from OpenSwar's permissions (stored in organization_role).
        dynamicAccessControl: { enabled: true },
        organizationHooks: {
          afterAddMember: async ({ member: m, user: u, organization: o }) => {
            // Groups from an earlier membership (left or removed) must not come back.
            await clearGroups(opts.db, o.id, u.id);
            await audit(opts.audit, {
              action: "member.added",
              workspaceId: o.id,
              target: { type: "user", id: u.id },
              metadata: { email: u.email, role: m.role },
            });
          },
          afterRemoveMember: async ({ user: u, organization: o }) => {
            await clearGroups(opts.db, o.id, u.id);
            await audit(opts.audit, {
              action: "member.removed",
              workspaceId: o.id,
              target: { type: "user", id: u.id },
              metadata: { email: u.email },
            });
            // Their personal keys stop working at once (verification also checks
            // membership); revoking them keeps the key list and audit log honest.
            const revoked = await opts.db
              .update(apiKey)
              .set({ revokedAt: new Date() })
              .where(
                and(
                  eq(apiKey.workspaceId, o.id),
                  eq(apiKey.createdBy, u.id),
                  isNull(apiKey.serviceAccountId),
                  isNull(apiKey.revokedAt),
                ),
              )
              .returning({ id: apiKey.id, name: apiKey.name, prefix: apiKey.prefix });
            for (const key of revoked) {
              await audit(opts.audit, {
                action: "api_key.revoked",
                workspaceId: o.id,
                target: { type: "api_key", id: key.id },
                metadata: { name: key.name, prefix: key.prefix, reason: "member_removed" },
              });
            }
          },
          afterUpdateMemberRole: async ({ member: m, previousRole, user: u, organization: o }) =>
            audit(opts.audit, {
              action: "member.role_updated",
              workspaceId: o.id,
              target: { type: "user", id: u.id },
              metadata: { email: u.email, previous_role: previousRole, role: m.role },
            }),
          afterCreateInvitation: async ({ invitation: i, inviter, organization: o }) =>
            audit(opts.audit, {
              action: "invitation.created",
              workspaceId: o.id,
              actor: userActor(inviter),
              target: { type: "invitation", id: invitationRef(i.id) },
              metadata: { email: i.email, role: i.role },
            }),
          afterAcceptInvitation: async ({ invitation: i, user: u, organization: o }) => {
            await clearGroups(opts.db, o.id, u.id);
            await audit(opts.audit, {
              action: "invitation.accepted",
              workspaceId: o.id,
              actor: userActor(u),
              target: { type: "invitation", id: invitationRef(i.id) },
              metadata: { role: i.role },
            });
          },
          afterCancelInvitation: async ({ invitation: i, cancelledBy, organization: o }) =>
            audit(opts.audit, {
              action: "invitation.cancelled",
              workspaceId: o.id,
              actor: userActor(cancelledBy),
              target: { type: "invitation", id: invitationRef(i.id) },
              metadata: { email: i.email },
            }),
        },
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (
          ctx.path === "/organization/invite-member" ||
          ctx.path === "/organization/update-member-role"
        ) {
          // Better Auth checks the caller may invite or change roles at all; OpenSwar also
          // refuses roles with permissions the caller does not hold themselves.
          const session = await getSessionFromCtx(ctx);
          const body = (ctx.body ?? {}) as { role?: string | string[]; organizationId?: string };
          const workspaceId = body.organizationId || session?.session.activeOrganizationId;
          if (!session || !workspaceId || !body.role) return;
          const role = Array.isArray(body.role) ? body.role.join(",") : body.role;
          const missing = await ungrantable(opts.db, workspaceId, session.user.id, role);
          if (missing) {
            throw new APIError("FORBIDDEN", {
              message: `Your role cannot grant "${role}": it includes ${missing}.`,
            });
          }
          return;
        }
        if (ctx.path !== "/sso/register") return;
        const body = ctx.body as OidcRegistration;
        // Providers belong to a workspace; the plugin checks the caller is its owner or admin.
        if (!body?.organizationId) {
          throw new APIError("BAD_REQUEST", { message: "organizationId is required." });
        }
        const discovered = await discoverPublicIssuer(body, (url) =>
          ctx.context.isTrustedOrigin(url),
        );
        if (discovered) return { context: { body: discovered } };
      }),
      // Session revocations and passkey and SSO changes, for the audit log (sign-ins are recorded below).
      after: createAuthMiddleware(async (ctx) => {
        const action = AFTER_ACTIONS[ctx.path];
        const session = ctx.context.session;
        if (!action || !session) return;
        const returned = ctx.context.returned;
        if (returned instanceof Error) return;
        const added =
          action === "auth.passkey_added" ? (returned as { id?: string; name?: string }) : null;
        const removedId =
          action === "auth.passkey_removed" ? (ctx.body as { id?: string })?.id : null;
        const passkeyId = added?.id ?? removedId;
        const ssoBody = action.startsWith("sso.")
          ? (ctx.body as {
              providerId?: string;
              organizationId?: string;
              domain?: string;
              issuer?: string;
            })
          : null;
        const target = ssoBody?.providerId
          ? { type: "sso_provider", id: ssoBody.providerId }
          : passkeyId
            ? { type: "passkey", id: passkeyId }
            : { type: "user", id: session.user.id };
        const metadata = added?.name
          ? { name: added.name }
          : ssoBody?.domain
            ? { domain: ssoBody.domain, ...(ssoBody.issuer ? { issuer: ssoBody.issuer } : {}) }
            : null;
        await audit(opts.audit, {
          action,
          workspaceId:
            ssoBody?.organizationId ??
            (session.session.activeOrganizationId as string | null) ??
            auditContext.getStore()?.principal?.workspaceId ??
            null,
          actor: userActor(session.user),
          target,
          ...(metadata ? { metadata } : {}),
        });
      }),
    },
    databaseHooks: {
      user: {
        update: {
          // Two-factor authentication switched on (after the first code) or off.
          before: async (data) => {
            if (typeof data.twoFactorEnabled !== "boolean") return;
            const request = auditContext.getStore();
            const principal = request?.principal;
            const userId = principal?.kind === "user" ? principal.userId : null;
            await audit(opts.audit, {
              action: data.twoFactorEnabled
                ? "auth.two_factor_enabled"
                : "auth.two_factor_disabled",
              workspaceId: principal?.workspaceId ?? null,
              ...(userId ? { target: { type: "user", id: userId } } : {}),
            });
          },
        },
        create: {
          // Closed sign-ups: the first account (the instance owner), people with a pending
          // invitation, and members arriving through a workspace's SSO provider.
          before: async (data, ctx) => {
            const email = String(data.email ?? "").toLowerCase();
            if (ctx?.path?.startsWith("/sso/")) {
              // An identity provider can assert any address, so SSO creates accounts only
              // for emails in the domain that this provider's workspace has proven it owns.
              const domain = email.split("@")[1] ?? "";
              const providerId = (ctx.params as { providerId?: string } | undefined)?.providerId;
              const provider = providerId
                ? await opts.db.query.ssoProvider.findFirst({
                    columns: { domain: true, domainVerified: true },
                    where: (sp, { eq }) => eq(sp.providerId, providerId),
                  })
                : undefined;
              const ok =
                !!provider?.domainVerified &&
                provider.domain
                  .split(",")
                  .map((d) => d.trim().toLowerCase())
                  .some((d) => d && (domain === d || domain.endsWith(`.${d}`)));
              if (!ok) {
                throw new APIError("FORBIDDEN", {
                  message: "This identity provider cannot create accounts for that email domain.",
                });
              }
              return;
            }
            if (opts.signup !== "invite") return;
            const anyone = await opts.db.query.user.findFirst({ columns: { id: true } });
            if (!anyone) return;
            const invited = await opts.db.query.invitation.findFirst({
              columns: { id: true },
              where: (i, { and, eq, gt, sql }) =>
                and(
                  eq(sql`lower(${i.email})`, email),
                  eq(i.status, "pending"),
                  gt(i.expiresAt, new Date()),
                ),
            });
            if (!invited) {
              throw new APIError("FORBIDDEN", {
                message: "Sign-ups are closed on this server. Ask a workspace admin to invite you.",
              });
            }
          },
          // Every account starts with a personal workspace it owns, except people who arrive
          // through a workspace's SSO provider: they belong to that workspace instead.
          after: async (user, ctx) => {
            const viaSso = ctx?.path?.startsWith("/sso/")
              ? (ctx.params as { providerId?: string } | undefined)?.providerId
              : undefined;
            if (viaSso) {
              const provider = await opts.db.query.ssoProvider.findFirst({
                where: (p, { eq }) => eq(p.providerId, viaSso),
              });
              if (provider?.organizationId) {
                await audit(opts.audit, {
                  action: "auth.sign_up",
                  workspaceId: provider.organizationId,
                  actor: userActor(user),
                  target: { type: "user", id: user.id },
                  metadata: { sso_provider: viaSso },
                });
                return;
              }
            }
            const workspaceId = crypto.randomUUID();
            await opts.db.transaction(async (tx) => {
              await tx.insert(workspace).values({
                id: workspaceId,
                name: `${user.name}'s workspace`,
                slug: slugify(user.name),
              });
              await tx.insert(member).values({
                id: crypto.randomUUID(),
                organizationId: workspaceId,
                userId: user.id,
                role: "owner",
              });
            });
            await audit(opts.audit, {
              action: "auth.sign_up",
              workspaceId,
              actor: userActor(user),
              target: { type: "user", id: user.id },
            });
          },
        },
      },
      session: {
        create: {
          // Default the active workspace to the user's first membership.
          before: async (session) => {
            if (session.activeOrganizationId) return { data: session };
            const first = await opts.db.query.member.findFirst({
              where: (m, { eq }) => eq(m.userId, session.userId),
              orderBy: (m, { asc }) => [asc(m.createdAt)],
            });
            return { data: { ...session, activeOrganizationId: first?.organizationId ?? null } };
          },
          after: async (session) => {
            const u = await opts.db.query.user.findFirst({
              where: (x, { eq }) => eq(x.id, session.userId),
            });
            const active = session.activeOrganizationId;
            const workspaceId =
              (typeof active === "string" ? active : null) ??
              (
                await opts.db.query.member.findFirst({
                  where: (m, { eq }) => eq(m.userId, session.userId),
                  orderBy: (m, { asc }) => [asc(m.createdAt)],
                })
              )?.organizationId ??
              null;
            await audit(opts.audit, {
              action: "auth.sign_in",
              workspaceId,
              actor: u ? userActor(u) : { type: "user", id: session.userId, label: null },
              ip: session.ipAddress ?? null,
              userAgent: session.userAgent ?? null,
            });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
