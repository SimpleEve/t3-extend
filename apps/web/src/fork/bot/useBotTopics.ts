// fork: shared Master Bot topics state & lifecycle actions (draft, switch, rename, archive, restore, delete).
import { useAtom, useAtomSet } from "@effect/atom-react";
import {
  botTopicDraftAtom,
  botTopicSendingAtom,
  emptyBotTopicDraft,
} from "@t3tools/client-runtime/fork/board/botTopicDraft";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isForkBotProjectId, type ModelSelection, type ThreadId } from "@t3tools/contracts";
import { useState } from "react";

import { findForMessageMatch, openThreadFindOnQuery } from "../../components/chat/threadFindStore";
import { toastManager } from "../../components/ui/toast";
import { useT } from "../../hooks/useT";
import { useThreadActions } from "../../hooks/useThreadActions";
import {
  refreshArchivedThreadsForEnvironment,
  useArchivedThreadSnapshots,
} from "../../lib/archivedThreadsState";
import { useAllQuietThreadShells } from "../../state/entities";
import { useThreadSearch } from "../../state/queries";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  forkBoardCommands,
  refreshForkBotState,
  useBoardEnvironments,
  useBoardUiStore,
  useBotAttentionStatus,
  useCanOperateBoard,
  useForkBotState,
  useMasterBoardEnvironmentId,
} from "../board/boardStore";
import {
  countHiddenAttentionTopics,
  filterBotTopics,
  normalizeBotTopicRename,
  pickNextBotTopicAfterRemoval,
  resolveActiveBotTopicId,
  selectBotTopicLists,
  type BotTopicItem,
  type BotTopicSearchMatch,
} from "./botTopics.logic";

function toastFailure(
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
  fallbackTitle: string,
): void {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  toastManager.add({
    type: "error",
    title: fallbackTitle,
    description: failure instanceof Error ? failure.message : String(failure),
  });
}

