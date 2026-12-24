// fork: floating bottom-right Bot chat dock with built-in topic history drawer, draft new-topic composer, schedules, settings, and fullscreen expand.
import type { ThreadId } from "@t3tools/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  CalendarClockIcon,
  HistoryIcon,
  Maximize2Icon,
  PlusIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useT } from "../../hooks/useT";
import { ForkBoardMiniChat } from "../board/ForkBoardMiniChat";
import { useBoardUiStore, useBotAttentionStatus, useBotScheduledTasks } from "../board/boardStore";
import { BotDraftPane } from "./BotDraftPane";
import { BotSettingsDialog } from "./BotSettingsDialog";
import { BotTopicHeaderMenu } from "./BotTopicHeaderMenu";
import { BotTopicList } from "./BotTopicList";
import { ForkBotSchedulesDialog } from "./ForkBotSchedulesDialog";
import { useBotTopics } from "./useBotTopics";

export function ForkBotFloatingDock({ hidden = false }: { readonly hidden?: boolean }) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const botDockOpen = useBoardUiStore((state) => state.botDockOpen);
  const setBotDockOpen = useBoardUiStore((state) => state.setBotDockOpen);
  const setSelectedTopicId = useBoardUiStore((state) => state.setBotSelectedTopicId);

  const onBotFullPage = pathname === "/bot" || pathname === "/bot/";

  if (hidden || onBotFullPage) return null;

  if (!botDockOpen) {
    return (
      <ForkBotFloatingLauncher
        onOpen={(attentionThreadId) => {
          if (attentionThreadId !== null) {
            setSelectedTopicId(attentionThreadId);
          }
          setBotDockOpen(true);
        }}
      />
    );
  }

  return (
    <ForkBotFloatingDockContent
      onClose={() => setBotDockOpen(false)}
      onExpandFullScreen={() => {
        setBotDockOpen(false);
        void navigate({ to: "/bot" });
      }}
    />
  );
}

function ForkBotFloatingLauncher({
  onOpen,
}: {
  readonly onOpen: (attentionThreadId: ThreadId | null) => void;
}) {
  const t = useT();
  const botAttention = useBotAttentionStatus();
  const label = botAttention.hasAttention
    ? t("Bot has new updates")
    : botAttention.isWorking
      ? t("Bot is working")
      : t("Bot");

  return (
    <div className="fixed right-4 bottom-4 z-40 [-webkit-app-region:no-drag]">
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            data-fork-bot-launcher=""
            aria-label={label}
            onClick={() => onOpen(botAttention.latestAttentionThreadId)}
            className="relative flex size-10 cursor-pointer items-center justify-center rounded-full border border-border/80 bg-card/95 text-foreground shadow-lg/20 ring-1 ring-black/5 backdrop-blur-sm transition-[background-color,border-color,box-shadow,transform] hover:border-border hover:bg-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:scale-95 dark:ring-white/10"
          />
        }
        label={label}
        side="left"
      >
        <BotIcon className="size-4.5" />
        {botAttention.hasAttention ? (
          <span
            aria-hidden
            className="absolute top-0 right-0 size-2.5 rounded-full bg-warning ring-2 ring-background"
          />
        ) : botAttention.isWorking ? (
          <span
            aria-hidden
            className="absolute top-0 right-0 size-2 rounded-full bg-info ring-2 ring-background"
          />
        ) : null}
      </SharedTooltipTrigger>
    </div>
  );
}

