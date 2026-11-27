import { describe, expect, it, vi } from "vite-plus/test";

const handOver = vi.hoisted(() => vi.fn());
vi.mock(import("../../themeBackground"), () => ({ handOverLoadedBackground: handOver }) as never);
vi.mock(import("./backgroundUpload"), () => ({ adoptPublishedThemeBackground: vi.fn() }) as never);

import { adoptPublishedBackground, useBackgroundTransfer } from "./backgroundTransfer";
import { useThemeStudioDraft } from "./themeStudioStore";

// fork: the copy of a theme whose picture sat beside the theme file records the server's stored copy.

const HASH = "d".repeat(64);
const draft = (look?: Record<string, unknown>) =>
  ({
    id: "filetheme-mine",
    label: "File Theme (mine)",
    appearance: "light",
    colors: {},
    look: { backgroundOpacity: 40, ...look },
  }) as never;

function setup() {
  useThemeStudioDraft.setState({ draft: draft(), explicitCopy: false });
  useBackgroundTransfer.setState({ pending: new Map(), failed: new Set() });
  handOver.mockReset();
  return {
    adopt: vi.fn(async (_themeId: string) => ({ ok: true, hash: HASH }) as const),
  };
}

const state = () => useBackgroundTransfer.getState();

describe("adoptPublishedBackground", () => {
  it("asks the server to keep the picture and sets its hash on the copy, next to the settings already made", async () => {
    const deps = setup();
    const done = adoptPublishedBackground("filetheme-mine", "filetheme", deps);
    // Until the hash is there, the preview is told which theme's picture the copy still shows.
    expect(state().pending.get("filetheme-mine")).toBe("filetheme");

    expect(await done).toBe(true);
    expect(deps.adopt).toHaveBeenCalledWith("filetheme");
    expect(useThemeStudioDraft.getState().draft?.look).toEqual({
      backgroundOpacity: 40,
      background: HASH,
    });
    expect(state().pending.size).toBe(0);
    expect(state().failed.size).toBe(0);
  });

  it("hands the picture it already loaded to the hash, before the copy records it", async () => {
    const deps = setup();
    handOver.mockImplementation(() => {
      expect(useThemeStudioDraft.getState().draft?.look?.background).toBeUndefined();
    });
    await adoptPublishedBackground("filetheme-mine", "filetheme", deps);
    expect(handOver).toHaveBeenCalledWith("filetheme", HASH);
  });

  it("does not replace a picture the copy has been given since, and says it did not apply", async () => {
    const deps = setup();
    useThemeStudioDraft.setState({ draft: draft({ background: "e".repeat(64) }) });
    expect(await adoptPublishedBackground("filetheme-mine", "filetheme", deps)).toBe(false);
    expect(useThemeStudioDraft.getState().draft?.look?.background).toBe("e".repeat(64));
  });

  it("marks the copy failed when the draft it was for is gone", async () => {
    const deps = setup();
    useThemeStudioDraft.setState({ draft: null });
    expect(await adoptPublishedBackground("filetheme-mine", "filetheme", deps)).toBe(false);
    expect(state().failed.has("filetheme-mine")).toBe(true);
    expect(state().pending.size).toBe(0);
  });

  it("ignores a late answer for a draft that was dropped and replaced by another", async () => {
    const deps = setup();
    let answer: (value: { ok: true; hash: string }) => void = () => {};
    deps.adopt.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const done = adoptPublishedBackground("filetheme-mine", "filetheme", deps);
    useThemeStudioDraft.setState({
      draft: { ...(draft() as object), id: "other-mine" } as never,
    });
    answer({ ok: true, hash: HASH });
    expect(await done).toBe(false);
    expect(useThemeStudioDraft.getState().draft?.look?.background).toBeUndefined();
  });

  it.each([
    [
      "the server refuses the picture",
      (deps: ReturnType<typeof setup>) => deps.adopt.mockResolvedValue({ ok: false } as never),
    ],
    [
      "the request fails",
      (deps: ReturnType<typeof setup>) => deps.adopt.mockRejectedValue(new Error("offline")),
    ],
  ])("marks the copy failed and leaves it without a picture when %s", async (_why, fail) => {
    const deps = setup();
    fail(deps);
    expect(await adoptPublishedBackground("filetheme-mine", "filetheme", deps)).toBe(false);
    expect(state().failed.has("filetheme-mine")).toBe(true);
    expect(state().pending.size).toBe(0);
    expect(useThemeStudioDraft.getState().draft?.look?.background).toBeUndefined();
    expect(handOver).not.toHaveBeenCalled();
  });

  it("clears the failure once someone answers it", async () => {
    const deps = setup();
    deps.adopt.mockResolvedValue({ ok: false } as never);
    await adoptPublishedBackground("filetheme-mine", "filetheme", deps);
    state().clearFailed("filetheme-mine");
    expect(state().failed.size).toBe(0);
  });

  it("starts one transfer per copy", async () => {
    const deps = setup();
    const first = adoptPublishedBackground("filetheme-mine", "filetheme", deps);
    expect(await adoptPublishedBackground("filetheme-mine", "filetheme", deps)).toBe(false);
    await first;
    expect(deps.adopt).toHaveBeenCalledTimes(1);
  });
});
