// fork: desktop pet. The Electron window behind the controller's port. It never sets web contents
// zoom: Chromium keeps zoom per origin and the pet page shares its origin with the main window, so
// a zoom set here would resize the whole app. The page draws itself at the size it is told.
import type { BrowserWindow, Rectangle } from "electron";

import * as Channels from "./petChannels.ts";
import type { PetWindowPort } from "./PetWindowController.ts";

export class ElectronPetWindow implements PetWindowPort {
  closing = false;
  readonly window: BrowserWindow;
  private readonly platform: NodeJS.Platform;
  constructor(window: BrowserWindow, platform: NodeJS.Platform) {
    this.window = window;
    this.platform = platform;
  }
  getBounds() {
    return this.window.getBounds();
  }
  setBounds(rect: Rectangle) {
    if (!this.window.isDestroyed()) this.window.setBounds(rect, false);
  }
  show() {
    if (this.window.isDestroyed()) return;
    this.window.showInactive();
    this.window.setAlwaysOnTop(true, this.platform === "darwin" ? "floating" : "pop-up-menu");
  }
  hide() {
    if (!this.window.isDestroyed()) this.window.hide();
  }
  isVisible() {
    return !this.window.isDestroyed() && this.window.isVisible();
  }
  setIgnoreMouseEvents(ignore: boolean) {
    if (this.window.isDestroyed()) return;
    // Forwarding keeps the page hearing mouse moves, so it can tell when the pointer reaches the pet.
    if (ignore) this.window.setIgnoreMouseEvents(true, { forward: true });
    else this.window.setIgnoreMouseEvents(false);
  }
  setVisibleOnFullScreen(visible: boolean) {
    if (this.window.isDestroyed() || this.platform !== "darwin") return;
    this.window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: visible,
      // Electron's temporary UIElement transformation would remove the app from the Dock.
      skipTransformProcessType: true,
    });
  }
  reload() {
    if (!this.window.isDestroyed()) this.window.webContents.reload();
  }
  send(event: unknown) {
    if (!this.window.isDestroyed()) this.window.webContents.send(Channels.PET_EVENT_CHANNEL, event);
  }
  close() {
    this.closing = true;
    if (!this.window.isDestroyed()) this.window.destroy();
  }
}
