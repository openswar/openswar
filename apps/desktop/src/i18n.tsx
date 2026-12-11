// SPDX-License-Identifier: AGPL-3.0-or-later
import { getMessages, isLocale, type Locale, negotiateLocale } from "@swar/i18n";
import type { ReactNode } from "react";
import { IntlProvider } from "use-intl";

const STORAGE_KEY = "swar-locale";

/** Explicit choice (localStorage) wins; otherwise the OS/browser language list. */
export function detectLocale(): Locale {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLocale(stored)) return stored;
  } catch {
    // ignore unavailable storage
  }
  return negotiateLocale(navigator.languages.join(","));
}

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return (
    <IntlProvider locale={locale} messages={getMessages(locale)}>
      {children}
    </IntlProvider>
  );
}
