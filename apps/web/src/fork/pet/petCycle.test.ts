import type { PetCategory, PetStatus, PetThreadEntry } from "@t3tools/shared/petStatus";
import { EMPTY_PET_STATUS } from "@t3tools/shared/petStatus";
import { describe, expect, it } from "vite-plus/test";

import { petCycleAdvance, petCycleList, petCycleNext, type PetCycleCursor } from "./petCycle.ts";

const entry = (key: string, category: PetCategory): PetThreadEntry => ({
  key,
  environmentId: "env",
  threadId: key,
  projectId: "project",
  title: key,
  category,
  activityAt: 0,
});

const statusOf = (...entries: PetThreadEntry[]): PetStatus => ({
  ...EMPTY_PET_STATUS,
  top: entries[0] ?? null,
  entries,
});

/** Clicks `count` times against a list that does not change; returns the keys it opened. */
function click(list: readonly PetThreadEntry[], count: number, from: PetCycleCursor | null = null) {
  const opened: string[] = [];
  let cursor = from;
  for (let i = 0; i < count; i += 1) {
    const next = petCycleNext(list, cursor);
    if (next === null) break;
    opened.push(next.key);
    cursor = petCycleAdvance(list, next);
  }
  return { opened, cursor };
}

describe("petCycleList", () => {
  it("is empty when no thread is anything", () => {
    expect(petCycleList(EMPTY_PET_STATUS)).toEqual([]);
  });

  it("keeps the order of the status and leaves working threads out while others need a look", () => {
    const status = statusOf(
      entry("a", "waiting"),
      entry("b", "review"),
      entry("c", "working"),
      entry("d", "working"),
    );
    expect(petCycleList(status).map((item) => item.key)).toEqual(["a", "b"]);
    expect(petCycleList(status)[0]).toBe(status.top);
  });

  it("falls back to the working threads when nothing needs a look", () => {
    const status = statusOf(entry("c", "working"), entry("d", "working"));
    expect(petCycleList(status).map((item) => item.key)).toEqual(["c", "d"]);
  });
});

describe("petCycleNext", () => {
  it("has nothing to open for an empty list", () => {
    expect(petCycleNext([], null)).toBeNull();
    expect(petCycleNext([], { opened: "a", head: "a" })).toBeNull();
  });

  it("opens the same thread every time when there is one", () => {
    const list = [entry("a", "waiting")];
    expect(click(list, 3).opened).toEqual(["a", "a", "a"]);
  });

  it("goes down the list from the top, one thread per click, and wraps round", () => {
    const list = [entry("a", "waiting"), entry("b", "failed"), entry("c", "review")];
    expect(click(list, 7).opened).toEqual(["a", "b", "c", "a", "b", "c", "a"]);
  });

  it("starts at the top when the thread last opened is gone", () => {
    const before = [entry("a", "waiting"), entry("b", "failed"), entry("c", "review")];
    const { cursor } = click(before, 2);
    expect(cursor).toEqual({ opened: "b", head: "a" });
    const after = [before[0]!, before[2]!];
    expect(petCycleNext(after, cursor)?.key).toBe("a");
  });

  it("keeps going when threads come or go that the position does not depend on", () => {
    const before = [entry("a", "waiting"), entry("b", "failed"), entry("c", "review")];
    const { cursor } = click(before, 2);
    const withNewcomer = [...before, entry("d", "review")];
    expect(petCycleNext(withNewcomer, cursor)?.key).toBe("c");
    const withoutLast = [before[0]!, before[1]!];
    expect(petCycleNext(withoutLast, cursor)?.key).toBe("a");
  });

  it("starts again from the top when something more urgent turns up", () => {
    const before = [entry("a", "failed"), entry("b", "review"), entry("c", "review")];
    const { cursor } = click(before, 2);
    const after = [entry("z", "waiting"), ...before];
    expect(petCycleNext(after, cursor)?.key).toBe("z");
    // And then goes on from there.
    expect(click(after, 3, cursor).opened).toEqual(["z", "a", "b"]);
  });

  it("starts again from the top when the head changes to another thread of the same list", () => {
    const before = [entry("a", "waiting"), entry("b", "waiting")];
    const { cursor } = click(before, 1);
    const reordered = [before[1]!, before[0]!];
    expect(petCycleNext(reordered, cursor)?.key).toBe("b");
  });

  it("starts again when the list changes from threads that need a look to working ones", () => {
    const before = [entry("a", "waiting"), entry("c", "working")];
    const { cursor } = click(petCycleList(statusOf(...before)), 1);
    const after = petCycleList(statusOf(entry("c", "working"), entry("d", "working")));
    expect(petCycleNext(after, cursor)?.key).toBe("c");
  });
});
