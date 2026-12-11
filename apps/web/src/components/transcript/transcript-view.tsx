// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
// Reading view of the transcript: the playing word is highlighted, clicking a word seeks to
// it, and each paragraph can be edited in place.
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Textarea,
} from "@swar/ui";
import { ChevronDownIcon, PencilIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useState } from "react";
import type { Cue } from "@/lib/transcript";
import { hms } from "@/lib/transcript-export";

export interface SpeakerActions {
  speakers: string[];
  onRename: (from: string, to: string) => void;
  onAssign: (id: string, speaker: string) => void;
}

/** The speaker heading of a turn: reassign this paragraph or rename the speaker everywhere. */
function SpeakerLabel({ cue, actions }: { cue: Cue; actions: SpeakerActions }) {
  const t = useTranslations("transcriptEditor");
  const speaker = cue.speaker ?? "";
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(speaker);
  const commit = () => {
    setRenaming(false);
    if (name.trim() && name.trim() !== speaker) actions.onRename(speaker, name);
  };
  if (renaming) {
    return (
      <Input
        autoFocus
        aria-label={t("renameSpeaker", { name: speaker })}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") setRenaming(false);
        }}
        className="h-7 w-48 text-xs font-semibold"
      />
    );
  }
  const others = actions.speakers.filter((s) => s !== speaker);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-1 text-xs font-semibold text-accent-fg hover:bg-surface-2"
          aria-label={t("speakerMenu", { name: speaker })}
        >
          {speaker}
          <ChevronDownIcon className="size-3" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onSelect={() => {
            setName(speaker);
            setRenaming(true);
          }}
        >
          {t("renameEverywhere")}
        </DropdownMenuItem>
        {others.length ? <DropdownMenuSeparator /> : null}
        {others.map((s) => (
          <DropdownMenuItem key={s} onSelect={() => actions.onAssign(cue.id, s)}>
            {t("assignTo", { name: s })}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() =>
            actions.onAssign(cue.id, t("speakerName", { n: actions.speakers.length + 1 }))
          }
        >
          {t("newSpeaker")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ParagraphProps {
  cue: Cue;
  /** Shown when this cue starts a new speaker turn. */
  speakerActions: SpeakerActions | null;
  /** Index of the playing word, -1 when another cue is playing. */
  activeWord: number;
  active: boolean;
  onSeek: (t: number) => void;
  onEdit: (id: string, text: string) => void;
}

const Paragraph = memo(function Paragraph({
  cue,
  speakerActions,
  activeWord,
  active,
  onSeek,
  onEdit,
}: ParagraphProps) {
  const t = useTranslations("transcriptEditor");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(cue.text);

  const commit = () => {
    setEditing(false);
    if (draft.trim() !== cue.text) onEdit(cue.id, draft);
  };

  return (
    <li
      className={cn(
        "group flex flex-wrap gap-x-4 gap-y-1 rounded-md px-3 py-2 transition-colors",
        active && "bg-surface-2",
        speakerActions && "mt-2",
      )}
    >
      {speakerActions && cue.speaker ? (
        <div className="basis-full">
          <SpeakerLabel cue={cue} actions={speakerActions} />
        </div>
      ) : null}
      <button
        type="button"
        className="shrink-0 pt-0.5 font-mono text-xs text-fg-muted tabular-nums hover:text-fg"
        aria-label={t("playFrom", { time: hms(cue.start) })}
        onClick={() => onSeek(cue.start)}
      >
        {hms(cue.start)}
      </button>
      {editing ? (
        <Textarea
          autoFocus
          aria-label={t("editParagraph")}
          value={draft}
          rows={Math.max(2, Math.ceil(draft.length / 80))}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              setDraft(cue.text);
              setEditing(false);
            }
          }}
          className="flex-1 text-sm leading-relaxed"
        />
      ) : (
        <>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: word seeking is a pointer shortcut; the time button is the keyboard path */}
          <p
            className="min-w-0 flex-1 text-sm leading-relaxed"
            onClick={(e) => {
              const start = (e.target as HTMLElement).dataset.start;
              if (start) onSeek(Number(start));
            }}
            onDoubleClick={() => {
              setDraft(cue.text);
              setEditing(true);
            }}
          >
            {cue.words.length
              ? cue.words.map((w, i) => (
                  <span key={`${w.start}-${w.text}`}>
                    <span
                      data-start={w.start}
                      className={cn(
                        "cursor-pointer rounded-sm hover:underline",
                        i === activeWord && "bg-accent-soft text-fg",
                      )}
                    >
                      {w.text}
                    </span>{" "}
                  </span>
                ))
              : cue.text || <span className="text-fg-subtle">{t("empty")}</span>}
          </p>
          <Button
            variant="ghost"
            size="icon-sm"
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            aria-label={t("editParagraph")}
            onClick={() => {
              setDraft(cue.text);
              setEditing(true);
            }}
          >
            <PencilIcon aria-hidden />
          </Button>
        </>
      )}
    </li>
  );
});

export function TranscriptView({
  cues,
  activeCue,
  activeWord,
  onSeek,
  onEdit,
  speakers,
}: {
  cues: Cue[];
  activeCue: number;
  activeWord: number;
  onSeek: (t: number) => void;
  onEdit: (id: string, text: string) => void;
  speakers: SpeakerActions;
}) {
  return (
    <ol className="flex flex-col gap-0.5">
      {cues.map((cue, i) => (
        <Paragraph
          key={cue.id}
          cue={cue}
          speakerActions={cue.speaker && cue.speaker !== cues[i - 1]?.speaker ? speakers : null}
          active={i === activeCue}
          activeWord={i === activeCue ? activeWord : -1}
          onSeek={onSeek}
          onEdit={onEdit}
        />
      ))}
    </ol>
  );
}
