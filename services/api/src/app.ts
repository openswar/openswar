// SPDX-License-Identifier: AGPL-3.0-or-later
import { join } from "node:path";
import multipart from "@fastify/multipart";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { AuditLog } from "./audit/log.js";
import { createAuth } from "./auth/auth.js";
import { type Principal, principalPlugin } from "./auth/principal.js";
import { stillAllowed } from "./auth/still-allowed.js";
import type { Config } from "./config.js";
import type { Database } from "./db/client.js";
import { HistoryRecorder, type SavedGeneration } from "./history/recorder.js";
import { type InferenceClient, InferenceError } from "./inference/client.js";
import { PronunciationStore } from "./lib/pronunciation-store.js";
import { FairQueue } from "./limits/fair-queue.js";
import { WorkspaceLimitStore } from "./limits/overrides.js";
import { limitsPlugin } from "./limits/plugin.js";
import { type LimitStore, MemoryLimitStore } from "./limits/store.js";
import { PolicyStore } from "./policy/store.js";
import { PrivacyStore } from "./privacy/store.js";
import { adminRoutes } from "./routes/admin.js";
import { alignmentRoutes } from "./routes/alignment.js";
import { audioRoutes } from "./routes/audio.js";
import { auditPlugin, auditRoutes } from "./routes/audit.js";
import { authRoutes } from "./routes/auth.js";
import { groupRoutes } from "./routes/groups.js";
import { healthRoutes } from "./routes/health.js";
import { historyRoutes } from "./routes/history.js";
import { limitsRoutes } from "./routes/limits.js";
import { meRoutes } from "./routes/me.js";
import { modelRoutes } from "./routes/models.js";
import { policyRoutes } from "./routes/policy.js";
import { privacyRoutes } from "./routes/privacy.js";
import { pronunciationRoutes } from "./routes/pronunciation.js";
import { roleRoutes } from "./routes/roles.js";
import { serviceAccountRoutes } from "./routes/service-accounts.js";
import { speechStreamRoutes } from "./routes/speech-stream.js";
import { textRoutes } from "./routes/text.js";
import { tokenRoutes } from "./routes/tokens.js";
import { type TranscriptionJobs, transcriptionJobRoutes } from "./routes/transcription-jobs.js";
import { uploadRoutes } from "./routes/uploads.js";
import { usageRoutes } from "./routes/usage.js";
import { voiceRoutes } from "./routes/voices.js";
import { webhookRoutes } from "./routes/webhooks.js";
import { whoamiRoutes } from "./routes/whoami.js";
import { workspaceRoutes } from "./routes/workspace.js";
import type { BlobStore } from "./storage/blob-store.js";
import { MemoryJobStore, PostgresJobStore } from "./transcription/jobs.js";
import { JobRunner } from "./transcription/runner.js";
import { UploadStore } from "./uploads/store.js";
import { UsageMeter, usageOwner, usagePlugin } from "./usage/meter.js";
import type { UsageStore } from "./usage/store.js";
import { WebhookService } from "./webhooks/service.js";

export const API_VERSION = "0.0.1";

/** Forwards a saved history item as `speech.generated` or `transcription.completed`. */
function emitGeneration(webhooks: WebhookService, item: SavedGeneration) {
  const { input } = item;
  const common = {
    id: item.id,
    model: input.model,
    engine_id: input.engineId,
    api_key_id: item.apiKeyId,
    user_id: item.createdBy,
    text: input.text,
    format: input.format,
    size_bytes: item.sizeBytes,
    created_at: new Date().toISOString(),
  };
  if (input.kind === "tts") {
    return webhooks.emit(item.workspaceId, "speech.generated", {
      ...common,
      voice_id: input.voiceId,
      characters: input.text.length,
    });
  }
  const r = item.result ?? {};
  return webhooks.emit(item.workspaceId, "transcription.completed", {
    ...common,
    filename: (input.settings.filename as string | undefined) ?? null,
    language: r.language ?? null,
    duration: r.duration ?? null,
  });
}

