import type { PetStateId, ResolvedPetState } from "@t3tools/shared/petPack";
import { describe, expect, it } from "vite-plus/test";

import type { PetFrame, PetStateTable } from "./petAnimator.ts";
import { nextOrbRestMs, orbMove, OrbLife, ORB_REST_MS } from "./orbLife.ts";

const spec = (id: PetStateId, row: number, frameMs: readonly number[]): ResolvedPetState => ({
  id,
  playsAs: id,
  source: "pack",
  row,
  frames: frameMs.length,
  frameMs,
  loop: true,
  next: null,
});

const IDLE = [260, 200, 260, 120, 120, 320];
function table(overrides: Partial<Record<PetStateId, ResolvedPetState>> = {}): PetStateTable {
  const base = (id: PetStateId, row: number) => spec(id, row, IDLE);
  return {
    idle: base("idle", 0),
    "move-right": base("move-right", 1),
    "move-left": base("move-left", 2),
    greet: base("greet", 3),
    jump: base("jump", 4),
    failed: base("failed", 5),
    waiting: base("waiting", 6),
    working: base("working", 7),
    review: base("review", 8),
    sleep: base("sleep", 9),
    drag: base("drag", 10),
    peek: base("peek", 11),
    ...overrides,
  } as PetStateTable;
}

function setup(
  randoms: number[] = [0.5],
  tableValue: PetStateTable = table(),
  sameFrame?: (row: number, left: number, right: number) => boolean,
) {
  const draws: PetFrame[] = [];
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const queue = [...randoms];
  const life = new OrbLife(
    {
      draw: (frame) => draws.push(frame),
      setTimer: (run, ms) => {
        const timer = { run, ms, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      random: () => queue.shift() ?? 0.5,
      ...(sameFrame === undefined ? {} : { sameFrame }),
    },
    tableValue,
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
  it("rests 3 to 7 seconds when idle and a little longer with something to say", () => {
    expect(nextOrbRestMs("idle", 0)).toBe(ORB_REST_MS.idle[0]);
    expect(nextOrbRestMs("idle", 0.5)).toBe(5_000);
    expect(nextOrbRestMs("idle", 1)).toBeLessThanOrEqual(ORB_REST_MS.idle[1]);
    expect(nextOrbRestMs("waiting", 0)).toBe(ORB_REST_MS.busy[0]);
    expect(nextOrbRestMs("working", 0.999)).toBeLessThanOrEqual(ORB_REST_MS.busy[1]);
  });

  it("holds a wild random value inside the range", () => {
    expect(nextOrbRestMs("idle", -5)).toBe(3_000);
    expect(nextOrbRestMs("idle", 5)).toBeLessThanOrEqual(7_000);
  });
});

describe("orbMove", () => {
  it("is every frame after the first, each for its own time", () => {
    expect(orbMove(spec("idle", 0, IDLE))).toEqual([
      { column: 1, ms: 200 },
      { column: 2, ms: 260 },
      { column: 3, ms: 120 },
      { column: 4, ms: 120 },
      { column: 5, ms: 320 },
    ]);
  });

  it("is nothing for a one-frame row", () => {
    expect(orbMove(spec("idle", 0, [200]))).toEqual([]);
  });
});

describe("OrbLife", () => {
  it("draws and sets no timer until started", () => {
    const t = setup();
    t.life.setState("waiting");
    expect(t.draws).toEqual([]);
    expect(t.timers).toEqual([]);
  });

  it("rests on the first frame with one timer, then plays the row once and rests again", () => {
    const t = setup([0.5, 0.5]);
    t.life.start();
    expect(t.draws).toEqual([{ row: 0, column: 0 }]);
    expect(t.live()).toHaveLength(1);
    expect(t.fireNext()).toBe(5_000);
    expect(t.draws.map((frame) => frame.column)).toEqual([0, 1]);
    for (let i = 0; i < 4; i += 1) t.fireNext();
    expect(t.draws.map((frame) => frame.column)).toEqual([0, 1, 2, 3, 4, 5]);
    t.fireNext();
    expect(t.draws.at(-1)).toEqual({ row: 0, column: 0 });
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.ms).toBe(5_000);
  });

  it("randomises the rests", () => {
    const t = setup([0, 1]);
    t.life.start();
    const first = t.live()[0]!.ms;
    for (let i = 0; i < 6; i += 1) t.fireNext();
    expect(first).toBe(3_000);
    expect(t.live()[0]!.ms).toBeGreaterThan(6_900);
  });

  it("follows the status, resting on the new row at once", () => {
    const t = setup();
    t.life.start();
    t.life.setState("review");
    expect(t.draws.at(-1)).toEqual({ row: 8, column: 0 });
    expect(t.live()).toHaveLength(1);
    t.fireNext();
    expect(t.draws.at(-1)).toEqual({ row: 8, column: 1 });
  });

  it("drops a move in progress when the status changes", () => {
    const t = setup();
    t.life.start();
    t.fireNext();
    t.fireNext();
    t.life.setState("failed");
    expect(t.draws.at(-1)).toEqual({ row: 5, column: 0 });
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.ms).toBe(nextOrbRestMs("failed", 0.5));
  });

  it("draws nothing and keeps no timer once stopped, and picks up again on start", () => {
    const t = setup();
    t.life.start();
    t.life.stop();
    expect(t.live()).toHaveLength(0);
    const drawn = t.draws.length;
    t.life.setState("working");
    expect(t.draws).toHaveLength(drawn);
    expect(t.live()).toHaveLength(0);
    t.life.start();
    expect(t.draws.at(-1)).toEqual({ row: 7, column: 0 });
    expect(t.live()).toHaveLength(1);
  });

  it("stays on the resting frame with no timer under reduced motion", () => {
    const t = setup();
    t.life.setStill(true);
    t.life.start();
    expect(t.draws).toEqual([{ row: 0, column: 0 }]);
    expect(t.live()).toHaveLength(0);
    t.life.setState("waiting");
    expect(t.draws.at(-1)).toEqual({ row: 6, column: 0 });
    expect(t.live()).toHaveLength(0);
    t.life.setStill(false);
    expect(t.live()).toHaveLength(1);
  });

  it("does not move a one-frame row", () => {
    const t = setup([0.5], table({ idle: spec("idle", 0, [300]) }));
    t.life.start();
    expect(t.live()).toHaveLength(0);
    expect(t.draws).toEqual([{ row: 0, column: 0 }]);
  });

  it("does not redraw a frame that is already shown", () => {
    const t = setup();
    t.life.start();
    t.life.setState("idle");
    t.life.setStill(false);
    expect(t.draws).toHaveLength(1);
  });

  it("works with a table swapped in for another pack", () => {
    const t = setup();
    t.life.start();
    t.life.setTable(table({ idle: spec("idle", 2, [100, 100, 100]) }));
    expect(t.draws.at(-1)).toEqual({ row: 2, column: 0 });
    t.fireNext();
    expect(t.draws.at(-1)).toEqual({ row: 2, column: 1 });
  });
});

