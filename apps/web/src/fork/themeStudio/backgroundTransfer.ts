import { create } from "zustand";

import { getCustomThemes, updateCustomTheme } from "../../themePalette";
import { handOverLoadedBackground } from "../../themeBackground";
import { adoptPublishedThemeBackground } from "./backgroundUpload";
import { withSchemeLook } from "./studio.logic";
import { useThemeStudioDraft } from "./themeStudioStore";

// fork: a picture published beside a theme belongs to that theme's id, but editing it in the studio
// makes a copy under a new id. The server keeps the picture in the studio's image library, and the
// copy records its hash, so the copy keeps the picture.

type TransferState = {
  /** Copies waiting for the server, and the theme whose picture each one is still shown with. */
  readonly pending: ReadonlyMap<string, string>;
  /** Copies that could not get their picture. */
  readonly failed: ReadonlySet<string>;
  readonly clearFailed: (forkId: string) => void;
};

export const useBackgroundTransfer = create<TransferState>((set) => ({
  pending: new Map(),
  failed: new Set(),
  clearFailed: (forkId) =>
    set((state) => {
      if (!state.failed.has(forkId)) return state;
      const failed = new Set(state.failed);
      failed.delete(forkId);
      return { failed };
    }),
}));

function settle(forkId: string, failed: boolean) {
  useBackgroundTransfer.setState((state) => {
    const pending = new Map(state.pending);
    const next = new Set(state.failed);
    pending.delete(forkId);
    if (failed) next.add(forkId);
    else next.delete(forkId);
    return { pending, failed: next };
  });
}

/**
 * Sets the stored picture on the copy while it is still a draft, and on it once it is saved.
 * False when the copy is neither any more (the draft was dropped), or already has a picture of its own.
 */
function attach(forkId: string, hash: string): boolean {
  let applied = false;
  useThemeStudioDraft.getState().setDraft((draft) => {
    if (draft?.id !== forkId || draft.look?.background !== undefined) return draft;
    applied = true;
    return withSchemeLook(draft, "background", hash);
  });
  const saved = getCustomThemes().find((theme) => theme.id === forkId);
  if (saved !== undefined && saved.look?.background === undefined) {
    updateCustomTheme(withSchemeLook(saved, "background", hash));
    applied = true;
  }
  return applied;
}

export type BackgroundTransferDeps = {
  readonly adopt: (
    themeId: string,
  ) => Promise<{ readonly ok: true; readonly hash: string } | { readonly ok: false }>;
};

const running = new Set<string>();

/**
 * Has the server keep the picture beside `sourceThemeId` and sets it as `look.background` of the
 * copy `forkId`. The preview keeps showing the source's picture until the hash arrives, and the
 * picture it already loaded is handed to the hash, so nothing is downloaded twice.
 */
export async function adoptPublishedBackground(
  forkId: string,
  sourceThemeId: string,
  deps: BackgroundTransferDeps = { adopt: adoptPublishedThemeBackground },
): Promise<boolean> {
  if (running.has(forkId)) return false;
  running.add(forkId);
  useBackgroundTransfer.setState((state) => ({
    pending: new Map(state.pending).set(forkId, sourceThemeId),
  }));
  try {
    const outcome = await deps.adopt(sourceThemeId);
    if (!outcome.ok) throw new Error("The server did not keep the picture.");
    handOverLoadedBackground(sourceThemeId, outcome.hash);
    if (!attach(forkId, outcome.hash)) throw new Error("There is no copy to give the picture to.");
    settle(forkId, false);
    return true;
  } catch {
    settle(forkId, true);
    return false;
  } finally {
    running.delete(forkId);
  }
}
