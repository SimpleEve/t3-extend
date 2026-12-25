// fork: command palette entries for Workspaces & Runtime manager.
import { useNavigate } from "@tanstack/react-router";
import { DatabaseIcon, GhostIcon, LayersIcon } from "lucide-react";

import {
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
} from "../../components/CommandPalette.logic";
import { useT } from "../../hooks/useT";

export function useForkRuntimePaletteItems(): CommandPaletteActionItem[] {
  const t = useT();
  const navigate = useNavigate();

  return [
    {
      kind: "action",
      value: "action:fork:open-runtime-manager",
      title: t("Manage Worktrees & Runtime"),
      searchTerms: [
        "worktree",
        "branch",
        "cleanup",
        "ports",
        "runtime",
        "headless",
        "browser",
        "cache",
        "清理",
        "缓存",
        "工作树",
        "端口",
        "无头浏览器",
        "运行环境",
      ],
      icon: <LayersIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/runtime" });
      },
    },
    {
      kind: "action",
      value: "action:fork:open-runtime-caches",
      title: t("Clean Workspace & Runtime Caches"),
      searchTerms: [
        "cache",
        "caches",
        "clean",
        "cleanup",
        "disk",
        "vite",
        "turbo",
        "target",
        "logs",
        "缓存",
        "清理缓存",
        "磁盘",
        "日志",
        "构建缓存",
      ],
      icon: <DatabaseIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/runtime", search: { tab: "caches" } });
      },
    },
    {
      kind: "action",
      value: "action:fork:open-headless-browsers",
      title: t("Inspect Headless Test Browsers"),
      searchTerms: [
        "headless",
        "chromium",
        "playwright",
        "vitest",
        "browser",
        "orphan",
        "无头浏览器",
        "僵尸进程",
        "内存",
      ],
      icon: <GhostIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/runtime", search: { tab: "browsers" } });
      },
    },
  ];
}
