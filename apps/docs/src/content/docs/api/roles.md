---

title: Roles and permissions
description: Give workspace members only the access they need, with custom roles.
---

Every workspace member has a role. **Owner** and **admin** can manage everything except owner-only actions (exporting or deleting the workspace). **Member** can use the workspace but not change its settings. You can add **custom roles** that grant only the permissions you choose.

Manage roles under **Workspace → Members and roles**.

## Permissions

| Permission              | Allows                           |
| ----------------------- | -------------------------------- |
| `apiKey:manage`         | Create, list and revoke API keys |
| `serviceAccount:manage` | Manage service accounts          |
| `webhook:manage`        | Manage webhook endpoints         |
| `auditLog:read`         | Read and export the audit log    |
| `privacy:manage`        | Change history retention         |

A member can hold several roles (comma-separated); they get the union of their permissions. Exporting or deleting the workspace stays with the owner.

## Groups

A group is a named set of members with a role. Everyone in it gets that role's permissions on top of their own, so you can grant access to a team without changing each member. A group's role is `member` or a custom role, never `owner` or `admin`.

- `GET /v1/groups` lists groups with their members (any workspace member).
- `POST /v1/groups` with `{ "name": "Compliance", "role": "auditor", "member_ids": ["…"] }` creates one.
- `PUT /v1/groups/{id}` changes the name and role and replaces the member list.
- `DELETE /v1/groups/{id}` removes it; members lose what it gave them.

Changes need `group:manage` and appear in the audit log as `group.created`, `group.updated` and `group.deleted`.

## API

`GET /v1/roles` lists the permission catalogue and every role (built-in and custom) with its permissions and member count. Any workspace member can call it.

Creating, deleting and assigning roles uses the account endpoints:

- `POST /api/auth/organization/create-role` with `{ "role": "key-manager", "permission": { "apiKey": ["manage"] } }`
- `POST /api/auth/organization/delete-role` with `{ "roleName": "key-manager" }`. A role still assigned to members can't be deleted; move them first.
- `POST /api/auth/organization/update-member-role` with `{ "memberId": "…", "role": "key-manager" }`

Role names are 2 to 32 lowercase letters, digits, `-` or `_`, and can't reuse `owner`, `admin` or `member`.

API keys with the `workspace:read` scope or any other scope are limited by their scopes, not by roles; keys never perform admin actions.
