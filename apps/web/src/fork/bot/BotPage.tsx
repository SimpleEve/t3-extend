// fork: Master Bot coordinator view — collapsible topic sidebar, zero-side-effect draft new topic, quick archive/delete, schedules, and settings.
import type { ThreadId } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  BotIcon,
  CalendarClockIcon,
  LayoutDashboardIcon,
  Minimize2Icon,
  PanelLeftCloseIcon,
  PanelLeftIcon,
  PlusIcon,
  Settings2Icon,
} from "lucide-react";
import { useRef, useState } from "react";

import ChatView from "../../components/ChatView";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { SidebarInset } from "../../components/ui/sidebar";
import { isElectron } from "../../env";
import { useT } from "../../hooks/useT";
import { useBoardNeedsYouCount, useBoardUiStore, useBotScheduledTasks } from "../board/boardStore";
import { BotDraftPane } from "./BotDraftPane";
import { BotSettingsDialog } from "./BotSettingsDialog";
import { BotTopicHeaderMenu } from "./BotTopicHeaderMenu";
import { BotTopicList } from "./BotTopicList";
import { ForkBotSchedulesDialog } from "./ForkBotSchedulesDialog";
import { useBotTopics } from "./useBotTopics";

export function BotPage() {
  const t = useT();
  const navigate = useNavigate();
  const router = useRouter();
  const needsYouCount = useBoardNeedsYouCount();
  const botSidebarOpen = useBoardUiStore((state) => state.botSidebarOpen);
  const setBotSidebarOpen = useBoardUiStore((state) => state.setBotSidebarOpen);
  const setBotDockOpen = useBoardUiStore((state) => state.setBotDockOpen);

  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [headerRename, setHeaderRename] = useState<{
    readonly threadId: ThreadId;
    readonly originalTitle: string;
    readonly value: string;
  } | null>(null);
  const renameCancelledRef = useRef(false);

  const topics = useBotTopics({ loadArchived: botSidebarOpen || mobileDrawerOpen });
  const { enabledCount: enabledSchedulesCount } = useBotScheduledTasks(
    topics.masterEnvironmentId,
    topics.bot?.projectId ?? null,
  );

  const onlineCount = topics.environments.filter((env) => env.connected).length;
  const activeTopic = topics.activeTopic;
  const activeTopicTitle = activeTopic ? activeTopic.title.trim() || t("Untitled topic") : null;
  const isRenamingHeader =
    headerRename !== null && activeTopic !== null && headerRename.threadId === activeTopic.threadId;

  const startHeaderRename = () => {
    if (!topics.canOperate || activeTopic === null) return;
    renameCancelledRef.current = false;
    setHeaderRename({
      threadId: activeTopic.threadId,
      originalTitle: activeTopic.title,
      value: activeTopic.title,
    });
  };

  const commitHeaderRename = () => {
    if (headerRename === null || renameCancelledRef.current) {
      renameCancelledRef.current = false;
      setHeaderRename(null);
      return;
    }
    const target = headerRename;
    setHeaderRename(null);
    void topics.renameTopic(target.threadId, target.value, target.originalTitle);
  };

  const handleMinimizeToFloating = () => {
    setBotDockOpen(true);
    if (router.history.canGoBack()) {
      router.history.back();
      return;
    }
    void navigate({ to: "/board" });
  };

  return (
    <SidebarInset
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && mobileDrawerOpen) {
          event.preventDefault();
          setMobileDrawerOpen(false);
        }
      }}
      className="flex h-svh min-h-0 flex-col overflow-hidden md:h-dvh"
    >
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/60"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
          <span className="hidden shrink-0 md:inline-flex">
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={botSidebarOpen ? t("Hide topics sidebar") : t("Show topics sidebar")}
                  aria-pressed={botSidebarOpen}
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => setBotSidebarOpen(!botSidebarOpen)}
                />
              }
              label={botSidebarOpen ? t("Hide topics sidebar") : t("Show topics sidebar")}
            >
              {botSidebarOpen ? (
                <PanelLeftCloseIcon className="size-4" />
              ) : (
                <PanelLeftIcon className="size-4" />
              )}
            </SharedTooltipTrigger>
          </span>

          <span className="inline-flex shrink-0 md:hidden">
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={t("Topic history")}
                  aria-pressed={mobileDrawerOpen}
                  size="icon-sm"
                  variant="ghost"
                  className="relative"
                  onClick={() => setMobileDrawerOpen((open) => !open)}
                />
              }
              label={t("Topic history")}
            >
              <PanelLeftIcon className="size-4" />
              {topics.hiddenAttentionCount > 0 ? (
                <span
                  aria-hidden
                  className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warning"
                />
              ) : null}
            </SharedTooltipTrigger>
          </span>

          <div className="flex shrink-0 items-center gap-2">
            <BotIcon className="size-4 text-muted-foreground" />
            <h1 className="truncate text-sm font-medium tracking-tight text-foreground">
              {topics.botDisplayName}
            </h1>
          </div>

          <span className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground lg:inline-flex">
            <span
              className={
                topics.masterEnv?.connected
                  ? "size-1.5 rounded-full bg-success"
                  : "size-1.5 rounded-full bg-muted-foreground/50"
              }
            />
            {topics.masterEnv !== null ? (
              <span>
                {topics.masterEnv.shortLabel} · {t("{count} hosts online", { count: onlineCount })}
              </span>
            ) : (
              <span>{t("Host offline")}</span>
            )}
          </span>

          <span aria-hidden className="shrink-0 text-xs text-muted-foreground/45">
            /
          </span>

          {isRenamingHeader && headerRename !== null ? (
            <div className="min-w-0 max-w-64 flex-1">
              <Input
                size="compact"
                autoFocus
                aria-label={t("Rename topic")}
                value={headerRename.value}
                onChange={(event) =>
                  setHeaderRename({ ...headerRename, value: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    renameCancelledRef.current = true;
                    setHeaderRename(null);
                    return;
                  }
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    commitHeaderRename();
                  }
                }}
                onBlur={commitHeaderRename}
              />
            </div>
          ) : activeTopicTitle !== null ? (
            <SharedTooltipTrigger
              render={
                <span
                  onDoubleClick={startHeaderRename}
                  className="min-w-0 max-w-64 truncate text-xs text-muted-foreground"
                />
              }
              label={activeTopicTitle}
            >
              {activeTopicTitle}
            </SharedTooltipTrigger>
          ) : (
            <span className="min-w-0 truncate text-xs text-muted-foreground">{t("New topic")}</span>
          )}
        </div>

        {/* Icon-first controls */}
        <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
          {topics.canOperate ? (
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={t("New topic")}
                  size="icon-sm"
                  variant="ghost"
                  disabled={topics.sendingDraft || topics.masterEnvironmentId === null}
                  onClick={() => {
                    topics.startNewDraft();
                    setMobileDrawerOpen(false);
                  }}
                />
              }
              label={t("New topic")}
            >
              <PlusIcon className="size-4" />
            </SharedTooltipTrigger>
          ) : null}

          {topics.canOperate && activeTopic !== null ? (
            <BotTopicHeaderMenu
              topic={activeTopic}
              size="icon-sm"
              disabled={topics.busyThreadId === activeTopic.threadId}
              onStartRename={startHeaderRename}
              onArchive={() => void topics.archiveTopic(activeTopic)}
              onDelete={() => void topics.deleteTopic(activeTopic)}
            />
          ) : null}

          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Scheduled tasks")}
                size="icon-sm"
                variant="ghost"
                className="relative"
                disabled={topics.masterEnvironmentId === null}
                onClick={() => setSchedulesOpen(true)}
              />
            }
            label={t("Scheduled tasks")}
          >
            <CalendarClockIcon className="size-4" />
            {enabledSchedulesCount > 0 ? (
              <span
                aria-hidden
                className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-info"
              />
            ) : null}
          </SharedTooltipTrigger>

          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Project board")}
                size="icon-sm"
                variant="ghost"
                className="relative"
                onClick={() => void navigate({ to: "/board" })}
              />
            }
            label={t("Project board")}
          >
            <LayoutDashboardIcon className="size-4" />
            {needsYouCount > 0 ? (
              <span
                aria-hidden
                className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-warning"
              />
            ) : null}
          </SharedTooltipTrigger>

          {topics.canOperate ? (
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={t("Bot settings")}
                  size="icon-sm"
                  variant="ghost"
                  disabled={topics.bot === null}
                  onClick={() => setSettingsOpen(true)}
                />
              }
              label={t("Bot settings")}
            >
              <Settings2Icon className="size-4" />
            </SharedTooltipTrigger>
          ) : null}

          <SharedTooltipTrigger
            render={
              <Button
                aria-label={t("Switch to floating window")}
                size="icon-sm"
                variant="ghost"
                onClick={handleMinimizeToFloating}
              />
            }
            label={t("Switch to floating window")}
          >
            <Minimize2Icon className="size-4" />
          </SharedTooltipTrigger>
        </div>
      </WorkspacePageHeader>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {botSidebarOpen ? (
          <div className="hidden min-h-0 md:flex">
            <BotTopicList
              variant="sidebar"
              activeTopics={topics.filteredActiveTopics}
              totalActiveCount={topics.activeTopics.length}
              archivedTopics={topics.filteredArchivedTopics}
              isLoadingArchived={topics.isLoadingArchived}
              searchQuery={topics.searchQuery}
              isSearchPending={topics.isSearchPending}
              activeThreadId={topics.activeThreadId}
              isDraftView={topics.isDraftView}
              canOperate={topics.canOperate}
              busyThreadId={topics.busyThreadId}
              onSearchQueryChange={topics.setSearchQuery}
              onSelectTopic={topics.selectTopic}
              onStartNewDraft={topics.startNewDraft}
              onRenameTopic={topics.renameTopic}
              onArchiveTopic={topics.archiveTopic}
              onRestoreTopic={topics.restoreTopic}
              onDeleteTopic={topics.deleteTopic}
            />
          </div>
        ) : null}

        {mobileDrawerOpen ? (
          <div
            data-fork-bot-mobile-drawer=""
            className="absolute inset-0 z-20 flex overflow-hidden md:hidden"
          >
            <BotTopicList
              variant="drawer"
              activeTopics={topics.filteredActiveTopics}
              totalActiveCount={topics.activeTopics.length}
              archivedTopics={topics.filteredArchivedTopics}
              isLoadingArchived={topics.isLoadingArchived}
              searchQuery={topics.searchQuery}
              isSearchPending={topics.isSearchPending}
              activeThreadId={topics.activeThreadId}
              isDraftView={topics.isDraftView}
              canOperate={topics.canOperate}
              busyThreadId={topics.busyThreadId}
              onSearchQueryChange={topics.setSearchQuery}
              onSelectTopic={(threadId, contentMatch) => {
                topics.selectTopic(threadId, contentMatch);
                setMobileDrawerOpen(false);
              }}
              onStartNewDraft={() => {
                topics.startNewDraft();
                setMobileDrawerOpen(false);
              }}
              onRenameTopic={topics.renameTopic}
              onArchiveTopic={topics.archiveTopic}
              onRestoreTopic={async (topic) => {
                const restored = await topics.restoreTopic(topic);
                if (restored) {
                  setMobileDrawerOpen(false);
                }
              }}
              onDeleteTopic={topics.deleteTopic}
              onClose={() => setMobileDrawerOpen(false)}
            />
            <button
              type="button"
              aria-label={t("Close")}
              onClick={() => setMobileDrawerOpen(false)}
              className="min-w-0 flex-1 bg-background/50 backdrop-blur-xs"
            />
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {topics.masterEnvironmentId !== null &&
          !topics.isDraftView &&
          topics.activeThreadId !== null ? (
            <ChatView
              key={`${topics.masterEnvironmentId}:${topics.activeThreadId}`}
              environmentId={topics.masterEnvironmentId}
              threadId={topics.activeThreadId}
              routeKind="server"
              reserveTitleBarControlInset={false}
              suppressHeader
            />
          ) : (
            <BotDraftPane
              key={topics.masterEnvironmentId}
              environmentId={topics.masterEnvironmentId}
              botDisplayName={topics.botDisplayName}
              canOperate={topics.canOperate}
              hostOffline={topics.masterEnvironmentId === null || !topics.masterEnv?.connected}
              sending={topics.sendingDraft}
              onSend={topics.sendDraftMessage}
            />
          )}
        </div>
      </div>

      <BotSettingsDialog
        open={settingsOpen}
        onSelectMasterHost={topics.selectMasterHost}
        onOpenChange={setSettingsOpen}
      />

      <ForkBotSchedulesDialog
        open={schedulesOpen}
        bot={topics.bot}
        masterEnvironmentId={topics.masterEnvironmentId}
        activeThreadId={topics.activeThreadId}
        onOpenChange={setSchedulesOpen}
      />
    </SidebarInset>
  );
}
