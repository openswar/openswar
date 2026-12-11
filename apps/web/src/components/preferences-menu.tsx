// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { LOCALES, type Locale } from "@swar/i18n";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  type ThemePreference,
  useTheme,
} from "@swar/ui";
import { CheckIcon, GlobeIcon, LogOutIcon, MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";
import { setLocale } from "@/i18n/actions";

const THEMES: { value: ThemePreference; icon: typeof SunIcon }[] = [
  { value: "light", icon: SunIcon },
  { value: "dark", icon: MoonIcon },
  { value: "system", icon: MonitorIcon },
];

export function PreferencesMenu({ signedIn }: { signedIn: boolean }) {
  const t = useTranslations("common");
  const { preference, setPreference } = useTheme();
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const CurrentIcon = THEMES.find((x) => x.value === preference)?.icon ?? MonitorIcon;

  const chooseLocale = (next: Locale) =>
    startTransition(async () => {
      await setLocale(next);
      router.refresh();
    });

  const signOut = () =>
    startTransition(async () => {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      router.replace("/sign-in");
      router.refresh();
    });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="w-full justify-start" loading={pending}>
          {pending ? null : <CurrentIcon aria-hidden />}
          {t("theme.label")} · {LOCALES[locale].name}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        <DropdownMenuLabel>{t("theme.label")}</DropdownMenuLabel>
        {THEMES.map(({ value, icon: Icon }) => (
          <DropdownMenuItem key={value} onSelect={() => setPreference(value)}>
            <Icon aria-hidden />
            {t(`theme.${value}`)}
            {preference === value ? <CheckIcon className="ml-auto" aria-hidden /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>
          <GlobeIcon className="mr-1 inline size-3" aria-hidden />
          {t("language")}
        </DropdownMenuLabel>
        {(Object.keys(LOCALES) as Locale[]).map((value) => (
          <DropdownMenuItem key={value} lang={value} onSelect={() => chooseLocale(value)}>
            {LOCALES[value].name}
            {locale === value ? <CheckIcon className="ml-auto" aria-hidden /> : null}
          </DropdownMenuItem>
        ))}
        {signedIn ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={signOut}>
              <LogOutIcon aria-hidden />
              {t("signOut")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
