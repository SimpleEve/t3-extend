import { useAtomValue } from "@effect/atom-react";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect } from "react";

import { environmentCatalog } from "../../connection/catalog";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { expectsPrimaryEnvironment } from "../../state/shell";

const STORAGE_KEY = "t3code:sidebar-environment-scope:v1";
const EnvironmentScope = Schema.NullOr(EnvironmentId);

export function resolveSidebarEnvironmentScope(
  savedId: EnvironmentId | null,
  enabledIds: readonly EnvironmentId[],
  catalogReady: boolean,
) {
  const environmentId =
    savedId !== null && enabledIds.length > 1 && enabledIds.includes(savedId) ? savedId : null;
  return { environmentId, discardSavedScope: catalogReady && savedId !== environmentId };
}

export function useSidebarEnvironmentScope() {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const [savedId, setEnvironmentId] = useLocalStorage(STORAGE_KEY, null, EnvironmentScope);
  const enabledIds = [...enabledEnvironmentIds(catalog)];
  const catalogReady =
    catalog.isReady &&
    (!expectsPrimaryEnvironment() ||
      Array.from(catalog.entries.values()).some(
        (entry) => entry.target._tag === "PrimaryConnectionTarget",
      ));
  const { environmentId, discardSavedScope } = resolveSidebarEnvironmentScope(
    savedId,
    enabledIds,
    catalogReady,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears a persisted filter only when the connection catalog can confirm it is unavailable
  useEffect(() => {
    if (discardSavedScope) setEnvironmentId((current) => (current === savedId ? null : current));
  }, [discardSavedScope, savedId, setEnvironmentId]);

  const environments = enabledIds.map((id) => ({
    environmentId: id,
    label: catalog.entries.get(id)!.target.label,
  }));
  return { environmentId, environments, setEnvironmentId };
}
