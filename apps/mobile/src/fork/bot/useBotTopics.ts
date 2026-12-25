// fork: mobile Master Bot topics state and lifecycle actions (draft, switch, search, rename, archive, restore, delete).
import { useAtom, useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  botTopicDraftAtom,
  botTopicSendingAtom,
  emptyBotTopicDraft,
} from "@t3tools/client-runtime/fork/board/botTopicDraft";
import {
  countHiddenAttentionTopics,
  filterBotTopics,
  normalizeBotTopicRename,
  pickNextBotTopicAfterRemoval,
  resolveActiveBotTopicId,
  selectBotTopicLists,
  type BotTopicItem,
  type BotTopicSearchMatch,
} from "@t3tools/client-runtime/fork/board/botTopics";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isForkBotProjectId, type ModelSelection, type ThreadId } from "@t3tools/contracts";
import { useMemo, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import {
  refreshArchivedThreadsForEnvironment,
  useArchivedThreadSnapshots,
} from "../../features/archive/useArchivedThreadSnapshots";
import { useT } from "../../hooks/useT";
import { useThreadSearch } from "../../state/queries";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  forkBoardCommands,
  mobileBotDraftModeAtom,
  mobileBotSelectedTopicAtom,
  refreshForkBotState,
  setMobileBotDraftMode,
  setMobileBotSelectedTopic,
  useAllQuietThreadShells,
  useBoardEnvironments,
  useBoardPreferences,
  useBotAttentionStatus,
  useCanOperateBoard,
  useForkBotState,
  useMasterBoardEnvironmentId,
} from "../board/boardStore";

function alertFailure(
  result: { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly cause: unknown },
  fallbackTitle: string,
): void {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result as never)) return;
  const failure = squashAtomCommandFailure(result as never);
  Dialog.alert(fallbackTitle, failure instanceof Error ? failure.message : String(failure));
}

