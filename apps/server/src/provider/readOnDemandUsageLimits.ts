import type { ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";

// fork: the Usage page asks for the limits that some providers read only on demand. One provider's
// failure is not the page's: the others still answer.
export const readOnDemandUsageLimits = (
  instances: ReadonlyArray<ProviderInstance>,
  request: "view" | "refresh",
  instanceId: ProviderInstanceId | undefined,
): Effect.Effect<void> =>
  Effect.forEach(
    instances.filter(
      (instance) =>
        instance.enabled && (instanceId === undefined || instance.instanceId === instanceId),
    ),
    (instance) =>
      (instance.readUsageLimitsOnDemand?.(request) ?? Effect.void).pipe(
        Effect.ignoreCause({ log: true }),
      ),
    { concurrency: "unbounded", discard: true },
  );
