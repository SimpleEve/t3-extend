import { parsePetManifest, resolvePetStates } from "@t3tools/shared/petPack";
import { describe, expect, it } from "vite-plus/test";

import {
  PET_FREEZE_AFTER_MS,
  PET_SLEEP_AFTER_MS,
  PetAnimator,
  type PetFrame,
} from "./petAnimator.ts";

function table(states: Record<string, unknown> = {}) {
  const parsed = parsePetManifest({
    format: "t3pet/1",
    id: "test-pet",
    name: "Test",
    license: { assets: "CC0-1.0" },
    atlas: { image: "s.webp", cell: [10, 10], grid: [4, 12] },
    states: {
      idle: { row: 0, frames: 3, durations: [100, 100, 100] },
      working: { row: 7, frames: 2, durations: [50, 50] },
      jump: { row: 4, frames: 2, durations: [40, 40] },
      failed: { row: 5, frames: 2, durations: [40, 40], loop: false },
      ...states,
    },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return resolvePetStates(parsed.manifest);
}

function setup(states?: Record<string, unknown>) {
  const frames: PetFrame[] = [];
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const animator = new PetAnimator(
    {
      draw: (frame) => frames.push(frame),
      setTimer: (run, ms) => {
        const timer = { run, ms, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    },
    table(states),
  );
  const live = () => timers.filter((timer) => !timer.cancelled && timer.ms !== PET_FREEZE_AFTER_MS);
  const freeze = () => timers.find((timer) => !timer.cancelled && timer.ms === PET_FREEZE_AFTER_MS);
  const fire = (timer: { run: () => void; cancelled: boolean }) => {
    timer.cancelled = true;
    timer.run();
  };
  const tick = () => {
    const next = live()[0];
    if (!next) throw new Error("no timer");
    next.cancelled = true;
    next.run();
  };
  return { animator, frames, timers, live, freeze, fire, tick };
}

describe("PetAnimator", () => {
  it("draws and schedules nothing until it is started", () => {
    const t = setup();
    t.animator.setResident("working");
    expect(t.frames).toEqual([]);
    expect(t.timers).toEqual([]);
  });

  it("draws once per frame change, on the frame's own duration", () => {
    const t = setup();
    t.animator.start();
    expect(t.frames).toEqual([{ row: 0, column: 0 }]);
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.ms).toBe(100);
    t.tick();
    t.tick();
    t.tick();
    expect(t.frames.map((frame) => frame.column)).toEqual([0, 1, 2, 0]);
  });

  it("never schedules more than one timer for frames", () => {
    const t = setup();
    t.animator.start();
    for (let index = 0; index < 20; index += 1) t.tick();
    expect(t.live().length).toBeLessThanOrEqual(1);
  });

  it("switches resident state and restarts from its first frame", () => {
    const t = setup();
    t.animator.start();
    t.tick();
    t.animator.setResident("working");
    expect(t.frames.at(-1)).toEqual({ row: 7, column: 0 });
    expect(t.live()).toHaveLength(1);
    expect(t.live()[0]!.ms).toBe(50);
  });

  it("plays a reaction once, then returns to the resident state", () => {
    const t = setup();
    t.animator.start();
    t.animator.setResident("working");
    t.animator.react("jump");
    expect(t.animator.state).toBe("jump");
    t.tick();
    t.tick();
    expect(t.animator.state).toBe("working");
    expect(t.frames.at(-1)).toEqual({ row: 7, column: 0 });
  });

  it("ends a looping state after one pass when it is played as a reaction", () => {
    const t = setup();
    t.animator.start();
    t.animator.react("working");
    t.tick();
    t.tick();
    expect(t.animator.state).toBe("idle");
  });

  it("holds the last frame of a resident state that does not loop", () => {
    const t = setup();
    t.animator.setResident("failed");
    t.animator.start();
    t.tick();
    expect(t.frames.at(-1)).toEqual({ row: 5, column: 1 });
    expect(t.live()).toHaveLength(0);
  });

  it("holds a state until released", () => {
    const t = setup();
    t.animator.start();
    t.animator.hold("working");
    t.tick();
    t.tick();
    t.tick();
    expect(t.animator.state).toBe("working");
    t.animator.release();
    expect(t.animator.state).toBe("idle");
  });

  it("stops every timer, and resumes by drawing the current frame again", () => {
    const t = setup();
    t.animator.start();
    t.animator.stop();
    expect(t.live()).toHaveLength(0);
    const drawn = t.frames.length;
    t.animator.start();
    expect(t.frames.length).toBe(drawn + 1);
    expect(t.live()).toHaveLength(1);
  });

  it("draws one frame and sets no timer when motion is reduced", () => {
    const t = setup();
    t.animator.setStill(true);
    t.animator.start();
    t.animator.setResident("working");
    expect(t.frames.at(-1)).toEqual({ row: 7, column: 0 });
    expect(t.live()).toHaveLength(0);
    t.animator.setStill(false);
    expect(t.live()).toHaveLength(1);
  });

  it("does not redraw an identical frame", () => {
    const t = setup();
    t.animator.start();
    const before = t.frames.length;
    t.animator.setResident("idle");
    expect(t.frames.length).toBe(before);
  });

  it("dozes off after a long idle only when the pack has a sleep row", () => {
    const withoutSleep = setup();
    withoutSleep.animator.start();
    withoutSleep.animator.setResident("idle");
    expect(withoutSleep.live().some((timer) => timer.ms === PET_SLEEP_AFTER_MS)).toBe(false);

    const t = setup({ sleep: { row: 9, frames: 2, durations: [200, 200] } });
    t.animator.start();
    t.animator.setResident("idle");
    const sleepTimer = t.live().find((timer) => timer.ms === PET_SLEEP_AFTER_MS);
    expect(sleepTimer).toBeDefined();
    sleepTimer!.cancelled = true;
    sleepTimer!.run();
    expect(t.animator.state).toBe("sleep");
    // Something to do wakes it.
    t.animator.setResident("waiting");
    expect(t.animator.state).toBe("waiting");
  });

  it("starts its wait for the next doze again when it is shown again, and wakes first", () => {
    const t = setup({ sleep: { row: 9, frames: 2, durations: [200, 200] } });
    t.animator.setResident("idle");
    t.animator.start();
    const first = t.live().find((timer) => timer.ms === PET_SLEEP_AFTER_MS)!;
    first.cancelled = true;
    first.run();
    expect(t.animator.state).toBe("sleep");
    t.animator.stop();
    expect(t.live()).toHaveLength(0);
    t.animator.start();
    expect(t.animator.state).toBe("idle");
    expect(t.live().some((timer) => timer.ms === PET_SLEEP_AFTER_MS)).toBe(true);
  });

  it("ends a reaction on what the threads say now, even when the pack names `next: idle`", () => {
    const chained = {
      greet: { row: 3, frames: 2, durations: [40, 40], next: "idle" },
      jump: { row: 4, frames: 2, durations: [40, 40], next: "idle" },
    };
    const finish = (t: ReturnType<typeof setup>) => {
      for (
        let guard = 0;
        guard < 6 && t.animator.state !== "waiting" && t.animator.state !== "review";
        guard += 1
      ) {
        t.tick();
      }
    };
    const waiting = setup(chained);
    waiting.animator.setResident("idle");
    waiting.animator.start();
    waiting.animator.setResident("waiting");
    waiting.animator.react("greet");
    expect(waiting.animator.state).toBe("greet");
    finish(waiting);
    expect(waiting.animator.state).toBe("waiting");

    const review = setup(chained);
    review.animator.start();
    review.animator.setResident("review");
    review.animator.react("jump");
    expect(review.animator.state).toBe("jump");
    finish(review);
    expect(review.animator.state).toBe("review");
  });

  describe("stopping on a still frame", () => {
    it("stops on the first frame, with no timer left, once a state has played for a while", () => {
      const t = setup();
      t.animator.start();
      t.tick();
      t.tick();
      expect(t.frames.at(-1)).toEqual({ row: 0, column: 2 });
      t.fire(t.freeze()!);
      expect(t.frames.at(-1)).toEqual({ row: 0, column: 0 });
      expect(t.live()).toHaveLength(0);
      expect(t.freeze()).toBeUndefined();
    });

    it("does not stop a one-shot or a held motion state", () => {
      const t = setup();
      t.animator.start();
      t.animator.hold("move-right");
      expect(t.freeze()).toBeUndefined();
      t.animator.release();
      t.animator.react("jump");
      expect(t.freeze()).toBeUndefined();
    });

    it("leaves a state resting on its last frame alone", () => {
      const t = setup();
      t.animator.setResident("failed");
      t.animator.start();
      t.tick();
      expect(t.live()).toHaveLength(0);
      t.fire(t.freeze()!);
      expect(t.frames.at(-1)).toEqual({ row: 5, column: 1 });
    });

    it("starts counting again when the state changes", () => {
      const t = setup();
      t.animator.start();
      const first = t.freeze()!;
      t.animator.setResident("working");
      expect(first.cancelled).toBe(true);
      expect(t.freeze()).toBeDefined();
      t.fire(t.freeze()!);
      expect(t.live()).toHaveLength(0);
      t.animator.setResident("idle");
      expect(t.live()).toHaveLength(1);
      expect(t.freeze()).toBeDefined();
    });

    it("moves again on wake, from the first frame, and counts again", () => {
      const t = setup();
      t.animator.start();
      t.fire(t.freeze()!);
      t.animator.wake();
      expect(t.live()).toHaveLength(1);
      expect(t.freeze()).toBeDefined();
      t.tick();
      expect(t.frames.at(-1)).toEqual({ row: 0, column: 1 });
    });

    it("plays on for a reaction, a drag, and a restart", () => {
      const t = setup();
      t.animator.start();
      t.fire(t.freeze()!);
      t.animator.react("jump");
      expect(t.animator.state).toBe("jump");
      expect(t.live()).toHaveLength(1);

      const dragged = setup();
      dragged.animator.start();
      dragged.fire(dragged.freeze()!);
      dragged.animator.hold("drag");
      expect(dragged.animator.state).toBe("drag");
      expect(dragged.live()).toHaveLength(1);

      const restarted = setup();
      restarted.animator.start();
      restarted.fire(restarted.freeze()!);
      restarted.animator.stop();
      restarted.animator.start();
      expect(restarted.live()).toHaveLength(1);
      expect(restarted.freeze()).toBeDefined();
    });

    it("stops a dozing pet on its sleep animation too, and wake gets it up", () => {
      const t = setup({ sleep: { row: 9, frames: 2, durations: [200, 200] } });
      t.animator.start();
      t.fire(t.live().find((timer) => timer.ms === PET_SLEEP_AFTER_MS)!);
      expect(t.animator.state).toBe("sleep");
      t.fire(t.freeze()!);
      expect(t.frames.at(-1)).toEqual({ row: 9, column: 0 });
      expect(t.live().some((timer) => timer.ms === PET_SLEEP_AFTER_MS)).toBe(false);
      t.animator.wake();
      expect(t.animator.state).toBe("idle");
      expect(t.live().some((timer) => timer.ms === PET_SLEEP_AFTER_MS)).toBe(true);
      expect(t.freeze()).toBeDefined();
    });

    it("keeps the first frame under reduced motion and never arms the stop", () => {
      const t = setup();
      t.animator.setStill(true);
      t.animator.start();
      expect(t.freeze()).toBeUndefined();
      t.animator.wake();
      expect(t.live()).toHaveLength(0);
    });

    it("does nothing on wake while hidden", () => {
      const t = setup();
      t.animator.wake();
      expect(t.timers).toEqual([]);
    });
  });
});
