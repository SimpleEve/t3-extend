// fork: desktop pet. Folds every thread across environments and projects into the one state
// the pet shows. It reuses the sidebar's own status rules, so the pet never calls for help
// while the sidebar says nothing is wrong.
import type { EnvironmentThreadShell } from "./models.ts";
import { hasUnseenCompletion, resolveSidebarRowStatus } from "./threadGrouping.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

/** Most urgent first; the order is the priority table of the design. */
const PET_CATEGORIES = ["waiting", "failed", "review", "working"] as const;
export type PetCategory = (typeof PET_CATEGORIES)[number];

/** What the pet stays in: a category, or `idle` when nothing needs it. */
export type PetResidentState = PetCategory | "idle";

export type PetThreadInput = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "updatedAt"
  | "archivedAt"
  | "deletedAt"
  | "settledOverride"
  | "snoozedUntil"
  | "snoozedAt"
  | "latestRun"
  | "latestUserMessageAt"
  | "runtime"
  | "blockedOnThreadWait"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingUserInputAt"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "lastVisitedAt"
>;

export interface PetThreadEntry {
  /** `${environmentId}:${threadId}`, unique across machines. */
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly category: PetCategory;
  /** Epoch ms of the thread's latest activity, for ordering inside a category. */
  readonly activityAt: number;
}

export interface PetStatus {
  readonly resident: PetResidentState;
  /** How many threads sit in each category. */
  readonly counts: Readonly<Record<PetCategory, number>>;
  /** The thread the pet points at: the newest one of the most urgent category. */
  readonly top: PetThreadEntry | null;
  /** Threads other than `top` that need a look (every category except `working`). */
  readonly others: number;
  /** All threads in priority order, for the orb's list. */
  readonly entries: readonly PetThreadEntry[];
}

export type PetReaction = "greet" | "jump";

export interface PetStatusOptions {
  /** `${environmentId}:${projectId}` keys to watch, or null for every project. */
  readonly projectKeys?: ReadonlySet<string> | null | undefined;
  readonly now: string;
}

export const EMPTY_PET_STATUS: PetStatus = {
  resident: "idle",
  counts: { waiting: 0, failed: 0, review: 0, working: 0 },
  top: null,
  others: 0,
  entries: [],
};

function activityAt(thread: PetThreadInput): number {
  let latest = 0;
  for (const candidate of [
    thread.updatedAt,
    thread.latestRun?.completedAt,
    thread.latestRun?.requestedAt,
  ]) {
    const parsed = candidate == null ? Number.NaN : Date.parse(candidate);
    if (!Number.isNaN(parsed) && parsed > latest) latest = parsed;
  }
  return latest;
}

/** The category a thread counts under, or null when the pet has no use for it. */
export function petCategoryOf(thread: PetThreadInput, now: string): PetCategory | null {
  // Gone, or put away on purpose, means it is not asking for attention.
  if (thread.archivedAt != null || thread.deletedAt != null) return null;
  if (thread.settledOverride === "settled") return null;
  if (effectiveSnoozed(thread, { now })) return null;
  const status = resolveSidebarRowStatus(thread);
  switch (status) {
    case "approval":
    case "input":
    case "request":
    case "limited":
      return "waiting";
    case "failed":
      return "failed";
    case "working":
    case "preparing":
      return "working";
    case "ready":
      return hasUnseenCompletion(thread) ? "review" : null;
    default:
      return null;
  }
}

/** Folds the threads into the pet's state. Pure: the same threads always give the same status. */
export function aggregatePetStatus(
  threads: ReadonlyArray<PetThreadInput>,
  options: PetStatusOptions,
): PetStatus {
  const counts: Record<PetCategory, number> = { waiting: 0, failed: 0, review: 0, working: 0 };
  const entries: PetThreadEntry[] = [];
  for (const thread of threads) {
    if (
      options.projectKeys != null &&
      options.projectKeys.size > 0 &&
      !options.projectKeys.has(`${thread.environmentId}:${thread.projectId}`)
    ) {
      continue;
    }
    const category = petCategoryOf(thread, options.now);
    if (category === null) continue;
    counts[category] += 1;
    entries.push({
      key: `${thread.environmentId}:${thread.id}`,
      environmentId: thread.environmentId,
      threadId: thread.id,
      projectId: thread.projectId,
      title: thread.title,
      category,
      activityAt: activityAt(thread),
    });
  }
  if (entries.length === 0) return EMPTY_PET_STATUS;
  const rank = (category: PetCategory) => PET_CATEGORIES.indexOf(category);
  entries.sort(
    (left, right) =>
      rank(left.category) - rank(right.category) ||
      right.activityAt - left.activityAt ||
      left.key.localeCompare(right.key),
  );
  const top = entries[0] ?? null;
  const needAttention = counts.waiting + counts.failed + counts.review;
  return {
    resident: top?.category ?? "idle",
    counts,
    top,
    others: Math.max(0, (top?.category === "working" ? entries.length : needAttention) - 1),
    entries,
  };
}

/**
 * The one-off animation for the change from `previous` to `next`, or null. The first status
 * after startup has no `previous`, so reconnecting never replays a backlog as fanfare.
 */
export function resolvePetStatusReaction(
  previous: PetStatus | null,
  next: PetStatus,
): PetReaction | null {
  if (previous === null) return null;
  const before = new Map(previous.entries.map((entry) => [entry.key, entry.category]));
  let appeared: PetCategory | null = null;
  for (const entry of next.entries) {
    if (before.get(entry.key) === entry.category) continue;
    const rank = PET_CATEGORIES.indexOf(entry.category);
    if (appeared === null || rank < PET_CATEGORIES.indexOf(appeared)) appeared = entry.category;
  }
  // A new request greets; a new failure goes straight to its own state; a finish cheers.
  if (appeared === "waiting") return "greet";
  if (appeared === "review") return next.resident === "review" ? "jump" : null;
  return null;
}

/** Whether two statuses would look the same on screen; a drawing is only redone when they differ. */
export function petStatusEqual(left: PetStatus, right: PetStatus): boolean {
  if (left === right) return true;
  if (left.resident !== right.resident || left.others !== right.others) return false;
  if (PET_CATEGORIES.some((category) => left.counts[category] !== right.counts[category])) {
    return false;
  }
  if (left.entries.length !== right.entries.length) return false;
  return left.entries.every((entry, index) => {
    const other = right.entries[index];
    return (
      other !== undefined &&
      entry.key === other.key &&
      entry.category === other.category &&
      entry.title === other.title
    );
  });
}
