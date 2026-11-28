// fork: desktop pet. The pet's one view of every thread on every connected machine.
import {
  aggregatePetStatus,
  EMPTY_PET_STATUS,
  petStatusEqual,
  type PetStatus,
} from "@t3tools/client-runtime/state/petStatus";
import { isListedThreadLineage } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { liveShellEnvironmentIdsAtom } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";

export const EMPTY_PET_STATUS_ATOM = Atom.make(EMPTY_PET_STATUS).pipe(
  Atom.withLabel("pet-status:empty"),
);

/**
 * Keyed by the watched projects (newline separated, empty for all). Reads the quiet shell list,
 * so a streaming reply does not wake it, and hands back the same object while nothing the pet
 * draws has changed.
 */
export const petStatusAtom = Atom.family((filterKey: string) => {
  let previous: PetStatus = EMPTY_PET_STATUS;
  const projectKeys = filterKey === "" ? null : new Set(filterKey.split("\n"));
  return Atom.make((get) => {
    const live = get(liveShellEnvironmentIdsAtom);
    const threads = get(environmentThreadShells.quietThreadShellsAtom).filter(
      (thread) => live.has(thread.environmentId) && isListedThreadLineage(thread.lineage),
    );
    const next = aggregatePetStatus(threads, { projectKeys, now: new Date().toISOString() });
    if (petStatusEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`pet-status:${filterKey === "" ? "all" : "filtered"}`));
});

export function petFilterKey(projectFilter: readonly string[]): string {
  return [...projectFilter].sort().join("\n");
}
