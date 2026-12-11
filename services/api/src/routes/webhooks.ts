// SPDX-License-Identifier: AGPL-3.0-or-later
// Managing webhook endpoints and inspecting their deliveries.
import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { decodeCursor, encodeCursor } from "../audit/log.js";
import { NEEDS } from "../auth/permissions.js";
import type { Db } from "../db/client.js";
import { currentWorkspace, HttpError } from "../lib/workspace-access.js";
import {
  type Delivery,
  type Endpoint,
  EVENT_TYPES,
  RETRY_SCHEDULE_S,
  type WebhookService,
} from "../webhooks/service.js";
import { UnsafeUrlError } from "../webhooks/url-guard.js";

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const EventName = z
  .string()
  .trim()
  .regex(
    /^(\*|[a-z_]+(\.[a-z_]+)*(\.\*)?)$/,
    "an event type such as speech.generated, audit.* or *",
  )
  .max(100);

const EndpointOut = z.object({
  id: z.string(),
  url: z.string(),
  description: z.string().nullable(),
  events: z.array(z.string()),
  enabled: z.boolean(),
  disabled_reason: z.string().nullable(),
  consecutive_failures: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});

const DeliveryOut = z.object({
  id: z.string(),
  event_id: z.string(),
  event_type: z.string(),
  status: z.enum(["pending", "succeeded", "failed"]),
  attempts: z.number().int(),
  next_attempt_at: z.iso.datetime().nullable(),
  last_status_code: z.number().int().nullable(),
  last_error: z.string().nullable(),
  last_response: z.string().nullable(),
  delivered_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  payload: z.record(z.string(), z.unknown()),
});

const endpointOut = (e: Endpoint) => ({
  id: e.id,
  url: e.url,
  description: e.description,
  events: e.events,
  enabled: !e.disabledAt,
  disabled_reason: e.disabledReason,
  consecutive_failures: e.consecutiveFailures,
  created_at: e.createdAt.toISOString(),
  updated_at: e.updatedAt.toISOString(),
});

const deliveryOut = (d: Delivery) => ({
  id: d.id,
  event_id: d.eventId,
  event_type: d.eventType,
  status: d.status as "pending" | "succeeded" | "failed",
  attempts: d.attempts,
  next_attempt_at: d.status === "pending" ? d.nextAttemptAt.toISOString() : null,
  last_status_code: d.lastStatusCode,
  last_error: d.lastError,
  last_response: d.lastResponse,
  delivered_at: iso(d.deliveredAt),
  created_at: d.createdAt.toISOString(),
  payload: d.payload,
});

const Id = z.object({ id: z.string().max(100) });

