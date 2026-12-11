// SPDX-License-Identifier: AGPL-3.0-or-later
// Database schema. Auth tables mirror Better Auth's model (user, session, account,
// verification + organization plugin); "organization" is an OpenSwar *workspace*.
// Changes go through `pnpm db:generate` -> reviewed SQL migration in ./drizzle.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /** Better Auth two-factor plugin: sign-in asks for a TOTP or backup code. */
  twoFactorEnabled: boolean("two_factor_enabled").default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** TOTP secret and backup codes (both encrypted by Better Auth with the auth secret). */
export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
  },
  (t) => [index("two_factor_user_idx").on(t.userId), index("two_factor_secret_idx").on(t.secret)],
);

/** WebAuthn credentials (Better Auth passkey plugin). */
export const passkey = pgTable(
  "passkey",
  {
    id: text("id").primaryKey(),
    name: text("name"),
    publicKey: text("public_key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    credentialID: text("credential_id").notNull(),
    counter: integer("counter").notNull(),
    deviceType: text("device_type").notNull(),
    backedUp: boolean("backed_up").notNull(),
    transports: text("transports"),
    createdAt: timestamp("created_at", { withTimezone: true }),
    aaguid: text("aaguid"),
  },
  (t) => [
    index("passkey_user_idx").on(t.userId),
    index("passkey_credential_idx").on(t.credentialID),
  ],
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activeOrganizationId: text("active_organization_id"),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("account_user_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

export const organization = pgTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  metadata: text("metadata"),
  createdAt: createdAt(),
});

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("member_org_user_uq").on(t.organizationId, t.userId)],
);

export const invitation = pgTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("invitation_org_idx").on(t.organizationId)],
);

/** Workspace-scoped API keys. Only a SHA-256 hash is stored; the secret is shown once. */
/**
 * A non-human identity owned by the workspace. Its API keys keep working when members
 * leave (personal keys are revoked with their creator), are limited to its scopes, and
 * stop working together when it is disabled.
 */
export const serviceAccount = pgTable(
  "service_account",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    /** The most its keys may do; keys get the intersection with their own scopes. */
    scopes: text("scopes").array().notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [index("service_account_workspace_idx").on(t.workspaceId)],
);

/**
 * Operator-set limits for one workspace, replacing the instance defaults.
 * null = instance default, 0 = unlimited.
 */
export const workspaceLimits = pgTable("workspace_limits", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  requestsPerMinute: integer("requests_per_minute"),
  concurrency: integer("concurrency"),
  ttsCharacters: bigint("tts_characters", { mode: "number" }),
  sttSeconds: bigint("stt_seconds", { mode: "number" }),
  note: text("note"),
  updatedAt: updatedAt(),
});

export const apiKey = pgTable(
  "api_key",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull().unique(),
    scopes: text("scopes").array().notNull().default(sql`'{}'::text[]`),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    /** Set for service account keys; null for personal keys of `createdBy`. */
    serviceAccountId: text("service_account_id").references(() => serviceAccount.id, {
      onDelete: "set null",
    }),
    /** Per-key caps on top of the workspace's limits; null = none. */
    rateLimitRpm: integer("rate_limit_rpm"),
    quotaTtsCharacters: bigint("quota_tts_characters", { mode: "number" }),
    quotaSttSeconds: bigint("quota_stt_seconds", { mode: "number" }),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("api_key_workspace_idx").on(t.workspaceId)],
);

/** A custom workspace role and the permissions it grants (managed by Better Auth). */
/** Workspace single sign-on providers (Better Auth SSO plugin; OIDC or SAML). */
export const ssoProvider = pgTable(
  "sso_provider",
  {
    id: text("id").primaryKey(),
    issuer: text("issuer").notNull(),
    oidcConfig: text("oidc_config"),
    samlConfig: text("saml_config"),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    providerId: text("provider_id").notNull().unique(),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "cascade",
    }),
    domain: text("domain").notNull(),
    domainVerified: boolean("domain_verified").default(false),
  },
  (t) => [
    index("sso_provider_org_idx").on(t.organizationId),
    index("sso_provider_domain_idx").on(t.domain),
  ],
);

export const organizationRole = pgTable(
  "organization_role",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    /** JSON: resource → actions. */
    permission: text("permission").notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("organization_role_org_role_uq").on(t.organizationId, t.role)],
);

/** A named set of members that share a role (E1). */
export const workspaceGroup = pgTable(
  "workspace_group",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Role granted to every member of the group (custom role or "member"). */
    role: text("role").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("workspace_group_org_name_uq").on(t.organizationId, t.name)],
);