export function useMobileBotTopics(options: { readonly loadArchived: boolean }) {
  const t = useT();
  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const environments = useBoardEnvironments();
  const canOperate = useCanOperateBoard();
  const { setMasterEnvironmentId } = useBoardPreferences();
  const { state: botState, loading: botLoading } = useForkBotState(masterEnvironmentId);
  const botAttention = useBotAttentionStatus();
  const liveThreads = useAllQuietThreadShells();

  const selectedTopicId = useAtomValue(mobileBotSelectedTopicAtom);
  const draftMode = useAtomValue(mobileBotDraftModeAtom);

  const [searchQuery, setSearchQuery] = useState("");
  const isSearching = searchQuery.trim().length > 0;

  const archivedQueryEnvs = useMemo(
    () =>
      (options.loadArchived || isSearching) && masterEnvironmentId !== null
        ? [masterEnvironmentId]
        : [],
    [options.loadArchived, isSearching, masterEnvironmentId],
  );
  const { snapshots: archivedSnapshots, isLoading: isLoadingArchived } =
    useArchivedThreadSnapshots(archivedQueryEnvs);

  const newBotTopic = useAtomCommand(forkBoardCommands.newBotTopic, { reportFailure: false });
  const updateThreadMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const archiveThreadCmd = useAtomCommand(threadEnvironment.archive, { reportFailure: false });
  const unarchiveThreadCmd = useAtomCommand(threadEnvironment.unarchive, { reportFailure: false });
  const deleteThreadCmd = useAtomCommand(threadEnvironment.delete, { reportFailure: false });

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
  const hiddenAttentionCount = countHiddenAttentionTopics(activeTopics, activeThreadId);

  const selectTopic = (threadId: ThreadId) => {
    setPendingTopicId(null);
    setMobileBotSelectedTopic(threadId);
  };

  const startNewDraft = () => {
    if (sendingDraft) return;
    setTopicDraft((draft) => (draft.text.trim() ? draft : emptyBotTopicDraft));
    setPendingTopicId(null);
    setMobileBotDraftMode(true);
  };

  const selectMasterHost = (environmentId: typeof masterEnvironmentId) => {
    setPendingTopicId(null);
    setSearchQuery("");
    setMasterEnvironmentId(environmentId);
  };

  const sendDraftMessage = async (
    rawMessage: string,
    modelSelection: ModelSelection | null,
  ): Promise<ThreadId | null> => {
    const initialMessage = rawMessage.trim();
    if (
      initialMessage.length === 0 ||
      masterEnvironmentId === null ||
      !canOperate ||
      sendingDraft
    ) {
      return null;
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
      setMobileBotSelectedTopic(launchedId);
      setMobileBotDraftMode(false);
      refreshForkBotState(masterEnvironmentId);
      return launchedId;
    }
    alertFailure(result, t("Could not start topic"));
    return null;
  };

  const renameTopic = async (
    threadId: ThreadId,
    rawTitle: string,
    currentTitle: string,
  ): Promise<boolean> => {
    if (masterEnvironmentId === null || !canOperate) return false;
    const resolution = normalizeBotTopicRename(rawTitle, currentTitle);
    if (resolution.kind === "empty") {
      Dialog.alert(t("Rename topic"), t("Topic title cannot be empty"));
      return false;
    }
    if (resolution.kind === "unchanged") return true;
    setBusyThreadId(threadId);
    const result = await updateThreadMetadata({
      environmentId: masterEnvironmentId,
      input: { threadId, title: resolution.title },
    });
    setBusyThreadId(null);
    if (result._tag === "Success") return true;
    alertFailure(result, t("Failed to rename topic"));
    return false;
  };

  const archiveTopic = async (topic: BotTopicItem): Promise<ThreadId | null | undefined> => {
    if (masterEnvironmentId === null || !canOperate || busyThreadId !== null) return undefined;
    if (!topic.canArchive) {
      Dialog.alert(t("Archive topic"), t("Stop the running reply before archiving"));
      return undefined;
    }
    const wasActive = activeThreadId === topic.threadId;
    const nextTopicId = wasActive
      ? pickNextBotTopicAfterRemoval(activeTopics, topic.threadId)
      : null;
    setBusyThreadId(topic.threadId);
    const result = await archiveThreadCmd({
      environmentId: masterEnvironmentId,
      input: { threadId: topic.threadId },
    });
    setBusyThreadId(null);
    if (result._tag === "Success") {
      if (wasActive) {
        setPendingTopicId(null);
        if (nextTopicId !== null) {
          setMobileBotSelectedTopic(nextTopicId);
        } else {
          setMobileBotSelectedTopic(null);
          setMobileBotDraftMode(true);
        }
      }
      refreshForkBotState(masterEnvironmentId);
      refreshArchivedThreadsForEnvironment(masterEnvironmentId);
      return nextTopicId;
    }
    alertFailure(result, t("Failed to archive topic"));
    return undefined;
  };

  const restoreTopic = async (topic: BotTopicItem): Promise<boolean> => {
    if (masterEnvironmentId === null || !canOperate || busyThreadId !== null) return false;
    setBusyThreadId(topic.threadId);
    const result = await unarchiveThreadCmd({
      environmentId: masterEnvironmentId,
      input: { threadId: topic.threadId },
    });
    setBusyThreadId(null);
    if (result._tag === "Success") {
      setPendingTopicId(topic.threadId);
      setMobileBotSelectedTopic(topic.threadId);
      refreshForkBotState(masterEnvironmentId);
      refreshArchivedThreadsForEnvironment(masterEnvironmentId);
      return true;
    }
    alertFailure(result, t("Failed to restore topic"));
    return false;
  };

  const deleteTopic = async (topic: BotTopicItem): Promise<ThreadId | null | undefined> => {
    if (masterEnvironmentId === null || !canOperate || busyThreadId !== null) return undefined;
    if (!topic.isEmpty) {
      const confirmed = await new Promise<boolean>((resolve) => {
        Dialog.alert(t("Delete topic"), topic.title || t("Untitled topic"), [
          { text: t("Cancel"), style: "cancel", onPress: () => resolve(false) },
          { text: t("Delete topic"), style: "destructive", onPress: () => resolve(true) },
        ]);
      });
      if (!confirmed) return undefined;
    }
    const wasActive = activeThreadId === topic.threadId;
    const nextTopicId =
      wasActive && topic.archivedAt === null
        ? pickNextBotTopicAfterRemoval(activeTopics, topic.threadId)
        : null;
    setBusyThreadId(topic.threadId);
    const result = await deleteThreadCmd({
      environmentId: masterEnvironmentId,
      input: { threadId: topic.threadId },
    });
    setBusyThreadId(null);
    if (result._tag !== "Success") {
      alertFailure(result, t("Failed to delete topic"));
      return undefined;
    }
    if (wasActive) {
      setPendingTopicId(null);
      if (nextTopicId !== null) {
        setMobileBotSelectedTopic(nextTopicId);
      } else {
        setMobileBotSelectedTopic(null);
        setMobileBotDraftMode(true);
      }
    }
    refreshForkBotState(masterEnvironmentId);
    refreshArchivedThreadsForEnvironment(masterEnvironmentId);
    return nextTopicId;
  };

  return {
    masterEnvironmentId,
    masterEnv,
    environments,
    canOperate,
    bot,
    botLoading,
    botDisplayName,
    botAttention,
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
