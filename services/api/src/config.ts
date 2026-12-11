// SPDX-License-Identifier: AGPL-3.0-or-later
import { z } from "zod";

const csv = z
  .string()
  .default("")
  .transform((v) =>
    v
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean),
  );

const ConfigSchema = z
  .object({
    host: z.string().default("0.0.0.0"),
    port: z.coerce.number().int().min(1).max(65535).default(8080),
    logLevel: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    workerAddress: z.string().default("127.0.0.1:50051"),
    /** Static bootstrap keys with full access (break-glass / single-user installs). */
    apiKeys: csv,
    databaseUrl: z.string().url().optional(),
    migrateOnStart: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    authSecret: z.string().min(32, "SWAR_AUTH_SECRET must be at least 32 characters").optional(),
    publicUrl: z.string().url().default("http://localhost:8080"),
    trustedOrigins: csv,
    /** WebAuthn relying party ID: the web app's host or a parent domain (default: SWAR_PUBLIC_URL's host). */
    passkeyRpId: z.string().optional(),
    /** Who may create an account: "invite" (the first account, then invited emails and SSO) or "open". */
    signup: z.enum(["invite", "open"]).default("invite"),
    maxUploadMb: z.coerce.number().int().min(1).max(10_240).default(500),
    /** Largest resumable upload (/v1/uploads), in MB. */
    resumableMaxMb: z.coerce.number().int().min(1).max(1_048_576).default(10_240),
    /** Unfinished or unused resumable uploads are deleted after this many hours. */
    uploadTtlHours: z.coerce.number().int().min(1).max(720).default(24),
    /** Where resumable uploads are kept; default: <dataDir>/uploads. Shared by all API replicas. */
    uploadDir: z.string().optional(),
    /** Background transcription jobs run at once on each API replica (0 = this one runs none). */
    transcriptionJobConcurrency: z.coerce.number().int().min(0).max(64).default(1),
    /** Finished transcription jobs (and their results) are deleted after this many hours. */
    transcriptionJobTtlHours: z.coerce.number().int().min(1).max(8_760).default(168),
    exposeDocs: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    /** Generated media goes to S3 when an endpoint or bucket is set, else to dataDir. */
    dataDir: z.string().default("./data"),
    s3Endpoint: z.string().url().optional(),
    s3Bucket: z.string().min(3).optional(),
    s3Region: z.string().default("us-east-1"),
    s3ForcePathStyle: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    /** Usage metering is enabled when a ClickHouse HTTP endpoint is set. */
    clickhouseUrl: z.string().url().optional(),
    clickhouseUser: z.string().default("default"),
    clickhousePassword: z.string().default(""),
    clickhouseDatabase: z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
      .default("swar"),
    usageRetentionDays: z.coerce.number().int().min(1).max(3650).default(400),
    /** Shares rate-limit, concurrency and quota counters across API replicas. */
    valkeyUrl: z.string().url().optional(),
    /** Requests per minute per API key or signed-in user; 0 = unlimited. */
    rateLimitRpm: z.coerce.number().int().min(0).default(600),
    /** Inference requests in flight per workspace; 0 = unlimited. */
    concurrencyLimit: z.coerce.number().int().min(0).default(8),
    /**
     * Inference requests this replica runs at once across all workspaces; the rest wait in a
     * queue that serves workspaces fairly. 0 = no queue.
     */
    inferenceCapacity: z.coerce.number().int().min(0).default(0),
    /** Longest a request waits for capacity before a 503. */
    queueTimeoutS: z.coerce.number().int().min(1).max(600).default(30),
    /** Requests one workspace may have waiting; more get a 503 at once. */
    queueMaxPerWorkspace: z.coerce.number().int().min(1).default(100),
    /** Monthly TTS characters per workspace; 0 = unlimited. */
    quotaTtsCharacters: z.coerce.number().int().min(0).default(0),
    /** Monthly STT audio seconds per workspace; 0 = unlimited. */
    quotaSttSeconds: z.coerce.number().int().min(0).default(0),
    /**
     * Proxies whose X-Forwarded-For to believe, so audit logs and rate limits see real client
     * addresses: "true" (any), a hop count, or addresses/CIDRs/"loopback,uniquelocal".
     */
    trustProxy: z
      .string()
      .optional()
      .transform((v): boolean | number | string[] => {
        const s = v?.trim() ?? "";
        if (!s || s === "false") return false;
        if (s === "true") return true;
        if (/^\d+$/.test(s)) return Number(s);
        return s
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      }),
    /** Days audit events are kept; 0 = forever. */
    auditRetentionDays: z.coerce.number().int().min(0).default(365),
    /** Lets webhooks reach loopback and private-network addresses (off: SSRF protection). */
    webhookAllowPrivate: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  })
  .refine((c) => !c.databaseUrl || c.authSecret, {
    message: "SWAR_AUTH_SECRET is required when SWAR_DATABASE_URL is set",
    path: ["authSecret"],
  });

