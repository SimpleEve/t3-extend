import { describe, expect, it } from "vite-plus/test";

import { createPetScaleSettle, SCALE_SETTLE_MS } from "./petScaleSettle.ts";

function setup() {
  let now = 0;
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  let settled = 0;
  const settle = createPetScaleSettle(
    (run, ms) => {
      const timer = { at: now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    () => {
      settled += 1;
    },
  );
  const advance = (ms: number) => {
    now += ms;
    for (const timer of timers) {
      if (!timer.cancelled && timer.at <= now) {
        timer.cancelled = true;
        timer.run();
      }
    }
  };
  return { settle, advance, settled: () => settled };
}

describe("createPetScaleSettle", () => {
  it("settles once, a little after the last step of a gesture", () => {
    const t = setup();
    for (let i = 0; i < 20; i += 1) {
      t.settle.touch();
      t.advance(16);
    }
    expect(t.settled()).toBe(0);
    t.advance(SCALE_SETTLE_MS);
    expect(t.settled()).toBe(1);
    t.advance(SCALE_SETTLE_MS * 4);
    expect(t.settled()).toBe(1);
  });

  it("settles at once when flushed, and only once", () => {
    const t = setup();
    t.settle.touch();
    t.advance(100);
    expect(t.settle.flush()).toBe(true);
    expect(t.settled()).toBe(1);
    t.advance(SCALE_SETTLE_MS * 2);
    expect(t.settled()).toBe(1);
    expect(t.settle.flush()).toBe(false);
  });

  it("flushes nothing when no gesture is waiting", () => {
    const t = setup();
    expect(t.settle.flush()).toBe(false);
    expect(t.settled()).toBe(0);
  });
});
