// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings window. Values are local UI state until the settings store (A-track) exists.
import {
  Button,
  FieldHint,
  Input,
  Kbd,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@swar/ui";
import { type ReactNode, useId } from "react";
import { useTranslations } from "use-intl";

function Row({
  label,
  hint,
  control,
}: {
  label: ReactNode;
  hint?: ReactNode;
  control: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-6 border-b border-border py-3 last:border-0">
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={id}>{label}</Label>
        {hint ? <FieldHint>{hint}</FieldHint> : null}
      </div>
      <div className="shrink-0">{control(id)}</div>
    </div>
  );
}

export function SettingsWindow() {
  const t = useTranslations("desktopSettings");
  return (
    <div className="h-full overflow-y-auto bg-bg px-6 py-5">
      <h1 className="pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>
      <Tabs defaultValue="general">
        <TabsList aria-label={t("title")}>
          {(["general", "system", "engines", "privacy"] as const).map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {t(`tabs.${tab}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="general">
          <Row
            label={t("general.shortcut")}
            hint={t("general.shortcutHint")}
            control={(id) => (
              <Button id={id} variant="outline" size="sm">
                <Kbd>Fn</Kbd>
              </Button>
            )}
          />
          <Row
            label={t("general.microphone")}
            control={(id) => (
              <Select defaultValue="default">
                <SelectTrigger id={id} className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">{t("general.systemDefault")}</SelectItem>
                </SelectContent>
              </Select>
            )}
          />
          <Row
            label={t("general.language")}
            control={(id) => (
              <Select defaultValue="auto">
                <SelectTrigger id={id} className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t("general.autoDetect")}</SelectItem>
                  <SelectItem value="en">English</SelectItem>
                  <SelectItem value="hi">हिन्दी</SelectItem>
                </SelectContent>
              </Select>
            )}
          />
        </TabsContent>
        <TabsContent value="system">
          <Row label={t("system.launchAtLogin")} control={(id) => <Switch id={id} />} />
          <Row
            label={t("system.showFlowBar")}
            control={(id) => <Switch id={id} defaultChecked />}
          />
          <Row label={t("system.sounds")} control={(id) => <Switch id={id} defaultChecked />} />
        </TabsContent>
        <TabsContent value="engines">
          <Row
            label={t("engines.mode")}
            control={(id) => (
              <Select defaultValue="local">
                <SelectTrigger id={id} className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="local">{t("engines.local")}</SelectItem>
                  <SelectItem value="server">{t("engines.server")}</SelectItem>
                </SelectContent>
              </Select>
            )}
          />
          <Row
            label={t("engines.serverUrl")}
            control={(id) => <Input id={id} className="w-56" placeholder="http://localhost:8080" />}
          />
        </TabsContent>
        <TabsContent value="privacy">
          <Row
            label={t("privacy.history")}
            hint={t("privacy.historyHint")}
            control={(id) => <Switch id={id} defaultChecked />}
          />
          <Row label={t("privacy.improve")} control={(id) => <Switch id={id} />} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
