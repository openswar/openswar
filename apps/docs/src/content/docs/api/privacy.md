---

title: Data and privacy
description: Choose how long history is kept, export a workspace's data, or delete it.
---

Each workspace controls its own data under **Workspace → Data and privacy**, or through the API. Single-user installs without accounts keep their data on the machine and have none of these settings.

## History retention

History holds generated speech and transcripts, with their audio. By default it is kept until someone deletes it. Owners and admins can change that:

```sh
curl -X PUT "$SWAR/v1/workspace/privacy" -H "Authorization: Bearer $SWAR_KEY" \
  -H "Content-Type: application/json" -d '{"history_retention_days": 30}'
```

| `history_retention_days` | Effect                                                                         |
| ------------------------ | ------------------------------------------------------------------------------ |
| `null`                   | Keep history until it is deleted (the default)                                 |
| `0`                      | **Zero retention.** Nothing is stored, and existing history is deleted at once |
| `N` (1 to 3650)          | Delete items older than N days                                                 |

Items past the limit are deleted when you change the setting and then once a day, with their audio. With zero retention, speech and transcripts are still returned to the caller; they are just not saved, so they do not appear in History or in webhook events for saved items. Usage metering (counts, not content) and the audit log are separate and unaffected; the audit log has its own retention (`SWAR_AUDIT_RETENTION_DAYS`).

`GET /v1/workspace/privacy` shows the current setting. Changes are audited as `workspace.privacy_updated`.

## Export

`GET /v1/workspace/export` (owners, signed in) downloads one JSON file with the workspace, members, invitations, API keys and service accounts (never secrets or key hashes), webhooks (never signing secrets), pronunciation dictionaries, limits, history with text and transcripts, and the audit log. Stored audio is not in the file; fetch it from `/v1/history/{id}/audio`. Exports are audited as `workspace.exported`.

## Deleting a workspace

`DELETE /v1/workspace` (owners, signed in) permanently deletes the workspace: members' access, keys, service accounts, webhooks, dictionaries, history and its stored audio, and the workspace's audit log. The body must repeat the workspace slug as confirmation:

```sh
curl -X DELETE "$SWAR/v1/workspace" -H "Content-Type: application/json" \
  -d '{"confirm": "my-workspace"}'
```

One record, `workspace.deleted`, stays with the workspace's id, name and slug but no link to anything inside it, so operators can show the deletion happened. Metered usage events in ClickHouse are deleted too; if ClickHouse is unreachable at that moment the deletion still goes ahead, and the record says `usage_events_erased: false` so an operator can finish it. Export first if you need the data: deletion cannot be undone.

## Your own account

Anyone signed in can take their data or erase their account, under **Settings → Your data**:

- `GET /v1/me/export` downloads a JSON file with your profile, workspaces, personal API keys (no secrets), the history items you created and the audit events you caused.
- `DELETE /v1/me` with `{"confirm": "<your email>"}` deletes your account, sessions and personal API keys, and removes you from every workspace. A workspace where you are the only member is deleted with everything in it, as above. Service account keys belong to the workspace and keep working. Items you created in shared workspaces stay, no longer linked to you.

If you are the only owner of a workspace that still has other members, nothing is deleted and the API answers `409`: make someone else an owner or remove the members first, so a team is never left without an owner.