export type Config = z.infer<typeof ConfigSchema>;

/** Reads SWAR_* environment variables; fails fast on invalid values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return ConfigSchema.parse({
    host: env.SWAR_API_HOST,
    port: env.SWAR_API_PORT,
    logLevel: env.SWAR_LOG_LEVEL,
    workerAddress: env.SWAR_WORKER_ADDRESS,
    apiKeys: env.SWAR_API_KEYS,
    databaseUrl: env.SWAR_DATABASE_URL || undefined,
    migrateOnStart: env.SWAR_DB_MIGRATE,
    authSecret: env.SWAR_AUTH_SECRET || undefined,
    publicUrl: env.SWAR_PUBLIC_URL,
    trustedOrigins: env.SWAR_TRUSTED_ORIGINS,
    passkeyRpId: env.SWAR_PASSKEY_RP_ID || undefined,
    signup: env.SWAR_SIGNUP || undefined,
    maxUploadMb: env.SWAR_MAX_UPLOAD_MB,
    resumableMaxMb: env.SWAR_RESUMABLE_MAX_MB || undefined,
    uploadTtlHours: env.SWAR_UPLOAD_TTL_HOURS || undefined,
    uploadDir: env.SWAR_UPLOAD_DIR || undefined,
    transcriptionJobConcurrency: env.SWAR_TRANSCRIPTION_JOB_CONCURRENCY || undefined,
    transcriptionJobTtlHours: env.SWAR_TRANSCRIPTION_JOB_TTL_HOURS || undefined,
    exposeDocs: env.SWAR_API_DOCS,
    dataDir: env.SWAR_DATA_DIR || undefined,
    s3Endpoint: env.SWAR_S3_ENDPOINT || undefined,
    s3Bucket: env.SWAR_S3_BUCKET || undefined,
    s3Region: env.SWAR_S3_REGION || undefined,
    s3ForcePathStyle: env.SWAR_S3_FORCE_PATH_STYLE || undefined,
    clickhouseUrl: env.SWAR_CLICKHOUSE_URL || undefined,
    clickhouseUser: env.SWAR_CLICKHOUSE_USER || undefined,
    clickhousePassword: env.SWAR_CLICKHOUSE_PASSWORD || undefined,
    clickhouseDatabase: env.SWAR_CLICKHOUSE_DATABASE || undefined,
    usageRetentionDays: env.SWAR_USAGE_RETENTION_DAYS || undefined,
    valkeyUrl: env.SWAR_VALKEY_URL || undefined,
    rateLimitRpm: env.SWAR_RATE_LIMIT_RPM || undefined,
    concurrencyLimit: env.SWAR_CONCURRENCY_LIMIT || undefined,
    inferenceCapacity: env.SWAR_INFERENCE_CAPACITY || undefined,
    queueTimeoutS: env.SWAR_QUEUE_TIMEOUT_S || undefined,
    queueMaxPerWorkspace: env.SWAR_QUEUE_MAX_PER_WORKSPACE || undefined,
    quotaTtsCharacters: env.SWAR_QUOTA_TTS_CHARACTERS || undefined,
    quotaSttSeconds: env.SWAR_QUOTA_STT_SECONDS || undefined,
    auditRetentionDays: env.SWAR_AUDIT_RETENTION_DAYS || undefined,
    webhookAllowPrivate: env.SWAR_WEBHOOK_ALLOW_PRIVATE || undefined,
    trustProxy: env.SWAR_TRUST_PROXY || undefined,
  });
}
