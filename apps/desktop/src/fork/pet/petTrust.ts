// fork: desktop pet. The pet window loads the app's own page, so the few page-to-desktop calls
// its own connection needs are allowed from it, and nothing else of the main window's.
import type * as Electron from "electron";

import * as IpcChannels from "../../ipc/channels.ts";

/**
 * What the pet page may ask of the desktop process beyond the pet's own channels. It is only
 * what a page needs to sign in to the servers it watches; opening links, choosing folders,
 * reading media or changing settings stay with the main window. The same list keeps the pet page
 * from consuming the one-time legacy storage hand-over that belongs to the main window.
 */
const PET_PAGE_CHANNELS: ReadonlySet<string> = new Set([
  IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL,
  IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL,
  IpcChannels.GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL,
  IpcChannels.GET_HOST_ENVIRONMENT_ID_CHANNEL,
  IpcChannels.GET_CONNECTION_CATALOG_CHANNEL,
  IpcChannels.GET_CONNECTION_CATALOG_STATUS_CHANNEL,
  IpcChannels.GET_CLIENT_SETTINGS_CHANNEL,
  IpcChannels.GET_APP_BRANDING_CHANNEL,
  IpcChannels.GET_SYSTEM_LOCALE_CHANNEL,
  IpcChannels.GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL,
  IpcChannels.ENSURE_SSH_ENVIRONMENT_CHANNEL,
  IpcChannels.DISCONNECT_SSH_ENVIRONMENT_CHANNEL,
  IpcChannels.FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL,
  IpcChannels.BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL,
  IpcChannels.FETCH_SSH_SESSION_STATE_CHANNEL,
]);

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

/** Whether the pet window may use one of the app's shared channels. */
export function isPetPageChannelAllowed(event: SenderEvent, channel: string): boolean {
  return PET_PAGE_CHANNELS.has(channel) && isPetRendererSender(event);
}