export function useBotTopics(options: { readonly loadArchived: boolean }) {
  const t = useT();
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const environments = useBoardEnvironments();
  const canOperate = useCanOperateBoard();
  const { state: botState } = useForkBotState(masterEnvironmentId);
  const botAttention = useBotAttentionStatus();
  const liveThreads = useAllQuietThreadShells();

  const selectedTopicId = useBoardUiStore((state) => state.botSelectedTopicId);
  const setSelectedTopicId = useBoardUiStore((state) => state.setBotSelectedTopicId);
  const draftMode = useBoardUiStore((state) => state.botDraftMode);
  const setDraftMode = useBoardUiStore((state) => state.setBotDraftMode);
  const setMasterEnvironmentId = useBoardUiStore((state) => state.setMasterEnvironmentId);

  const [searchQuery, setSearchQuery] = useState("");
  const isSearching = searchQuery.trim().length > 0;

  const archivedQueryEnvs =
    (options.loadArchived || isSearching) && masterEnvironmentId !== null
      ? [masterEnvironmentId]
      : [];
  const { snapshots: archivedSnapshots, isLoading: isLoadingArchived } =
    useArchivedThreadSnapshots(archivedQueryEnvs);

  const newBotTopic = useAtomCommand(forkBoardCommands.newBotTopic, { reportFailure: false });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const { archiveThread, unarchiveThread, deleteThread, confirmAndDeleteThread } =
    useThreadActions();

  const setTopicDraft = useAtomSet(botTopicDraftAtom(masterEnvironmentId));
  const [sendingDraft, setSendingDraft] = useAtom(botTopicSendingAtom(masterEnvironmentId));
  const [busyThreadId, setBusyThreadId] = useState<ThreadId | null>(null);
  const [pendingTopicId, setPendingTopicId] = useState<ThreadId | null>(null);

  const bot = botState?.bot ?? null;
  const botProjectId = bot?.projectId ?? null;
  const searchProjectId =
    botProjectId ??
    (masterEnvironmentId === null
      ? null
      : (liveThreads.find(
          (thread) =>
            thread.environmentId === masterEnvironmentId && isForkBotProjectId(thread.projectId),
        )?.projectId ?? null));
  const masterEnv =
    masterEnvironmentId === null
      ? null
      : (environments.find((env) => env.environmentId === masterEnvironmentId) ?? null);
  const botDisplayName = !bot?.name || bot.name === "主 Bot" ? t("Bot") : bot.name;

  const messageSearch = useThreadSearch(
    masterEnvironmentId !== null && searchProjectId !== null && isSearching
      ? [masterEnvironmentId]
      : [],
    searchQuery,
    masterEnvironmentId !== null && searchProjectId !== null
      ? { projectIdsByEnvironment: { [masterEnvironmentId]: [searchProjectId] } }
      : {},
  );

  const archivedThreads =
    masterEnvironmentId === null
      ? []
      : archivedSnapshots.flatMap(({ environmentId, snapshot }) =>
          environmentId === masterEnvironmentId
            ? snapshot.threads.map((thread) => presentThreadShell(environmentId, thread))
            : [],
        );

  const { activeTopics, archivedTopics } = selectBotTopicLists({
    masterEnvironmentId,
    botProjectId,
    liveThreads,
    archivedThreads,
    attentionThreadIds: botAttention.attentionThreadIds,
  });

  const contentMatchByThreadId = new Map<ThreadId, BotTopicSearchMatch>();
  if (isSearching && masterEnvironmentId !== null) {
    for (const match of messageSearch.matches) {
      if (match.environmentId !== masterEnvironmentId) continue;
      if (contentMatchByThreadId.has(match.threadId)) continue;
      contentMatchByThreadId.set(match.threadId, {
        source: match.source,
        snippet: match.snippet,
        query: messageSearch.query,
        ...(match.messageId !== undefined ? { messageId: match.messageId } : {}),
        ...(match.quality !== undefined ? { quality: match.quality } : {}),
      });
    }
  }

  const { activeResults: filteredActiveTopics, archivedResults: filteredArchivedTopics } =
    filterBotTopics({
      activeTopics,
      archivedTopics,
      query: searchQuery,
      contentMatchByThreadId,
    });

  const activeThreadId = resolveActiveBotTopicId({
    draftMode,
    selectedTopicId,
    pendingTopicId,
    botActiveThreadId: bot?.activeThreadId ?? null,
    activeTopics,
  });

  const activeTopic =
    activeThreadId === null
      ? null
      : (activeTopics.find((topic) => topic.threadId === activeThreadId) ?? null);
  const isDraftView = draftMode || activeThreadId === null;
  const hiddenAttentionCount = countHiddenAttentionTopics(activeTopics, activeThreadId);

  const selectTopic = (threadId: ThreadId, contentMatch?: BotTopicSearchMatch | null) => {
    setPendingTopicId(null);
    setSelectedTopicId(threadId);
    if (masterEnvironmentId !== null && contentMatch != null) {
      openThreadFindOnQuery(
        scopedThreadKey(scopeThreadRef(masterEnvironmentId, threadId)),
        findForMessageMatch(contentMatch, contentMatch.query),
      );
    }
  };

  const startNewDraft = () => {
    if (sendingDraft) return;
    setTopicDraft((draft) => (draft.text.trim() ? draft : emptyBotTopicDraft));
    setPendingTopicId(null);
    setDraftMode(true);
  };

  const selectMasterHost = (environmentId: typeof masterEnvironmentId) => {
    setPendingTopicId(null);
    setSearchQuery("");
    setMasterEnvironmentId(environmentId);
  };

  const sendDraftMessage = async (
    rawMessage: string,
    modelSelection: ModelSelection | null,
  ): Promise<boolean> => {
    const initialMessage = rawMessage.trim();
    if (
      initialMessage.length === 0 ||
      masterEnvironmentId === null ||
      !canOperate ||
      sendingDraft
    ) {
      return false;
    }
    setSendingDraft(true);
    const result = await newBotTopic({
      environmentId: masterEnvironmentId,
      input: { initialMessage, ...(modelSelection ? { modelSelection } : {}) },
    });
    setSendingDraft(false);
    if (result._tag === "Success") {
      const launchedId = result.value.bot.activeThreadId;
      setPendingTopicId(launchedId);
      setSelectedTopicId(launchedId);
      setDraftMode(false);
      refreshForkBotState(masterEnvironmentId);
      return true;
    }
    toastFailure(result, t("Could not start topic"));
    return false;
  };

  const renameTopic = async (
    threadId: ThreadId,
    rawTitle: string,
    currentTitle: string,
  ): Promise<boolean> => {
    if (masterEnvironmentId === null || !canOperate) return false;
    const resolution = normalizeBotTopicRename(rawTitle, currentTitle);
    if (resolution.kind === "empty") {
      toastManager.add({ type: "warning", title: t("Topic title cannot be empty") });
      return false;
    }
    if (resolution.kind === "unchanged") return true;
    setBusyThreadId(threadId);
    const result = await updateThreadMetadata({
      environmentId: masterEnvironmentId,
      input: { threadId, title: resolution.title },
    });
    setBusyThreadId(null);
    if (result._tag === "Success") {
      return true;
    }
    toastFailure(result, t("Failed to rename topic"));
    return false;
  };

  const archiveTopic = async (topic: BotTopicItem): Promise<void> => {
    if (masterEnvironmentId === null || !canOperate || busyThreadId !== null) return;
    if (!topic.canArchive) {
      toastManager.add({
        type: "warning",
        title: t("Stop the running reply before archiving"),
      });
      return;
    }
    const wasActive = activeThreadId === topic.threadId;
    const nextTopicId = wasActive
      ? pickNextBotTopicAfterRemoval(activeTopics, topic.threadId)
      : null;
    const ref = scopeThreadRef(masterEnvironmentId, topic.threadId);
    setBusyThreadId(topic.threadId);
    const result = await archiveThread(ref, {
      onArchived: () => {
        refreshForkBotState(masterEnvironmentId);
      },
    });
    setBusyThreadId(null);
    if (result._tag === "Success") {
      if (wasActive) {
        setPendingTopicId(null);
        if (nextTopicId !== null) {
          setSelectedTopicId(nextTopicId);
        } else {
          setSelectedTopicId(null);
          setDraftMode(true);
        }
      }
      refreshForkBotState(masterEnvironmentId);
      refreshArchivedThreadsForEnvironment(masterEnvironmentId);
      return;
    }
    toastFailure(result, t("Failed to archive topic"));
  };

  const restoreTopic = async (topic: BotTopicItem): Promise<boolean> => {
    if (masterEnvironmentId === null || !canOperate || busyThreadId !== null) return false;
    const ref = scopeThreadRef(masterEnvironmentId, topic.threadId);
    setBusyThreadId(topic.threadId);
    const result = await unarchiveThread(ref, { navigate: false });
    setBusyThreadId(null);
    if (result._tag === "Success") {
      setPendingTopicId(topic.threadId);
      setSelectedTopicId(topic.threadId);
      refreshForkBotState(masterEnvironmentId);
      refreshArchivedThreadsForEnvironment(masterEnvironmentId);
      toastManager.add({ type: "success", title: t("Topic restored") });
      return true;
    }
    toastFailure(result, t("Failed to restore topic"));
    return false;
  };

  const deleteTopic = async (topic: BotTopicItem): Promise<void> => {
    if (masterEnvironmentId === null || !canOperate || busyThreadId !== null) return;
    const wasActive = activeThreadId === topic.threadId;
    const nextTopicId =
      wasActive && topic.archivedAt === null
        ? pickNextBotTopicAfterRemoval(activeTopics, topic.threadId)
        : null;
    const ref = scopeThreadRef(masterEnvironmentId, topic.threadId);
    setBusyThreadId(topic.threadId);
    const result = topic.isEmpty
      ? await deleteThread(ref)
      : await confirmAndDeleteThread(ref, topic.title);
    setBusyThreadId(null);
    if (result._tag === "Failure") {
      toastFailure(result, t("Failed to delete topic"));
      return;
    }
    // confirmAndDeleteThread resolves with undefined when the user cancels the dialog.
    if (result.value === undefined) return;
    if (wasActive) {
      setPendingTopicId(null);
      if (nextTopicId !== null) {
        setSelectedTopicId(nextTopicId);
      } else {
        setSelectedTopicId(null);
        setDraftMode(true);
      }
    }
    refreshForkBotState(masterEnvironmentId);
    refreshArchivedThreadsForEnvironment(masterEnvironmentId);
    toastManager.add({ type: "success", title: t("Topic deleted") });
  };

  return {
    masterEnvironmentId,
    masterEnv,
    environments,
    canOperate,
    bot,
    botDisplayName,
    activeTopics,
    archivedTopics,
    filteredActiveTopics,
    filteredArchivedTopics,
    searchQuery,
    setSearchQuery,
    isSearching,
    isSearchPending: isSearching && messageSearch.isPending,
    isLoadingArchived,
    activeThreadId,
    activeTopic,
    isDraftView,
    draftMode,
    hiddenAttentionCount,
    sendingDraft,
    busyThreadId,
    selectTopic,
    startNewDraft,
    selectMasterHost,
    sendDraftMessage,
    renameTopic,
    archiveTopic,
    restoreTopic,
    deleteTopic,
  };
}
