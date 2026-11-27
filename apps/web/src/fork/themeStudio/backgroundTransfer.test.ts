import { describe, expect, it, vi } from "vite-plus/test";

vi.mock(
  import("../../themeBackground"),
  () => ({ loadPublishedThemeBackground: vi.fn() }) as never,
);
vi.mock(import("./backgroundUpload"), () => ({ uploadThemeBackground: vi.fn() }) as never);

import { transferPublishedBackground, useBackgroundTransfer } from "./backgroundTransfer";
import { useThemeStudioDraft } from "./themeStudioStore";

// fork: the copy of a theme whose picture sat beside the theme file gets its own stored picture.

const HASH = "d".repeat(64);
const image = new Blob(["picture"], { type: "image/png" });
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
  useBackgroundTransfer.setState({ pending: new Set(), failed: new Set() });
  return {
    load: vi.fn(async () => image as Blob | null),
    upload: vi.fn(async (_file: File) => ({ ok: true, hash: HASH }) as const),
  };
}

describe("transferPublishedBackground", () => {
  it("stores the picture and sets it on the copy, next to the settings already made", async () => {
    const deps = setup();
    const pending = transferPublishedBackground("filetheme-mine", "filetheme", deps);
    expect(useBackgroundTransfer.getState().pending.has("filetheme-mine")).toBe(true);

    expect(await pending).toBe(true);
    expect(deps.load).toHaveBeenCalledWith("filetheme", expect.any(AbortSignal));
    const file = deps.upload.mock.calls[0]?.[0];
    expect(file?.type).toBe("image/png");
    expect(file?.size).toBe(image.size);
    expect(useThemeStudioDraft.getState().draft?.look).toEqual({
      backgroundOpacity: 40,
      background: HASH,
    });
    expect(useBackgroundTransfer.getState().pending.size).toBe(0);
    expect(useBackgroundTransfer.getState().failed.size).toBe(0);
  });

  it("does not replace a picture the copy has since been given", async () => {
    const deps = setup();
    useThemeStudioDraft.setState({ draft: draft({ background: "e".repeat(64) }) });
    await transferPublishedBackground("filetheme-mine", "filetheme", deps);
    expect(useThemeStudioDraft.getState().draft?.look?.background).toBe("e".repeat(64));
  });

  it("drops the picture when the draft it was for is gone", async () => {
    const deps = setup();
    useThemeStudioDraft.setState({ draft: null });
    expect(await transferPublishedBackground("filetheme-mine", "filetheme", deps)).toBe(true);
    expect(useThemeStudioDraft.getState().draft).toBeNull();
  });

  it.each([
    [
      "the picture cannot be read",
      (deps: ReturnType<typeof setup>) => deps.load.mockResolvedValue(null),
    ],
    [
      "the server refuses it",
      (deps: ReturnType<typeof setup>) =>
        deps.upload.mockResolvedValue({ ok: false, reason: "size" } as never),
    ],
    [
      "the upload fails",
      (deps: ReturnType<typeof setup>) => deps.upload.mockRejectedValue(new Error("offline")),
    ],
  ])("marks the copy failed and leaves it without a picture when %s", async (_why, fail) => {
    const deps = setup();
    fail(deps);
    expect(await transferPublishedBackground("filetheme-mine", "filetheme", deps)).toBe(false);
    expect(useBackgroundTransfer.getState().failed.has("filetheme-mine")).toBe(true);
    expect(useBackgroundTransfer.getState().pending.size).toBe(0);
    expect(useThemeStudioDraft.getState().draft?.look?.background).toBeUndefined();
  });

  it("starts one transfer per copy", async () => {
    const deps = setup();
    const first = transferPublishedBackground("filetheme-mine", "filetheme", deps);
    expect(await transferPublishedBackground("filetheme-mine", "filetheme", deps)).toBe(false);
    await first;
    expect(deps.upload).toHaveBeenCalledTimes(1);
  });
});
