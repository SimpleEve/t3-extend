import type { BrowserWindow } from "electron";
import { describe, expect, it } from "vite-plus/test";

import { ElectronPetWindow } from "./ElectronPetWindow.ts";

/**
 * Chromium keeps zoom per origin, and the pet page shares its origin with the main window, so
 * touching web contents zoom from the pet window would resize the whole app. Any call to a zoom
 * API, or a listener that would make one later, fails these.
 */
function fakeWindow() {
  const calls: string[] = [];
  const guard = (name: string) => () => {
    calls.push(name);
  };
  const webContents = new Proxy(
    {
      send: guard("send"),
      reload: guard("reload"),
      on: guard("on"),
      once: guard("once"),
    },
    {
      get(target, property: string) {
        if (property in target) return target[property as keyof typeof target];
        return /zoom/i.test(property) ? guard(`zoom:${property}`) : guard(property);
      },
    },
  );
  const window = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1, height: 1 }),
    setBounds: guard("setBounds"),
    destroy: guard("destroy"),
    webContents,
  } as unknown as BrowserWindow;
  return { window, calls };
}

describe("ElectronPetWindow", () => {
  it("never calls a web contents zoom API, however it is used", () => {
    const fake = fakeWindow();
    const port = new ElectronPetWindow(fake.window, "darwin");
    port.setBounds({ x: 0, y: 0, width: 160, height: 173 });
    port.send({ type: "scale", scale: 2 });
    port.send({ type: "form", form: "orb" });
    port.reload();
    port.close();
    expect(fake.calls.filter((call) => call.startsWith("zoom:"))).toEqual([]);
    expect(port).not.toHaveProperty("setZoomFactor");
  });

  it("registers no page listener at all, so a load cannot bring a zoom call back", () => {
    const fake = fakeWindow();
    const port = new ElectronPetWindow(fake.window, "darwin");
    expect(port.closing).toBe(false);
    expect(fake.calls).toEqual([]);
  });
});
