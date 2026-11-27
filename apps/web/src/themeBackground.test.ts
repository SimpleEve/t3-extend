import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

const query = vi.hoisted(() => vi.fn());
vi.mock(
  import("@t3tools/client-runtime/state/runtime"),
  () =>
    ({
      executeAtomQuery: query,
    }) as never,
);
const render = vi.hoisted(() => vi.fn());
vi.mock(
  import("./fork/themeStudio/backgroundBlur"),
  () => ({ renderBlurredBackground: render }) as never,
);
vi.mock(import("./state/primaryEnvironment"), async () => {
  const { Atom } = await import("effect/reactivity");
  return { localEnvironmentIdAtom: Atom.make(EnvironmentId.make("host")) } as never;
});
vi.mock(import("./state/server"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    themeServerEnvironmentThemesAtom: Atom.make([{ id: "nightfall", background: "revision-1" }]),
  } as never;
});
vi.mock(import("./state/session"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentSession: {
      preparedConnectionValueAtom: Atom.family(() =>
        Atom.make({ _tag: "Some", value: { httpBaseUrl: "https://example.com/" } }),
      ),
    },
  } as never;
});
vi.mock(
  import("./state/assets"),
  () =>
    ({
      assetEnvironment: { createUrl: vi.fn() },
    }) as never,
);

import { assetEnvironment } from "./state/assets";
import {
  applyThemeBackground,
  handOverLoadedBackground,
  startThemeBackground,
} from "./themeBackground";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  getThemeDefinition,
  invalidateCustomThemes,
  THEME_PREVIEW_ID,
} from "./themePalette";

const BACKGROUND = "--theme-background-image";
const image = new Blob(["image"], { type: "image/png" });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const loaded = async () => ({ ok: true, blob: async () => image });

function setup(storage: Record<string, string> = {}) {
  vi.useFakeTimers();
  const properties = new Map<string, string>();
  const browser = Object.assign(new EventTarget(), {
    localStorage: { getItem: (key: string) => storage[key] ?? null },
  });
  vi.stubGlobal("window", browser);
  invalidateCustomThemes();
  vi.stubGlobal("document", {
    documentElement: {
      dataset: { themeId: "nightfall" },
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
      },
    },
  });
  query.mockResolvedValue({ _tag: "Success", value: { relativeUrl: "/background.png" } });
  const fetchBackground = vi.fn<() => Promise<unknown>>(offline);
  vi.stubGlobal("fetch", fetchBackground);
  const stop = startThemeBackground();
  return {
    properties,
    browser,
    fetchBackground,
    stop,
    [Symbol.dispose]() {
      stop();
      applyThemeBackground(undefined);
      vi.unstubAllGlobals();
      invalidateCustomThemes();
      vi.useRealTimers();
    },
  };
}

