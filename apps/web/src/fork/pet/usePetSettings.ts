// fork: desktop pet. The settings page's view of the pet: its saved settings and its packs.
import type { PetPackInfo, PetSettings } from "@t3tools/shared/desktopPet";
import { useEffect, useState } from "react";

import { getPetBridge } from "./petBridge";

export function usePetSettings() {
  const bridge = getPetBridge();
  const [settings, setSettings] = useState<PetSettings | null>(null);
  const [packs, setPacks] = useState<readonly PetPackInfo[]>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the pet's settings from the Electron main process and follows its changes
  useEffect(() => {
    if (bridge === undefined) return;
    let cancelled = false;
    void bridge.getSettings().then((next) => {
      if (!cancelled) setSettings(next);
    });
    void bridge.listPacks().then((next) => {
      if (!cancelled) setPacks(next);
    });
    const stop = bridge.onSettingsChanged(setSettings);
    return () => {
      cancelled = true;
      stop();
    };
  }, [bridge]);

  return {
    available: bridge !== undefined,
    settings,
    packs,
    update: (patch: Partial<PetSettings>) => bridge?.updateSettings(patch).then(setSettings),
    refreshPacks: () => bridge?.listPacks().then(setPacks),
  };
}