/** Background transcription: the queue (Postgres, or memory in local mode) and its runner. */
function transcriptionJobs(
  app: FastifyInstance,
  config: Config,
  deps: Deps,
  uploads: UploadStore,
  history: HistoryRecorder | undefined,
  meter: UsageMeter | undefined,
  webhooks: WebhookService | undefined,
): TranscriptionJobs {
  const db = deps.database?.db;
  const store = db ? new PostgresJobStore(db) : new MemoryJobStore();
  const ttlMs = config.transcriptionJobTtlHours * 3_600_000;
  const runner = new JobRunner({
    store,
    dir: join(uploads.dir, "jobs"),
    inference: deps.inference,
    history,
    log: app.log.child({ component: "transcription-jobs" }),
    concurrency: config.transcriptionJobConcurrency,
    resultTtlMs: ttlMs,
    ...(deps.jobPollMs !== undefined ? { pollMs: deps.jobPollMs } : {}),
    allowed: (principal) => stillAllowed(db ?? undefined, principal),
    onUsage: (job, transcript, latencyMs) => {
      const principal = job.principal as unknown as Principal;
      app.limits?.consume(principal, "stt", 0, transcript.duration);
      const owner = usageOwner(principal);
      if (!meter || !owner) return;
      meter.store.record({
        id: job.id,
        ts: new Date(Date.now() - latencyMs),
        ...owner,
        kind: "stt",
        model: job.options.model,
        engineId: job.options.engineId,
        characters: transcript.text.length,
        audioSeconds: transcript.duration,
        status: 200,
        latencyMs,
      });
    },
    ...(webhooks
      ? {
          onEvent: (job, type, data) => {
            if (job.workspaceId) void webhooks.emit(job.workspaceId, type, data);
          },
        }
      : {}),
  });
  let timer: NodeJS.Timeout | undefined;
  const sweep = () =>
    void runner
      .sweep()
      .then((n) => void (n && app.log.info({ removed: n }, "deleted expired transcription jobs")))
      .catch((error) => app.log.error({ err: error }, "transcription job cleanup failed"));
  app.addHook("onReady", async () => {
    runner.start();
    sweep();
    timer = setInterval(sweep, 3_600_000);
    timer.unref();
  });
  app.addHook("onClose", async () => {
    clearInterval(timer);
    await runner.stop();
  });
  return { store, runner, queueTtlMs: ttlMs, resultTtlMs: ttlMs };
}

/** Runs `job` at start-up and then daily. */
function daily(app: FastifyInstance, job: () => Promise<void>) {
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onReady", async () => {
    void job();
    timer = setInterval(() => void job(), 86_400_000);
    timer.unref();
  });
  app.addHook("onClose", async () => clearInterval(timer));
}

/** Deletes audit events past the retention period at start-up and then daily. */
function pruneAuditLog(app: FastifyInstance, log: AuditLog, days: number) {
  const run = () =>
    log
      .prune(new Date(Date.now() - days * 86_400_000))
      .then((n) => n && app.log.info({ removed: n }, "pruned audit events"))
      .catch((error) => app.log.error({ err: error }, "audit log pruning failed"));
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onReady", async () => {
    void run();
    timer = setInterval(run, 86_400_000);
    timer.unref();
  });
  app.addHook("onClose", async () => clearInterval(timer));
}

