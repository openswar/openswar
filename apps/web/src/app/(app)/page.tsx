// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { RecentWork } from "@/components/home/recent-work";
import { type NavKey, navItem } from "@/components/nav";

const QUICK_ACTIONS: Exclude<NavKey, "home">[] = [
  "tts",
  "stt",
  "isolator",
  "reader",
  "pronunciation",
  "developers",
];

export default async function Home() {
  const t = await getTranslations();
  return (
    <Page className="flex flex-col gap-10">
      <PageHeader title={t("pages.home.title")} description={t("pages.home.description")} />
      <section aria-labelledby="quick-actions" className="flex flex-col gap-3">
        <h2 id="quick-actions" className="text-sm font-medium text-fg-muted">
          {t("pages.home.quickActions")}
        </h2>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {QUICK_ACTIONS.map((key) => {
            const { href, icon: Icon } = navItem(key);
            return (
              <li key={key}>
                <Link
                  href={href}
                  className="group flex h-full gap-3 rounded-lg border border-border bg-surface p-4 transition-colors hover:border-border-strong hover:bg-surface-2"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-2 transition-colors group-hover:bg-accent-soft">
                    <Icon className="size-4 text-fg-muted group-hover:text-fg" aria-hidden />
                  </span>
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">{t(`nav.items.${key}`)}</span>
                    <span className="text-xs text-fg-muted">{t(`pages.${key}.description`)}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-labelledby="recent" className="flex flex-col gap-3">
        <h2 id="recent" className="text-sm font-medium text-fg-muted">
          {t("pages.home.recent")}
        </h2>
        <RecentWork />
      </section>
    </Page>
  );
}
