// SPDX-License-Identifier: AGPL-3.0-or-later
import "./styles.css";
import { textDirection } from "@swar/i18n";
import { applyStoredTheme, ThemeProvider, TooltipProvider } from "@swar/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Bar } from "./bar";
import { Hub } from "./hub";
import { detectLocale, I18nProvider } from "./i18n";
import { SettingsWindow } from "./settings";

applyStoredTheme();
const locale = detectLocale();
document.documentElement.lang = locale;
document.documentElement.dir = textDirection(locale);

// Each Tauri window loads the same bundle; ?view= selects what it shows.
const view = new URLSearchParams(location.search).get("view");
// The bar's window is see-through around the pill.
if (view === "bar") document.documentElement.classList.add("see-through");

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <I18nProvider locale={locale}>
      <ThemeProvider>
        <TooltipProvider delayDuration={300}>
          {view === "bar" ? <Bar /> : view === "settings" ? <SettingsWindow /> : <Hub />}
        </TooltipProvider>
      </ThemeProvider>
    </I18nProvider>
  </StrictMode>,
);
