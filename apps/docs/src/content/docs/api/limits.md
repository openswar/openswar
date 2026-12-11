---

title: Rate limits and quotas
description: Requests per minute, concurrent inference and monthly quotas per workspace.
---

Every workspace credential (API key or signed-in user) is subject to three limits. Single-user installs without accounts and static bootstrap keys (`SWAR_API_KEYS`) are never limited.

| Limit                  | Default   | Setting                     | Applies to                                                                        |
| ---------------------- | --------- | --------------------------- | --------------------------------------------------------------------------------- |
| Requests per minute    | 600       | `SWAR_RATE_LIMIT_RPM`       | Each API key, or each signed-in user, across all endpoints                        |
| Concurrent inference   | 8         | `SWAR_CONCURRENCY_LIMIT`    | Speech, transcription, translation and alignment requests in flight per workspace |
| Monthly TTS characters | unlimited | `SWAR_QUOTA_TTS_CHARACTERS` | Speech over HTTP and the speech stream, per workspace                             |
| Monthly STT seconds    | unlimited | `SWAR_QUOTA_STT_SECONDS`    | Transcription, translation, alignment and realtime transcription, per workspace   |

`0` turns a limit off. Quotas reset at the start of each month (UTC).

These are instance defaults. The operator can change them for one workspace, and workspace admins can cap single API keys; see below.

## Limits for one workspace (operators)

With an instance key from `SWAR_API_KEYS`, operators can give a workspace its own limits — a larger quota for a paying team, or a lower rate for a trial. Workspace members, including owners, cannot change their own limits. Nor can they make a fresh workspace to start over: each account gets one personal workspace at sign-up, and only the instance owner (the first account) can create more. That personal workspace has the default limits of its own, so a member who is capped in a team workspace can still use their personal one up to the defaults. To stop that, set the default quotas low (`SWAR_QUOTA_TTS_CHARACTERS`, `SWAR_QUOTA_STT_SECONDS`) and raise them per workspace.

```sh
curl -X PUT "$SWAR/v1/admin/workspaces/$WORKSPACE_ID/limits" \
  -H "Authorization: Bearer $SWAR_OPERATOR_KEY" -H "Content-Type: application/json" \
  -d '{"requests_per_minute": 1200, "tts_characters": 0, "stt_seconds": 36000, "note": "Pilot"}'
```

Each field is `null` or left out (use the instance default), `0` (unlimited) or a number. A `PUT` replaces every override; `DELETE` on the same path returns the workspace to the defaults. `GET` shows the defaults, the overrides and the effective limits with this month's usage, and `GET /v1/admin/workspaces?q=` lists workspaces with their overrides.

Changes apply at once on the replica that handled them and within 30 seconds on others. They are recorded in the workspace's audit log as `workspace.limits_updated` and `workspace.limits_reset`.

## Limits for one API key

Owners and admins can cap an API key when creating it (Developers → API keys → **Add limits**) or later (**Limits** on the key, or `PATCH /v1/api-keys/{id}`):

```json
{ "limits": { "requests_per_minute": 30, "tts_characters": 10000, "stt_seconds": null } }
```

Caps apply on top of the workspace's limits, so they can only make a key stricter. Its rate limit is the lower of the two. Its monthly quotas count only that key's own usage, in addition to the workspace's quota. Use them for demo keys, contractors, or one noisy integration. `null` removes a cap.

## Fair queuing

The concurrency limit keeps one workspace from taking every worker. `SWAR_INFERENCE_CAPACITY` limits what one API replica runs at once across all workspaces (Docker Compose sets 16; `0`, the default elsewhere, turns the queue off). Set it to roughly what your workers can run at once.

Requests beyond the capacity wait instead of failing. When a slot frees, the workspace with the fewest requests running goes next, and requests from one workspace keep their order, so a workspace sending a large batch slows down rather than blocking everyone else.

| Setting                        | Default | Meaning                                                         |
| ------------------------------ | ------- | --------------------------------------------------------------- |
| `SWAR_INFERENCE_CAPACITY`      | 0 (off) | Inference requests running at once on this replica              |
| `SWAR_QUEUE_TIMEOUT_S`         | 30      | Longest wait before the API answers `503`                       |
| `SWAR_QUEUE_MAX_PER_WORKSPACE` | 100     | Requests one workspace may have waiting; more get `503` at once |

A response that waited carries `x-swar-queue-ms`. Operators can see what is running and waiting, by workspace, with `GET /v1/admin/queue`. WebSocket sessions (speech and realtime streams) do not queue.

## Responses

Every limited response carries OpenAI-style headers:

```http
x-ratelimit-limit-requests: 600
x-ratelimit-remaining-requests: 599
x-ratelimit-reset-requests: 42s
x-swar-quota-remaining: 9500
```

`x-swar-quota-remaining` is the smaller of what is left for the workspace and for the key.

When a limit is reached the API answers `429` with a `Retry-After` header and a problem body whose `type` says which one:

- `https://swar.dev/problems/rate_limited`: wait for the next minute.
- `https://swar.dev/problems/concurrency_limited`: retry after a running request finishes.
- `https://swar.dev/problems/quota_exceeded`: the workspace (or the key) has used its monthly allowance; `detail` says which.

The realtime transcription gateway refuses new sessions with `429` the same way.

When the instance is busy, a request that waited `SWAR_QUEUE_TIMEOUT_S` (or found its workspace's backlog full) gets `503` with `Retry-After` and `type` `https://swar.dev/problems/overloaded`. Retry it with backoff.

## Checking your limits

`GET /v1/limits` (scope `usage`) returns the calling workspace's limits and what it has used this month:

```json
{
  "requests_per_minute": 600,
  "concurrency": 8,
  "quotas": {
    "tts_characters": { "limit": 100000, "used": 5210, "resets_at": "2027-01-01T00:00:00.000Z" },
    "stt_seconds": { "limit": null, "used": 0, "resets_at": "2027-01-01T00:00:00.000Z" }
  },
  "overridden": false,
  "key": null
}
```

`overridden` is true when the operator set this workspace's limits. For an API key with caps, `key` holds its rate limit and its own quota usage.

The SDKs expose it as `swar.limits()`.

## Running several API replicas

Set `SWAR_VALKEY_URL` (Docker Compose does) so replicas share counters; without it each process counts on its own. With usage metering (ClickHouse), quota counters are re-read from metered usage every minute, so usage from every replica and the realtime gateway counts. A request is checked before it starts and charged when it finishes, so a burst of large requests can pass the quota by the size of the requests already in flight.

The fair queue is per replica: with several replicas behind a load balancer, the instance runs up to replicas × `SWAR_INFERENCE_CAPACITY` requests at once.
