// fork: lays the active threads of the mobile list out by project, then worktree.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildProjectViewFolders,
  flattenProjectViewFolders,
  groupThreadsByProject,
  sidebarGroupCollapseKey,
  type ProjectViewRow,
  type SidebarViewMode,
} from "@t3tools/client-runtime/state/thread-grouping";
import { sortWorkingThreadsBySend } from "@t3tools/client-runtime/state/thread-inbox";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type { ScopedProjectRef } from "@t3tools/contracts";

/** The default when the caller expands no folder, so a render does not allocate a new set. */
const NO_SHOWN_KEYS: ReadonlySet<string> = new Set();

/** Search lists matches by rank, so a search leaves the grouped layout until it is cleared. */
export function isGroupedByProject(viewMode: SidebarViewMode, searchQuery: string): boolean {
  return viewMode === "project" && searchQuery.trim().length === 0;
}

/** The persisted fold key of a project folder, which the folder header toggles by project key. */
export function projectCollapseKey(projectKey: string): string {
  return sidebarGroupCollapseKey("project", { kind: "project", projectKey });
}

export interface ThreadListProjectGroup {
  readonly projectKey: string;
  readonly title: string;
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
  /** A pinned project stays listed with no threads, so its `+` can start one. */
  readonly keepEmpty?: boolean;
}

type ProjectViewRowOf = ProjectViewRow<ThreadListProjectGroup, EnvironmentThreadShell>;

export type ThreadListProjectRow =
  | (Extract<
      ProjectViewRow<ThreadListProjectGroup, EnvironmentThreadShell>,
      { kind: "project" }
    > & {
      /** Threads the six-row preview leaves out, for the folder's dot and its "show more" row. */
      readonly previewHidden: readonly EnvironmentThreadShell[];
      readonly canShowLess: boolean;
    })
  | Exclude<ProjectViewRowOf, { kind: "project" }>
  | { readonly kind: "more"; readonly projectKey: string; readonly hiddenCount: number };

/** Holds the threads of projects the catalog does not list, so none vanish from the list. */
export const OTHER_PROJECTS_GROUP_KEY = "<other>";

/**
 * `items` is the status layout built without a Working shelf: pinned rows first, then the
 * active rows up to the first shelf. Only the active rows are regrouped; pinned, snoozed, and
 * settled threads keep their places, like the web sidebar's project view.
 */
export function buildThreadListProjectRows(input: {
  readonly items: ReadonlyArray<{
    readonly thread: EnvironmentThreadShell;
    readonly pinned: boolean;
  }>;
  readonly firstShelfIndex: number | null;
  readonly groups: ReadonlyArray<ThreadListProjectGroup>;
  readonly collapsedKeys: ReadonlySet<string>;
  /** Project keys whose preview the viewer opened with "Show more". */
  readonly showAllKeys?: ReadonlySet<string>;
  readonly openThreadKey: string | null;
  readonly otherTitle: string;
}): { readonly activeStart: number; readonly rows: ThreadListProjectRow[] } {
  const activeStart = input.items.findIndex((item) => !item.pinned);
  const start = activeStart === -1 ? input.items.length : activeStart;
  const end = input.firstShelfIndex ?? input.items.length;
  const active = sortWorkingThreadsBySend(
    input.items.slice(start, Math.max(start, end)).map((item) => item.thread),
  );

  const known = new Set(
    input.groups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
    ),
  );
  const orphanRefs = new Map<string, ScopedProjectRef>();
  for (const thread of active) {
    const key = `${thread.environmentId}:${thread.projectId}`;
    if (!known.has(key) && !orphanRefs.has(key)) {
      orphanRefs.set(key, { environmentId: thread.environmentId, projectId: thread.projectId });
    }
  }
  const groups =
    orphanRefs.size === 0
      ? input.groups
      : [
          ...input.groups,
          {
            projectKey: OTHER_PROJECTS_GROUP_KEY,
            title: input.otherTitle,
            memberProjectRefs: [...orphanRefs.values()],
          },
        ];

  const folders = buildProjectViewFolders({
    folders: groupThreadsByProject(groups, active, (group) => group.keepEmpty === true),
    isCollapsed: (collapseKey) => input.collapsedKeys.has(collapseKey),
    openThreadKey: input.openThreadKey,
    threadKey: (thread) => `${thread.environmentId}:${thread.id}`,
  });
  const threadKey = (thread: EnvironmentThreadShell) => `${thread.environmentId}:${thread.id}`;
  return {
    activeStart: start,
    rows: previewProjectRows(
      flattenProjectViewFolders(folders),
      input.showAllKeys ?? NO_SHOWN_KEYS,
      input.openThreadKey,
      threadKey,
    ),
  };
}

/**
 * Upstream's folder preview: an open folder lists its first six rows, in screen order across
 * its worktrees, then a row for the rest. The open thread stays listed, and a worktree
 * header goes when none of its rows is left.
 */
function previewProjectRows(
  rows: ReadonlyArray<ProjectViewRowOf>,
  showAllKeys: ReadonlySet<string>,
  openThreadKey: string | null,
  threadKey: (thread: EnvironmentThreadShell) => string,
): ThreadListProjectRow[] {
  const out: ThreadListProjectRow[] = [];
  let index = 0;
  while (index < rows.length) {
    const head = rows[index]!;
    let end = index + 1;
    while (end < rows.length && rows[end]!.kind !== "project") end += 1;
    if (head.kind !== "project") {
      out.push(...(rows.slice(index, end) as ThreadListProjectRow[]));
      index = end;
      continue;
    }
    const segment = rows.slice(index + 1, end);
    const listed = segment.filter((row) => row.kind === "thread").length;
    const showAll = !head.collapsed && showAllKeys.has(head.group.projectKey);
    if (head.collapsed || listed <= PROJECT_FOLDER_PREVIEW_COUNT) {
      out.push(
        { ...head, previewHidden: [], canShowLess: false },
        ...(segment as ThreadListProjectRow[]),
      );
    } else if (showAll) {
      out.push(
        { ...head, previewHidden: [], canShowLess: true },
        ...(segment as ThreadListProjectRow[]),
        { kind: "more", projectKey: head.group.projectKey, hiddenCount: 0 },
      );
    } else {
      const hidden: EnvironmentThreadShell[] = [];
      const kept: ThreadListProjectRow[] = [];
      let shown = 0;
      let pendingHeader: ThreadListProjectRow | null = null;
      for (const row of segment) {
        if (row.kind === "worktree") {
          pendingHeader = row;
          if (row.worktree.visibleThreads.length === 0) {
            kept.push(row);
            pendingHeader = null;
          }
          continue;
        }
        if (row.kind !== "thread") continue;
        if (shown < PROJECT_FOLDER_PREVIEW_COUNT || threadKey(row.thread) === openThreadKey) {
          shown += 1;
          if (pendingHeader) kept.push(pendingHeader);
          pendingHeader = null;
          kept.push(row);
        } else {
          hidden.push(row.thread);
        }
      }
      out.push({ ...head, previewHidden: hidden, canShowLess: false }, ...kept);
      if (hidden.length > 0) {
        out.push({ kind: "more", projectKey: head.group.projectKey, hiddenCount: hidden.length });
      }
    }
    index = end;
  }
  return out;
}
