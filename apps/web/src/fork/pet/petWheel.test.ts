import { describe, expect, it } from "vite-plus/test";

import { petScaleFactorFromWheel } from "./petWheel.ts";

const wheel = (input: Partial<Parameters<typeof petScaleFactorFromWheel>[0]>) =>
  petScaleFactorFromWheel({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, ...input });

describe("petScaleFactorFromWheel", () => {
  it("grows the pet when scrolling up or pinching out, and shrinks it the other way", () => {
    expect(wheel({ deltaY: -10 })!).toBeGreaterThan(1);
    expect(wheel({ deltaY: 10 })!).toBeLessThan(1);
    expect(wheel({ deltaY: -4, ctrlKey: true })!).toBeGreaterThan(1);
    expect(wheel({ deltaY: 4, ctrlKey: true })!).toBeLessThan(1);
  });

  it("is symmetric, so scrolling out and back returns to the same size", () => {
    expect(wheel({ deltaY: -25 })! * wheel({ deltaY: 25 })!).toBeCloseTo(1, 10);
  });

  it("makes a pinch step larger than a scroll step of the same delta", () => {
    expect(wheel({ deltaY: -5, ctrlKey: true })!).toBeGreaterThan(wheel({ deltaY: -5 })!);
  });

  it("caps what a single event can do", () => {
    const notch = wheel({ deltaY: -1000 })!;
    expect(notch).toBeCloseTo(Math.exp(80 * 0.0015), 10);
    expect(wheel({ deltaY: -100 })).toBe(notch);
    expect(wheel({ deltaY: -1000, ctrlKey: true })!).toBeCloseTo(Math.exp(30 * 0.01), 10);
  });

  it("reads lines and pages as pixels", () => {
    expect(wheel({ deltaY: -2, deltaMode: 1 })).toBe(wheel({ deltaY: -32 }));
    expect(wheel({ deltaY: -1, deltaMode: 2 })).toBe(wheel({ deltaY: -120 }));
  });

  it("ignores sideways swipes, empty events and junk", () => {
    expect(wheel({ deltaX: 40, deltaY: 5 })).toBeNull();
    expect(wheel({ deltaX: 0, deltaY: 0 })).toBeNull();
    expect(wheel({ deltaY: Number.NaN })).toBeNull();
    expect(wheel({ deltaY: Number.POSITIVE_INFINITY })).toBeNull();
    // A pinch carries no sideways meaning, so a stray deltaX does not cancel it.
    expect(wheel({ deltaX: 40, deltaY: -5, ctrlKey: true })).not.toBeNull();
  });
});
