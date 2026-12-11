// SPDX-License-Identifier: AGPL-3.0-or-later
// Locale comes from the user's explicit choice (cookie), else Accept-Language.
// No locale prefix in URLs: the app is behind sign-in and not indexed.
import { getMessages, isLocale, negotiateLocale } from "@swar/i18n";
import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";

export const LOCALE_COOKIE = "swar-locale";

export default getRequestConfig(async () => {
  const chosen = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale = isLocale(chosen)
    ? chosen
    : negotiateLocale((await headers()).get("accept-language"));
  return { locale, messages: getMessages(locale) };
});
