// @effect-diagnostics nodeBuiltinImport:off - reads this module's source to check how its labels are written.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { mFallback, type Msg } from "gt-react";

import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  isSettingsSearchScopeAvailable,
  searchSettings,
  SETTINGS_SEARCH_ITEMS,
  settingsNavGroups,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsSearchItem,
} from "./settingsSearch";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("marks every page label for translation, so no page title stays English", () => {
    // The catalog generator only sees msg() calls; a plain string shows in English in every language.
    const source = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "settingsSearch.ts"),
      "utf8",
    );
    const block =
      /export const SETTINGS_SECTION_LABELS[^{]*\{([\s\S]*?)\n\};/.exec(source)?.[1] ?? "";
    const entries = block.split("\n").filter((line) => line.includes('"/settings/'));
    expect(entries.length).toBe(Object.keys(SETTINGS_SECTION_LABELS).length);
    for (const entry of entries) expect(entry).toMatch(/: msg\("/);
  });

  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("sharing", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    const spanish = (message: string | Msg) =>
      message === "Word wrap" ? "Ajuste de línea" : mFallback(message);
    expect(searchSettings("ajuste", ITEMS, spanish).map((item) => item.id)).toEqual(["word-wrap"]);
    const sourceControlItems: ReadonlyArray<SettingsSearchItem> = [
      { id: "commit-style", title: "Commit style", to: "/settings/source-control" },
    ];
    for (const [section, nav] of [
      ["Versionshantering och ärenden", "Versioner och ärenden"],
      ["Page title", "Navigation: localized suffix"],
    ] as const) {
      const translate = (message: string | Msg) =>
        message === SETTINGS_NAV_LABELS["/settings/source-control"]
          ? nav
          : message === SETTINGS_SECTION_LABELS["/settings/source-control"]
            ? section
            : mFallback(message);
      for (const query of [section, nav]) {
        expect(
          searchSettings(query, sourceControlItems, translate).map((item) => item.id),
          query,
        ).toEqual(["commit-style"]);
      }
    }
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  it("shows the Tools page in nav and search only when an environment has the Labs MCP gateway on", () => {
    for (const enabled of [false, true]) {
      const navPaths = settingsNavGroups(false, enabled).flatMap((group) => group.paths);
      const searchPaths = searchSettings(
        "mcp",
        filterAvailableSettingsSearchItems({
          hasCloudPublicConfig: false,
          hasEnvironment: true,
          hasProviderSettingsEnvironment: true,
          canManageLocalBackend: false,
          isWslSettingsRowVisible: false,
          hasThreadAutoSettlement: false,
          hasMcpGatewayEnvironment: enabled,
        }),
      ).map((item) => item.to);
      expect(navPaths.includes("/settings/tools")).toBe(enabled);
      expect(searchPaths.includes("/settings/tools")).toBe(enabled);
    }
  });

  it("lists the desktop pet page in nav and search only while the pet is on, its Labs switch always", () => {
    const availability = {
      hasCloudPublicConfig: false,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    };
    for (const petOn of [false, true]) {
      const navPaths = settingsNavGroups(true, false, petOn).flatMap((group) => group.paths);
      // Filtered only: search itself drops desktop-only settings outside the desktop app.
      const found = filterAvailableSettingsSearchItems({ ...availability, petOn });
      expect(navPaths.includes("/settings/pet")).toBe(petOn);
      expect(found.some((item) => item.to === "/settings/pet")).toBe(petOn);
      expect(found.some((item) => item.id === "desktop-pet-beta")).toBe(true);
      expect(found.some((item) => item.id === "keybinding-pet.toggle")).toBe(petOn);
    }
  });

  it("finds where subagents and side chats open by any of its names", () => {
    for (const query of ["side panel", "subagent", "side chat", "linked thread", "middle click"]) {
      expect(searchSettings(query).map((item) => item.id)).toContain("side-thread-open-target");
    }
  });

  // fork: every control in the theme studio can be found by the Chinese word for it
  it("finds the theme studio by what its controls are called in Chinese", () => {
    for (const word of [
      "玻璃",
      "毛玻璃",
      "界面半透明",
      "圆角",
      "密度",
      "间距",
      "阴影",
      "字体",
      "字号",
      "背景图",
      "颜色",
      "配色",
      "取色器",
      "自定义样式",
      "预设",
      "终端",
    ]) {
      expect(
        searchSettings(word).map((item) => item.id),
        word,
      ).toContain("theme-studio");
    }
    expect(searchSettings("我的方案").map((item) => item.id)).toContain("theme-studio-schemes");
    expect(searchSettings("导出").map((item) => item.id)).toContain("theme-studio-schemes");
  });

  it("finds the Scheduled tasks page", () => {
    expect(searchSettings("scheduled tasks")[0]).toMatchObject({
      id: "scheduled-tasks",
      to: "/settings/scheduled-tasks",
    });
  });

  it("matches normalized title substrings", () => {
    expect(searchSettings("  WORD   WRAP  ", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    // fork: the theme studio also has the interface transparency
    expect(searchSettings("glass").map((item) => item.id)).toEqual([
      "setting-glass-opacity",
      "theme-studio",
    ]);
    expect(searchSettings("半透明")[0]?.id).toBe("theme-studio");
    // fork: the studio's image opacity slider
    expect(searchSettings("veil")[0]?.id).toBe("theme-studio");
    expect(searchSettings("图片不透明度")[0]?.id).toBe("theme-studio");
    expect(searchSettings("panel animations").map((item) => item.id)).toEqual(["panel-animations"]);
    expect(searchSettings("thè\u{1ab0}mes")[0]?.id).toBe("theme");
    const localeLowerCase = vi.spyOn(String.prototype, "toLocaleLowerCase").mockReturnValue("gıt");
    try {
      expect(searchSettings("GIT")[0]?.id).toBe("git-fetch-interval");
      expect(localeLowerCase).not.toHaveBeenCalled();
    } finally {
      localeLowerCase.mockRestore();
    }
    expect(searchSettings("xyzzy")).toEqual([]);
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(
      searchSettings("remote pairing")
        .slice(0, 2)
        .map((item) => item.id),
    ).toEqual(["network-access", "connections-environment"]);
  });

  it("finds the interface language in English and Chinese, and by translated titles", () => {
    for (const query of ["language", "语言", "中文"]) {
      expect(searchSettings(query)[0]?.id, query).toBe("language");
    }
    const t = (message: string | Msg) => {
      const source = mFallback(message);
      return source === "Chat width" ? "聊天宽度" : source;
    };
    expect(searchSettings("聊天宽度", SETTINGS_SEARCH_ITEMS, t)[0]?.id).toBe("chat-width");
    expect(searchSettings("聊天宽度")).toEqual([]);
  });

  it("hides desktop-only settings from browser search", () => {
    expect(SETTINGS_SEARCH_ITEMS.some((item) => item.id === "quit-confirmation")).toBe(true);
    expect(searchSettings("hold to quit")).toEqual([]);
    expect(searchSettings("wsl")).toEqual([]);
    expect(searchSettings("update track")).toEqual([]);
    // fork: the background service switch only exists in the desktop app
    expect(SETTINGS_SEARCH_ITEMS.some((item) => item.id === "keep-running-in-background")).toBe(
      true,
    );
    expect(searchSettings("keep running")).toEqual([]);
  });

  // fork: the desktop app finds the background service switch by its English or Chinese title
  it("finds the background service switch from either language", () => {
    const item = SETTINGS_SEARCH_ITEMS.find((entry) => entry.id === "keep-running-in-background")!;
    const t = (message: string | Msg) => {
      const source = mFallback(message);
      return source === mFallback(item.title) ? "在后台保持运行" : source;
    };
    for (const query of ["background service", "keep running"]) {
      expect(searchSettings(query, [{ ...item, desktopOnly: false }], t)[0]?.id, query).toBe(
        item.id,
      );
    }
    expect(searchSettings("后台", [{ ...item, desktopOnly: false }], t)[0]?.id).toBe(item.id);
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "t3-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
      "agent-feedback",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });

  it("opens Labs search results under All environments", () => {
    const labsItems = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: true,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: true,
      isWslSettingsRowVisible: true,
      hasThreadAutoSettlement: true,
      hasPrimaryEnvironment: true,
      managedTunnelActive: true,
      hasPeerLinkHost: true,
      hasFastWorktreeCheckoutEnvironment: true,
      hasAgentFeedbackEnvironment: true,
      hasTextGeneratorsEnvironment: true,
      hasSecretProvidersEnvironment: true,
      hasMcpGatewayEnvironment: true,
    }).filter((item) => item.to === "/settings/labs");

    const blockedInAllScope = labsItems
      .filter(
        (item) =>
          !isSettingsSearchScopeAvailable(getSettingsSearchTargetScope(item.id)!.scope, "all"),
      )
      .map((item) => item.id);

    expect(blockedInAllScope).toEqual(["worktree-fast-checkout"]);
  });

  it("opens commit and pull request writing targets from project and checkout scopes", () => {
    for (const id of ["source-control-writing-style", "follow-change-request-templates"]) {
      const scope = getSettingsSearchTargetScope(id)!.scope;
      expect(isSettingsSearchScopeAvailable(scope, "project")).toBe(true);
      expect(isSettingsSearchScopeAvailable(scope, "checkout")).toBe(true);
    }
  });
});
