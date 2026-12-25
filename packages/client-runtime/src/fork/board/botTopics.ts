// fork: shared pure selectors and state helpers for Master Bot topic history, archiving, and search.
import {
  FORK_BOT_PROJECT_ID_PREFIX,
  type EnvironmentId,
  type OrchestrationThreadSearchMatch,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { findSearchTokenRanges } from "@t3tools/shared/paletteSearch";

import {
  threadRuntimeCanArchive,
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "../../state/models.ts";
import { threadTitleMatchesQuery } from "../../state/threadSearch.ts";

export interface BotTopicItem {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly needsAttention: boolean;
  readonly isWorking: boolean;
  readonly canArchive: boolean;
  readonly isEmpty: boolean;
}

export type BotTopicSearchMatch = Pick<
  OrchestrationThreadSearchMatch,
  "source" | "snippet" | "messageId" | "quality"
> & {
  readonly query: string;
};

export interface BotTopicSearchRow {
  readonly topic: BotTopicItem;
  readonly contentMatch: BotTopicSearchMatch | null;
}

export type BotTopicRenameResolution =
  | { readonly kind: "empty" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "rename"; readonly title: string };

function isBotWorkspaceProject(projectId: ProjectId, botProjectId: ProjectId | null): boolean {
  return (
    (botProjectId !== null && projectId === botProjectId) ||
    projectId.startsWith(FORK_BOT_PROJECT_ID_PREFIX)
  );
}

function isTopLevelBotTopicShell(
  thread: EnvironmentThreadShell,
  masterEnvironmentId: EnvironmentId,
  botProjectId: ProjectId | null,
): boolean {
  if (thread.environmentId !== masterEnvironmentId) return false;
  if (thread.deletedAt !== null) return false;
  if (!isBotWorkspaceProject(thread.projectId, botProjectId)) return false;
  if (
    thread.lineage.relationshipToParent === "subagent" ||
    thread.lineage.sideChat === true ||
    thread.lineage.workflowStep === true
  ) {
    return false;
  }
  return true;
}

function toBotTopicItem(
  thread: EnvironmentThreadShell,
  attentionThreadIds: ReadonlySet<ThreadId>,
): BotTopicItem {
  const isWorking =
    threadRuntimeIsActive(thread.runtime) ||
    thread.remoteWorking === true ||
    (thread.pendingBackgroundTasks?.length ?? 0) > 0 ||
    thread.blockedOnThreadWait === true;
  return {
    threadId: thread.id,
    title: thread.title,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    archivedAt: thread.archivedAt,
    needsAttention: thread.archivedAt === null && attentionThreadIds.has(thread.id),
    isWorking: thread.archivedAt === null && isWorking,
    canArchive: thread.archivedAt === null && threadRuntimeCanArchive(thread.runtime),
    isEmpty:
      thread.visibleItemCount === 0 &&
      thread.latestRun === null &&
      thread.latestUserMessageAt === null,
  };
}

export function selectBotTopicLists(input: {
  readonly masterEnvironmentId: EnvironmentId | null;
  readonly botProjectId: ProjectId | null;
  readonly liveThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly archivedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly attentionThreadIds: ReadonlySet<ThreadId>;
}): {
  readonly activeTopics: ReadonlyArray<BotTopicItem>;
  readonly archivedTopics: ReadonlyArray<BotTopicItem>;
} {
  if (input.masterEnvironmentId === null) {
    return { activeTopics: [], archivedTopics: [] };
  }

  const activeById = new Map<ThreadId, BotTopicItem>();
  for (const thread of input.liveThreads) {
    if (thread.archivedAt !== null) continue;
    if (!isTopLevelBotTopicShell(thread, input.masterEnvironmentId, input.botProjectId)) continue;
    activeById.set(thread.id, toBotTopicItem(thread, input.attentionThreadIds));
  }

  const activeTopics = [...activeById.values()].sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || right.threadId.localeCompare(left.threadId),
  );

  const archivedById = new Map<ThreadId, BotTopicItem>();
  for (const thread of input.archivedThreads) {
    if (activeById.has(thread.id)) continue;
    if (!isTopLevelBotTopicShell(thread, input.masterEnvironmentId, input.botProjectId)) continue;
    archivedById.set(thread.id, toBotTopicItem(thread, input.attentionThreadIds));
  }

  const archivedTopics = [...archivedById.values()].sort((left, right) => {
    const leftKey = left.archivedAt ?? left.updatedAt;
    const rightKey = right.archivedAt ?? right.updatedAt;
    return rightKey.localeCompare(leftKey) || right.threadId.localeCompare(left.threadId);
  });

  return { activeTopics, archivedTopics };
}

export function resolveActiveBotTopicId(input: {
  readonly draftMode: boolean;
  readonly selectedTopicId: ThreadId | null;
  readonly pendingTopicId?: ThreadId | null;
  readonly botActiveThreadId: ThreadId | null;
  readonly activeTopics: ReadonlyArray<Pick<BotTopicItem, "threadId">>;
}): ThreadId | null {
  if (input.draftMode) return null;
  if (input.pendingTopicId != null && input.selectedTopicId === input.pendingTopicId) {
    return input.pendingTopicId;
  }
  if (
    input.selectedTopicId !== null &&
    input.activeTopics.some((topic) => topic.threadId === input.selectedTopicId)
  ) {
    return input.selectedTopicId;
  }
  if (
    input.botActiveThreadId !== null &&
    input.activeTopics.some((topic) => topic.threadId === input.botActiveThreadId)
  ) {
    return input.botActiveThreadId;
  }
  return input.activeTopics[0]?.threadId ?? null;
}

export function pickNextBotTopicAfterRemoval(
  activeTopics: ReadonlyArray<Pick<BotTopicItem, "threadId">>,
  removedThreadId: ThreadId,
): ThreadId | null {
  const index = activeTopics.findIndex((topic) => topic.threadId === removedThreadId);
  if (index === -1) {
    return activeTopics[0]?.threadId ?? null;
  }
  return activeTopics[index + 1]?.threadId ?? activeTopics[index - 1]?.threadId ?? null;
}

export function countHiddenAttentionTopics(
  activeTopics: ReadonlyArray<Pick<BotTopicItem, "threadId" | "needsAttention">>,
  activeThreadId: ThreadId | null,
): number {
  let count = 0;
  for (const topic of activeTopics) {
    if (topic.needsAttention && topic.threadId !== activeThreadId) {
      count += 1;
    }
  }
  return count;
}

export function normalizeBotTopicRename(
  rawTitle: string,
  currentTitle: string,
): BotTopicRenameResolution {
  const trimmed = rawTitle.trim();
  if (trimmed.length === 0) return { kind: "empty" };
  if (trimmed === currentTitle.trim()) return { kind: "unchanged" };
  return { kind: "rename", title: trimmed };
}

export function filterBotTopics(input: {
  readonly activeTopics: ReadonlyArray<BotTopicItem>;
  readonly archivedTopics: ReadonlyArray<BotTopicItem>;
  readonly query: string;
  readonly contentMatchByThreadId?: ReadonlyMap<ThreadId, BotTopicSearchMatch> | undefined;
}): {
  readonly activeResults: ReadonlyArray<BotTopicSearchRow>;
  readonly archivedResults: ReadonlyArray<BotTopicItem>;
} {
  const trimmed = input.query.trim();
  if (trimmed.length === 0) {
    return {
      activeResults: input.activeTopics.map((topic) => ({ topic, contentMatch: null })),
      archivedResults: input.archivedTopics,
    };
  }

  const contentMatches = input.contentMatchByThreadId;
  const activeById = new Map(input.activeTopics.map((topic) => [topic.threadId, topic] as const));
  const seenActive = new Set<ThreadId>();
  const activeResults: BotTopicSearchRow[] = [];

  for (const topic of input.activeTopics) {
    if (!threadTitleMatchesQuery(topic.title, trimmed)) continue;
    seenActive.add(topic.threadId);
    activeResults.push({
      topic,
      contentMatch: contentMatches?.get(topic.threadId) ?? null,
    });
  }

  if (contentMatches !== undefined) {
    for (const [threadId, contentMatch] of contentMatches) {
      if (seenActive.has(threadId)) continue;
      const topic = activeById.get(threadId);
      if (topic === undefined) continue;
      seenActive.add(threadId);
      activeResults.push({ topic, contentMatch });
    }
  }

  const archivedResults = input.archivedTopics.filter((topic) =>
    threadTitleMatchesQuery(topic.title, trimmed),
  );

  return { activeResults, archivedResults };
}

const ASCII_WORD_CHAR = /[A-Za-z0-9]/;

function codePointDisplayWidth(codePoint: number): number {
  return codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      codePoint >= 0x1f300)
    ? 2
    : 1;
}

function stringDisplayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    width += codePointDisplayWidth(char.codePointAt(0) ?? 0);
  }
  return width;
}

/** Trim a long leading prefix so the first search hit stays visible in narrow Bot topic lists. */
export function focusBotSearchSnippet(
  snippet: string,
  query: string,
  options?: {
    readonly maxLeadUnits?: number;
    readonly maxVisibleUnits?: number;
  },
): string {
  const maxLeadUnits = options?.maxLeadUnits ?? 8;
  const maxVisibleUnits = options?.maxVisibleUnits ?? 22;
  const first = findSearchTokenRanges(snippet, query)[0];
  if (!first) return snippet;
  if (stringDisplayWidth(snippet.slice(0, first.end)) <= maxVisibleUnits) {
    return snippet;
  }

  const prefixChars: Array<{ readonly offset: number; readonly width: number }> = [];
  let offset = 0;
  for (const char of snippet.slice(0, first.start)) {
    prefixChars.push({ offset, width: codePointDisplayWidth(char.codePointAt(0) ?? 0) });
    offset += char.length;
  }

  let leadWidth = 0;
  let cutIndex = first.start;
  for (let index = prefixChars.length - 1; index >= 0; index -= 1) {
    const entry = prefixChars[index]!;
    if (leadWidth + entry.width > maxLeadUnits) break;
    leadWidth += entry.width;
    cutIndex = entry.offset;
  }

  if (cutIndex === 0) return snippet;

  if (
    ASCII_WORD_CHAR.test(snippet[cutIndex - 1] ?? "") &&
    ASCII_WORD_CHAR.test(snippet[cutIndex] ?? "")
  ) {
    let wordBoundary = cutIndex;
    while (wordBoundary < first.start && ASCII_WORD_CHAR.test(snippet[wordBoundary] ?? "")) {
      wordBoundary += 1;
    }
    if (wordBoundary < first.start) {
      cutIndex = wordBoundary;
    }
  }

  const trimmedTail = snippet.slice(cutIndex).replace(/^[\s…]+/u, "");
  return trimmedTail.length > 0 ? `…${trimmedTail}` : snippet;
}
