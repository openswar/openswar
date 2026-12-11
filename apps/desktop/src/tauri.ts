// SPDX-License-Identifier: AGPL-3.0-or-later
// Thin wrappers so the UI also runs in a plain browser (vite dev, tests).
import { invoke } from "@tauri-apps/api/core";

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function openSettings(): Promise<void> {
  if (inTauri) await invoke("open_settings");
  else window.open("?view=settings", "_blank", "width=720,height=560");
}

export async function openCreate(url: string): Promise<void> {
  if (inTauri) await invoke("open_create", { url });
  else window.open(url, "_blank");
}
