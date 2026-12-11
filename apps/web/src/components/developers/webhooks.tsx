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
  EmptyState,
  FieldHint,
  Input,
  Label,
  Spinner,
  Switch,
} from "@swar/ui";
import { EllipsisIcon, PlusIcon, SendIcon, WebhookIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { CopyButton } from "./api-keys";

export interface Endpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  enabled: boolean;
  disabled_reason: string | null;
  consecutive_failures: number;
}

export interface Delivery {
  id: string;
  event_type: string;
  status: "pending" | "succeeded" | "failed";
  attempts: number;
  next_attempt_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
}

/** Events offered when adding an endpoint (the API also accepts others, e.g. "*"). */
export const CHOICES = ["speech.generated", "transcription.completed", "audit.*"] as const;
/** Message keys cannot contain dots: "audit.*" → "audit_all". */
export const eventKey = (event: string) =>
  (event === "*" ? "all" : event.replace(".*", "_all").replaceAll(".", "_")) as "all";
const KNOWN = new Set<string>([...CHOICES, "webhook.test", "*"]);

type LoadState = "loading" | "ready" | "local" | "forbidden" | "error";

async function detail(res: Response): Promise<string> {
  const body = await res.json().catch(() => ({}));
  return body.detail ?? body.message ?? res.statusText;
}

/** "https://hooks.example.com/swar?x=1" → "hooks.example.com/swar" */
export const shortUrl = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
};

