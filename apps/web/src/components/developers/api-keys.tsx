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
  DialogTrigger,
  EmptyState,
  FieldHint,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@swar/ui";
import { BotIcon, KeyRoundIcon, PlusIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { ServiceAccounts } from "./service-accounts";
import {
  type ApiKey,
  allowedScopes,
  CapFields,
  CapsSummary,
  CopyButton,
  capsOf,
  detail,
  draftOf,
  hasCaps,
  ownerOf,
  type Scope,
  ScopePicker,
  type ServiceAccount,
} from "./shared";

export { CopyButton } from "./shared";

const EXPIRY = ["never", "30", "90", "365"] as const;
const PERSONAL = "personal";

type LoadState = "loading" | "ready" | "local" | "forbidden" | "error";

export function CreateKeyDialog({
  open,
  onOpenChange,
  accounts,
  initialOwner = PERSONAL,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: readonly ServiceAccount[];
  initialOwner?: string;
  onCreated: (secret: string) => void;
}) {
  const t = useTranslations("developersPage");
  const ids = { name: useId(), owner: useId(), expiry: useId() };
  const [name, setName] = useState("");
  const [owner, setOwner] = useState(initialOwner);
  const [full, setFull] = useState(true);
  const [scopes, setScopes] = useState<Set<string>>(new Set(["audio"]));
  const [expiry, setExpiry] = useState<(typeof EXPIRY)[number]>("never");
  const [caps, setCaps] = useState(draftOf(null));
  const [showCaps, setShowCaps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Opening for a specific account (from its row) preselects it.
  useEffect(() => {
    if (open) {
      setOwner(initialOwner);
      setError(null);
    }
  }, [open, initialOwner]);

  const enabled = accounts.filter((a) => a.enabled);
  const account = enabled.find((a) => a.id === owner) ?? null;
  const allowed = allowedScopes(account);
  const chosen = [...scopes].filter((s) => allowed.includes(s as Scope));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/v1/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        scopes: full ? ["*"] : chosen,
        ...(account ? { service_account_id: account.id } : {}),
        ...(expiry === "never" ? {} : { expires_in_days: Number(expiry) }),
        ...(hasCaps(capsOf(caps)) ? { limits: capsOf(caps) } : {}),
      }),
    });
    setBusy(false);
    if (!res.ok) {
      setError(await detail(res));
      return;
    }
    const created = (await res.json()) as { secret: string };
    onOpenChange(false);
    setName("");
    setCaps(draftOf(null));
    setShowCaps(false);
    onCreated(created.secret);
  }

  const valid = name.trim().length > 0 && (full || chosen.length > 0) && capsOf(caps) !== null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <DialogTitle>{t("create")}</DialogTitle>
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
            <Label htmlFor={ids.owner}>{t("owner")}</Label>
            <Select value={account ? owner : PERSONAL} onValueChange={setOwner}>
              <SelectTrigger id={ids.owner}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={PERSONAL}>{t("ownerPersonal")}</SelectItem>
                {enabled.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {t("ownerAccount", { name: a.name })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldHint>{account ? t("ownerAccountHint") : t("ownerPersonalHint")}</FieldHint>
          </div>
          <ScopePicker
            full={full}
            onFullChange={setFull}
            scopes={scopes}
            onScopesChange={setScopes}
            allowed={allowed}
            {...(account && !account.scopes.includes("*") ? { fullLabel: t("fullAccount") } : {})}
          />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.expiry}>{t("expiry")}</Label>
            <Select value={expiry} onValueChange={(v) => setExpiry(v as (typeof EXPIRY)[number])}>
              <SelectTrigger id={ids.expiry}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY.map((e) => (
                  <SelectItem key={e} value={e}>
                    {e === "never" ? t("never") : t("days", { count: Number(e) })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-3">
            <button
              type="button"
              aria-expanded={showCaps}
              onClick={() => setShowCaps((v) => !v)}
              className="self-start text-sm font-medium text-fg-muted underline-offset-4 hover:text-fg hover:underline"
            >
              {showCaps ? t("caps.hide") : t("caps.show")}
            </button>
            {showCaps ? <CapFields draft={caps} onChange={setCaps} /> : null}
          </div>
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
            <Button type="submit" disabled={!valid} loading={busy}>
              {t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LimitsButton({ apiKey, onSaved }: { apiKey: ApiKey; onSaved: () => void }) {
  const t = useTranslations("developersPage");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(draftOf(apiKey.limits));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caps = capsOf(draft);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setDraft(draftOf(apiKey.limits));
          setError(null);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          {t("caps.edit")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{t("caps.title", { name: apiKey.name })}</DialogTitle>
        <DialogDescription>{t("caps.body")}</DialogDescription>
        <CapFields draft={draft} onChange={setDraft} />
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button
            disabled={caps === null}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              const res = await fetch(`/v1/api-keys/${encodeURIComponent(apiKey.id)}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ limits: caps }),
              });
              setBusy(false);
              if (!res.ok) return setError(await detail(res));
              setOpen(false);
              onSaved();
            }}
          >
            {t("caps.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RevokeButton({ apiKey, onRevoked }: { apiKey: ApiKey; onRevoked: () => void }) {
  const t = useTranslations("developersPage");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          {t("revoke")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{t("revokeTitle", { name: apiKey.name })}</DialogTitle>
        <DialogDescription>{t("revokeBody")}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              const res = await fetch(`/v1/api-keys/${encodeURIComponent(apiKey.id)}`, {
                method: "DELETE",
              });
              setBusy(false);
              if (res.ok) onRevoked();
            }}
          >
            {t("revoke")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** API keys and the service accounts that can own them. */
export function ApiKeys() {
  const t = useTranslations("developersPage");
  const tPage = useTranslations("pages.developers");
  const format = useFormatter();
  const [state, setState] = useState<LoadState>("loading");
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [accounts, setAccounts] = useState<ServiceAccount[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ owner: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [res, sa] = await Promise.all([fetch("/v1/api-keys"), fetch("/v1/service-accounts")]);
      if (res.ok) {
        setKeys(((await res.json()) as { data: ApiKey[] }).data);
        if (sa.ok) setAccounts(((await sa.json()) as { data: ServiceAccount[] }).data);
        setState("ready");
      } else if (res.status === 409) setState("local");
      else if (res.status === 403) setState("forbidden");
      else setState("error");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const date = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  return (
    <>
      <section aria-labelledby="api-keys" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3 sm:flex-nowrap">
          <div>
            <h2 id="api-keys" className="text-base font-semibold">
              {t("keys")}
            </h2>
            <p className="text-sm text-fg-muted">{t("keysHint")}</p>
          </div>
          {state === "ready" ? (
            <Button className="shrink-0" onClick={() => setCreating({ owner: PERSONAL })}>
              <PlusIcon aria-hidden />
              {t("create")}
            </Button>
          ) : null}
        </div>

        {state === "loading" ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : state !== "ready" ? (
          <p
            role={state === "error" ? "alert" : undefined}
            className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm"
          >
            {t(state === "local" ? "local" : state === "forbidden" ? "forbidden" : "loadError")}
          </p>
        ) : keys.length === 0 ? (
          <EmptyState
            icon={KeyRoundIcon}
            title={tPage("emptyTitle")}
            description={tPage("emptyBody")}
            className="rounded-lg border border-border py-12"
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-xs text-fg-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t("columns.name")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("columns.owner")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("columns.scopes")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("columns.created")}</th>
                  <th className="px-4 py-2.5 font-medium">{t("columns.lastUsed")}</th>
                  <th className="px-4 py-2.5">
                    <span className="sr-only">{t("revoke")}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {keys.map((k) => (
                  <tr key={k.id} className={k.status === "active" ? undefined : "text-fg-muted"}>
                    <td className="px-4 py-3">
                      <span className="font-medium">{k.name}</span>
                      <span className="block font-mono text-xs text-fg-muted">{k.prefix}…</span>
                      {k.status !== "active" ? (
                        <Badge tone="danger" className="mt-1">
                          {t(`statuses.${k.status}`)}
                        </Badge>
                      ) : k.expires_at ? (
                        <span className="block text-xs text-fg-muted">
                          {t("expires", { date: date(k.expires_at) })}
                        </span>
                      ) : null}
                      {hasCaps(k.limits) ? (
                        <span className="block text-xs text-fg-muted">
                          <CapsSummary caps={k.limits} />
                        </span>
                      ) : null}
                    </td>
                    <td className="max-w-48 px-4 py-3">
                      <span className="flex items-center gap-1.5 truncate">
                        {k.service_account_id ? (
                          <BotIcon aria-label={t("serviceAccount")} className="size-4 shrink-0" />
                        ) : null}
                        <span className="truncate">{ownerOf(k, accounts) ?? "—"}</span>
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {k.scopes.includes("*") ? (
                          <Badge>
                            {k.service_account_id &&
                            !accounts
                              .find((a) => a.id === k.service_account_id)
                              ?.scopes.includes("*")
                              ? t("fullAccount")
                              : t("full")}
                          </Badge>
                        ) : (
                          k.scopes.map((s) => (
                            <Badge key={s} tone="outline">
                              {t(`scopes.${s as Scope}`)}
                            </Badge>
                          ))
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-fg-muted">
                      {date(k.created_at)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-fg-muted">
                      {k.last_used_at
                        ? format.relativeTime(new Date(k.last_used_at))
                        : t("neverUsed")}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1">
                        <LimitsButton apiKey={k} onSaved={() => void load()} />
                        <RevokeButton apiKey={k} onRevoked={() => void load()} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {state === "ready" ? (
        <ServiceAccounts
          accounts={accounts}
          onChanged={() => void load()}
          onCreateKey={(id) => setCreating({ owner: id })}
        />
      ) : null}

      <CreateKeyDialog
        open={creating !== null}
        onOpenChange={(open) => !open && setCreating(null)}
        accounts={accounts}
        initialOwner={creating?.owner ?? PERSONAL}
        onCreated={(s) => {
          setSecret(s);
          void load();
        }}
      />

      <Dialog open={secret !== null} onOpenChange={(open) => !open && setSecret(null)}>
        <DialogContent>
          <DialogTitle>{t("createdTitle")}</DialogTitle>
          <DialogDescription>{t("createdBody")}</DialogDescription>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-surface-2 px-3 py-2 font-mono text-xs">
              {secret}
            </code>
            {secret ? <CopyButton value={secret} /> : null}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button>{t("done")}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