export const workspaceGroupMember = pgTable(
  "workspace_group_member",
  {
    groupId: text("group_id")
      .notNull()
      .references(() => workspaceGroup.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Group roles count only if added during the person's current workspace membership. */
    addedAt: timestamp("added_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] })],
);

/** Admin-set rules for a workspace: engine allowlist, cloud history, client feature switches. */
export const workspacePolicy = pgTable("workspace_policy", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  policy: jsonb("policy").$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Per-workspace privacy settings. */
export const workspacePrivacy = pgTable("workspace_privacy", {
  workspaceId: text("workspace_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  /** null = keep history until deleted; 0 = keep nothing (zero retention); N = delete after N days. */
  historyRetentionDays: integer("history_retention_days"),
  updatedAt: updatedAt(),
});

/** One saved output (speech today; STT, SFX, music etc. reuse it via `kind`). */
export const generation = pgTable(
  "generation",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    apiKeyId: text("api_key_id").references(() => apiKey.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    model: text("model").notNull(),
    engineId: text("engine_id"),
    voiceId: text("voice_id"),
    text: text("text").notNull(),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    format: text("format").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sampleRate: integer("sample_rate"),
    storageKey: text("storage_key").notNull(),
    /** Transcriptions: the verbose transcript (words, segments, speakers, sounds). */
    result: jsonb("result").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("generation_workspace_created_idx").on(t.workspaceId, t.createdAt.desc(), t.id)],
);

/** A rule: say `alias` (or the IPA `phoneme`) wherever `grapheme` appears. */
export interface PronunciationRule {
  grapheme: string;
  alias?: string | undefined;
  phoneme?: string | undefined;
  /** Match letter case exactly (default false). */
  case_sensitive?: boolean | undefined;
}

/** Workspace pronunciation dictionary; `version` increases whenever its rules change. */
export const pronunciationDictionary = pgTable(
  "pronunciation_dictionary",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    language: text("language"),
    rules: jsonb("rules").$type<PronunciationRule[]>().notNull().default([]),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("pronunciation_dictionary_workspace_idx").on(t.workspaceId, t.name)],
);

export const schema = {
  user,
  twoFactor,
  passkey,
  session,
  account,
  verification,
  organization,
  member,
  invitation,
  ssoProvider,
  serviceAccount,
  workspaceLimits,
  apiKey,
  generation,
  pronunciationDictionary,
  workspacePrivacy,
  organizationRole,
  workspaceGroup,
  workspaceGroupMember,
  workspacePolicy,
};

/**
 * Append-only record of security-relevant actions (sign-ins, keys, members, deletions).
 * `workspace_id` is null for instance-level events such as failed sign-ins.
 */
export const auditEvent = pgTable(
  "audit_event",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => organization.id, { onDelete: "cascade" }),
    /** user | api_key | operator | system | anonymous */
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    /** Email of a user or name of an API key, kept as it was when the event happened. */
    actorLabel: text("actor_label"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    ip: text("ip"),
    userAgent: text("user_agent"),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_event_workspace_created_idx").on(t.workspaceId, t.createdAt.desc(), t.id),
    index("audit_event_created_idx").on(t.createdAt),
  ],
);

/** A URL that receives signed event notifications for a workspace. */
export const webhookEndpoint = pgTable(
  "webhook_endpoint",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    description: text("description"),
    /** Event types, "audit.*" style prefixes, or "*". */
    events: text("events").array().notNull(),
    /** Signing secret, encrypted with a key derived from the auth secret. */
    secretCiphertext: text("secret_ciphertext").notNull(),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledReason: text("disabled_reason"),
    /** Deliveries that failed in a row (every retry used up); resets on success. */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  },
  (t) => [index("webhook_endpoint_workspace_idx").on(t.workspaceId)],
);

/** One event sent (or to be sent) to one endpoint, with its retry state. */
export const webhookDelivery = pgTable(
  "webhook_delivery",
  {
    id: text("id").primaryKey(),
    endpointId: text("endpoint_id")
      .notNull()
      .references(() => webhookEndpoint.id, { onDelete: "cascade" }),
    /** The event's id: the `webhook-id` header, the same on every retry. */
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** pending | succeeded | failed */
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    /** Claimed by a dispatcher until this time (crash-safe lease). */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    lastResponse: text("last_response"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("webhook_delivery_due_idx").on(t.status, t.nextAttemptAt),
    index("webhook_delivery_endpoint_idx").on(t.endpointId, t.createdAt.desc(), t.id),
  ],
);

/** A background transcription (B2.1): queued, run by any API replica, result kept a while. */
export const transcriptionJob = pgTable(
  "transcription_job",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => organization.id, { onDelete: "cascade" }),
    /** `user:<id>:<workspace id>`, `key:<id>` or `local`: only this caller can see the job. */
    owner: text("owner").notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    /** The calling principal (minus secrets), for history, usage and quotas when it runs. */
    principal: jsonb("principal").$type<Record<string, unknown>>().notNull(),
    /** queued | running | completed | failed | canceled */
    status: text("status").notNull().default("queued"),
    options: jsonb("options").$type<Record<string, unknown>>().notNull(),
    filename: text("filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    /** Claimed by a runner until this time (crash-safe lease); also the retry back-off. */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    claim: text("claim"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    error: text("error"),
    historyItemId: text("history_item_id"),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("transcription_job_due_idx").on(t.status, t.createdAt),
    index("transcription_job_owner_idx").on(t.owner, t.createdAt.desc()),
    index("transcription_job_expires_idx").on(t.expiresAt),
  ],
);
