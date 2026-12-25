import {
  emptyProjectPicks,
  ProjectPicks,
  withProjectMachine,
  withProjectModel,
} from "@t3tools/client-runtime/fork/projectPicks";
import type { ModelSelection, ScopedProjectRef } from "@t3tools/contracts";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";

const key = "t3code:project-picks:v1";

export function readProjectPicks() {
  return readLocalStorageValue(key, emptyProjectPicks, ProjectPicks);
}

function updatePicks(update: (current: ProjectPicks) => ProjectPicks) {
  writeLocalStorageValue(key, update, emptyProjectPicks, ProjectPicks, { keepRejected: true });
}

export function rememberProjectMachine(groupKey: string, ref: ScopedProjectRef | null) {
  updatePicks((current) => withProjectMachine(current, groupKey, ref));
}

export function rememberProjectModel(ref: ScopedProjectRef, model: ModelSelection) {
  updatePicks((current) => withProjectModel(current, ref, model));
}
