import type * as Electron from "electron";
import { describe, expect, it } from "vite-plus/test";

import * as IpcChannels from "../../ipc/channels.ts";
import { isPetPageChannelAllowed, isPetRendererSender, registerPetRenderer } from "./petTrust.ts";

function fakeContents(id: number) {
  const mainFrame = { id: `frame-${id}` };
  const contents = { id, mainFrame, isDestroyed: () => false };
  return { contents: contents as unknown as Electron.WebContents, mainFrame };
}

describe("the pet window's trust", () => {
  it("lets the pet page use what its own connection needs and nothing else of the app's", () => {
    const { contents, mainFrame } = fakeContents(7);
    const unregister = registerPetRenderer(contents);
    const event = { sender: { id: 7 }, senderFrame: mainFrame };
    expect(isPetRendererSender(event)).toBe(true);
    for (const channel of [
      IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL,
      IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL,
      IpcChannels.GET_CONNECTION_CATALOG_CHANNEL,
    ]) {
      expect(isPetPageChannelAllowed(event, channel)).toBe(true);
    }
    for (const channel of [
      IpcChannels.TAKE_LEGACY_LOCAL_STORAGE_CHANNEL,
      IpcChannels.SET_CONNECTION_CATALOG_CHANNEL,
      IpcChannels.SET_CLIENT_SETTINGS_CHANNEL,
      IpcChannels.SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL,
    ]) {
      expect(isPetPageChannelAllowed(event, channel)).toBe(false);
    }
    unregister();
  });

  it("rejects a sender that is not the pet window's top frame", () => {
    const { contents, mainFrame } = fakeContents(8);
    const unregister = registerPetRenderer(contents);
    const channel = IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL;
    expect(isPetPageChannelAllowed({ sender: { id: 9 }, senderFrame: mainFrame }, channel)).toBe(
      false,
    );
    expect(isPetPageChannelAllowed({ sender: { id: 8 }, senderFrame: {} }, channel)).toBe(false);
    unregister();
    expect(isPetPageChannelAllowed({ sender: { id: 8 }, senderFrame: mainFrame }, channel)).toBe(
      false,
    );
  });
});
