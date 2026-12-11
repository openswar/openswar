---

title: Workspace policy
description: Rules an admin sets for everyone in a workspace, such as approved engines and cloud history.
---

A workspace policy is a set of rules for every member and API key in the workspace. Edit it under **Workspace → Workspace policy**, or through the API. It needs the `policy:manage` permission (owners and admins have it).

| Field               | Default             | Enforced by |
| ------------------- | ------------------- | ----------- |
| `engine_allowlist`  | `null` (any engine) | The server  |
| `cloud_history`     | `true`              | The server  |
| `context_awareness` | `true`              | Clients     |
| `notes`             | `true`              | Clients     |
| `transforms`        | `true`              | Clients     |
| `mute`              | `true`              | Clients     |
| `app_blocklist`     | `[]`                | Clients     |
| `training_lock`     | `false`             | Clients     |

## Enforced by the server

**Engine allowlist.** When set, speech, transcription, translation, alignment and streaming requests must name an engine on the list. Otherwise they fail with `403`. OpenAI aliases such as `tts-1` stand for the server's default engine, which a list can't vouch for, so they are refused too. Name the engine instead, for example `kokoro-82m`.

**Cloud history.** When `false`, nothing is saved to history, as with zero retention. Existing items are not deleted; use [retention](/api/privacy/) for that.

## Honoured by clients

The other fields are switches that apps read when they start. Desktop dictation, for example, hides notes when `notes` is `false`, skips apps in `app_blocklist` (bundle ids or executable names), and does not offer training opt-in when `training_lock` is `true`. A modified client can ignore them; use the server-enforced fields when you need a guarantee.

## API

- `GET /v1/policy` returns the policy that applies to the caller. Any workspace member can read it, and so can keys with the `workspace:read` scope.
- `GET /v1/workspace/policy` returns the policy and when it last changed.
- `PUT /v1/workspace/policy` replaces the whole policy; omitted fields return to their defaults. Recorded as `workspace.policy_updated`, with the old and new policy.
