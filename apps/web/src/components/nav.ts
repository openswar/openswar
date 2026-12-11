// SPDX-License-Identifier: AGPL-3.0-or-later
// The Create window's information architecture (PLAN.md §4.1). Labels live in
// @swar/i18n under nav.items.<key>; page copy under pages.<key>.
import {
  AudioLinesIcon,
  AudioWaveformIcon,
  BookOpenIcon,
  BotIcon,
  CaptionsIcon,
  ClapperboardIcon,
  CodeXmlIcon,
  FolderOpenIcon,
  HeadphonesIcon,
  HistoryIcon,
  HouseIcon,
  LanguagesIcon,
  LibraryIcon,
  type LucideIcon,
  MessagesSquareIcon,
  MicVocalIcon,
  MusicIcon,
  ServerCogIcon,
  SettingsIcon,
  SpellCheckIcon,
  UserRoundPlusIcon,
  UsersIcon,
  WandSparklesIcon,
  WorkflowIcon,
  ZapIcon,
} from "lucide-react";

export type NavKey =
  | "home"
  | "tts"
  | "dialogue"
  | "stt"
  | "voiceChanger"
  | "isolator"
  | "sfx"
  | "music"
  | "voices"
  | "voiceLibrary"
  | "voiceNew"
  | "studio"
  | "audiobooks"
  | "dubbing"
  | "pronunciation"
  | "flows"
  | "reader"
  | "agents"
  | "history"
  | "assets"
  | "developers"
  | "settings"
  | "workspace"
  | "admin";

export type NavSectionKey = "create" | "voices" | "produce" | "build" | "library" | "manage";

export interface NavItem {
  key: NavKey;
  href: string;
  icon: LucideIcon;
  /** Planned but not built yet: the page explains what is coming. */
  soon?: true;
}

export interface NavSection {
  key: NavSectionKey | null;
  items: NavItem[];
}

export const NAV: NavSection[] = [
  { key: null, items: [{ key: "home", href: "/", icon: HouseIcon }] },
  {
    key: "create",
    items: [
      { key: "tts", href: "/tts", icon: AudioLinesIcon },
      { key: "dialogue", href: "/dialogue", icon: MessagesSquareIcon, soon: true },
      { key: "stt", href: "/stt", icon: CaptionsIcon },
      { key: "voiceChanger", href: "/voice-changer", icon: WandSparklesIcon, soon: true },
      { key: "isolator", href: "/isolator", icon: AudioWaveformIcon },
      { key: "sfx", href: "/sfx", icon: ZapIcon, soon: true },
      { key: "music", href: "/music", icon: MusicIcon, soon: true },
    ],
  },
  {
    key: "voices",
    items: [
      { key: "voices", href: "/voices", icon: MicVocalIcon, soon: true },
      { key: "voiceLibrary", href: "/voices/explore", icon: LibraryIcon, soon: true },
      { key: "voiceNew", href: "/voices/new", icon: UserRoundPlusIcon, soon: true },
    ],
  },
  {
    key: "produce",
    items: [
      { key: "studio", href: "/studio", icon: ClapperboardIcon, soon: true },
      { key: "audiobooks", href: "/audiobooks", icon: BookOpenIcon, soon: true },
      { key: "dubbing", href: "/dubbing", icon: LanguagesIcon, soon: true },
      { key: "pronunciation", href: "/pronunciation", icon: SpellCheckIcon },
      { key: "flows", href: "/flows", icon: WorkflowIcon, soon: true },
      { key: "reader", href: "/reader", icon: HeadphonesIcon },
    ],
  },
  {
    key: "build",
    items: [
      { key: "agents", href: "/agents", icon: BotIcon, soon: true },
      { key: "developers", href: "/developers", icon: CodeXmlIcon },
    ],
  },
  {
    key: "library",
    items: [
      { key: "history", href: "/history", icon: HistoryIcon },
      { key: "assets", href: "/assets", icon: FolderOpenIcon, soon: true },
    ],
  },
  {
    key: "manage",
    items: [
      { key: "settings", href: "/settings", icon: SettingsIcon },
      { key: "workspace", href: "/workspace", icon: UsersIcon },
      { key: "admin", href: "/admin", icon: ServerCogIcon },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV.flatMap((s) => s.items);

export function navItem(key: NavKey): NavItem {
  const item = NAV_ITEMS.find((i) => i.key === key);
  if (!item) throw new Error(`unknown nav key ${key}`);
  return item;
}

/** The nav item a pathname belongs to: the longest matching href wins. */
export function activeKey(pathname: string): NavKey | null {
  let best: NavItem | null = null;
  for (const item of NAV_ITEMS) {
    const matches =
      item.href === "/"
        ? pathname === "/"
        : pathname === item.href || pathname.startsWith(`${item.href}/`);
    if (matches && (!best || item.href.length > best.href.length)) best = item;
  }
  return best?.key ?? null;
}