function ForkBotFloatingDockContent({
  onClose,
  onExpandFullScreen,
}: {
  readonly onClose: () => void;
  readonly onExpandFullScreen: () => void;
}) {
  const t = useT();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [headerRename, setHeaderRename] = useState<{
    readonly threadId: ThreadId;
    readonly originalTitle: string;
    readonly value: string;
  } | null>(null);
  const renameCancelledRef = useRef(false);

  const topics = useBotTopics({ loadArchived: historyOpen });
  const { enabledCount: enabledSchedulesCount } = useBotScheduledTasks(
    topics.masterEnvironmentId,
    topics.bot?.projectId ?? null,
  );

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

  return (
    <>
      <section
        aria-label={topics.botDisplayName}
        data-fork-bot-floating-dock=""
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          if (isRenamingHeader) {
            event.preventDefault();
            renameCancelledRef.current = true;
            setHeaderRename(null);
            return;
          }
          if (historyOpen) {
            event.preventDefault();
            setHistoryOpen(false);
            return;
          }
          if (!settingsOpen && !schedulesOpen) {
            onClose();
          }
        }}
        className="fixed right-4 bottom-4 z-(--z-sheet) flex h-[min(68dvh,42rem)] w-[min(calc(100vw-2rem),31rem)] flex-col overflow-hidden rounded-xl border border-border/80 bg-background shadow-2xl/30 ring-1 ring-black/5 [-webkit-app-region:no-drag] dark:ring-white/10"
      >
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background/95 px-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="relative flex shrink-0 items-center">
              <BotIcon className="size-4 text-muted-foreground" />
              <span
                aria-hidden
                className={
                  topics.masterEnv?.connected
                    ? "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-success ring-1 ring-background"
                    : "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-muted-foreground/50 ring-1 ring-background"
                }
              />
            </span>
            <span className="shrink-0 text-sm font-medium tracking-tight text-foreground">
              {topics.botDisplayName}
            </span>

            <span aria-hidden className="shrink-0 text-xs text-muted-foreground/45">
              /
            </span>

            {isRenamingHeader && headerRename !== null ? (
              <div className="min-w-0 flex-1">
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
                  <button
                    type="button"
                    onClick={() => setHistoryOpen((open) => !open)}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      startHeaderRename();
                    }}
                    className="min-w-0 truncate rounded px-1 py-0.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
                  />
                }
                label={activeTopicTitle}
              >
                {activeTopicTitle}
              </SharedTooltipTrigger>
            ) : (
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {t("New topic")}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={t("Topic history")}
                  aria-pressed={historyOpen}
                  size="icon-xs"
                  variant={historyOpen ? "secondary" : "ghost"}
                  className="relative"
                  onClick={() => setHistoryOpen((open) => !open)}
                />
              }
              label={t("Topic history")}
            >
              <HistoryIcon className="size-3.5" />
              {topics.hiddenAttentionCount > 0 ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-warning"
                />
              ) : null}
            </SharedTooltipTrigger>

            {topics.canOperate ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={t("New topic")}
                    size="icon-xs"
                    variant="ghost"
                    disabled={topics.sendingDraft || topics.masterEnvironmentId === null}
                    onClick={() => {
                      topics.startNewDraft();
                      setHistoryOpen(false);
                    }}
                  />
                }
                label={t("New topic")}
              >
                <PlusIcon className="size-3.5" />
              </SharedTooltipTrigger>
            ) : null}

            {topics.canOperate && activeTopic !== null ? (
              <BotTopicHeaderMenu
                topic={activeTopic}
                size="icon-xs"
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
                  size="icon-xs"
                  variant="ghost"
                  className="relative"
                  disabled={topics.masterEnvironmentId === null}
                  onClick={() => setSchedulesOpen(true)}
                />
              }
              label={t("Scheduled tasks")}
            >
              <CalendarClockIcon className="size-3.5" />
              {enabledSchedulesCount > 0 ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-info"
                />
              ) : null}
            </SharedTooltipTrigger>

            {topics.canOperate ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    aria-label={t("Bot settings")}
                    size="icon-xs"
                    variant="ghost"
                    disabled={topics.bot === null}
                    onClick={() => setSettingsOpen(true)}
                  />
                }
                label={t("Bot settings")}
              >
                <Settings2Icon className="size-3.5" />
              </SharedTooltipTrigger>
            ) : null}

            <SharedTooltipTrigger
              render={
                <Button
                  aria-label={t("Open full screen")}
                  size="icon-xs"
                  variant="ghost"
                  onClick={onExpandFullScreen}
                />
              }
              label={t("Open full screen")}
            >
              <Maximize2Icon className="size-3.5" />
            </SharedTooltipTrigger>

            <SharedTooltipTrigger
              render={
                <Button aria-label={t("Close")} size="icon-xs" variant="ghost" onClick={onClose} />
              }
              label={t("Close")}
            >
              <XIcon className="size-3.5" />
            </SharedTooltipTrigger>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {topics.masterEnvironmentId !== null &&
          !topics.isDraftView &&
          topics.activeThreadId !== null ? (
            <ForkBoardMiniChat
              environmentId={topics.masterEnvironmentId}
              threadId={topics.activeThreadId}
              onJumpToThread={onExpandFullScreen}
            />
          ) : (
            <BotDraftPane
              key={topics.masterEnvironmentId}
              environmentId={topics.masterEnvironmentId}
              compact
              botDisplayName={topics.botDisplayName}
              canOperate={topics.canOperate}
              hostOffline={topics.masterEnvironmentId === null || !topics.masterEnv?.connected}
              sending={topics.sendingDraft}
              onSend={topics.sendDraftMessage}
            />
          )}

          {historyOpen ? (
            <div
              data-fork-bot-history-drawer=""
              className="absolute inset-0 z-20 flex overflow-hidden"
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
                  setHistoryOpen(false);
                }}
                onStartNewDraft={() => {
                  topics.startNewDraft();
                  setHistoryOpen(false);
                }}
                onRenameTopic={topics.renameTopic}
                onArchiveTopic={topics.archiveTopic}
                onRestoreTopic={async (topic) => {
                  const restored = await topics.restoreTopic(topic);
                  if (restored) {
                    setHistoryOpen(false);
                  }
                }}
                onDeleteTopic={topics.deleteTopic}
                onClose={() => setHistoryOpen(false)}
              />
              <button
                type="button"
                aria-label={t("Close")}
                onClick={() => setHistoryOpen(false)}
                className="min-w-0 flex-1 bg-background/50 backdrop-blur-xs"
              />
            </div>
          ) : null}
        </div>
      </section>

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
    </>
  );
}
