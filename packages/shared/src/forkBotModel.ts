// fork: keep the draft picker in sync with the host when no topic override is sent.
import type { ModelSelection, ServerProvider } from "@t3tools/contracts";

export function resolveBotDefaultModel(
  providers: ReadonlyArray<ServerProvider>,
  botModel: ModelSelection | null,
  hostModel: ModelSelection | null,
): ModelSelection | null {
  const preferred = botModel ?? hostModel;
  if (preferred !== null) {
    const provider = providers.find((entry) => entry.instanceId === preferred.instanceId);
    if (provider && provider.enabled && provider.installed) {
      return preferred;
    }
  }
  const available = providers.find(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      entry.status === "ready" &&
      entry.auth.status !== "unauthenticated" &&
      entry.models.length > 0,
  );
  if (available) {
    const model = available.models.find((entry) => entry.slug)?.slug ?? available.models[0]!.slug;
    return { instanceId: available.instanceId, model };
  }
  const anyWithModel = providers.find((entry) => entry.models.length > 0);
  if (anyWithModel) {
    return { instanceId: anyWithModel.instanceId, model: anyWithModel.models[0]!.slug };
  }
  return preferred;
}
