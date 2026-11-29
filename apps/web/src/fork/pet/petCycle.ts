// fork: desktop pet. What a click on the pet opens: the threads that need a look, one per click.
import type { PetStatus, PetThreadEntry } from "@t3tools/shared/petStatus";

/**
 * The thread the last click opened, and the list's head then. The next click opens the one after
 * it, wrapping round, and starts over from the top when nothing was opened yet, that thread is
 * gone, or the head changed (something more urgent turned up).
 */
export interface PetCycleCursor {
  readonly opened: string;
  readonly head: string;
}

/**
 * The threads a click walks through, most urgent first: those that need a look, or, when none
 * does, the working ones, so a click always has somewhere to go. Its head is `status.top`.
 */
export function petCycleList(status: PetStatus): readonly PetThreadEntry[] {
  const needLook = status.entries.filter((entry) => entry.category !== "working");
  return needLook.length > 0 ? needLook : status.entries;
}

/** The thread the next click opens, or null when there is none. */
export function petCycleNext(
  list: readonly PetThreadEntry[],
  cursor: PetCycleCursor | null,
): PetThreadEntry | null {
  const first = list[0];
  if (first === undefined) return null;
  if (cursor === null || cursor.head !== first.key) return first;
  const index = list.findIndex((entry) => entry.key === cursor.opened);
  if (index < 0) return first;
  return list[(index + 1) % list.length] ?? first;
}

/** The position after a click opened `opened`, one of the threads in `list`. */
export function petCycleAdvance(
  list: readonly PetThreadEntry[],
  opened: PetThreadEntry,
): PetCycleCursor {
  return { opened: opened.key, head: list[0]?.key ?? opened.key };
}
