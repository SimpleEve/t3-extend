import {
  withProjectMachine,
  withProjectModel,
  type ProjectPicks,
} from "@t3tools/client-runtime/fork/projectPicks";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ModelSelection, ScopedProjectRef } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { appAtomRegistry } from "../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../state/preferences";

export const projectPicksAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) ? preferences.value.projectPicks : undefined;
});

function updatePicks(update: (current: ProjectPicks | undefined) => ProjectPicks) {
  void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
    transform: (prefs) => ({ projectPicks: update(prefs.projectPicks) }),
  });
}

export function rememberProjectMachine(groupKey: string, ref: ScopedProjectRef) {
  updatePicks((current) => withProjectMachine(current, groupKey, ref));
}

export function rememberProjectModel(ref: ScopedProjectRef, model: ModelSelection) {
  updatePicks((current) => withProjectModel(current, ref, model));
}