describe("frames that change nothing", () => {
  it("leaves out a frame that looks like the one on screen and gives its time to that one", () => {
    const same = (left: number, right: number) =>
      (left === 0 && right <= 2) || (left === 4 && right === 5);
    expect(orbMove(spec("idle", 0, IDLE), same)).toEqual([
      { column: 3, ms: 120 },
      { column: 4, ms: 120 + 320 },
    ]);
  });

  it("plays only the frames that differ, and draws nothing else", () => {
    const t = setup(
      [0.5, 0.5],
      table(),
      (_row, left, right) => (left === 0 && right <= 2) || (left === 4 && right === 5),
    );
    t.life.start();
    t.fireNext();
    t.fireNext();
    t.fireNext();
    expect(t.draws.map((frame) => frame.column)).toEqual([0, 3, 4, 0]);
    expect(t.live()).toHaveLength(1);
  });

  it("sets no timer at all for a row whose frames all look alike", () => {
    const t = setup([0.5], table(), () => true);
    t.life.start();
    expect(t.draws).toEqual([{ row: 0, column: 0 }]);
    expect(t.live()).toHaveLength(0);
  });

  it("asks about each row once, not at every rest", () => {
    const asked: number[] = [];
    const t = setup([0.5, 0.5, 0.5], table(), (row) => {
      asked.push(row);
      return false;
    });
    t.life.start();
    const first = asked.length;
    for (let i = 0; i < 6; i += 1) t.fireNext();
    t.fireNext();
    for (let i = 0; i < 5; i += 1) t.fireNext();
    expect(asked.length).toBe(first);
  });

  it("keeps the wait for the next move when the same status is told again", () => {
    const t = setup();
    t.life.start();
    const timer = t.live()[0];
    t.life.setState("idle");
    expect(t.live()[0]).toBe(timer);
    expect(t.draws).toHaveLength(1);
  });
});
