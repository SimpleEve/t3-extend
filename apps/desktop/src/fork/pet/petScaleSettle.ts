// @effect-diagnostics globalTimers:off -- The timers come from the caller.
// fork: desktop pet. A resize by hovering changes the size many times a second, but the saved
// settings and the settings page should hear of it once, when the gesture has gone quiet.

export const SCALE_SETTLE_MS = 350;

export interface PetScaleSettle {
  /** Another step of the gesture: restarts the wait. */
  readonly touch: () => void;
  /** Settles now if a gesture is waiting (a settings change, quitting); true if it was. */
  readonly flush: () => boolean;
}

export function createPetScaleSettle(
  setTimer: (run: () => void, ms: number) => () => void,
  settled: () => void,
): PetScaleSettle {
  let cancel: (() => void) | null = null;
  const flush = () => {
    if (cancel === null) return false;
    cancel();
    cancel = null;
    settled();
    return true;
  };
  return {
    touch: () => {
      cancel?.();
      cancel = setTimer(() => {
        cancel = null;
        settled();
      }, SCALE_SETTLE_MS);
    },
    flush,
  };
}
