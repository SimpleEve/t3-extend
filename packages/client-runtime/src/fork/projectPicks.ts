import {
  ModelSelection,
  ScopedProjectRef,
  type EnvironmentId,
  type ServerConfig,
  isProviderAvailable,
  resolveReportedProviderEnabled,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { scopedProjectKey } from "../environment/scoped.ts";
import type { EnvironmentProject } from "../state/models.ts";
import {
  deriveLogicalProjectKeyFromSettings,
  isPickableProjectMember,
  type ProjectGroupingSettings,
} from "../state/projectGrouping.ts";

// The machine belongs to the group. Provider instances and their model catalogs belong to a host.
export const ProjectPicks = Schema.Struct({
  machines: Schema.Record(Schema.String, ScopedProjectRef),
  models: Schema.Record(Schema.String, Schema.toType(ModelSelection)),
});
export type ProjectPicks = typeof ProjectPicks.Type;
export const emptyProjectPicks: ProjectPicks = { machines: {}, models: {} };

export function withProjectMachine(
  picks: ProjectPicks = emptyProjectPicks,
  groupKey: string,
  ref: ScopedProjectRef | null,
): ProjectPicks {
  const machines = { ...picks.machines };
  if (ref) machines[groupKey] = ref;
  else delete machines[groupKey];
  return { ...picks, machines };
}

export function withProjectModel(
  picks: ProjectPicks = emptyProjectPicks,
  ref: ScopedProjectRef,
  selection: ModelSelection,
): ProjectPicks {
  return { ...picks, models: { ...picks.models, [scopedProjectKey(ref)]: selection } };
}

export function rememberedProjectMachine(
  picks: ProjectPicks | undefined,
  groupKey: string,
  projects: readonly EnvironmentProject[],
  connected: (id: EnvironmentId) => boolean,
  settings?: ProjectGroupingSettings,
) {
  const ref = picks?.machines[groupKey];
  if (!ref || !connected(ref.environmentId)) return undefined;
  return projects.find(
    (project) =>
      project.environmentId === ref.environmentId &&
      project.id === ref.projectId &&
      isPickableProjectMember(project) &&
      (!settings || deriveLogicalProjectKeyFromSettings(project, settings) === groupKey),
  );
}

export function preferredNewThreadProject(
  picks: ProjectPicks | undefined,
  requested: { readonly environmentId: string; readonly projectId: string },
  projects: readonly EnvironmentProject[],
  settings: ProjectGroupingSettings,
  connected: (id: EnvironmentId) => boolean,
) {
  if (!picks) return undefined;
  const project = projects.find(
    (p) => p.environmentId === requested.environmentId && p.id === requested.projectId,
  );
  if (!project || project.isScratch) return undefined;
  const key = deriveLogicalProjectKeyFromSettings(project, settings);
  return rememberedProjectMachine(picks, key, projects, connected, settings);
}

export function rememberedProjectModel(
  picks: ProjectPicks | undefined,
  ref: ScopedProjectRef,
  config: Pick<ServerConfig, "providers" | "settings"> | null | undefined,
): ModelSelection | null {
  const pick = picks?.models[scopedProjectKey(ref)];
  if (!pick || !config) return null;
  const provider = config.providers.find((p) => p.instanceId === pick.instanceId);
  if (
    !provider ||
    !isProviderAvailable(provider) ||
    (!provider.installed &&
      !(provider.status === "warning" && provider.auth.status === "unknown")) ||
    provider.auth.status === "unauthenticated" ||
    !resolveReportedProviderEnabled(config.settings, ref.projectId, provider) ||
    config.settings.providerModelPreferences?.[pick.instanceId]?.hiddenModels.includes(pick.model)
  )
    return null;
  return pick;
}
