// fork: desktop pet. The pet window loads the app's own page, so the few pages-to-desktop calls
// that page needs are allowed from it; every other sender, such as a preview page, still may not.
import type * as Electron from "electron";

let petContents: Electron.WebContents | null = null;

/** Records the pet window's web contents; the returned function forgets them. */
export function registerPetRenderer(contents: Electron.WebContents): () => void {
  petContents = contents;
  return () => {
    if (petContents === contents) petContents = null;
  };
}

interface SenderEvent {
  readonly sender: { readonly id: number };
  readonly senderFrame?: unknown;
}

/** Whether an event came from the pet window's top frame. */
export function isPetRendererSender(event: SenderEvent): boolean {
  const contents = petContents;
  if (contents === null || contents.isDestroyed() || event.sender.id !== contents.id) return false;
  return "senderFrame" in event && event.senderFrame === contents.mainFrame;
}
