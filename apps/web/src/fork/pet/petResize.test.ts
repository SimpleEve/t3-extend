import { PET_SCALE_MAX, PET_SCALE_MIN } from "@t3tools/shared/desktopPet";
import { describe, expect, it } from "vite-plus/test";

import { petScaleFromHandleDrag } from "./petResize.ts";

const drag = (deltaX: number, startScale = 1, startWidth = 128) =>
  petScaleFromHandleDrag({ startScale, startWidth, deltaX });

describe("petScaleFromHandleDrag", () => {
  it("leaves the size alone until the pointer moves", () => {
    expect(drag(0)).toBe(1);
  });

  it("keeps the handle under the pointer: the width changes by twice the pointer's travel", () => {
    // A pet 128 wide grows to 160 when its right edge, half the width change, moves 16 points.
    expect(drag(16)).toBeCloseTo(1.25, 6);
    expect(drag(-16)).toBeCloseTo(0.75, 6);
  });

  it("is relative to the size the drag began at", () => {
    expect(drag(16, 1.2, 256)).toBeCloseTo(1.2 * (1 + 32 / 256), 6);
  });

  it("stops at the smallest and largest size", () => {
    expect(drag(-10_000)).toBe(PET_SCALE_MIN);
    expect(drag(10_000)).toBe(PET_SCALE_MAX);
  });

  it("ignores a drag it cannot measure", () => {
    expect(drag(Number.NaN)).toBe(1);
    expect(petScaleFromHandleDrag({ startScale: 1.3, startWidth: 0, deltaX: 20 })).toBe(1.3);
  });
});
