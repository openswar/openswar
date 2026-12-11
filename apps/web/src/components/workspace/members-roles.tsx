// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@swar/ui";
import { PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useState } from "react";
import { detail } from "@/components/developers/shared";
import { InviteForm } from "@/components/workspace/invite-form";
import { type Permission, permKey, type RoleInfo, toPermission, validRoleName } from "@/lib/roles";

interface Group {
  id: string;
  name: string;
  role: string;
  members: { user_id: string; email: string }[];
}

interface Member {
  id: string;
  userId: string;
  role: string;
  user: { email: string; name: string };
}

const post = (path: string, body: object) =>
  fetch(`/api/auth/organization/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export function MembersAndRoles() {
  const t = useTranslations("rolesPanel");
  const nameId = useId();
  const [roles, setRoles] = useState<RoleInfo[]>([]);
  const [catalog, setCatalog] = useState<Permission[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [editing, setEditing] = useState<{
    id: string | null;
    name: string;
    role: string;
    ids: Set<string>;
  } | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "hidden">("loading");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, m, g] = await Promise.all([
        fetch("/v1/roles"),
        fetch("/api/auth/organization/list-members"),
        fetch("/v1/groups"),
      ]);
      if (!r.ok || !m.ok) return setStatus("hidden"); // local mode, or no active workspace
      const roleBody = await r.json();
      setRoles(roleBody.roles);
      setCatalog(roleBody.permissions);
      setMembers((await m.json()).members ?? []);
      setGroups(g.ok ? (await g.json()).groups : []);
      setStatus("ready");
    } catch {
      setStatus("hidden");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (status !== "ready") return null;

  const label = (key: string) => {
    const k = `perms.${key.replace(":", "_")}` as Parameters<typeof t>[0];
    return t.has(k) ? t(k) : key;
  };
  const summary = (r: RoleInfo) => {
    const list = Object.entries(r.permissions).flatMap(([res, acts]) =>
      acts.map((a) => label(permKey(res, a))),
    );
    return list.length ? list.join(", ") : t("noPermissions");
  };
  const roleName = (n: string) => {
    const k = `builtin.${n}` as Parameters<typeof t>[0];
    return t.has(k) ? t(k) : n;
  };

  const attempt = async (res: Response) => {
    if (res.ok) {
      setError(null);
      await load();
      return true;
    }
    setError(await detail(res));
    return false;
  };

  const create = async () => {
    const valid = validRoleName(
      name,
      roles.map((r) => r.name),
    );
    if (!valid) return setError(t("badName"));
    setBusy(true);
    const ok = await attempt(
      await post("create-role", { role: valid, permission: toPermission(chosen) }),
    );
    setBusy(false);
    if (ok) {
      setCreating(false);
      setName("");
      setChosen(new Set());
    }
  };

  const saveGroup = async () => {
    if (!editing) return;
    setBusy(true);
    const res = await fetch(editing.id ? `/v1/groups/${editing.id}` : "/v1/groups", {
      method: editing.id ? "PUT" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: editing.name,
        role: editing.role,
        member_ids: [...editing.ids],
      }),
    });
    setBusy(false);
    if (await attempt(res)) setEditing(null);
  };
  const groupRoles = roles.filter((r) => !["owner", "admin"].includes(r.name));

  const duplicate = roles.some((r) => r.name === name.trim());

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("title")}</h2>
          <p className="text-sm text-fg-muted">{t("hint")}</p>
        </div>
        <Button variant="outline" onClick={() => setCreating(true)}>
          <PlusIcon aria-hidden />
          {t("newRole")}
        </Button>
      </div>

      <InviteForm roles={roles.map((r) => r.name)} roleName={roleName} onInvited={load} />

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-fg-muted">
            <tr>
              <th className="px-4 py-2 font-medium">{t("member")}</th>
              <th className="px-4 py-2 font-medium">{t("role")}</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id} className="border-t border-border">
                <td className="px-4 py-2">
                  <div className="font-medium">{m.user.name}</div>
                  <div className="text-fg-muted">{m.user.email}</div>
                </td>
                <td className="px-4 py-2">
                  <Select
                    value={m.role}
                    onValueChange={async (role) => {
                      await attempt(await post("update-member-role", { memberId: m.id, role }));
                    }}
                  >
                    <SelectTrigger
                      className="w-48"
                      aria-label={t("roleOf", { name: m.user.email })}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {roles.map((r) => (
                        <SelectItem key={r.name} value={r.name}>
                          {roleName(r.name)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-fg-muted">
            <tr>
              <th className="px-4 py-2 font-medium">{t("role")}</th>
              <th className="px-4 py-2 font-medium">{t("can")}</th>
              <th className="px-4 py-2 text-right font-medium">{t("members")}</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.name} className="border-t border-border align-top">
                <td className="px-4 py-2 font-medium">
                  {roleName(r.name)} {r.builtin ? <Badge>{t("builtinBadge")}</Badge> : null}
                </td>
                <td className="px-4 py-2 text-fg-muted">{summary(r)}</td>
                <td className="px-4 py-2 text-right">{r.members}</td>
                <td className="px-4 py-2 text-right">
                  {r.builtin ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={r.members > 0}
                      title={r.members > 0 ? t("inUse") : undefined}
                      onClick={async () => {
                        await attempt(await post("delete-role", { roleName: r.name }));
                      }}
                    >
                      {t("delete")}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">{t("groups")}</h3>
          <p className="text-sm text-fg-muted">{t("groupsHint")}</p>
        </div>
        <Button
          variant="outline"
          onClick={() => setEditing({ id: null, name: "", role: "member", ids: new Set() })}
        >
          <PlusIcon aria-hidden />
          {t("newGroup")}
        </Button>
      </div>
      {groups.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border text-sm">
          {groups.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2">
              <div>
                <span className="font-medium">{g.name}</span> <Badge>{roleName(g.role)}</Badge>
                <span className="ml-2 text-fg-muted">
                  {t("memberCount", { count: g.members.length })}
                </span>
              </div>
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    setEditing({
                      id: g.id,
                      name: g.name,
                      role: g.role,
                      ids: new Set(g.members.map((m) => m.user_id)),
                    })
                  }
                >
                  {t("edit")}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    await attempt(await fetch(`/v1/groups/${g.id}`, { method: "DELETE" }));
                  }}
                >
                  {t("delete")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-fg-muted">{t("noGroups")}</p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          {editing ? (
            <div className="flex flex-col gap-5">
              <DialogTitle>{editing.id ? t("editGroup") : t("newGroup")}</DialogTitle>
              <DialogDescription>{t("groupsHint")}</DialogDescription>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${nameId}-g`}>{t("name")}</Label>
                <Input
                  id={`${nameId}-g`}
                  value={editing.name}
                  maxLength={60}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  autoFocus
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>{t("groupRole")}</Label>
                <Select
                  value={editing.role}
                  onValueChange={(role) => setEditing({ ...editing, role })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {groupRoles.map((r) => (
                      <SelectItem key={r.name} value={r.name}>
                        {roleName(r.name)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <fieldset className="flex max-h-56 flex-col gap-2.5 overflow-y-auto rounded-md border border-border p-3">
                <legend className="px-1 text-sm font-medium">{t("groupMembers")}</legend>
                {members.map((m) => (
                  <div key={m.userId} className="flex items-center justify-between gap-3">
                    <Label htmlFor={`gm-${m.userId}`} className="font-normal">
                      {m.user.email}
                    </Label>
                    <Switch
                      id={`gm-${m.userId}`}
                      checked={editing.ids.has(m.userId)}
                      onCheckedChange={(on) => {
                        const ids = new Set(editing.ids);
                        if (on) ids.add(m.userId);
                        else ids.delete(m.userId);
                        setEditing({ ...editing, ids });
                      }}
                    />
                  </div>
                ))}
              </fieldset>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">{t("cancel")}</Button>
                </DialogClose>
                <Button onClick={saveGroup} disabled={busy || !editing.name.trim()}>
                  {t("save")}
                </Button>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <div className="flex flex-col gap-5">
            <DialogTitle>{t("newRole")}</DialogTitle>
            <DialogDescription>{t("newRoleBody")}</DialogDescription>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={nameId}>{t("name")}</Label>
              <Input
                id={nameId}
                value={name}
                maxLength={32}
                placeholder="key-manager"
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
              {duplicate ? <p className="text-xs text-danger">{t("nameTaken")}</p> : null}
            </div>
            <fieldset className="flex flex-col gap-2.5 rounded-md border border-border p-3">
              <legend className="px-1 text-sm font-medium">{t("can")}</legend>
              {catalog.flatMap((p) =>
                p.actions.map((a) => {
                  const key = permKey(p.resource, a);
                  const id = `perm-${key}`;
                  return (
                    <div key={key} className="flex items-center justify-between gap-3">
                      <Label htmlFor={id} className="font-normal">
                        {label(key)}
                      </Label>
                      <Switch
                        id={id}
                        checked={chosen.has(key)}
                        onCheckedChange={(on) => {
                          const next = new Set(chosen);
                          if (on) next.add(key);
                          else next.delete(key);
                          setChosen(next);
                        }}
                      />
                    </div>
                  );
                }),
              )}
            </fieldset>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">{t("cancel")}</Button>
              </DialogClose>
              <Button onClick={create} disabled={busy || !name.trim() || duplicate}>
                {t("create")}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
