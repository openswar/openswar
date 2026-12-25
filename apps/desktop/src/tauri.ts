// SPDX-License-Identifier: AGPL-3.0-or-later
// Thin wrappers so the UI also runs in a plain browser (vite dev, tests).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function openSettings(): Promise<void> {
  if (inTauri) await invoke("open_settings");
  else window.open("?view=settings", "_blank", "width=720,height=560");
}

export async function openCreate(url: string): Promise<void> {
  if (inTauri) await invoke("open_create", { url });
  else window.open(url, "_blank");
}

export type SetupStep = "microphone" | "accessibility" | "fnKey";

export type Issue = "microphone" | "silent" | "noWords" | "paste" | "model" | "failed";

export type ModelState =
  | { state: "missing"; megabytes: number }
  | { state: "downloading"; percent: number }
  | { state: "loading" }
  | { state: "ready" }
  | { state: "failed"; message: string };

export type SetupStatus = Record<SetupStep, boolean> & {
  needsPermissions: boolean;
  model: ModelState;
  lastIssue: Issue | null;
};

/** The key to dictate with. `status` is null in a plain browser. */
export function dictationKey(status: SetupStatus | null): string {
  return !status || status.needsPermissions ? "Fn" : "Ctrl+Shift+Space";
}

/** Null in a plain browser, where there is nothing to set up. */
export async function setupStatus(): Promise<SetupStatus | null> {
  return inTauri ? await invoke<SetupStatus>("setup_status") : null;
}

export async function setupFix(step: SetupStep): Promise<void> {
  if (inTauri) await invoke("setup_fix", { step });
}

export async function restartApp(): Promise<void> {
  if (inTauri) await invoke("restart_app");
}

export async function downloadModel(): Promise<void> {
  if (inTauri) await invoke("download_model");
}

export type AppSettings = {
  language: string | null;
  microphone: string | null;
  showBar: boolean;
  sounds: boolean;
  startAtLogin: boolean;
};

export async function getSettings(): Promise<AppSettings> {
  if (inTauri) return await invoke<AppSettings>("get_settings");
  return { language: null, microphone: null, showBar: true, sounds: true, startAtLogin: false };
}

/** Returns what is in force afterwards. */
export async function updateSettings(settings: AppSettings): Promise<AppSettings> {
  return inTauri ? await invoke<AppSettings>("update_settings", { settings }) : settings;
}

export async function listMicrophones(): Promise<string[]> {
  return inTauri ? await invoke<string[]>("microphones") : [];
}

export type BarPhase =
  | { phase: "idle" | "working" }
  | { phase: "listening"; handsFree: boolean }
  | { phase: "problem"; issue: Issue };

/** In a plain browser, `window.dispatchEvent(new CustomEvent(name, { detail }))` stands in. */
function subscribe<T>(name: string, handle: (payload: T) => void): () => void {
  if (inTauri) {
    const unlisten = listen<T>(name, (event) => handle(event.payload));
    return () => void unlisten.then((stop) => stop());
  }
  const onEvent = (event: Event) => handle((event as CustomEvent<T>).detail);
  window.addEventListener(name, onEvent);
  return () => window.removeEventListener(name, onEvent);
}

export const onBarPhase = (handle: (phase: BarPhase) => void) => subscribe("bar:phase", handle);
export const onBarLevel = (handle: (level: number) => void) => subscribe("bar:level", handle);