export const webhookRoutes =
  (db: Db, webhooks: WebhookService): FastifyPluginAsyncZod =>
  async (app) => {
    /** Owners and admins, or API keys with the `webhooks` scope (checked by route config). */
    async function workspaceOf(request: FastifyRequest): Promise<string> {
      return (await currentWorkspace(db, request, { admin: false, can: NEEDS.webhooks })).id;
    }

    async function endpointOf(request: FastifyRequest, id: string) {
      const workspaceId = await workspaceOf(request);
      const endpoint = await webhooks.get(workspaceId, id);
      if (!endpoint) throw new HttpError(404, "Webhook endpoint not found.");
      return { workspaceId, endpoint };
    }

    const guardUrl = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (error) {
        if (error instanceof UnsafeUrlError) {
          throw new HttpError(
            400,
            webhooks.allowPrivate
              ? error.message
              : `${error.message}. Set SWAR_WEBHOOK_ALLOW_PRIVATE=true to allow private addresses.`,
          );
        }
        throw error;
      }
    };

    const common = { config: { scope: "webhooks" as const } };
    const tags = ["webhooks"];

    app.get(
      "/v1/webhooks",
      {
        ...common,
        schema: {
          tags,
          summary: "List webhook endpoints",
          response: {
            200: z.object({
              data: z.array(EndpointOut),
              event_types: z.array(z.string()),
            }),
          },
        },
      },
      async (request) => {
        const rows = await webhooks.list(await workspaceOf(request));
        return { data: rows.map(endpointOut), event_types: [...EVENT_TYPES] };
      },
    );

    app.post(
      "/v1/webhooks",
      {
        ...common,
        schema: {
          tags,
          summary: "Add a webhook endpoint (the signing secret is returned only once)",
          description:
            "Events are POSTed as JSON `{type, timestamp, data}` and signed in the Standard " +
            "Webhooks format (`webhook-id`, `webhook-timestamp`, `webhook-signature`). Failed " +
            `deliveries are retried ${RETRY_SCHEDULE_S.length - 1} times over about a day.`,
          body: z.object({
            url: z.url().max(2000),
            description: z.string().trim().max(200).optional(),
            events: z.array(EventName).min(1).max(50),
          }),
          response: { 201: EndpointOut.extend({ secret: z.string() }) },
        },
      },
      async (request, reply) => {
        const workspaceId = await workspaceOf(request);
        const body = request.body;
        const { endpoint, secret } = await guardUrl(() =>
          webhooks.create({
            workspaceId,
            url: body.url,
            description: body.description || null,
            events: [...new Set(body.events)],
            createdBy: request.principal.kind === "user" ? request.principal.userId : null,
          }),
        );
        await request.audit("webhook.created", {
          workspaceId,
          target: { type: "webhook", id: endpoint.id },
          metadata: { url: endpoint.url, events: endpoint.events },
        });
        return reply.status(201).send({ ...endpointOut(endpoint), secret });
      },
    );

    app.get(
      "/v1/webhooks/:id",
      {
        ...common,
        schema: {
          tags,
          summary: "Get a webhook endpoint",
          params: Id,
          response: { 200: EndpointOut },
        },
      },
      async (request) => endpointOut((await endpointOf(request, request.params.id)).endpoint),
    );

    app.patch(
      "/v1/webhooks/:id",
      {
        ...common,
        schema: {
          tags,
          summary: "Change a webhook endpoint, or enable or disable it",
          params: Id,
          body: z.object({
            url: z.url().max(2000).optional(),
            description: z.string().trim().max(200).nullable().optional(),
            events: z.array(EventName).min(1).max(50).optional(),
            enabled: z.boolean().optional(),
          }),
          response: { 200: EndpointOut },
        },
      },
      async (request) => {
        const { workspaceId, endpoint } = await endpointOf(request, request.params.id);
        const b = request.body;
        const updated = await guardUrl(() =>
          webhooks.update(endpoint, {
            ...(b.url !== undefined ? { url: b.url } : {}),
            ...(b.description !== undefined ? { description: b.description || null } : {}),
            ...(b.events !== undefined ? { events: [...new Set(b.events)] } : {}),
            ...(b.enabled !== undefined ? { enabled: b.enabled } : {}),
          }),
        );
        await request.audit(
          b.enabled === false
            ? "webhook.disabled"
            : b.enabled
              ? "webhook.enabled"
              : "webhook.updated",
          {
            workspaceId,
            target: { type: "webhook", id: endpoint.id },
            metadata: { url: updated.url, events: updated.events },
          },
        );
        return endpointOut(updated);
      },
    );

    app.delete(
      "/v1/webhooks/:id",
      { ...common, schema: { tags, summary: "Delete a webhook endpoint", params: Id } },
      async (request, reply) => {
        const { workspaceId, endpoint } = await endpointOf(request, request.params.id);
        await webhooks.remove(endpoint);
        await request.audit("webhook.deleted", {
          workspaceId,
          target: { type: "webhook", id: endpoint.id },
          metadata: { url: endpoint.url },
        });
        return reply.status(204).send();
      },
    );

    app.post(
      "/v1/webhooks/:id/rotate-secret",
      {
        ...common,
        schema: {
          tags,
          summary: "Replace the signing secret (returned only once)",
          params: Id,
          response: { 200: z.object({ secret: z.string() }) },
        },
      },
      async (request) => {
        const { workspaceId, endpoint } = await endpointOf(request, request.params.id);
        const secret = await webhooks.rotateSecret(endpoint);
        await request.audit("webhook.secret_rotated", {
          workspaceId,
          target: { type: "webhook", id: endpoint.id },
          metadata: { url: endpoint.url },
        });
        return { secret };
      },
    );

    app.post(
      "/v1/webhooks/:id/test",
      {
        ...common,
        schema: {
          tags,
          summary: "Send a webhook.test event now and return the outcome",
          params: Id,
          response: { 200: DeliveryOut },
        },
      },
      async (request) => {
        const { endpoint } = await endpointOf(request, request.params.id);
        return deliveryOut(await webhooks.sendTest(endpoint));
      },
    );

    app.get(
      "/v1/webhooks/:id/deliveries",
      {
        ...common,
        schema: {
          tags,
          summary: "Recent deliveries to an endpoint, newest first",
          params: Id,
          querystring: z.object({
            status: z.enum(["pending", "succeeded", "failed"]).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(25),
            cursor: z.string().max(300).optional(),
          }),
          response: {
            200: z.object({ data: z.array(DeliveryOut), next_cursor: z.string().nullable() }),
          },
        },
      },
      async (request) => {
        const { endpoint } = await endpointOf(request, request.params.id);
        const q = request.query;
        const before = q.cursor ? decodeCursor(q.cursor) : null;
        if (q.cursor && !before) throw new HttpError(400, "Invalid cursor.");
        const rows = await webhooks.listDeliveries(endpoint.id, {
          limit: q.limit + 1,
          before,
          ...(q.status ? { status: q.status } : {}),
        });
        const page = rows.slice(0, q.limit);
        const last = page.at(-1);
        return {
          data: page.map(deliveryOut),
          next_cursor:
            rows.length > q.limit && last
              ? encodeCursor({ created_at: last.createdAt.toISOString(), id: last.id })
              : null,
        };
      },
    );

    app.post(
      "/v1/webhooks/:id/deliveries/:delivery_id/retry",
      {
        ...common,
        schema: {
          tags,
          summary: "Send a delivery again now (same event id)",
          params: Id.extend({ delivery_id: z.string().max(100) }),
          response: { 200: DeliveryOut },
        },
      },
      async (request) => {
        const { endpoint } = await endpointOf(request, request.params.id);
        const delivery = await webhooks.getDelivery(endpoint.id, request.params.delivery_id);
        if (!delivery) throw new HttpError(404, "Delivery not found.");
        return deliveryOut(await webhooks.redeliver(delivery));
      },
    );
  };
