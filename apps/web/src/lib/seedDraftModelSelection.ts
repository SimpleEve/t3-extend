import type { ScopedProjectRef } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { rememberedProjectModel } from "@t3tools/client-runtime/fork/projectPicks"; // fork: per-project choices
import { readProjectPicks } from "../fork/projectPicks"; // fork: per-project choices

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { readProject } from "../state/entities";
import { readEnvironment, readEnvironmentProviders } from "../state/environments";
import { hasExplicitComposerModelSelection } from "./chatThreadActions";

/** Gives a draft that moved project or machine the model a new thread there would start with. */
export function seedDraftModelSelection(
  draftId: DraftId,
  projectRef: ScopedProjectRef,
  options?: { changedProject: boolean },
): void {
  const store = useComposerDraftStore.getState();
  const project = readProject(projectRef);
  const settings = readEnvironment(projectRef.environmentId)?.serverConfig?.settings;
  const providers = readEnvironmentProviders(projectRef.environmentId) ?? [];
  // fork: switching projects can restore that project's pick. Switching machines keeps an explicit draft pick.
  const remembered = rememberedProjectModel(
    readProjectPicks(),
    projectRef,
    settings && { settings, providers },
  );
  if (
    (!options?.changedProject || !remembered) &&
    hasExplicitComposerModelSelection(store.getComposerDraft(draftId))
  )
    return;
  store.applyStickyState(draftId);
  const defaultSelection =
    remembered ??
    (settings
      ? resolveProjectSettings(settings, projectRef.projectId, project ?? undefined).settings
          .defaultModelSelection
      : (project?.defaultModelSelection ?? null));
  const resolution = resolveNewThreadModelSelection({
    defaultSelection:
      defaultSelection ??
      (useComposerDraftStore.getState().stickyActiveProvider !== null || !settings
        ? null
        : resolveProjectDefaultProviderModelSelection(providers, settings, projectRef.projectId)),
    fallbackSelection: settings?.fallbackModelSelection ?? null,
    providers,
    ...(settings ? { settings } : {}),
    projectId: projectRef.projectId,
    now: Date.now(),
  });
  const selection = resolution.fallback ? resolution.selection : defaultSelection;
  if (selection) store.setModelSelection(draftId, selection, { replaceOptions: true });
}
