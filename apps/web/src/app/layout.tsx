// SPDX-License-Identifier: AGPL-3.0-or-later
import "./globals.css";
import { textDirection } from "@swar/i18n";
import { ThemeProvider, TooltipProvider, themeInitScript } from "@swar/ui";
import type { Metadata, Viewport } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("common");
  const name = t("appName");
  return { title: { default: name, template: `%s · ${name}` } };
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fdfcfa" },
    { media: "(prefers-color-scheme: dark)", color: "#16130f" },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} dir={textDirection(locale)} suppressHydrationWarning>
      <head>
        {/* Applies a stored theme before first paint (no flash). */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: static constant from @swar/ui */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        <NextIntlClientProvider>
          <ThemeProvider>
            <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
          </ThemeProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
