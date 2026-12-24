// SPDX-License-Identifier: AGPL-3.0-or-later
// The Dictate hub (PLAN.md §4.2). Pages are empty states until Track A lands.
import {
  AppShell,
  Button,
  EmptyState,
  Kbd,
  Page,
  PageHeader,
  Sidebar,
  SidebarItem,
  SidebarSection,
} from "@swar/ui";
import {
  BarChart3Icon,
  BookAIcon,
  ExternalLinkIcon,
  FileTextIcon,
  HouseIcon,
  LifeBuoyIcon,
  type LucideIcon,
  MicIcon,
  NotebookPenIcon,
  PaletteIcon,
  SettingsIcon,
  TextCursorInputIcon,
  WandSparklesIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { isReady, Setup, useSetupStatus } from "./setup";
import { openCreate, openSettings } from "./tauri";

type HubPage =
  | "home"
  | "insights"
  | "dictionary"
  | "snippets"
  | "style"
  | "transforms"
  | "scratchpad"
  | "notetaker"
  | "help";

const PAGES: { key: HubPage; icon: LucideIcon }[] = [
  { key: "home", icon: HouseIcon },
  { key: "insights", icon: BarChart3Icon },
  { key: "dictionary", icon: BookAIcon },
  { key: "snippets", icon: TextCursorInputIcon },
  { key: "style", icon: PaletteIcon },
  { key: "transforms", icon: WandSparklesIcon },
  { key: "scratchpad", icon: FileTextIcon },
  { key: "notetaker", icon: NotebookPenIcon },
  { key: "help", icon: LifeBuoyIcon },
];

const PUSH_TO_TALK = "Fn";
const CREATE_URL = import.meta.env.VITE_SWAR_WEB_URL ?? "http://localhost:3000";

export function Hub() {
  const t = useTranslations("hub");
  const common = useTranslations("common");
  const [page, setPage] = useState<HubPage>("home");
  const setup = useSetupStatus();
  const settingUp = page === "home" && setup !== null && !isReady(setup);
  const current = PAGES.find((p) => p.key === page) ?? PAGES[0];
  const Icon = current?.key === "home" ? MicIcon : (current?.icon ?? MicIcon);

  return (
    <AppShell
      sidebar={
        <Sidebar aria-label={t("nav.home")} className="max-md:flex">
          <div className="px-2 py-1 font-semibold tracking-tight">{common("appName")}</div>
          <SidebarSection>
            {PAGES.map(({ key, icon: ItemIcon }) => (
              <SidebarItem key={key} asChild active={page === key}>
                <button type="button" className="w-full text-left" onClick={() => setPage(key)}>
                  <ItemIcon aria-hidden />
                  {t(`nav.${key}`)}
                </button>
              </SidebarItem>
            ))}
          </SidebarSection>
          <div className="mt-auto flex flex-col gap-1 border-t border-border pt-3">
            <Button
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => openCreate(CREATE_URL)}
            >
              <ExternalLinkIcon aria-hidden />
              {t("nav.openCreate")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => openSettings()}
            >
              <SettingsIcon aria-hidden />
              {t("nav.settings")}
            </Button>
          </div>
        </Sidebar>
      }
    >
      <Page>
        <PageHeader
          title={settingUp ? t("setup.title") : t(`pages.${page}.title`)}
          description={settingUp ? t("setup.description") : t(`pages.${page}.description`)}
        />
        {page === "home" && setup ? (
          <Setup status={setup} />
        ) : (
          <EmptyState
            icon={Icon}
            title={t(`pages.${page}.emptyTitle`)}
            description={
              page === "home"
                ? t.rich("pages.home.emptyBody", {
                    shortcut: PUSH_TO_TALK,
                    key: (chunks) => <Kbd>{chunks}</Kbd>,
                  })
                : t(`pages.${page}.emptyBody`)
            }
          />
        )}
      </Page>
    </AppShell>
  );
}
