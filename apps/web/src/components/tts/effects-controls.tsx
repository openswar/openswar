// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
} from "@swar/ui";
import { useTranslations } from "next-intl";
import { useId } from "react";

export const FILTERS = ["none", "telephone", "radio", "muffled", "megaphone"] as const;
export const SPACES = ["none", "room", "hall", "cathedral"] as const;
export const NOISES = ["none", "white", "pink", "brown", "hum"] as const;

export interface EffectsValue {
  filter: (typeof FILTERS)[number];
  space: (typeof SPACES)[number];
  noise: (typeof NOISES)[number];
  distance: number;
  noise_level_db: number;
}

export const NO_EFFECTS: EffectsValue = {
  filter: "none",
  space: "none",
  noise: "none",
  distance: 0,
  noise_level_db: -35,
};

/** The request body's `effects`, or undefined when nothing is applied. */
export function effectsBody(v: EffectsValue): Record<string, unknown> | undefined {
  const body: Record<string, unknown> = {};
  if (v.filter !== "none") body.filter = v.filter;
  if (v.space !== "none") body.space = v.space;
  if (v.distance > 0) body.distance = v.distance;
  if (v.noise !== "none") {
    body.noise = v.noise;
    body.noise_level_db = v.noise_level_db;
  }
  return Object.keys(body).length ? body : undefined;
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  names,
}: {
  label: string;
  value: T;
  options: readonly T[];
  onChange: (v: T) => void;
  names: (v: T) => string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {names(o)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function EffectsControls({
  value,
  onChange,
}: {
  value: EffectsValue;
  onChange: (v: EffectsValue) => void;
}) {
  const t = useTranslations("ttsPlayground.effects");
  const set = <K extends keyof EffectsValue>(key: K, v: EffectsValue[K]) =>
    onChange({ ...value, [key]: v });
  return (
    <div className="flex flex-col gap-3">
      <Choice
        label={t("filter")}
        value={value.filter}
        options={FILTERS}
        onChange={(v) => set("filter", v)}
        names={(v) => t(`filters.${v}`)}
      />
      <Choice
        label={t("space")}
        value={value.space}
        options={SPACES}
        onChange={(v) => set("space", v)}
        names={(v) => t(`spaces.${v}`)}
      />
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium">{t("distance")}</span>
          <span className="tabular-nums text-fg-muted">{Math.round(value.distance * 100)}%</span>
        </div>
        <Slider
          thumbLabel={t("distance")}
          min={0}
          max={1}
          step={0.05}
          value={[value.distance]}
          onValueChange={([v]) => set("distance", v ?? 0)}
        />
      </div>
      <Choice
        label={t("noise")}
        value={value.noise}
        options={NOISES}
        onChange={(v) => set("noise", v)}
        names={(v) => t(`noises.${v}`)}
      />
      {value.noise !== "none" ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">{t("noiseLevel")}</span>
            <span className="tabular-nums text-fg-muted">{value.noise_level_db} dB</span>
          </div>
          <Slider
            thumbLabel={t("noiseLevel")}
            min={-60}
            max={-10}
            step={1}
            value={[value.noise_level_db]}
            onValueChange={([v]) => set("noise_level_db", v ?? -35)}
          />
        </div>
      ) : null}
    </div>
  );
}
