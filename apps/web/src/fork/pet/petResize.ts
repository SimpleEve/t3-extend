// fork: desktop pet. The size a drag on the resize handle asks for.
import { clampPetScale } from "@t3tools/shared/desktopPet";

/**
 * The pet grows and shrinks around the bottom center it stands on, so its right edge moves half as
 * fast as its width. Asking for `2 * deltaX` more width therefore keeps the handle under the
 * pointer all the way, however big or small the pet is. Only sideways movement counts: the
 * height follows the width, and the pet's feet stay on the ground.
 */
export function petScaleFromHandleDrag(input: {
  readonly startScale: number;
  /** The sprite's width on screen when the drag began. */
  readonly startWidth: number;
  /** How far the pointer has moved sideways since, in screen points. */
  readonly deltaX: number;
}): number {
  const { startScale, startWidth, deltaX } = input;
  if (!(startWidth > 0) || !Number.isFinite(deltaX)) return startScale;
  return clampPetScale(startScale * (1 + (2 * deltaX) / startWidth));
}