/** Hides credentials passed in the query string (WebSocket upgrades) from logs. */
export function redactUrl(url: string): string {
  return url.replace(/([?&]api_key=)[^&#]*/gi, "$1[redacted]");
}

/** RFC 9457 problem details. Every error the API returns uses this shape. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  errors?: unknown;
}

export interface Deps {
  inference: InferenceClient;
  /** Absent in local single-user mode (no accounts, workspaces or DB-backed keys). */
  database?: Database;
  /** Where generated media is kept; history is enabled when both this and a database exist. */
  blobStore?: BlobStore;
  /** Where usage events go; metering is off without it. */
  usageStore?: UsageStore;
  /** Counters for rate limits and quotas; in-memory (single instance) when absent. */
  limitStore?: LimitStore;
  /** How often open streams re-check the caller's access (default one minute). */
  accessRecheckMs?: number;
  /** Webhook dispatcher poll interval; 0 = only dispatch when events are queued (tests). */
  webhookPollMs?: number;
  /** Transcription job poll interval; 0 = only run jobs when one is queued here (tests). */
  jobPollMs?: number;
}

declare module "fastify" {
  interface FastifyInstance {
    /** Present when accounts are enabled. */
    webhooks?: WebhookService;
  }
}

export async function buildApp(config: Config, deps: Deps): Promise<FastifyInstance> {
  const trust = config.trustProxy;
  const app = Fastify({
    logger:
      config.logLevel === "silent"
        ? false
        : {
            level: config.logLevel,
            serializers: {
              req: (req) => ({
                method: req.method,
                url: redactUrl(req.url),
                host: req.host,
                remoteAddress: req.ip,
                remotePort: req.socket?.remotePort ?? 0,
              }),
            },
          },
    genReqId: () => crypto.randomUUID(),
    // A hop count trusts that many proxies nearest to the API.
    trustProxy: typeof trust === "number" ? (_address: string, hop: number) => hop < trust : trust,
  }).withTypeProvider<ZodTypeProvider>();

  // Browsers must never guess a response's type: an upload served as audio must not be
  // sniffed into HTML on this origin.
  app.addHook("onSend", async (_request, reply) => {
    reply.header("x-content-type-options", "nosniff");
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((error, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const problem: Problem = {
        type: "https://swar.dev/problems/validation",
        title: "Request validation failed",
        status: 400,
        errors: error.validation,
      };
      return reply.status(400).type("application/problem+json").send(problem);
    }
    if (error instanceof InferenceError) {
      const status = error.httpStatus;
      if (status >= 500) request.log.error(error);
      const problem: Problem = {
        type: "https://swar.dev/problems/inference",
        title: status >= 500 ? "Inference backend error" : "Inference request rejected",
        status,
        detail: error.message,
      };
      return reply.status(status).type("application/problem+json").send(problem);
    }
    const status =
      typeof error === "object" && error !== null && "statusCode" in error
        ? Number(error.statusCode)
        : 500;
    if (status >= 500) request.log.error(error);
    const problem: Problem = {
      type: "about:blank",
      title: status >= 500 ? "Internal Server Error" : "Request failed",
      status,
      ...(status < 500 && error instanceof Error ? { detail: error.message } : {}),
    };
    return reply.status(status).type("application/problem+json").send(problem);
  });

  app.setNotFoundHandler((request, reply) => {
    const problem: Problem = {
      type: "about:blank",
      title: "Not Found",
      status: 404,
      detail: `No route for ${request.method} ${request.url}`,
    };
    return reply.status(404).type("application/problem+json").send(problem);
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "OpenSwar API",
        version: API_VERSION,
        license: { name: "AGPL-3.0-or-later", identifier: "AGPL-3.0-or-later" },
      },
      components: {
        securitySchemes: { apiKey: { type: "apiKey", in: "header", name: "x-api-key" } },
      },
    },
    transform: jsonSchemaTransform,
  });
  if (config.exposeDocs) await app.register(swaggerUi, { routePrefix: "/docs" });

  await app.register(multipart, {
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 32 },
  });
  const db = deps.database?.db;
  const audit = db ? new AuditLog(db) : undefined;
  const webhooks =
    db && config.authSecret
      ? new WebhookService(db, {
          authSecret: config.authSecret,
          allowPrivate: config.webhookAllowPrivate,
          log: app.log,
          ...(deps.webhookPollMs !== undefined ? { pollMs: deps.webhookPollMs } : {}),
        })
      : undefined;
  if (webhooks && audit) {
    audit.onWrite((record) => {
      if (record.workspace_id) {
        void webhooks.emit(record.workspace_id, `audit.${record.action}`, { ...record });
      }
    });
  }
  const auth =
    db && config.authSecret
      ? createAuth({
          db,
          secret: config.authSecret,
          baseURL: config.publicUrl,
          trustedOrigins: [config.publicUrl, ...config.trustedOrigins],
          ...(config.passkeyRpId ? { passkeyRpId: config.passkeyRpId } : {}),
          signup: config.signup,
          ...(audit ? { audit } : {}),
        })
      : undefined;
  const limitStore = deps.limitStore ?? new MemoryLimitStore();
  await app.register(principalPlugin, {
    tokens: limitStore,
    staticKeys: config.apiKeys,
    publicPrefixes: ["/docs"],
    ...(db ? { db } : {}),
    ...(auth ? { auth } : {}),
  });
  await app.register(auditPlugin, audit ? { log: audit } : {});
  const meter = deps.usageStore ? new UsageMeter(deps.usageStore) : undefined;
  await app.register(usagePlugin, meter ? { meter } : {});
  const workspaceLimitStore = db ? new WorkspaceLimitStore(db) : undefined;
  const queue = config.inferenceCapacity
    ? new FairQueue({
        capacity: config.inferenceCapacity,
        maxWaitMs: config.queueTimeoutS * 1000,
        maxQueuedPerGroup: config.queueMaxPerWorkspace,
      })
    : undefined;
  await app.register(limitsPlugin, {
    store: limitStore,
    ...(workspaceLimitStore
      ? { workspaceLimits: (ws: string) => workspaceLimitStore.get(ws) }
      : {}),
    requestsPerMinute: config.rateLimitRpm,
    concurrency: config.concurrencyLimit,
    quotas: { ttsCharacters: config.quotaTtsCharacters, sttSeconds: config.quotaSttSeconds },
    ...(deps.usageStore ? { usageStore: deps.usageStore } : {}),
    ...(queue ? { queue } : {}),
  });
  await app.register(limitsRoutes);
  await app.register(healthRoutes);
  await app.register(whoamiRoutes(limitStore));
  await app.register(tokenRoutes(limitStore));
  await app.register(modelRoutes(deps.inference));
  await app.register(voiceRoutes(deps.inference));
  const privacy = db ? new PrivacyStore(db, deps.blobStore) : undefined;
  const policy = db ? new PolicyStore(db) : undefined;
  const history =
    db && deps.blobStore
      ? new HistoryRecorder(
          db,
          deps.blobStore,
          webhooks ? (item) => void emitGeneration(webhooks, item) : undefined,
          privacy,
          policy,
        )
      : undefined;
  if (privacy) {
    daily(app, () =>
      privacy
        .prune()
        .then((n) => void (n && app.log.info({ removed: n }, "pruned history past retention")))
        .catch((error) => app.log.error({ err: error }, "history pruning failed")),
    );
  }
  const pronunciation = db ? new PronunciationStore(db) : undefined;
  const uploads = new UploadStore(
    config.uploadDir ?? join(config.dataDir, "uploads"),
    config.resumableMaxMb * 1024 * 1024,
    config.uploadTtlHours * 3_600_000,
  );
  await app.register(uploadRoutes(uploads));
  {
    let timer: NodeJS.Timeout | undefined;
    const prune = () =>
      void uploads
        .prune()
        .then((n) => void (n && app.log.info({ removed: n }, "deleted expired uploads")))
        .catch((error) => app.log.error({ err: error }, "upload cleanup failed"));
    app.addHook("onReady", async () => {
      prune();
      timer = setInterval(prune, 3_600_000);
      timer.unref();
    });
    app.addHook("onClose", async () => clearInterval(timer));
  }
  const jobs = transcriptionJobs(app, config, deps, uploads, history, meter, webhooks);
  await app.register(transcriptionJobRoutes(jobs));
  await app.register(audioRoutes(deps.inference, history, pronunciation, policy, uploads, jobs));
  await app.register(textRoutes(deps.inference));
  await app.register(alignmentRoutes(deps.inference, policy));
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  await app.register(
    speechStreamRoutes(deps.inference, meter, pronunciation, policy, deps.accessRecheckMs),
  );
  if (auth && db) {
    await app.register(authRoutes(auth, audit, limitStore));
    await app.register(workspaceRoutes(db));
    await app.register(serviceAccountRoutes(db));
    await app.register(roleRoutes(db));
    await app.register(groupRoutes(db));
    if (policy) await app.register(policyRoutes(db, policy));
    if (privacy) {
      await app.register(privacyRoutes(db, privacy, deps.usageStore));
      await app.register(meRoutes(db, privacy, deps.usageStore));
    }
    if (workspaceLimitStore) {
      await app.register(
        adminRoutes(db, workspaceLimitStore, queue ?? null, {
          requestsPerMinute: config.rateLimitRpm,
          concurrency: config.concurrencyLimit,
          ttsCharacters: config.quotaTtsCharacters,
          sttSeconds: config.quotaSttSeconds,
        }),
      );
    }
    if (audit) {
      await app.register(auditRoutes(db, audit));
      if (config.auditRetentionDays > 0) pruneAuditLog(app, audit, config.auditRetentionDays);
    }
    if (deps.blobStore) await app.register(historyRoutes(db, deps.blobStore));
    if (deps.usageStore) await app.register(usageRoutes(db, deps.usageStore));
    if (pronunciation) await app.register(pronunciationRoutes(db, pronunciation));
    if (webhooks) {
      app.decorate("webhooks", webhooks);
      await app.register(webhookRoutes(db, webhooks));
      if (deps.webhookPollMs !== 0) app.addHook("onReady", async () => webhooks.start());
      app.addHook("onClose", async () => webhooks.stop());
    }
  }
  app.addHook("onClose", async () => deps.inference.close());
  return app;
}
