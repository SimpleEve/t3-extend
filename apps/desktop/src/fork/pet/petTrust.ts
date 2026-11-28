// fork: desktop pet. The pet windows load the app's own pages, so they may use the same IPC the
// main window does; every other sender, such as a preview page, still may not.
import type * as Electron from "electron";

import type { PetShownMode } from "@t3tools/shared/petWindow";

const petRenderers = new Map<number, { contents: Electron.WebContents; kind: PetShownMode }>();

export function registerPetRenderer(
  contents: Electron.WebContents,
  kind: PetShownMode,
): () => void {
  petRenderers.set(contents.id, { contents, kind });
  return () => {
    petRenderers.delete(contents.id);
  };
}

interface SenderEvent {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}

/** The kind of pet window an event came from, when it came from a pet window's top frame. */
export function petSenderKind(event: SenderEvent): PetShownMode | null {
  const entry = petRenderers.get(event.sender.id);
  if (entry === undefined || entry.contents.isDestroyed()) return null;
  if (!("senderFrame" in event) || event.senderFrame !== entry.contents.mainFrame) return null;
  return entry.kind;
}

export function isPetRendererSender(event: SenderEvent): boolean {
  return petSenderKind(event) !== null;
}
