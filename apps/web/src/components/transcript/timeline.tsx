// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
// The timeline shared by the transcript and subtitle editors: waveform, cues and playhead.
// Only the visible window is drawn, so hour-long media stays cheap. Cues can be dragged to
// move them or by their edges to retime them; the subtitle table is the keyboard path.
import { Button, cn } from "@swar/ui";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type Cue, formatTime } from "@/lib/transcript";

const ZOOMS = [10, 20, 40, 80, 160, 320];
const HEIGHT = 96;

interface Drag {
  id: string;
  mode: "move" | "start" | "end";
  originX: number;
  start: number;
  end: number;
}

export interface TimelineProps {
  cues: Cue[];
  duration: number;
  time: number;
  playing: boolean;
  waveform: Float32Array | null;
  selectedId: string | null;
  onSeek: (t: number) => void;
  onSelect: (id: string) => void;
  onTiming: (id: string, start: number, end: number) => void;
  /** Moves a cue, keeping its length. */
  onMove: (id: string, start: number) => void;
}

export function Timeline(props: TimelineProps) {
  const { cues, duration, time, playing, waveform, selectedId } = props;
  const t = useTranslations("transcriptEditor");
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(2);
  const [view, setView] = useState({ left: 0, width: 0 });
  // The drag lives in a ref so pointer events that arrive before a re-render still see it;
  // `preview` state only drives rendering.
  const dragRef = useRef<Drag | null>(null);
  const previewRef = useRef<{ start: number; end: number } | null>(null);
  const [preview, setPreviewState] = useState<{ id: string; start: number; end: number } | null>(
    null,
  );
  const setPreview = (id: string, next: { start: number; end: number } | null) => {
    previewRef.current = next;
    setPreviewState(next ? { id, ...next } : null);
  };
  const pps = ZOOMS[zoom] ?? 40;
  const total = Math.max(1, duration * pps);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (el) setView({ left: el.scrollLeft, width: el.clientWidth });
  }, []);

  useLayoutEffect(() => {
    measure();
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  // Keep the playhead in view while playing.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const x = time * pps;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) {
      el.scrollLeft = Math.max(0, x - el.clientWidth / 4);
    }
  }, [time, pps, playing]);

  // Draw the visible part of the waveform.
  useEffect(() => {
    const c = canvas.current;
    if (!c || !view.width) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.floor(view.width * dpr);
    c.height = HEIGHT * dpr;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, view.width, HEIGHT);
    const style = getComputedStyle(c);
    ctx.fillStyle = style.getPropertyValue("--color-fg-subtle") || "#888";
    const mid = HEIGHT / 2;
    if (waveform?.length && duration > 0) {
      for (let x = 0; x < view.width; x++) {
        const tt = (view.left + x) / pps;
        const i = Math.floor((tt / duration) * waveform.length);
        const v = waveform[i] ?? 0;
        const h = Math.max(1, v * (HEIGHT - 16));
        ctx.fillRect(x, mid - h / 2, 1, h);
      }
    } else {
      ctx.fillRect(0, mid, view.width, 1);
    }
    // Second ticks every 1, 5, 10 or 30 s depending on zoom.
    const step = pps >= 80 ? 1 : pps >= 20 ? 5 : pps >= 10 ? 10 : 30;
    ctx.fillStyle = style.getPropertyValue("--color-fg-subtle") || "#888";
    ctx.font = "10px ui-monospace, monospace";
    for (
      let s = Math.ceil(view.left / pps / step) * step;
      s * pps < view.left + view.width;
      s += step
    ) {
      const x = s * pps - view.left;
      ctx.fillRect(x, 0, 1, 6);
      ctx.fillText(formatTime(s).replace(/\.000$/, ""), x + 3, 10);
    }
  }, [view, waveform, duration, pps]);

  const toTime = (clientX: number) => {
    const el = scroller.current;
    if (!el) return 0;
    const x = clientX - el.getBoundingClientRect().left + el.scrollLeft;
    return Math.max(0, Math.min(duration, x / pps));
  };

  function startDrag(e: PointerEvent, cue: Cue, mode: Drag["mode"]) {
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Capture is an optimisation (keeps the drag alive outside the cue); carry on without it.
    }
    props.onSelect(cue.id);
    dragRef.current = { id: cue.id, mode, originX: e.clientX, start: cue.start, end: cue.end };
    setPreview(cue.id, { start: cue.start, end: cue.end });
  }

  function moveDrag(e: PointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const dt = (e.clientX - drag.originX) / pps;
    if (drag.mode === "move") setPreview(drag.id, { start: drag.start + dt, end: drag.end + dt });
    else if (drag.mode === "start") setPreview(drag.id, { start: drag.start + dt, end: drag.end });
    else setPreview(drag.id, { start: drag.start, end: drag.end + dt });
  }

  function endDrag() {
    const drag = dragRef.current;
    const live = previewRef.current;
    if (drag && live && (live.start !== drag.start || live.end !== drag.end)) {
      if (drag.mode === "move") props.onMove(drag.id, live.start);
      else props.onTiming(drag.id, live.start, live.end);
    }
    dragRef.current = null;
    setPreview("", null);
  }

  const visible = cues.filter(
    (c) => c.end * pps >= view.left - 200 && c.start * pps <= view.left + view.width + 200,
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-xs tabular-nums text-fg-muted">
          {formatTime(time)} / {formatTime(duration)}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("zoomOut")}
            disabled={zoom === 0}
            onClick={() => setZoom((z) => Math.max(0, z - 1))}
          >
            <MinusIcon aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("zoomIn")}
            disabled={zoom === ZOOMS.length - 1}
            onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))}
          >
            <PlusIcon aria-hidden />
          </Button>
        </div>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer seeking; the transcript and subtitle lists are the keyboard path */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: as above */}
      <div
        ref={scroller}
        onScroll={measure}
        onClick={(e) => props.onSeek(toTime(e.clientX))}
        className="relative overflow-x-auto overflow-y-hidden rounded-lg border border-border bg-surface"
        style={{ height: HEIGHT + 16 }}
      >
        <div className="relative" style={{ width: total, height: HEIGHT }}>
          <canvas
            ref={canvas}
            aria-hidden
            className="sticky left-0 top-0 block"
            style={{ width: view.width, height: HEIGHT }}
          />
          {visible.map((cue) => {
            const live = preview?.id === cue.id ? preview : cue;
            const selected = cue.id === selectedId;
            return (
              <div
                key={cue.id}
                className={cn(
                  "absolute top-4 bottom-2 flex touch-none select-none items-center overflow-hidden rounded border text-[11px] leading-tight",
                  selected
                    ? "border-accent bg-accent-soft/60"
                    : "border-border-strong bg-surface-2/40 hover:bg-surface-3/60",
                )}
                style={{
                  left: live.start * pps,
                  width: Math.max(4, (live.end - live.start) * pps),
                }}
                title={cue.text}
              >
                <span
                  aria-hidden
                  className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize hover:bg-accent/40"
                  onPointerDown={(e) => startDrag(e, cue, "start")}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onClick={(e) => e.stopPropagation()}
                />
                <span
                  aria-hidden
                  className="flex-1 cursor-grab truncate px-2 active:cursor-grabbing"
                  onPointerDown={(e) => startDrag(e, cue, "move")}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onClick={(e) => e.stopPropagation()}
                >
                  {cue.text}
                </span>
                <span
                  aria-hidden
                  className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-accent/40"
                  onPointerDown={(e) => startDrag(e, cue, "end")}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onClick={(e) => e.stopPropagation()}
                />
              </div>
            );
          })}
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-danger"
            style={{ left: time * pps }}
          />
        </div>
      </div>
    </div>
  );
}
