// fork: desktop pet. Turns a wheel event over the pet into a resize factor. A trackpad pinch
// reaches Chromium as a wheel event with ctrlKey set and small deltas; a two-finger scroll or a
// mouse wheel is the same event with larger ones. Scrolling up or pinching out makes the pet bigger.

const PIXELS_PER_LINE = 16;
const PIXELS_PER_PAGE = 120;
/** One event never changes the size by more than about this much, so a notchy wheel stays smooth. */
const MAX_SCROLL_DELTA = 80;
const MAX_PINCH_DELTA = 30;
const SCROLL_RATE = 0.0015;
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