function AddDialog({ onCreated }: { onCreated: (secret: string) => void }) {
  const t = useTranslations("webhooks");
  const ids = { url: useId(), description: useId() };
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<Set<string>>(new Set(["audit.*"]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/v1/webhooks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: url.trim(),
        events: [...events],
        ...(description.trim() ? { description: description.trim() } : {}),
      }),
    });
    setBusy(false);
    if (!res.ok) return setError(await detail(res));
    const created = (await res.json()) as { secret: string };
    setOpen(false);
    setUrl("");
    setDescription("");
    onCreated(created.secret);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button className="shrink-0" onClick={() => setOpen(true)}>
        <PlusIcon aria-hidden />
        {t("add")}
      </Button>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <DialogTitle>{t("add")}</DialogTitle>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.url}>{t("url")}</Label>
            <Input
              id={ids.url}
              type="url"
              required
              value={url}
              maxLength={2000}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/webhooks/swar"
              autoFocus
            />
            <FieldHint>{t("urlHint")}</FieldHint>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.description}>{t("description")}</Label>
            <Input
              id={ids.description}
              value={description}
              maxLength={200}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("descriptionPlaceholder")}
            />
          </div>
          <fieldset className="flex flex-col gap-2.5 rounded-md border border-border p-3">
            <legend className="px-1 text-sm font-medium">{t("events")}</legend>
            {CHOICES.map((event) => {
              const id = `event-${event}`;
              return (
                <div key={event} className="flex items-center justify-between gap-3">
                  <Label htmlFor={id} className="flex flex-col items-start gap-0.5 font-normal">
                    <span>{t(`eventNames.${eventKey(event)}`)}</span>
                    <span className="text-xs text-fg-muted">
                      {t(`eventHints.${eventKey(event) as "audit_all"}`)}
                    </span>
                  </Label>
                  <Switch
                    id={id}
                    checked={events.has(event)}
                    onCheckedChange={(on) =>
                      setEvents((prev) => {
                        const next = new Set(prev);
                        if (on) next.add(event);
                        else next.delete(event);
                        return next;
                      })
                    }
                  />
                </div>
              );
            })}
          </fieldset>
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
            <Button type="submit" disabled={!url.trim() || events.size === 0} loading={busy}>
              {t("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Confirm({
  open,
  onOpenChange,
  title,
  body,
  action,
  danger,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  action: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}) {
  const t = useTranslations("webhooks");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{body}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button
            variant={danger ? "danger" : "primary"}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm();
              setBusy(false);
              onOpenChange(false);
            }}
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Deliveries({ endpointId, version }: { endpointId: string; version: number }) {
  const t = useTranslations("webhooks");
  const format = useFormatter();
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/v1/webhooks/${encodeURIComponent(endpointId)}/deliveries?limit=10`);
    if (res.ok) setRows(((await res.json()) as { data: Delivery[] }).data);
  }, [endpointId]);

  // `version` changes after a test send, so the list shows it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version is a refresh signal
  useEffect(() => {
    void load();
  }, [load, version]);

  if (!rows) {
    return (
      <div className="flex justify-center py-4">
        <Spinner />
      </div>
    );
  }
  if (rows.length === 0) return <p className="py-3 text-sm text-fg-muted">{t("noDeliveries")}</p>;
  const tone = { succeeded: "success", failed: "danger", pending: "accent" } as const;
  return (
    <ul className="divide-y divide-border text-sm">
      {rows.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
          <Badge tone={tone[d.status]}>{t(`status.${d.status}`)}</Badge>
          <span className="font-mono text-xs">{d.event_type}</span>
          <span className="text-xs text-fg-muted">
            {d.last_status_code ? `HTTP ${d.last_status_code}` : (d.last_error ?? "")}
            {" · "}
            {t("attempts", { count: d.attempts })}
            {d.next_attempt_at
              ? ` · ${t("nextAttempt", { time: format.relativeTime(new Date(d.next_attempt_at)) })}`
              : ""}
          </span>
          <time dateTime={d.created_at} className="ml-auto text-xs text-fg-muted">
            {format.relativeTime(new Date(d.created_at))}
          </time>
          {d.status !== "succeeded" ? (
            <Button
              variant="ghost"
              size="sm"
              loading={retrying === d.id}
              onClick={async () => {
                setRetrying(d.id);
                await fetch(
                  `/v1/webhooks/${encodeURIComponent(endpointId)}/deliveries/${encodeURIComponent(d.id)}/retry`,
                  { method: "POST" },
                );
                setRetrying(null);
                await load();
              }}
            >
              {t("retry")}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function EndpointRow({
  endpoint,
  onChanged,
  onSecret,
}: {
  endpoint: Endpoint;
  onChanged: () => void;
  onSecret: (secret: string) => void;
}) {
  const t = useTranslations("webhooks");
  const base = `/v1/webhooks/${encodeURIComponent(endpoint.id)}`;
  const [showDeliveries, setShowDeliveries] = useState(false);
  const [version, setVersion] = useState(0);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<"rotate" | "delete" | null>(null);

  async function sendTest() {
    setTesting(true);
    setNotice(null);
    const res = await fetch(`${base}/test`, { method: "POST" });
    setTesting(false);
    if (!res.ok)
      return setNotice({ ok: false, text: t("testFailed", { reason: await detail(res) }) });
    const d = (await res.json()) as Delivery;
    setNotice(
      d.status === "succeeded"
        ? { ok: true, text: t("testOk", { status: d.last_status_code ?? 200 }) }
        : {
            ok: false,
            text: t("testFailed", {
              reason: d.last_status_code ? `HTTP ${d.last_status_code}` : (d.last_error ?? "?"),
            }),
          },
    );
    setVersion((v) => v + 1);
  }

  async function setEnabled(enabled: boolean) {
    await fetch(base, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    onChanged();
  }

  const eventLabel = (e: string) => (KNOWN.has(e) ? t(`eventNames.${eventKey(e)}`) : e);

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-mono text-sm" title={endpoint.url}>
              {shortUrl(endpoint.url)}
            </span>
            <Badge tone={endpoint.enabled ? "success" : "danger"}>
              {endpoint.enabled ? t("enabled") : t("disabled")}
            </Badge>
          </div>
          {endpoint.description ? (
            <p className="text-sm text-fg-muted">{endpoint.description}</p>
          ) : null}
          {!endpoint.enabled && endpoint.disabled_reason ? (
            <p className="text-xs text-danger">
              {t("disabledBecause", { reason: endpoint.disabled_reason })}
            </p>
          ) : null}
          <div className="mt-1.5 flex flex-wrap gap-1">
            {endpoint.events.map((e) => (
              <Badge key={e} tone="outline">
                {eventLabel(e)}
              </Badge>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="sm" loading={testing} onClick={sendTest}>
            <SendIcon aria-hidden />
            {t("sendTest")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" aria-label={t("actions", { url: endpoint.url })}>
                <EllipsisIcon aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setShowDeliveries((s) => !s)}>
                {showDeliveries ? t("hideDeliveries") : t("deliveries")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void setEnabled(!endpoint.enabled)}>
                {endpoint.enabled ? t("disable") : t("enable")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setConfirm("rotate")}>
                {t("rotate")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-danger" onSelect={() => setConfirm("delete")}>
                {t("delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {notice ? (
        <p role="status" className={`text-sm ${notice.ok ? "text-fg-muted" : "text-danger"}`}>
          {notice.text}
        </p>
      ) : null}
      {showDeliveries ? (
        <div className="rounded-md border border-border px-3">
          <h3 className="sr-only">{t("deliveries")}</h3>
          <Deliveries endpointId={endpoint.id} version={version} />
        </div>
      ) : null}
      <Confirm
        open={confirm === "rotate"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t("rotateTitle")}
        body={t("rotateBody")}
        action={t("rotate")}
        onConfirm={async () => {
          const res = await fetch(`${base}/rotate-secret`, { method: "POST" });
          if (res.ok) onSecret(((await res.json()) as { secret: string }).secret);
        }}
      />
      <Confirm
        open={confirm === "delete"}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t("deleteTitle")}
        body={t("deleteBody")}
        action={t("delete")}
        danger
        onConfirm={async () => {
          await fetch(base, { method: "DELETE" });
          onChanged();
        }}
      />
    </li>
  );
}

export function Webhooks() {
  const t = useTranslations("webhooks");
  const [state, setState] = useState<LoadState>("loading");
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [secret, setSecret] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/v1/webhooks");
      if (res.ok) {
        setEndpoints(((await res.json()) as { data: Endpoint[] }).data);
        setState("ready");
      } else if (res.status === 409 || res.status === 404) setState("local");
      else if (res.status === 403) setState("forbidden");
      else setState("error");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-labelledby="webhooks" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3 sm:flex-nowrap">
        <div>
          <h2 id="webhooks" className="text-base font-semibold">
            {t("title")}
          </h2>
          <p className="text-sm text-fg-muted">{t("hint")}</p>
        </div>
        {state === "ready" ? (
          <AddDialog
            onCreated={(s) => {
              setSecret(s);
              void load();
            }}
          />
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
      ) : endpoints.length === 0 ? (
        <EmptyState
          icon={WebhookIcon}
          title={t("empty")}
          description={t("emptyBody")}
          className="rounded-lg border border-border py-12"
        />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {endpoints.map((e) => (
            <EndpointRow
              key={e.id}
              endpoint={e}
              onChanged={() => void load()}
              onSecret={setSecret}
            />
          ))}
        </ul>
      )}

      <Dialog open={secret !== null} onOpenChange={(open) => !open && setSecret(null)}>
        <DialogContent>
          <DialogTitle>{t("secretTitle")}</DialogTitle>
          <DialogDescription>{t("secretBody")}</DialogDescription>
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
    </section>
  );
}
