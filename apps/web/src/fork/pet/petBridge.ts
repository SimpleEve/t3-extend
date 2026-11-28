import type { PetBridge } from "@t3tools/shared/desktopPet";

// fork: desktop pet. Only the desktop app's renderers have this bridge.
const PET_BRIDGE_GLOBAL = "t3xPetBridge";

export function getPetBridge(): PetBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as Record<string, PetBridge | undefined>)[PET_BRIDGE_GLOBAL];
}
