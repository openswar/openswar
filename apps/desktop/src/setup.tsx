// SPDX-License-Identifier: AGPL-3.0-or-later
// Guided setup on the Home page: one row per missing permission, then a box to try it.
import { Button, Kbd, Label, Spinner, Textarea } from "@swar/ui";
import { CircleCheckIcon, CircleIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslations } from "use-intl";
import {
  downloadModel,
  type ModelState,
  restartApp,
  type SetupStatus,
  type SetupStep,
  setupFix,
  setupStatus,
} from "./tauri";

const POLL_MS = 1000;
const STEPS: SetupStep[] = ["microphone", "accessibility"];

/** Current setup state, refreshed while the window is open: permissions change outside the app. */
export function useSetupStatus(): SetupStatus | null {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = await setupStatus();
        if (stopped || !next) return;
        setStatus(next);
      } catch (error) {
        console.error("setup status", error);
      }
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  return status;
}

export function isReady(status: SetupStatus): boolean {
  return status.microphone && status.accessibility && status.model.state === "ready";
}

function StepRow({
  done,
  title,
  body,
  action,
}: {
  done: boolean;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  const t = useTranslations("hub.setup");
  const Icon = done ? CircleCheckIcon : CircleIcon;
  return (
    <li className="flex items-center gap-4 border-b border-border py-4 last:border-0">
      <Icon
        aria-hidden
        className={done ? "size-5 shrink-0 text-success" : "size-5 shrink-0 text-fg-muted"}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        {done ? null : <p className="break-words text-sm text-fg-muted">{body}</p>}
      </div>
      {done ? <span className="text-sm text-fg-muted">{t("done")}</span> : action}
    </li>
  );
}

function ModelRow({ model }: { model: ModelState }) {
  const t = useTranslations("hub.setup");
  const body = {
    missing: () => t("model.missing", { megabytes: "megabytes" in model ? model.megabytes : 0 }),
    downloading: () => t("model.downloading", { percent: "percent" in model ? model.percent : 0 }),
    loading: () => t("model.loading"),
    failed: () => t("model.failed", { message: "message" in model ? model.message : "" }),
    ready: () => "",
  }[model.state]();
  return (
    <StepRow
      done={model.state === "ready"}
      title={t("model.title")}
      body={body}
      action={
        model.state === "missing" || model.state === "failed" ? (
          <Button size="sm" onClick={() => void downloadModel()}>
            {model.state === "failed" ? t("model.retry") : t("model.download")}
          </Button>
        ) : (
          <Spinner />
        )
      }
    />
  );
}

export function Setup({ status }: { status: SetupStatus }) {
  const t = useTranslations("hub.setup");
  const tryId = useId();
  if (isReady(status)) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("readyTitle")}</h2>
        <p className="text-fg-muted">
          {t.rich("readyBody", {
            shortcut: status.needsPermissions ? "Fn" : "Ctrl+Shift+Space",
            key: (chunks) => <Kbd>{chunks}</Kbd>,
          })}
        </p>
        <Label htmlFor={tryId}>{t("tryLabel")}</Label>
        <Textarea id={tryId} rows={5} placeholder={t("tryPlaceholder")} />
        <p role="status" className="text-sm text-fg-muted">
          {status.lastIssue ? t(`issue.${status.lastIssue}`) : null}
        </p>
        {status.fnKey ? null : (
          <ul>
            <StepRow
              done={false}
              title={t("fnKey.title")}
              body={t("fnKey.body")}
              action={
                <Button size="sm" variant="outline" onClick={() => void setupFix("fnKey")}>
                  {t("openSettings")}
                </Button>
              }
            />
          </ul>
        )}
      </section>
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <ul className="flex flex-col">
        {(status.needsPermissions ? STEPS : []).map((step) => (
          <StepRow
            key={step}
            done={status[step]}
            title={t(`${step}.title`)}
            body={t(`${step}.body`)}
            action={
              <Button size="sm" onClick={() => void setupFix(step)}>
                {t("allow")}
              </Button>
            }
          />
        ))}
        <ModelRow model={status.model} />
      </ul>
      {status.needsPermissions && !status.accessibility ? (
        <div className="flex items-center gap-4">
          <p className="flex-1 text-sm text-fg-muted">{t("restartHint")}</p>
          <Button size="sm" variant="outline" onClick={() => void restartApp()}>
            {t("restart")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
