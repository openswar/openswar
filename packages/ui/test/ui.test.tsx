// SPDX-License-Identifier: Apache-2.0
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { describe, expect, it } from "vitest";
import {
  AppShell,
  Button,
  EmptyState,
  Input,
  Label,
  Sidebar,
  SidebarItem,
  SidebarSection,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  ThemeProvider,
  useTheme,
} from "../src/index";

async function expectAccessible(container: HTMLElement) {
  // Color contrast needs real layout and CSS, which jsdom lacks.
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

describe("Button", () => {
  it("defaults to type=button and disables itself while loading", () => {
    render(<Button loading>Generate</Button>);
    const button = screen.getByRole("button", { name: "Generate" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("aria-busy")).toBe("true");
  });

  it("renders a child element with button styling", () => {
    render(
      <Button asChild variant="outline">
        <a href="/docs">Docs</a>
      </Button>,
    );
    expect(screen.getByRole("link", { name: "Docs" }).className).toContain("border");
  });
});

describe("shell and controls", () => {
  it("marks the active sidebar item for assistive tech and passes axe", async () => {
    const { container } = render(
      <AppShell
        sidebar={
          <Sidebar aria-label="Main">
            <SidebarSection title="Create">
              <SidebarItem href="/tts" active>
                Text to Speech
              </SidebarItem>
              <SidebarItem href="/stt">Speech to Text</SidebarItem>
            </SidebarSection>
          </Sidebar>
        }
      >
        <EmptyState title="No generations yet" description="Type something to hear it." />
        <Label htmlFor="text">Text</Label>
        <Input id="text" />
        <Label htmlFor="sw">Stream</Label>
        <Switch id="sw" />
      </AppShell>,
    );
    expect(screen.getByRole("link", { name: "Text to Speech" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getByRole("link", { name: "Speech to Text" }).hasAttribute("aria-current")).toBe(
      false,
    );
    await expectAccessible(container);
  });

  it("switches tabs with the keyboard", async () => {
    const user = userEvent.setup();
    render(
      <Tabs defaultValue="settings">
        <TabsList aria-label="Panel">
          <TabsTrigger value="settings">Settings</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>
        <TabsContent value="settings">Settings panel</TabsContent>
        <TabsContent value="history">History panel</TabsContent>
      </Tabs>,
    );
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "History" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("History panel")).toBeTruthy();
  });
});

function Toggle() {
  const { preference, setPreference } = useTheme();
  return (
    <>
      <output>{preference}</output>
      <button type="button" onClick={() => setPreference("dark")}>
        dark
      </button>
      <button type="button" onClick={() => setPreference("system")}>
        system
      </button>
    </>
  );
}

describe("ThemeProvider", () => {
  it("applies, persists and clears an explicit theme", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <Toggle />
      </ThemeProvider>,
    );
    await user.click(screen.getByRole("button", { name: "dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("swar-theme")).toBe("dark");
    await user.click(screen.getByRole("button", { name: "system" }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem("swar-theme")).toBeNull();
  });

  it("restores a stored preference on mount", async () => {
    localStorage.setItem("swar-theme", "light");
    await act(async () => {
      render(
        <ThemeProvider>
          <Toggle />
        </ThemeProvider>,
      );
    });
    expect(screen.getByRole("status").textContent).toBe("light");
  });
});
