// fork: thread graph
import type { ThreadRelationNode } from "@t3tools/contracts";

import { useEnvironmentProviders } from "../../state/environments";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";

/** Names a node's model as its provider does, or by id where this client knows no name. */
export function useThreadGraphModelName() {
  const providers = useEnvironmentProviders();
  return (node: Pick<ThreadRelationNode, "environmentId" | "driver" | "model">) => {
    const id = node.model;
    if (id === null) return null;
    for (const provider of providers.get(node.environmentId) ?? []) {
      if (node.driver !== null && provider.driver !== node.driver) continue;
      const model = provider.models.find(
        (entry) => entry.slug === id || entry.aliases?.includes(id),
      );
      if (model) return getTriggerDisplayModelName(model, provider.driver);
    }
    return id;
  };
}
