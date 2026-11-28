// fork: desktop pet. The pet's one view of every thread on every connected machine.
import { aggregatePetStatus, PetChangeTracker } from "@t3tools/client-runtime/state/petStatus";
import { isListedThreadLineage } from "@t3tools/contracts";
import { petStatusEqual, type PetStatusUpdate } from "@t3tools/shared/petStatus";
import { Atom } from "effect/reactivity";

import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";

/** setTimeout cannot wait longer than this; a longer wait is simply rechecked early. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Keyed by the watched projects (newline separated, empty for all). It reads the quiet shell list
 * and keeps one object while nothing drawn or reacted to changed; a reaction rides on the one
 * reading that noticed it. It also wakes itself when a snoozed thread's wake time passes.
 */
export const petFeedAtom = Atom.family((filterKey: string) => {
  const tracker = new PetChangeTracker();
  const projectKeys = filterKey === "" ? null : new Set(filterKey.split("\n"));
  let previous: PetStatusUpdate | null = null;
  // Starts at the clock so a reloaded main window never reuses a number the pet already acted on.
  let seq = Date.now();
  const feed: Atom.Atom<PetStatusUpdate> = Atom.make((get) => {
    const live = get(liveShellEnvironmentIdsAtom);
    const threads = get(environmentThreadShells.quietThreadShellsAtom).filter(
      (thread) => live.has(thread.environmentId) && isListedThreadLineage(thread.lineage),
    );
    const nowMs = Date.now();
    const options = { projectKeys, now: new Date(nowMs).toISOString() };
    const status = aggregatePetStatus(threads, options);
    const change = tracker.observe(threads, live, options, status);

    let nextWake: number | null = null;
    for (const thread of threads) {
      const wakeAt = thread.snoozedUntil == null ? Number.NaN : Date.parse(thread.snoozedUntil);
      if (wakeAt > nowMs && (nextWake === null || wakeAt < nextWake)) nextWake = wakeAt;
    }
    if (nextWake !== null) {
      const handle = setTimeout(
        () => get.refresh(feed),
        Math.min(MAX_TIMER_MS, nextWake - nowMs + 250),
      );
      get.addFinalizer(() => clearTimeout(handle));
    }

    const happened = change.reaction !== null || change.sound !== null;
    if (previous !== null && !happened && petStatusEqual(previous.status, status)) return previous;
    if (happened) seq += 1;
    previous = {
      status:
        previous !== null && petStatusEqual(previous.status, status) ? previous.status : status,
      reaction: change.reaction,
      sound: change.sound,
      seq,
    };
    return previous;
  }).pipe(Atom.withLabel(`pet-feed:${filterKey === "" ? "all" : "filtered"}`));
  return feed;
});

export function petFilterKey(projectFilter: readonly string[]): string {
  return [...projectFilter].sort().join("\n");
}
