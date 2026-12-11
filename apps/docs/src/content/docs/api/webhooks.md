---

title: Webhooks
description: Get signed events at your own endpoint as things happen, including the audit log for a SIEM.
---

OpenSwar can POST events to HTTPS endpoints you register. Each workspace manages its own endpoints in **Developers → Webhooks**, or through the API.

Deliveries are:

- signed in the [Standard Webhooks](https://www.standardwebhooks.com) format, so existing verification libraries work;
- queued in Postgres and retried for about a day when your endpoint fails;
- sent only to public addresses unless the operator allows private ones.

## Events

| Type                          | When                                                                                   | `data`                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `speech.generated`            | Generated speech is saved to history (requests with `store: true`)                     | `id` (history item), `model`, `voice_id`, `text`, `characters`, `format`, `size_bytes`, `api_key_id` |
| `transcription.completed`     | A transcript is saved to history                                                       | `id`, `model`, `text`, `language`, `duration`, `filename`, `format`, `api_key_id`                    |
| `transcription.job.completed` | A [background transcription](/api/uploads/#3-or-transcribe-in-the-background) finished | `id` (job), `task`, `model`, `filename`, `text`, `language`, `duration`, `history_item_id`           |
| `transcription.job.failed`    | A background transcription failed                                                      | `id`, `task`, `model`, `filename`, `error`                                                           |
| `audit.<action>`              | Every [audit log](/api/audit-log/) event of the workspace                              | The audit event, exactly as `GET /v1/audit-log` returns it                                           |
| `webhook.test`                | You press **Send test** or call `POST /v1/webhooks/{id}/test`                          | `endpoint_id`, `message`                                                                             |

Subscribe to exact types, to every audit event with `audit.*`, or to everything with `*`. Test events always reach the endpoint being tested.

The body is JSON:

```json
{
  "type": "audit.api_key.created",
  "timestamp": "2026-12-06T10:15:00.000Z",
  "data": {
    "action": "api_key.created",
    "actor": { "type": "user", "label": "ravi@example.com" },
    "…": "…"
  }
}
```

### Streaming the audit log to a SIEM

Subscribe an endpoint to `audit.*` to get each audit event within seconds, instead of polling `GET /v1/audit-log`. Use the [export](/api/audit-log/) for backfills, and the `id` field to drop duplicates.

## Verifying signatures

Every request carries three headers:

| Header              | Value                                                                       |
| ------------------- | --------------------------------------------------------------------------- |
| `webhook-id`        | The event id. It is the same on every retry, so use it to ignore duplicates |
| `webhook-timestamp` | Unix seconds when this attempt was sent                                     |
| `webhook-signature` | `v1,<base64 HMAC-SHA256>`; several space-separated values may appear        |

The signature is an HMAC-SHA256 of `{webhook-id}.{webhook-timestamp}.{raw body}`. The key is the base64 part of your `whsec_…` secret. Refuse messages whose timestamp is more than five minutes away from your clock. Always verify against the raw body bytes, not re-serialised JSON.

The SDKs do this for you:

```ts
import { verifyWebhook } from "@swar/sdk";

app.post("/webhooks/swar", async (req, res) => {
  const event = await verifyWebhook(process.env.SWAR_WEBHOOK_SECRET!, req.headers, req.rawBody);
  // event.type, event.data
  res.sendStatus(204);
});
```

```python
from swar import verify_webhook, WebhookVerificationError

event = verify_webhook(secret, request.headers, request.get_data())
```

Both raise an error when the signature, timestamp or headers are wrong.

## Retries and failures

Any `2xx` response within 15 seconds counts as delivered; anything else (including redirects) is a failure. Failed deliveries are retried after 5 seconds, 5 minutes, 30 minutes, 2 hours, 5 hours, 10 hours and 10 hours — 8 attempts in all.

When 15 deliveries in a row have used up every retry, the endpoint is disabled. The reason appears on the Developers page. Enable it again with the page or `PATCH /v1/webhooks/{id}` `{"enabled": true}`, which resets the count.

You can resend any delivery (same event id) with `POST /v1/webhooks/{id}/deliveries/{delivery_id}/retry`. Finished deliveries are kept for 30 days.

## Managing endpoints

Workspace owners and admins can manage endpoints, as can API keys with the `webhooks` scope.

| Method and path                                 | What it does                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------------- |
| `GET /v1/webhooks`                              | List endpoints and the event types on offer                             |
| `POST /v1/webhooks`                             | Add one: `url`, `events`, optional `description`. Returns `secret` once |
| `GET`, `PATCH`, `DELETE /v1/webhooks/{id}`      | Read, change (`url`, `events`, `description`, `enabled`), delete        |
| `POST /v1/webhooks/{id}/rotate-secret`          | New signing secret, used from the next attempt                          |
| `POST /v1/webhooks/{id}/test`                   | Send `webhook.test` now and return the outcome                          |
| `GET /v1/webhooks/{id}/deliveries`              | Recent deliveries (`status`, `limit`, `cursor`)                         |
| `POST /v1/webhooks/{id}/deliveries/{did}/retry` | Send a delivery again now                                               |

Changes to endpoints are recorded in the audit log as `webhook.created`, `webhook.updated`, `webhook.enabled`, `webhook.disabled`, `webhook.secret_rotated` and `webhook.deleted`.

## Security

- Signing secrets are encrypted at rest with a key derived from `SWAR_AUTH_SECRET`. Changing that secret makes existing endpoints undeliverable; rotate their secrets afterwards.
- To stop endpoints from reaching the instance's own network (SSRF), OpenSwar refuses URLs that point to loopback, private, link-local (including cloud metadata), CGNAT and multicast addresses. The check runs after DNS resolution on every attempt, so a name that later resolves somewhere private is refused too. Redirects are not followed.
- Operators who need private endpoints (for example a SIEM collector on the same network) can set `SWAR_WEBHOOK_ALLOW_PRIVATE=true`.
