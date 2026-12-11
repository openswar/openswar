---

title: API keys and service accounts
description: Personal keys, workspace-owned service accounts, scopes, and what happens when people leave.
---

Every API request carries a credential: a session cookie (the web app), an API key (`Authorization: Bearer swar_sk_…`), or a [single-use token](/api/realtime/) for browsers. Workspace owners and admins manage keys in **Developers → API keys**.

## Personal keys and service account keys

| Owner           | Acts for                  | Stops working when                                                               |
| --------------- | ------------------------- | -------------------------------------------------------------------------------- |
| You (personal)  | The member who created it | It is revoked or expires, or that member leaves or is removed from the workspace |
| Service account | The workspace             | It is revoked or expires, or the service account is disabled or deleted          |

Use personal keys for your own scripts and experiments. Use a **service account** for servers, CI and integrations, so they keep running when the person who set them up moves on.

When a member is removed, their personal keys are revoked and each revocation is recorded in the [audit log](/api/audit-log/) with `reason: "member_removed"`. A member who leaves on their own has their keys refused straight away; the key list shows them as **Creator left** until an admin revokes them.

## Scopes

A key has `*` (everything) or a list of scopes:

| Scope            | Allows                                                           |
| ---------------- | ---------------------------------------------------------------- |
| `audio`          | Speech, transcription, translation, isolation, alignment, tokens |
| `voices`         | Listing voices                                                   |
| `models:read`    | Listing models                                                   |
| `history`        | Reading and editing saved generations                            |
| `pronunciation`  | Pronunciation dictionaries                                       |
| `usage`          | Usage reports and the request log                                |
| `audit`          | Reading and exporting the audit log                              |
| `webhooks`       | Managing [webhook](/api/webhooks/) endpoints                     |
| `workspace:read` | Reading the workspace                                            |

A service account also has scopes. They are a ceiling for its keys: a key can only be created with scopes the account has, and a key created with `*` gets exactly the account's scopes. Narrowing the account's scopes later applies to its existing keys at once. `GET /v1/whoami` shows the effective scopes of any credential.

Keys and service accounts can only be managed by signed-in owners and admins, never with an API key.

## Per-key limits

A key can also have its own rate limit and monthly quotas, on top of the workspace's. See [Rate limits and quotas](/api/limits/#limits-for-one-api-key).

## API

| Method and path                    | What it does                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /v1/api-keys`                 | Active keys, with `service_account_id`, `created_by` and `status`; filter with `service_account_id`    |
| `POST /v1/api-keys`                | `name`, `scopes`, optional `expires_in_days`, `service_account_id` and `limits`. Returns `secret` once |
| `PATCH /v1/api-keys/{id}`          | Rename a key (`name`) or change its `limits`                                                           |
| `DELETE /v1/api-keys/{id}`         | Revoke a key                                                                                           |
| `GET`, `POST /v1/service-accounts` | List (with active key counts) or create: `name`, optional `description`, `scopes` (default `*`)        |
| `GET /v1/service-accounts/{id}`    | One service account                                                                                    |
| `PATCH /v1/service-accounts/{id}`  | Change `name`, `description`, `scopes`, or `enabled`                                                   |
| `DELETE /v1/service-accounts/{id}` | Delete it and revoke all its keys                                                                      |

`status` on a key is `active`, `creator_left` or `service_account_disabled`.

Actions taken with a service account key appear in the audit log as `Account name / Key name (swar_sk_ab…)`. Service account changes are recorded as `service_account.created`, `.updated`, `.enabled`, `.disabled` and `.deleted`.
