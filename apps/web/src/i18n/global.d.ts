// SPDX-License-Identifier: AGPL-3.0-or-later
// Type-safe message keys and locales for next-intl.
import type { Locale, Messages } from "@swar/i18n";

declare module "next-intl" {
  interface AppConfig {
    Locale: Locale;
    Messages: Messages;
  }
}
