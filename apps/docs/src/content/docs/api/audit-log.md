---

title: Audit log
description: Who did what in a workspace, and how to send it to a SIEM.
---

OpenSwar keeps an append-only audit log in Postgres. It records security-relevant actions with:

- the actor (a user's email, an API key's name, or the instance operator);
- the client IP and user agent;
- the request id, which also appears in API logs and traces.

## What is recorded

| Action                                                                                        | When                                                                                   |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `auth.sign_up`, `auth.sign_in`                                                                | An account is created; a session starts                                                |
| `auth.sign_in_failed`                                                                         | A sign-in with a wrong email or password (instance level; the attempted email is kept) |
| `auth.two_factor_enabled`, `auth.two_factor_disabled`                                         | Two-step sign-in is turned on or off                                                   |
| `auth.passkey_added`, `auth.passkey_removed`                                                  | A passkey is added (with its name) or removed                                          |
| `sso.provider_created`, `sso.provider_updated`, `sso.provider_deleted`, `sso.domain_verified` | Workspace single sign-on providers change (with the domain and issuer)                 |
| `auth.session_revoked`, `auth.other_sessions_revoked`, `auth.all_sessions_revoked`            | Someone signed out a session, all their other sessions, or every session               |
| `api_key.created`, `api_key.revoked`                                                          | With the key's name, prefix and scopes, never its secret                               |
| `single_use_token.created`                                                                    | With the token type and expiry, never the token                                        |
| `member.added`, `member.removed`, `member.role_updated`                                       | With the member's email and the old and new role                                       |
| `invitation.created`, `invitation.accepted`, `invitation.cancelled`                           | With the invited email and role                                                        |
| `history.deleted`, `history.transcript_updated`                                               | A saved generation is deleted or a transcript edited                                   |
| `pronunciation_dictionary.created` / `.imported` / `.updated` / `.deleted`                    | Pronunciation dictionary changes                                                       |
| `audit_log.exported`                                                                          | Someone exported the log                                                               |

Events are kept for `SWAR_AUDIT_RETENTION_DAYS` (default 365; `0` keeps them forever). There is no API to edit or delete them.

## Reading the log

`GET /v1/audit-log` returns events newest first, `limit` (1–200, default 50) per page, with `next_cursor` for the next page. Filters:

- `action`
- `actor_id`
- `from` (inclusive, ISO 8601)
- `to` (exclusive, ISO 8601)

Who can read it:

- **Workspace owners and admins**, signed in. The web app shows it on the **Workspace** page.
- **API keys with the `audit` scope**, for their own workspace. This is what a SIEM collector should use.
- **Instance API keys** (`SWAR_API_KEYS`), across all workspaces. Pass `workspace_id` for one workspace, or `workspace_id=instance` for events outside any workspace, such as failed sign-ins.

```sh
curl "http://localhost:8080/v1/audit-log?action=api_key.created&limit=20" \
  -H "Authorization: Bearer $SWAR_AUDIT_KEY"
```

## Exporting to a SIEM

`GET /v1/audit-log/export` streams every matching event:

- `format=jsonl` (the default) gives one JSON object per line, with the same fields as the list endpoint. Splunk, Elastic, Datadog and most collectors ingest it directly.
- `format=csv` gives a header row and RFC 4180 quoting. Cells that a spreadsheet would treat as formulas are prefixed with `'`.

It takes the same filters as the list endpoint. For incremental collection, poll with `from` set to the newest `created_at` you have already stored.

```sh
curl "http://localhost:8080/v1/audit-log/export?from=2026-12-01T00:00:00Z" \
  -H "Authorization: Bearer $SWAR_AUDIT_KEY" -o audit.jsonl
```

```ts
for await (const event of swar.auditLog.iterate({ action: "auth.sign_in" })) console.log(event);
const jsonl = await swar.auditLog.export({ from: "2026-12-01T00:00:00Z" });
```

```python
for event in swar.audit_log.iterate(from_="2026-12-01T00:00:00Z"):
    print(event["action"], event["actor"]["label"])
data = swar.audit_log.export(format="csv")
```

## Client addresses behind a proxy

Behind a reverse proxy, the API sees the proxy's address unless it trusts that proxy's `X-Forwarded-For` header. `SWAR_TRUST_PROXY` controls this. It accepts:

- `true`, to trust any proxy;
- a hop count;
- a list of addresses or CIDRs, or the names `loopback`, `linklocal` and `uniquelocal`.

Compose sets it to `1`. The web app appends each connection's address to `X-Forwarded-For`, and the API trusts that one hop, so an address a browser makes up is never taken as the client. Behind your own reverse proxy, you must set it to `2` so the address your proxy appends is used. Left at `1`, every visitor appears to come from the proxy, so they all share one sign-in rate limit. Your proxy must append, not pass the header through; nginx's `$proxy_add_x_forwarded_for` and Caddy's default both do. Don't trust private ranges such as `uniquelocal` in Compose: Docker's gateway is a private address, so the API would also trust whatever a client wrote in the header. Clients that call the API port directly from the host itself can still set the header; that port listens only on localhost.
