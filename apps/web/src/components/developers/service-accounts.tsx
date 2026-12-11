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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
} from "@swar/ui";
import { BotIcon, EllipsisIcon, KeyRoundIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useId, useState } from "react";
import { detail, type Scope, ScopePicker, type ServiceAccount } from "./shared";

/** Create (no `account`) or edit an account's name, description and scopes. */
function AccountDialog({
  open,
  onOpenChange,
  account,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: ServiceAccount | null;
  onSaved: () => void;
}) {
  const t = useTranslations("serviceAccounts");
  const ids = { name: useId(), description: useId() };
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [full, setFull] = useState(true);
  const [scopes, setScopes] = useState<Set<string>>(new Set(["audio"]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(account?.name ?? "");
    setDescription(account?.description ?? "");
    setFull(!account || account.scopes.includes("*"));
    setScopes(new Set(account && !account.scopes.includes("*") ? account.scopes : ["audio"]));
    setError(null);
  }, [open, account]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch(
      account ? `/v1/service-accounts/${encodeURIComponent(account.id)}` : "/v1/service-accounts",
      {
        method: account ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          description: description.trim() || (account ? null : undefined),
          scopes: full ? ["*"] : [...scopes],
        }),
      },
    );
    setBusy(false);
    if (!res.ok) return setError(await detail(res));
    onOpenChange(false);
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <DialogTitle>
            {account ? t("editTitle", { name: account.name }) : t("create")}
          </DialogTitle>
          {account ? null : <DialogDescription>{t("createBody")}</DialogDescription>}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.name}>{t("name")}</Label>
            <Input
              id={ids.name}
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("namePlaceholder")}
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.description}>{t("description")}</Label>
            <Input
              id={ids.description}
              value={description}
              maxLength={300}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("descriptionPlaceholder")}
            />
          </div>
          <ScopePicker
            full={full}
            onFullChange={setFull}
            scopes={scopes}
            onScopesChange={setScopes}
          />
          {account ? <p className="text-xs text-fg-muted">{t("scopesApplyNow")}</p> : null}
          {error ? (
            <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t("cancel")}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={!name.trim() || (!full && scopes.size === 0)}
              loading={busy}
            >
              {account ? t("save") : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({
  account,
  onOpenChange,
  onDeleted,
}: {
  account: ServiceAccount | null;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const t = useTranslations("serviceAccounts");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={account !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>{t("deleteTitle", { name: account?.name ?? "" })}</DialogTitle>
        <DialogDescription>{t("deleteBody", { count: account?.key_count ?? 0 })}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              if (!account) return;
              setBusy(true);
              await fetch(`/v1/service-accounts/${encodeURIComponent(account.id)}`, {
                method: "DELETE",
              });
              setBusy(false);
              onOpenChange(false);
              onDeleted();
            }}
          >
            {t("delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ServiceAccounts({
  accounts,
  onChanged,
  onCreateKey,
}: {
  accounts: readonly ServiceAccount[];
  onChanged: () => void;
  onCreateKey: (accountId: string) => void;
}) {
  const t = useTranslations("serviceAccounts");
  const tKeys = useTranslations("developersPage");
  const [editing, setEditing] = useState<ServiceAccount | "new" | null>(null);
  const [deleting, setDeleting] = useState<ServiceAccount | null>(null);

  async function setEnabled(account: ServiceAccount, enabled: boolean) {
    await fetch(`/v1/service-accounts/${encodeURIComponent(account.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    onChanged();
  }

  return (
    <section aria-labelledby="service-accounts" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3 sm:flex-nowrap">
        <div>
          <h2 id="service-accounts" className="text-base font-semibold">
            {t("title")}
          </h2>
          <p className="text-sm text-fg-muted">{t("hint")}</p>
        </div>
        <Button variant="outline" className="shrink-0" onClick={() => setEditing("new")}>
          <PlusIcon aria-hidden />
          {t("create")}
        </Button>
      </div>

      {accounts.length === 0 ? (
        <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-4 py-4 text-sm text-fg-muted">
          <BotIcon aria-hidden className="size-4 shrink-0" />
          {t("empty")}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <BotIcon aria-hidden className="size-4 text-fg-muted" />
                  <span className="font-medium">{a.name}</span>
                  <Badge tone={a.enabled ? "success" : "danger"}>
                    {a.enabled ? t("enabled") : t("disabled")}
                  </Badge>
                  <span className="text-xs text-fg-muted">
                    {t("keyCount", { count: a.key_count })}
                  </span>
                </div>
                {a.description ? <p className="text-sm text-fg-muted">{a.description}</p> : null}
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {a.scopes.includes("*") ? (
                    <Badge>{tKeys("full")}</Badge>
                  ) : (
                    a.scopes.map((s) => (
                      <Badge key={s} tone="outline">
                        {tKeys(`scopes.${s as Scope}`)}
                      </Badge>
                    ))
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!a.enabled}
                  onClick={() => onCreateKey(a.id)}
                >
                  <KeyRoundIcon aria-hidden />
                  {t("createKey")}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" aria-label={t("actions", { name: a.name })}>
                      <EllipsisIcon aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setEditing(a)}>{t("edit")}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void setEnabled(a, !a.enabled)}>
                      {a.enabled ? t("disable") : t("enable")}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-danger" onSelect={() => setDeleting(a)}>
                      {t("delete")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </li>
          ))}
        </ul>
      )}

      <AccountDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        account={editing === "new" ? null : editing}
        onSaved={onChanged}
      />
      <DeleteDialog
        account={deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        onDeleted={onChanged}
      />
    </section>
  );
}
