// fork: desktop pet. Folds every thread across environments and projects into the one state
// the pet shows. It reuses the sidebar's own status rules, so the pet never calls for help
// while the sidebar says nothing is wrong.
import {
  EMPTY_PET_STATUS,
  PET_CATEGORIES,
  type PetCategory,
  type PetReaction,
  type PetResidentState,
  type PetStatus,
  type PetThreadEntry,
} from "@t3tools/shared/petStatus";

import type { EnvironmentThreadShell } from "./models.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "./threadStatus.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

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

export interface PetStatusOptions {
  /** `${environmentId}:${projectId}` keys to watch, or null for every project. */
  readonly projectKeys?: ReadonlySet<string> | null | undefined;
  readonly now: string;
}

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
  const status = resolveThreadListRowStatus(thread);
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

const REACTION_PRIORITY = (category: PetCategory) => PET_CATEGORIES.indexOf(category);

export interface PetChange {
  readonly reaction: PetReaction | null;
  readonly sound: PetResidentState | null;
}

/**
 * Notices what really changed, not what was already there. It remembers each thread's last
 * category; a thread seen for the first time, and every thread of an environment that just
 * connected, is only remembered. Otherwise the batch arriving after a start or a reconnect
 * would all look new.
 */
export class PetChangeTracker {
  private known = new Map<string, PetCategory | null>();
  private environments = new Set<string>();
  private resident: PetResidentState | null = null;

  observe(
    threads: ReadonlyArray<PetThreadInput>,
    liveEnvironmentIds: ReadonlySet<string>,
    options: PetStatusOptions,
    status: PetStatus,
  ): PetChange {
    const newlyLive = new Set<string>();
    for (const environmentId of liveEnvironmentIds) {
      if (!this.environments.has(environmentId)) newlyLive.add(environmentId);
    }
    const next = new Map<string, PetCategory | null>();
    let appeared: PetCategory | null = null;
    let moved = false;
    for (const thread of threads) {
      if (
        options.projectKeys != null &&
        options.projectKeys.size > 0 &&
        !options.projectKeys.has(`${thread.environmentId}:${thread.projectId}`)
      ) {
        continue;
      }
      const key = `${thread.environmentId}:${thread.id}`;
      const category = petCategoryOf(thread, options.now);
      next.set(key, category);
      if (newlyLive.has(thread.environmentId)) continue;
      const before = this.known.get(key);
      if (before === undefined || before === category) continue;
      moved = true;
      if (category === null) continue;
      if (appeared === null || REACTION_PRIORITY(category) < REACTION_PRIORITY(appeared)) {
        appeared = category;
      }
    }
    // A sound is for a thread that moved between states, not for a backlog that showed up.
    const sound = moved && this.resident !== status.resident ? status.resident : null;
    this.known = next;
    this.environments = new Set(liveEnvironmentIds);
    this.resident = status.resident;
    // A new request greets; a new failure goes straight to its own state; a finish cheers.
    let reaction: PetReaction | null = null;
    if (appeared === "waiting") reaction = "greet";
    else if (appeared === "review" && status.resident === "review") reaction = "jump";
    return { reaction, sound };
  }
}
