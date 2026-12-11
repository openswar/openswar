// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { Button, FieldHint, Label, Switch, Textarea } from "@swar/ui";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { detail } from "@/components/developers/shared";
import { allowlistOf, FEATURES, listText, type PolicyValues, parseList } from "@/lib/policy";

export function Policy() {
  const t = useTranslations("policy");
  const allowId = useId();
  const blockId = useId();
  const [policy, setPolicy] = useState<PolicyValues | null>(null);
  const [allow, setAllow] = useState("");
  const [block, setBlock] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/v1/workspace/policy"); // admins only; hidden in local mode
        if (!res.ok) return;
        const p: PolicyValues = await res.json();
        setPolicy(p);
        setAllow(listText(p.engine_allowlist));
        setBlock(listText(p.app_blocklist));
      } catch {
        // leave the section out
      }
    })();
  }, []);

  if (!policy) return null;

  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    const body: PolicyValues = {
      ...policy,
      engine_allowlist: allowlistOf(allow),
      app_blocklist: parseList(block),
    };
    const res = await fetch("/v1/workspace/policy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    setBusy(false);
    if (!res.ok) return setError(await detail(res));
    setPolicy(body);
    setSaved(true);
  };

  const toggle = (key: keyof PolicyValues, on: boolean) => {
    setSaved(false);
    setPolicy({ ...policy, [key]: on });
  };

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <p className="text-sm text-fg-muted">{t("hint")}</p>
      </div>
      <div className="flex flex-col gap-5 rounded-lg border border-border p-4">
        <div className="flex flex-col gap-2.5">
          {FEATURES.map((f) => (
            <div key={f} className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor={`policy-${f}`}>{t(`features.${f}`)}</Label>
                <p className="text-sm text-fg-muted">{t(`featureHints.${f}`)}</p>
              </div>
              <Switch
                id={`policy-${f}`}
                checked={policy[f]}
                onCheckedChange={(on) => toggle(f, on)}
              />
            </div>
          ))}
          <div className="flex items-center justify-between gap-3">
            <div>
              <Label htmlFor="policy-training">{t("trainingLock")}</Label>
              <p className="text-sm text-fg-muted">{t("trainingLockHint")}</p>
            </div>
            <Switch
              id="policy-training"
              checked={policy.training_lock}
              onCheckedChange={(on) => toggle("training_lock", on)}
            />
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={allowId}>{t("engines")}</Label>
          <Textarea
            id={allowId}
            rows={3}
            value={allow}
            placeholder="kokoro-82m"
            onChange={(e) => {
              setSaved(false);
              setAllow(e.target.value);
            }}
          />
          <FieldHint>{t("enginesHint")}</FieldHint>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={blockId}>{t("blocklist")}</Label>
          <Textarea
            id={blockId}
            rows={3}
            value={block}
            placeholder="com.1password.1password"
            onChange={(e) => {
              setSaved(false);
              setBlock(e.target.value);
            }}
          />
          <FieldHint>{t("blocklistHint")}</FieldHint>
        </div>
        <div className="flex items-center gap-3">
          <Button onClick={save} disabled={busy}>
            {t("save")}
          </Button>
          {saved ? <span className="text-sm text-fg-muted">{t("saved")}</span> : null}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
