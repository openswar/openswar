// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
// Subtitle editing: one row per cue with timing fields, text, reading speed and actions.
import { Badge, Button, cn, Input, Textarea, Tooltip } from "@swar/ui";
import { CombineIcon, PlayIcon, PlusIcon, ScissorsIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useEffect, useRef, useState } from "react";
import { type Cue, formatTime, parseTime } from "@/lib/transcript";

/** Above this many characters per second, most viewers cannot finish reading a subtitle. */
export const MAX_CPS = 20;

function TimeField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number;
  onCommit: (seconds: number) => void;
}) {
  const [text, setText] = useState(formatTime(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setText(formatTime(value)), [value]);
  const commit = () => {
    const parsed = parseTime(text);
    if (parsed === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (Math.abs(parsed - value) > 0.0005) onCommit(parsed);
    else setText(formatTime(value));
  };
  return (
    <Input
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={text}
      inputMode="decimal"
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") {
          setText(formatTime(value));
          setInvalid(false);
        }
      }}
      className={cn("h-8 w-28 font-mono text-xs tabular-nums", invalid && "border-danger")}
    />
  );
}

interface RowProps {
  cue: Cue;
  index: number;
  active: boolean;
  selected: boolean;
  isLast: boolean;
  problem: "overlap" | "short" | "empty" | undefined;
  onSelect: (id: string) => void;
  onPlay: (cue: Cue) => void;
  onEdit: (id: string, text: string) => void;
  onTiming: (id: string, start: number, end: number) => void;
  onSplit: (id: string, atWord: number) => void;
  onMerge: (id: string) => void;
  onInsert: (id: string) => void;
  onRemove: (id: string) => void;
}

const Row = memo(function Row(props: RowProps) {
  const { cue, index, active, selected, problem } = props;
  const t = useTranslations("transcriptEditor");
  const [draft, setDraft] = useState(cue.text);
  const area = useRef<HTMLTextAreaElement>(null);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => setDraft(cue.text), [cue.text]);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const duration = cue.end - cue.start;
  const cps = duration > 0 ? cue.text.replace(/\s/g, "").length / duration : 0;
  const commit = () => {
    if (draft.trim() !== cue.text) props.onEdit(cue.id, draft);
  };
  // Word index at the caret: the split goes before the word the caret is in or before.
  const caretWord = () => {
    const at = area.current?.selectionStart ?? 0;
    return draft.slice(0, at).trim().split(/\s+/).filter(Boolean).length;
  };

  return (
    <li
      ref={row}
      className={cn(
        "flex flex-col gap-2 rounded-lg border px-3 py-2.5 sm:flex-row sm:items-start",
        selected ? "border-accent" : "border-border",
        active && "bg-surface-2",
      )}
      onFocusCapture={() => props.onSelect(cue.id)}
    >
      <div className="flex items-center gap-2 sm:w-64 sm:flex-col sm:items-start">
        <span className="w-8 font-mono text-xs text-fg-subtle tabular-nums">{index + 1}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <TimeField
            label={t("start", { n: index + 1 })}
            value={cue.start}
            onCommit={(s) => props.onTiming(cue.id, s, cue.end)}
          />
          <span aria-hidden className="text-fg-subtle">
            →
          </span>
          <TimeField
            label={t("end", { n: index + 1 })}
            value={cue.end}
            onCommit={(e) => props.onTiming(cue.id, cue.start, e)}
          />
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-1.5">
        <Textarea
          ref={area}
          aria-label={t("text", { n: index + 1 })}
          value={draft}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          className="min-h-14 text-sm"
        />
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <span className="tabular-nums">{t("seconds", { value: duration })}</span>
          <span className={cn("tabular-nums", cps > MAX_CPS && "font-medium text-danger")}>
            {t("cps", { value: cps })}
          </span>
          {problem ? <Badge tone="danger">{t(`problem.${problem}`)}</Badge> : null}
        </div>
      </div>
      <div className="flex shrink-0 gap-0.5">
        <Tooltip content={t("play")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("play")}
            onClick={() => props.onPlay(cue)}
          >
            <PlayIcon aria-hidden />
          </Button>
        </Tooltip>
        <Tooltip content={t("split")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("split")}
            disabled={cue.words.length < 2}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              commit();
              props.onSplit(cue.id, Math.max(1, caretWord()));
            }}
          >
            <ScissorsIcon aria-hidden />
          </Button>
        </Tooltip>
        <Tooltip content={t("merge")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("merge")}
            disabled={props.isLast}
            onClick={() => props.onMerge(cue.id)}
          >
            <CombineIcon aria-hidden />
          </Button>
        </Tooltip>
        <Tooltip content={t("insert")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("insert")}
            onClick={() => props.onInsert(cue.id)}
          >
            <PlusIcon aria-hidden />
          </Button>
        </Tooltip>
        <Tooltip content={t("delete")}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("delete")}
            onClick={() => props.onRemove(cue.id)}
          >
            <Trash2Icon aria-hidden />
          </Button>
        </Tooltip>
      </div>
    </li>
  );
});

export interface SubtitleViewProps
  extends Omit<RowProps, "cue" | "index" | "active" | "selected" | "isLast" | "problem"> {
  cues: Cue[];
  activeCue: number;
  selectedId: string | null;
  problems: Map<string, "overlap" | "short" | "empty">;
}

export function SubtitleView({
  cues,
  activeCue,
  selectedId,
  problems,
  ...handlers
}: SubtitleViewProps) {
  return (
    <ol className="flex flex-col gap-2">
      {cues.map((cue, i) => (
        <Row
          key={cue.id}
          cue={cue}
          index={i}
          active={i === activeCue}
          selected={cue.id === selectedId}
          isLast={i === cues.length - 1}
          problem={problems.get(cue.id)}
          {...handlers}
        />
      ))}
    </ol>
  );
}
