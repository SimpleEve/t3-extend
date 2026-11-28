import type { BrowserWindow } from "electron";
import { describe, expect, it } from "vite-plus/test";

import { ElectronPetWindow } from "./ElectronPetWindow.ts";

function fakeWindow() {
  const listeners = new Map<string, () => void>();
  const zooms: number[] = [];
  const window = {
    isDestroyed: () => false,
    webContents: {
      on: (event: string, listener: () => void) => {
        listeners.set(event, listener);
      },
      setZoomFactor: (factor: number) => {
        zooms.push(factor);
      },
    },
  } as unknown as BrowserWindow;
  return { window, listeners, zooms };
}

describe("ElectronPetWindow zoom", () => {
  it("applies the zoom it was given", () => {
    const fake = fakeWindow();
    const port = new ElectronPetWindow(fake.window, "darwin");
    port.setZoomFactor(0.5);
    expect(fake.zooms).toEqual([0.5]);
  });

  it("applies the latest zoom again when a page has loaded, which resets it to 1", () => {
    const fake = fakeWindow();
    const port = new ElectronPetWindow(fake.window, "darwin");
    port.setZoomFactor(2 / 3);
    port.setZoomFactor(0.8);
    fake.zooms.length = 0;
    fake.listeners.get("did-finish-load")?.();
    expect(fake.zooms).toEqual([0.8]);
  });

  it("does nothing on a load before any zoom was set beyond the default", () => {
    const fake = fakeWindow();
    const port = new ElectronPetWindow(fake.window, "darwin");
    fake.listeners.get("did-finish-load")?.();
    expect(fake.zooms).toEqual([1]);
    expect(port.closing).toBe(false);
  });
});
