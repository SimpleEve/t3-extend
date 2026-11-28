import { describe, expect, it } from "vite-plus/test";

import {
  createWheelCoalescer,
  createWheelStreamGate,
  petScaleFactorFromWheel,
  WHEEL_COALESCE_MS,
  WHEEL_STREAM_GAP_MS,
} from "./petWheel.ts";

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
    expect(notch).toBeCloseTo(Math.exp(80 * 0.001), 10);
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

describe("createWheelCoalescer", () => {
  function setup() {
    const sent: number[] = [];
    const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
    const coalescer = createWheelCoalescer(
      (factor) => sent.push(factor),
      (run, ms) => {
        const timer = { run, ms, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    );
    const fire = () => {
      for (const timer of timers) {
        if (!timer.cancelled) {
          timer.cancelled = true;
          timer.run();
        }
      }
    };
    return { coalescer, sent, timers, fire };
  }

  it("sends one message for a burst, with the factors multiplied", () => {
    const t = setup();
    t.coalescer.push(1.02);
    t.coalescer.push(1.03);
    t.coalescer.push(0.99);
    expect(t.timers).toHaveLength(1);
    expect(t.timers[0]!.ms).toBe(WHEEL_COALESCE_MS);
    expect(t.sent).toEqual([]);
    t.fire();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toBeCloseTo(1.02 * 1.03 * 0.99, 12);
  });

  it("starts a fresh wait after a send", () => {
    const t = setup();
    t.coalescer.push(1.1);
    t.fire();
    t.coalescer.push(0.9);
    t.fire();
    expect(t.sent).toEqual([1.1, 0.9]);
  });

  it("drops what is waiting when cancelled, and does not carry it over", () => {
    const t = setup();
    t.coalescer.push(2);
    t.coalescer.cancel();
    t.fire();
    expect(t.sent).toEqual([]);
    t.coalescer.push(0.5);
    t.fire();
    expect(t.sent).toEqual([0.5]);
  });
});

describe("createWheelStreamGate", () => {
  it("accepts a scroll that starts once the pointer has rested on the pet", () => {
    const gate = createWheelStreamGate(() => true);
    expect([0, 16, 32, 48].map(gate)).toEqual([true, true, true, true]);
  });

  it("keeps ignoring a scroll that began before the pointer rested, however long it goes on", () => {
    let rested = false;
    const gate = createWheelStreamGate(() => rested);
    expect(gate(0)).toBe(false);
    rested = true;
    for (let at = 16; at < 2_000; at += 16) expect(gate(at)).toBe(false);
  });

  it("accepts the next scroll after a pause", () => {
    let rested = false;
    const gate = createWheelStreamGate(() => rested);
    expect(gate(0)).toBe(false);
    rested = true;
    expect(gate(WHEEL_STREAM_GAP_MS - 1)).toBe(false);
    expect(gate(WHEEL_STREAM_GAP_MS * 3)).toBe(true);
    expect(gate(WHEEL_STREAM_GAP_MS * 3 + 16)).toBe(true);
  });

  it("stops accepting the moment a press or a leave makes the pet unavailable", () => {
    let available = true;
    const gate = createWheelStreamGate(() => available);
    expect(gate(0)).toBe(true);
    available = false;
    expect(gate(16)).toBe(false);
    available = true;
    expect(gate(32)).toBe(true);
  });
});
