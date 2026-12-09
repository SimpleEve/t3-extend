import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  native: null as Record<string, unknown> | null,
  locale: "en",
}));

function NativeSidebarTabBar(props: Record<string, unknown>) {
  mocks.native = props;
  return null;
}

vi.mock("expo", () => ({ requireNativeView: () => NativeSidebarTabBar }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { readonly children?: unknown }) => children,
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  const translate = (message: unknown, ...values: unknown[]) =>
    Array.isArray(message)
      ? `${mocks.locale}:${message.map((part, index) => `${part}${String(values[index] ?? "")}`).join("")}`
      : `${mocks.locale}:${gt.mFallback(message as never)}`;
  return { ...gt, useGT: () => translate, useMessages: () => translate };
});
vi.mock("./navigation-tabs", () => ({
  useNavigationTabOrder: () => ["threads", "pullRequests", "issues", "usage"] as const,
  useHiddenNavigationTabs: () => [] as const,
}));
vi.mock("./WorkspaceTabsContext", () => ({
  useWorkspaceTabs: () => ({ state: { selectedTab: "threads" }, settingsOpen: false }),
  useWorkspaceTabsSelector: () => undefined,
}));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { variant: "regular", usesSplitView: false } }),
}));
vi.mock("./useSelectWorkspaceTab", () => ({ useSelectWorkspaceTab: () => () => {} }));
vi.mock("./useSystemWorkspaceTabBar", () => ({ useFloatingWorkspaceTabs: () => false }));
vi.mock("./useWorkspaceCompose", () => ({
  useWorkspaceCompose: () => ({ label: "compose:New chat", onPress: () => {} }),
}));
vi.mock("../../../native/native-layout-metrics", () => ({ useDeviceType: () => "phone" }));
vi.mock("../../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colors: { "--color-primary": "#000" }, colorScheme: "light" }),
}));

import { WorkspaceTabDock } from "./WorkspaceTabDock.ios";

function setup() {
  mocks.native = null;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  return {
    async render() {
      await act(async () => root.render(<WorkspaceTabDock placement="window" />));
    },
    dispose() {
      root.unmount();
      container.remove();
    },
  };
}

it("hands the native tab bar labels in the interface language", async () => {
  mocks.locale = "zh";
  const screen = setup();
  try {
    await screen.render();
    expect(mocks.native?.labels).toEqual([
      "zh:Chats",
      "zh:PRs",
      "zh:Issues",
      "zh:Usage",
      "zh:Settings",
    ]);
    expect(mocks.native?.composeLabel).toBe("compose:New chat");
  } finally {
    screen.dispose();
  }
});

it("updates the labels when the language changes", async () => {
  mocks.locale = "en";
  const screen = setup();
  try {
    await screen.render();
    expect(mocks.native?.labels).toEqual([
      "en:Chats",
      "en:PRs",
      "en:Issues",
      "en:Usage",
      "en:Settings",
    ]);
    mocks.locale = "zh";
    await screen.render();
    expect(mocks.native?.labels).toEqual([
      "zh:Chats",
      "zh:PRs",
      "zh:Issues",
      "zh:Usage",
      "zh:Settings",
    ]);
  } finally {
    screen.dispose();
  }
});
