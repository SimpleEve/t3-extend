import { create } from "zustand";

import { getCustomThemes, updateCustomTheme } from "../../themePalette";
import { loadPublishedThemeBackground } from "../../themeBackground";
import { withSchemeLook } from "./studio.logic";
import { useThemeStudioDraft } from "./themeStudioStore";
import { uploadThemeBackground, type BackgroundUploadOutcome } from "./backgroundUpload";

// fork: a picture published beside a theme belongs to that theme's id, but editing it in the studio
// makes a copy under a new id. The copy gets its own stored copy of the picture, so it keeps it.

type TransferState = {
  /** Copies whose picture is on its way to the server. */
  readonly pending: ReadonlySet<string>;
  /** Copies that could not get their picture. */
  readonly failed: ReadonlySet<string>;
};

export const useBackgroundTransfer = create<TransferState>(() => ({
  pending: new Set(),
  failed: new Set(),
}));

function mark(forkId: string, next: "pending" | "failed" | "done") {
  useBackgroundTransfer.setState((state) => {
    const pending = new Set(state.pending);
    const failed = new Set(state.failed);
    pending.delete(forkId);
    failed.delete(forkId);
    if (next === "pending") pending.add(forkId);
    if (next === "failed") failed.add(forkId);
    return { pending, failed };
  });
}

/** Puts the stored picture on the copy while it is still a draft, and on it once it is saved. */
function attach(forkId: string, hash: string): void {
  useThemeStudioDraft
    .getState()
    .setDraft((draft) =>
      draft?.id === forkId && draft.look?.background === undefined
        ? withSchemeLook(draft, "background", hash)
        : draft,
    );
  const saved = getCustomThemes().find((theme) => theme.id === forkId);
  if (saved !== undefined && saved.look?.background === undefined) {
    updateCustomTheme(withSchemeLook(saved, "background", hash));
  }
}

export type BackgroundTransferDeps = {
  readonly load: (themeId: string, signal: AbortSignal) => Promise<Blob | null>;
  readonly upload: (file: File) => Promise<BackgroundUploadOutcome>;
};

const running = new Set<string>();

/**
 * Downloads the picture published beside `sourceThemeId` and stores it through the studio's own
 * upload, then sets it as `look.background` of the copy `forkId`. A failure is shown by the studio.
 */
export async function transferPublishedBackground(
  forkId: string,
  sourceThemeId: string,
  deps: BackgroundTransferDeps = {
    load: loadPublishedThemeBackground,
    upload: uploadThemeBackground,
  },
): Promise<boolean> {
  if (running.has(forkId)) return false;
  running.add(forkId);
  mark(forkId, "pending");
  try {
    const image = await deps.load(sourceThemeId, new AbortController().signal);
    if (image === null) throw new Error("The theme's picture could not be read.");
    const outcome = await deps.upload(new File([image], "background", { type: image.type }));
    if (!outcome.ok) throw new Error(`The picture was not stored: ${outcome.reason}.`);
    attach(forkId, outcome.hash);
    mark(forkId, "done");
    return true;
  } catch {
    mark(forkId, "failed");
    return false;
  } finally {
    running.delete(forkId);
  }
}
