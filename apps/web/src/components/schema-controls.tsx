// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
// Renders engine settings from the manifest's JSON Schema (PLAN.md §5.4), so a new
// engine never needs UI code. Supports number/integer (slider), boolean (switch) and
// string enums (select).
import {
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
  Switch,
} from "@swar/ui";
import { useId } from "react";

interface PropSchema {
  type?: string;
  title?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  enum?: unknown[];
}

export type Settings = Record<string, unknown>;

export function schemaDefaults(schema: Record<string, unknown> | undefined): Settings {
  const props = (schema?.properties ?? {}) as Record<string, PropSchema>;
  return Object.fromEntries(
    Object.entries(props)
      .filter(([, p]) => p.default !== undefined)
      .map(([k, p]) => [k, p.default]),
  );
}

function Control({
  name,
  prop,
  value,
  onChange,
}: {
  name: string;
  prop: PropSchema;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const id = useId();
  const label = prop.title ?? name;
  if (prop.type === "boolean") {
    return (
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id}>{label}</Label>
        <Switch id={id} checked={Boolean(value)} onCheckedChange={onChange} />
      </div>
    );
  }
  if (
    (prop.type === "number" || prop.type === "integer") &&
    prop.minimum !== undefined &&
    prop.maximum !== undefined
  ) {
    const step = prop.type === "integer" ? 1 : (prop.maximum - prop.minimum) / 100;
    const current = typeof value === "number" ? value : Number(prop.default ?? prop.minimum);
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">{label}</span>
          <output className="font-mono text-xs text-fg-muted tabular-nums">
            {prop.type === "integer" ? current : current.toFixed(2)}
          </output>
        </div>
        <Slider
          thumbLabel={label}
          min={prop.minimum}
          max={prop.maximum}
          step={step}
          value={[current]}
          onValueChange={([v]) => onChange(v)}
        />
      </div>
    );
  }
  if (prop.enum) {
    return (
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Select value={String(value ?? prop.default ?? "")} onValueChange={onChange}>
          <SelectTrigger id={id}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {prop.enum.map((option) => (
              <SelectItem key={String(option)} value={String(option)}>
                {String(option)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  }
  return null;
}

export function SchemaControls({
  schema,
  value,
  onChange,
}: {
  schema: Record<string, unknown> | undefined;
  value: Settings;
  onChange: (next: Settings) => void;
}) {
  const props = (schema?.properties ?? {}) as Record<string, PropSchema>;
  return (
    <div className="flex flex-col gap-5">
      {Object.entries(props).map(([name, prop]) => (
        <Control
          key={name}
          name={name}
          prop={prop}
          value={value[name]}
          onChange={(v) => onChange({ ...value, [name]: v })}
        />
      ))}
    </div>
  );
}
