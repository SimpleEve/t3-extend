// fork: desktop pet. Turns a wheel event over the pet into a resize factor. A trackpad pinch
// reaches Chromium as a wheel event with ctrlKey set and small deltas; a two-finger scroll or a
// mouse wheel is the same event with larger ones. Scrolling up or pinching out makes the pet bigger.

const PIXELS_PER_LINE = 16;
const PIXELS_PER_PAGE = 120;
/** One event never changes the size by more than about this much, so a notchy wheel stays smooth. */
const MAX_SCROLL_DELTA = 80;
const MAX_PINCH_DELTA = 30;
const SCROLL_RATE = 0.001;
const PINCH_RATE = 0.01;

export interface PetWheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  /** 0 pixels, 1 lines, 2 pages, as in `WheelEvent.deltaMode`. */
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}

/** The factor to multiply the pet's size by, or null for an event that is not a resize. */
export function petScaleFactorFromWheel(input: PetWheelInput): number | null {
  const unit =
    input.deltaMode === 1 ? PIXELS_PER_LINE : input.deltaMode === 2 ? PIXELS_PER_PAGE : 1;
  const dy = input.deltaY * unit;
  const dx = input.deltaX * unit;
  if (!Number.isFinite(dy) || !Number.isFinite(dx)) return null;
  // A sideways swipe is not a resize.
  if (!input.ctrlKey && Math.abs(dx) > Math.abs(dy)) return null;
  const limit = input.ctrlKey ? MAX_PINCH_DELTA : MAX_SCROLL_DELTA;
  const delta = Math.max(-limit, Math.min(limit, dy));
  if (Math.abs(delta) < 0.01) return null;
  return Math.exp(-delta * (input.ctrlKey ? PINCH_RATE : SCROLL_RATE));
}

/** Wheel events come 60 to 120 times a second; the window needs a new size far less often. */
export const WHEEL_COALESCE_MS = 24;

export interface WheelCoalescer {
  /** Adds a factor; it is sent, multiplied with any that arrive meanwhile, after a short wait. */
  readonly push: (factor: number) => void;
  /** Drops what is waiting. */
  readonly cancel: () => void;
}

export function createWheelCoalescer(
  send: (factor: number) => void,
  setTimer: (run: () => void, ms: number) => () => void,
): WheelCoalescer {
  let pending = 1;
  let cancelTimer: (() => void) | null = null;
  return {
    push: (factor) => {
      pending *= factor;
      if (cancelTimer !== null) return;
      cancelTimer = setTimer(() => {
        cancelTimer = null;
        const factorToSend = pending;
        pending = 1;
        send(factorToSend);
      }, WHEEL_COALESCE_MS);
    },
    cancel: () => {
      cancelTimer?.();
      cancelTimer = null;
      pending = 1;
    },
  };
}

/** A pause this long between two wheel events ends one scroll and starts the next. */
export const WHEEL_STREAM_GAP_MS = 160;

/**
 * Decides per scroll, not per event: a scroll that was already going when the pointer arrived (the
 * user scrolling something beneath, or its coasting) stays ignored until it pauses, however long
 * the pointer has rested on the pet by then. `at` is the event's `timeStamp`.
 */
export function createWheelStreamGate(canResize: () => boolean): (at: number) => boolean {
  let lastAt = Number.NEGATIVE_INFINITY;
  let streamAllowed = false;
  return (at) => {
    if (at - lastAt > WHEEL_STREAM_GAP_MS) streamAllowed = canResize();
    lastAt = at;
    return streamAllowed && canResize();
  };
}
