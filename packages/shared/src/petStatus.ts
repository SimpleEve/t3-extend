// fork: desktop pet. The one state the pet shows and the update that carries it to a pet window.
// Plain data and pure functions, so the pet page can use them without loading the thread runtime.

/** Most urgent first; the order is the priority table of the design. */
export const PET_CATEGORIES = ["waiting", "failed", "review", "working"] as const;
export type PetCategory = (typeof PET_CATEGORIES)[number];

/** What the pet stays in: a category, or `idle` when nothing needs it. */
export type PetResidentState = PetCategory | "idle";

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

export const EMPTY_PET_STATUS: PetStatus = {
  resident: "idle",
  counts: { waiting: 0, failed: 0, review: 0, working: 0 },
  top: null,
  others: 0,
  entries: [],
};

/**
 * A status as the window that watches the threads hands it on. `reaction` and `sound` are set
 * only for a change that really happened while watching, never for what was already there when
 * the watch began, so a restart or a reconnect does not replay old news.
 */
export interface PetStatusUpdate {
  readonly status: PetStatus;
  readonly reaction: PetReaction | null;
  /** The state to play a sound for, when the pet's resident state really changed. */
  readonly sound: PetResidentState | null;
  /** Grows with every update that carries a reaction or a sound, so each is acted on once. */
  readonly seq: number;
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
