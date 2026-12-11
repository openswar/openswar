// SPDX-License-Identifier: Apache-2.0
"use client";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";

export type ThemePreference = "light" | "dark" | "system";
const STORAGE_KEY = "swar-theme";

/**
 * Inline this in <head> (before paint) to apply a stored explicit theme without a flash.
 * "system" leaves data-theme unset so the CSS prefers-color-scheme rules apply.
 */
export const themeInitScript = `try{var t=localStorage.getItem("${STORAGE_KEY}");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

/** Same as themeInitScript, for apps that boot from a JS module (desktop). */
export function applyStoredTheme(): void {
  const stored = readPreference();
  if (stored !== "system") document.documentElement.dataset.theme = stored;
}

interface ThemeContextValue {
  preference: ThemePreference;
  setPreference(next: ThemePreference): void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setState] = useState<ThemePreference>("system");

  useEffect(() => {
    setState(readPreference());
  }, []);

  const setPreference = useCallback((next: ThemePreference) => {
    setState(next);
    const root = document.documentElement;
    if (next === "system") delete root.dataset.theme;
    else root.dataset.theme = next;
    try {
      if (next === "system") localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage can be unavailable (private mode); the in-memory choice still applies.
    }
  }, []);

  return <ThemeContext value={{ preference, setPreference }}>{children}</ThemeContext>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside <ThemeProvider>");
  return ctx;
}
