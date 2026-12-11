// SPDX-License-Identifier: AGPL-3.0-or-later
export interface Permission {
  resource: string;
  actions: string[];
}

export interface RoleInfo {
  name: string;
  builtin: boolean;
  permissions: Record<string, string[]>;
  members: number;
}

/** "apiKey:manage" keys for translation and form state. */
export const permKey = (resource: string, action: string) => `${resource}:${action}`;

export const BUILTIN = ["owner", "admin", "member"] as const;

/** Names Better Auth reserves or that would be confusing next to the built-in roles. */
export function validRoleName(name: string, existing: readonly string[]): string | null {
  const n = name.trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(n)) return null;
  return existing.includes(n) || (BUILTIN as readonly string[]).includes(n) ? null : n;
}

/** The permission map Better Auth expects, from the chosen "resource:action" keys. */
export function toPermission(chosen: ReadonlySet<string>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const key of [...chosen].sort()) {
    const [resource, action] = key.split(":");
    if (!resource || !action) continue;
    out[resource] = [...(out[resource] ?? []), action];
  }
  return out;
}

export const chosenOf = (permissions: Record<string, string[]>): Set<string> =>
  new Set(Object.entries(permissions).flatMap(([r, actions]) => actions.map((a) => permKey(r, a))));