describe("theme backgrounds", () => {
  it("retries a failed download after 1, 2, 4 and 8 seconds", async () => {
    using t = setup();
    t.fetchBackground
      .mockImplementationOnce(async () => new Response(null, { status: 503 }))
      .mockImplementationOnce(offline)
      .mockImplementationOnce(offline)
      .mockImplementationOnce(offline)
      .mockImplementation(loaded);

    applyThemeBackground("nightfall");
    await vi.advanceTimersByTimeAsync(0);
    for (const [delay, attempts] of [
      [1_000, 1],
      [2_000, 2],
      [4_000, 3],
      [8_000, 4],
    ] as const) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(t.fetchBackground).toHaveBeenCalledTimes(attempts);
      expect(t.properties.has(BACKGROUND)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(t.fetchBackground).toHaveBeenCalledTimes(5);
    expect(t.properties.get(BACKGROUND)).toMatch(/url\("blob:/);
  });

  it("loads the background once when the browser comes back online after retries stop", async () => {
    using t = setup();
    applyThemeBackground("nightfall");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.fetchBackground).toHaveBeenCalledTimes(5);
    expect(t.properties.has(BACKGROUND)).toBe(false);

    t.fetchBackground.mockImplementation(loaded);
    t.browser.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.properties.get(BACKGROUND)).toMatch(/url\("blob:/);

    t.browser.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.fetchBackground).toHaveBeenCalledTimes(6);
  });

  it("keeps the shown background under a draft preview when the browser comes back online", async () => {
    using t = setup();
    t.fetchBackground.mockImplementation(loaded);
    applyThemeBackground("nightfall");
    await vi.advanceTimersByTimeAsync(0);
    const shown = t.properties.get(BACKGROUND);
    expect(shown).toMatch(/url\("blob:/);

    document.documentElement.dataset.themeId = THEME_PREVIEW_ID;
    t.browser.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.properties.get(BACKGROUND)).toBe(shown);
  });

  it.each(["theme change", "disposal"])("stops retrying after %s", async (reason) => {
    using t = setup();
    applyThemeBackground("nightfall");
    await vi.advanceTimersByTimeAsync(0);
    if (reason === "theme change") applyThemeBackground(undefined);
    else t.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.fetchBackground).toHaveBeenCalledTimes(1);
  });

  it("shows no published background when a saved theme shares its id", async () => {
    using t = setup({
      [CUSTOM_THEMES_STORAGE_KEY]: JSON.stringify([
        {
          id: "nightfall",
          label: "Nightfall",
          appearance: "dark",
          colors: { canvas: "#162327", accent: "#cc3344" },
        },
      ]),
    });
    t.fetchBackground.mockImplementation(loaded);
    expect(getThemeDefinition("nightfall")?.colors.accent).toBeDefined();
    applyThemeBackground("nightfall");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.fetchBackground).not.toHaveBeenCalled();
    expect(t.properties.has(BACKGROUND)).toBe(false);
  });

  // fork: a background image chosen in the theme studio
  it("loads the stored image a look names and keeps the last one for a preview that is left", async () => {
    using t = setup();
    t.fetchBackground.mockImplementation(loaded);
    const hash = "c".repeat(64);

    applyThemeBackground("mine", hash);
    await vi.advanceTimersByTimeAsync(0);
    expect(assetEnvironment.createUrl).toHaveBeenLastCalledWith({
      environmentId: "host",
      input: { resource: { _tag: "theme-background-image", hash } },
    });
    expect(t.properties.get(BACKGROUND)).toMatch(/url\("blob:/);

    // A preset previewed in between has none; leaving it shows the image again without a download.
    applyThemeBackground(undefined, undefined);
    expect(t.properties.has(BACKGROUND)).toBe(false);
    applyThemeBackground("mine", hash);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.properties.get(BACKGROUND)).toMatch(/url\("blob:/);
    expect(t.fetchBackground).toHaveBeenCalledTimes(1);

    // Another image replaces it, and the old one does not show while the new one loads.
    t.fetchBackground.mockImplementation(() => new Promise(() => {}));
    applyThemeBackground("mine", "d".repeat(64));
    expect(t.properties.has(BACKGROUND)).toBe(false);
  });

  // fork: the look's backgroundOpacity
  it("puts the theme's veil over the image, at 30% visible until the look says otherwise", async () => {
    using t = setup();
    t.fetchBackground.mockImplementation(loaded);
    applyThemeBackground("mine", "f".repeat(64));
    await vi.advanceTimersByTimeAsync(0);
    const veil =
      "var(--theme-background-veil, color-mix(in srgb, var(--background) 70%, transparent))";
    expect(
      t.properties.get(BACKGROUND)?.startsWith(`linear-gradient(${veil}, ${veil}), url("blob:`),
    ).toBe(true);
  });

  // fork: the look's backgroundBlur
  describe("blur", () => {
    const hash = "a".repeat(64);
    const view = { px: 8, space: "view" } as const;

    async function shownBlurred(t: ReturnType<typeof setup>) {
      t.fetchBackground.mockImplementation(loaded);
      render.mockReset();
      let made = 0;
      render.mockImplementation(async () => ({
        blob: new Blob([`blurred-${++made}`], { type: "image/webp" }),
        displaySize: null,
      }));
      applyThemeBackground("mine", hash, view);
      await vi.advanceTimersByTimeAsync(0);
    }

    it("renders a blurred copy once and shows it instead of the sharp picture", async () => {
      using t = setup();
      await shownBlurred(t);
      expect(render).toHaveBeenCalledTimes(1);
      expect(render.mock.calls[0]?.slice(1, 3)).toEqual([8, "view"]);
      expect(t.properties.get(BACKGROUND)).toMatch(/url\("blob:/);

      // The same picture and blur again, or a preview that is left, does not render again.
      applyThemeBackground("mine", hash, view);
      applyThemeBackground(undefined, undefined);
      applyThemeBackground("mine", hash, view);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(render).toHaveBeenCalledTimes(1);
      expect(t.fetchBackground).toHaveBeenCalledTimes(1);
    });

    it("waits for a slider drag to rest, keeps the old picture meanwhile, and renders only the last blur", async () => {
      using t = setup();
      await shownBlurred(t);
      const before = t.properties.get(BACKGROUND);

      for (const px of [9, 10, 11, 12]) {
        applyThemeBackground("mine", hash, { px, space: "view" });
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(render).toHaveBeenCalledTimes(1);
      expect(t.properties.get(BACKGROUND)).toBe(before);

      await vi.advanceTimersByTimeAsync(200);
      expect(render).toHaveBeenCalledTimes(2);
      expect(render.mock.calls[1]?.[1]).toBe(12);
      expect(t.properties.get(BACKGROUND)).not.toBe(before);
    });

    it("frees the previous picture's URL each time one is shown, and drops a render that is no longer wanted", async () => {
      using t = setup();
      const revoke = vi.spyOn(URL, "revokeObjectURL");
      await shownBlurred(t);
      const revoked = revoke.mock.calls.length;
      let finish: (result: unknown) => void = () => {};
      render.mockImplementation(() => new Promise((resolve) => (finish = resolve)));

      applyThemeBackground("mine", hash, { px: 15, space: "view" });
      await vi.advanceTimersByTimeAsync(300);
      applyThemeBackground("mine", hash, { px: 0, space: "view" });
      expect(revoke.mock.calls.length).toBeGreaterThan(revoked);
      const sharp = t.properties.get(BACKGROUND);
      finish({ blob: new Blob(["late"], { type: "image/webp" }), displaySize: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(t.properties.get(BACKGROUND)).toBe(sharp);
      revoke.mockRestore();
    });

    it("shows a blurred copy that was made smaller at the picture's own size, and not a full-size one", async () => {
      using t = setup();
      t.fetchBackground.mockImplementation(loaded);
      render.mockReset();
      render.mockResolvedValueOnce({
        blob: new Blob(["small"], { type: "image/webp" }),
        displaySize: { width: 6000, height: 4000 },
      });
      applyThemeBackground("mine", hash, { px: 8, space: "image" });
      await vi.advanceTimersByTimeAsync(0);
      expect(t.properties.get("--theme-background-natural")).toBe("6000px 4000px");

      render.mockReset();
      applyThemeBackground("mine", hash, { px: 0, space: "image" });
      await vi.advanceTimersByTimeAsync(0);
      expect(t.properties.has("--theme-background-natural")).toBe(false);
    });

    it("shows the sharp picture when blurring fails", async () => {
      using t = setup();
      t.fetchBackground.mockImplementation(loaded);
      render.mockReset();
      render.mockRejectedValue(new Error("no canvas"));
      applyThemeBackground("mine", hash, view);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.properties.get(BACKGROUND)).toMatch(/url\("blob:/);
    });
  });

  // fork: the studio keeps a theme's published picture as a stored one
  it("keeps showing and does not download again when the published picture becomes a stored one", async () => {
    using t = setup();
    t.fetchBackground.mockImplementation(loaded);
    applyThemeBackground("nightfall");
    await vi.advanceTimersByTimeAsync(0);
    const shown = t.properties.get(BACKGROUND);
    expect(shown).toMatch(/url\("blob:/);

    const hash = "9".repeat(64);
    handOverLoadedBackground("nightfall", hash);
    applyThemeBackground(undefined, hash);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.properties.get(BACKGROUND)).toBe(shown);
    expect(t.fetchBackground).toHaveBeenCalledTimes(1);

    // Another picture, or the theme again without the hash, still loads as before.
    applyThemeBackground(undefined, undefined);
    expect(t.properties.has(BACKGROUND)).toBe(false);
    applyThemeBackground(undefined, hash);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.properties.get(BACKGROUND)).toMatch(/url\("blob:/);
    expect(t.fetchBackground).toHaveBeenCalledTimes(1);
  });

  it("prefers a stored image over the one published beside the theme", async () => {
    using t = setup();
    t.fetchBackground.mockImplementation(loaded);
    applyThemeBackground("nightfall", "e".repeat(64));
    await vi.advanceTimersByTimeAsync(0);
    expect(assetEnvironment.createUrl).toHaveBeenLastCalledWith(
      expect.objectContaining({
        input: { resource: { _tag: "theme-background-image", hash: "e".repeat(64) } },
      }),
    );
  });
});
