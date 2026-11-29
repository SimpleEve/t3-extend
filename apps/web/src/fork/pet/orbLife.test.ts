import { describe, expect, it } from "vite-plus/test";

import { nextOrbRestMs, orbBlink, OrbLife, ORB_REST_MS } from "./orbLife.ts";

const BLINK = [90, 70, 130, 70];

function setup(randoms: number[] = [0.5], durations: readonly number[] = BLINK) {
  const draws: number[] = [];
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const queue = [...randoms];
  const life = new OrbLife(
    {
      draw: (column) => draws.push(column),
      setTimer: (run, ms) => {
        const timer = { run, ms, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      random: () => queue.shift() ?? 0.5,
    },
    durations,
  );
  const live = () => timers.filter((timer) => !timer.cancelled);
  const fireNext = () => {
    const timer = live()[0];
    if (timer === undefined) throw new Error("no timer is waiting");
    timer.cancelled = true;
    timer.run();
    return timer.ms;
  };
  return { life, draws, timers, live, fireNext };
}

describe("nextOrbRestMs", () => {
  it("rests 3 to 7 seconds", () => {
    expect(nextOrbRestMs(0)).toBe(ORB_REST_MS[0]);
    expect(nextOrbRestMs(0.5)).toBe(5_000);
    expect(nextOrbRestMs(1)).toBeLessThanOrEqual(ORB_REST_MS[1]);
  });

  it("holds a wild random value inside the range", () => {
    expect(nextOrbRestMs(-5)).toBe(3_000);
    expect(nextOrbRestMs(5)).toBeLessThanOrEqual(7_000);
  });
});

describe("orbBlink", () => {
  it("is every cell after the resting one, each for its own time", () => {
    expect(orbBlink(BLINK)).toEqual([
      { column: 1, ms: 70 },
      { column: 2, ms: 130 },
      { column: 3, ms: 70 },
    ]);
  });

  it("is nothing for a one-cell strip", () => {
    expect(orbBlink([200])).toEqual([]);
  });
});

describe("OrbLife", () => {
  it("draws and sets no timer until started", () => {
    const t = setup();
    expect(t.draws).toEqual([]);
    expect(t.timers).toEqual([]);
  });

  it("rests on the first cell with one timer, then plays the strip once and rests again", () => {
    const t = setup([0.5, 0.5]);
    t.life.start();
    expect(t.draws).toEqual([0]);
    expect(t.live()).toHaveLength(1);
    expect(t.fireNext()).toBe(5_000);
    expect(t.draws).toEqual([0, 1]);
    expect(t.fireNext()).toBe(70);
    expect(t.draws).toEqual([0, 1, 2]);
    expect(t.fireNext()).toBe(130);
    expect(t.draws).toEqual([0, 1, 2, 3]);
    expect(t.fireNext()).toBe(70);
    // Back on the resting cell, waiting for the next blink.
    expect(t.draws).toEqual([0, 1, 2, 3, 0]);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.ms).toBe(5_000);
  });

  it("draws nothing between two blinks", () => {
    const t = setup();
    t.life.start();
    const before = t.draws.length;
    expect(t.live()).toHaveLength(1);
    expect(t.draws).toHaveLength(before);
  });

  it("stays on the resting cell, with no timer at all, under reduced motion", () => {
    const t = setup();
    t.life.setStill(true);
    t.life.start();
    expect(t.draws).toEqual([0]);
    expect(t.live()).toEqual([]);
    t.life.setStill(false);
    expect(t.live()).toHaveLength(1);
    t.life.setStill(true);
    expect(t.live()).toEqual([]);
  });

  it("stops every timer when stopped, and starts again on the resting cell", () => {
    const t = setup([0.5, 0.5, 0.5]);
    t.life.start();
    t.fireNext();
    t.life.stop();
    expect(t.live()).toEqual([]);
    t.life.start();
    expect(t.draws.at(-1)).toBe(0);
    expect(t.live()).toHaveLength(1);
  });

  it("only rests when its strip has one cell", () => {
    const t = setup([0.5], [200]);
    t.life.start();
    expect(t.draws).toEqual([0]);
    expect(t.live()).toEqual([]);
  });
});
