// fork: desktop pet. The pet page's own view of the threads, used only while the main window is
// closed (the app keeps running in the background). It is a separate chunk, so a pet page that is
// being fed by the main window never loads the connection runtime at all. The desktop process
// reloads the page when the main window comes back, which drops every connection opened here.
import { useAtomValue } from "@effect/atom-react";
import type { PetBridge } from "@t3tools/shared/desktopPet";
import type { PetStatusUpdate } from "@t3tools/shared/petStatus";
import { use, useEffect } from "react";

import { resolveInitialServerAuthGateState } from "../../environments/primary";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { startHostEnvironmentLookup } from "../../state/primaryEnvironment";
import { petFeedAtom, petFilterKey } from "./petStatusAtom";

let prepared: Promise<void> | null = null;

/** The desktop app signs this page in the way it signs in the main window. */
function prepare(): Promise<void> {
  prepared ??= (async () => {
    startHostEnvironmentLookup();
    await resolveInitialServerAuthGateState().catch(() => undefined);
  })();
  return prepared;
}

function Feed({
  bridge,
  projectFilter,
  onUpdate,
}: {
  readonly bridge: PetBridge;
  readonly projectFilter: readonly string[];
  readonly onUpdate: (update: PetStatusUpdate) => void;
}) {
  const update = useAtomValue(petFeedAtom(petFilterKey(projectFilter)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the status to the page and to the tray in the desktop process
  useEffect(() => {
    onUpdate(update);
    const { counts, resident } = update.status;
    bridge.reportStatus({ resident, attention: counts.waiting + counts.failed + counts.review });
  }, [bridge, update, onUpdate]);
  return null;
}

export default function PetSelfSource(props: {
  readonly bridge: PetBridge;
  readonly projectFilter: readonly string[];
  readonly onUpdate: (update: PetStatusUpdate) => void;
}) {
  use(prepare());
  return (
    <AppAtomRegistryProvider>
      <Feed {...props} />
    </AppAtomRegistryProvider>
  );
}
