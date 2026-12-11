// SPDX-License-Identifier: AGPL-3.0-or-later
"use server";
import { isLocale } from "@swar/i18n";
import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "./request";

export async function setLocale(locale: string): Promise<void> {
  if (!isLocale(locale)) return;
  (await cookies()).set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
}
