import { describe, expect, it } from "vite-plus/test";

import {
  anchorOf,
  boundsFromAnchor,
  clampRectToArea,
  displayForPoint,
  dockedOrbRect,
  orbCornerFor,
  orbWindowRect,
  initialPetModeState,
  isOuterEdge,
  normalizePetPlacements,
  petWindowSize,
  reducePetMode,
  resolvePlacement,
  snapToEdge,
  stepWalk,
  visiblePetWindow,
  type PetModeEvent,
  type PetModeState,
} from "./petWindow.ts";

const run = (start: PetModeState, ...events: PetModeEvent[]) => events.reduce(reducePetMode, start);

describe("pet mode state machine", () => {
  it("starts from the saved mode and remembers the last shown form", () => {
    expect(initialPetModeState("orb")).toMatchObject({ mode: "orb", lastShown: "orb" });
    expect(initialPetModeState("hidden")).toMatchObject({ mode: "hidden", lastShown: "pet" });
  });

  it("goes pet -> orb -> pet and either -> hidden", () => {
    let state = initialPetModeState("pet");
    state = reducePetMode(state, { type: "collapse" });
    expect(state.mode).toBe("orb");
    state = reducePetMode(state, { type: "expand" });
    expect(state.mode).toBe("pet");
    state = reducePetMode(state, { type: "hide" });
    expect(state.mode).toBe("hidden");
  });

  it("shows the form it was in when it was hidden", () => {
    const hiddenFromOrb = run(initialPetModeState("pet"), { type: "collapse" }, { type: "hide" });
    expect(hiddenFromOrb).toMatchObject({ mode: "hidden", lastShown: "orb" });
    expect(reducePetMode(hiddenFromOrb, { type: "show" }).mode).toBe("orb");
    const hiddenFromPet = run(initialPetModeState("pet"), { type: "hide" });
    expect(reducePetMode(hiddenFromPet, { type: "show" }).mode).toBe("pet");
  });

  it("toggle flips between hidden and the last shown form", () => {
    let state = initialPetModeState("orb");
    state = reducePetMode(state, { type: "toggle" });
    expect(state.mode).toBe("hidden");
    state = reducePetMode(state, { type: "toggle" });
    expect(state.mode).toBe("orb");
  });

  it("toggle-orb swaps pet and orb, and brings a hidden pet back as an orb", () => {
    const pet = initialPetModeState("pet");
    expect(reducePetMode(pet, { type: "toggle-orb" }).mode).toBe("orb");
    expect(
      reducePetMode(reducePetMode(pet, { type: "toggle-orb" }), { type: "toggle-orb" }).mode,
    ).toBe("pet");
    expect(reducePetMode(initialPetModeState("hidden"), { type: "toggle-orb" }).mode).toBe("orb");
  });

  it("collapse and expand also bring a hidden pet back", () => {
    expect(reducePetMode(initialPetModeState("hidden"), { type: "collapse" }).mode).toBe("orb");
    expect(reducePetMode(initialPetModeState("hidden"), { type: "expand" }).mode).toBe("pet");
  });

  it("show is a no-op unless hidden", () => {
    const orb = initialPetModeState("orb");
    expect(reducePetMode(orb, { type: "show" })).toBe(orb);
  });

  it("suppression hides the window without changing the chosen form", () => {
    let state = initialPetModeState("orb");
    expect(visiblePetWindow(state, true)).toBe("orb");
    state = reducePetMode(state, { type: "suppress", reason: "fullscreen" });
    state = reducePetMode(state, { type: "suppress", reason: "locked" });
    expect(state.mode).toBe("orb");
    expect(visiblePetWindow(state, true)).toBeNull();
    state = reducePetMode(state, { type: "release", reason: "fullscreen" });
    expect(visiblePetWindow(state, true)).toBeNull();
    state = reducePetMode(state, { type: "release", reason: "locked" });
    expect(visiblePetWindow(state, true)).toBe("orb");
  });

  it("does not stack the same reason twice, and ignores releasing one it never had", () => {
    const once = reducePetMode(initialPetModeState("pet"), { type: "suppress", reason: "locked" });
    expect(reducePetMode(once, { type: "suppress", reason: "locked" })).toBe(once);
    expect(reducePetMode(once, { type: "release", reason: "fullscreen" })).toBe(once);
    expect(reducePetMode(once, { type: "release", reason: "locked" }).suppressed).toEqual([]);
  });

  it("shows nothing while the feature is off", () => {
    expect(visiblePetWindow(initialPetModeState("pet"), false)).toBeNull();
    expect(visiblePetWindow(initialPetModeState("hidden"), true)).toBeNull();
  });
});

describe("window sizes and the bottom-center anchor", () => {
  it("draws the pet at two thirds of the old default size, and the orb at one fixed size", () => {
    expect(petWindowSize("pet", 1)).toEqual({ width: 160, height: 173 });
    expect(petWindowSize("pet", 0.5)).toEqual({ width: 80, height: 87 });
    expect(petWindowSize("pet", 1.5)).toEqual({ width: 240, height: 260 });
    expect(petWindowSize("pet", 1.37)).toEqual({ width: 219, height: 237 });
    for (const scale of [0.4, 1, 2]) {
      expect(petWindowSize("orb", scale)).toEqual({ width: 80, height: 80 });
    }
  });

  it("keeps the anchor fixed when the window changes size", () => {
    const pet = { x: 1000, y: 700, width: 240, height: 260 };
    const anchor = anchorOf(pet);
    expect(anchor).toEqual({ x: 1120, y: 960 });
    const orb = boundsFromAnchor(anchor, { width: 80, height: 80 });
    expect(orb).toEqual({ x: 1080, y: 880, width: 80, height: 80 });
    expect(anchorOf(orb)).toEqual(anchor);
    expect(anchorOf(boundsFromAnchor(anchor, { width: 241, height: 260 })).y).toBe(anchor.y);
  });
});

describe("clampRectToArea", () => {
  const area = { x: 0, y: 25, width: 1440, height: 800 };
  it("pulls a window back inside the work area, off the dock and menu bar", () => {
    expect(clampRectToArea({ x: -50, y: 0, width: 240, height: 260 }, area)).toMatchObject({
      x: 0,
      y: 25,
    });
    expect(clampRectToArea({ x: 1400, y: 700, width: 240, height: 260 }, area)).toMatchObject({
      x: 1200,
      y: 565,
    });
  });

  it("leaves a window that fits alone, and pins one that is too large", () => {
    const inside = { x: 100, y: 100, width: 240, height: 260 };
    expect(clampRectToArea(inside, area)).toEqual(inside);
    expect(clampRectToArea({ x: 5, y: 5, width: 2000, height: 2000 }, area)).toMatchObject({
      x: 0,
      y: 25,
    });
  });
});

describe("displays", () => {
  const displays = [
    { id: "a", workArea: { x: 0, y: 0, width: 1000, height: 800 } },
    { id: "b", workArea: { x: 1000, y: 0, width: 1000, height: 800 } },
  ];

  it("finds the display that holds a point, else the closest", () => {
    expect(displayForPoint({ x: 500, y: 400 }, displays)?.id).toBe("a");
    expect(displayForPoint({ x: 1500, y: 400 }, displays)?.id).toBe("b");
    expect(displayForPoint({ x: 2600, y: 400 }, displays)?.id).toBe("b");
    expect(displayForPoint({ x: 0, y: 0 }, [])).toBeNull();
  });

  it("restores each screen's saved spot and falls back to the primary when one is unplugged", () => {
    const size = { width: 240, height: 260 };
    const placements = {
      lastDisplayId: "b",
      byDisplay: { a: { x: 300, y: 700, edge: null }, b: { x: 1800, y: 600, edge: null } },
    } as const;
    const onB = resolvePlacement({ placements, displays, primaryDisplayId: "a", size });
    expect(onB).toMatchObject({ displayId: "b", entry: { x: 1800, y: 600 } });
    const withoutB = resolvePlacement({
      placements,
      displays: [displays[0]!],
      primaryDisplayId: "a",
      size,
    });
    expect(withoutB).toMatchObject({ displayId: "a", entry: { x: 300, y: 700 } });
  });

  it("keeps a saved spot that fits exactly, even for a window with an odd width", () => {
    const size = { width: 105, height: 114 };
    const saved = { x: 905, y: 700, edge: null } as const;
    const restored = resolvePlacement({
      placements: { lastDisplayId: "a", byDisplay: { a: saved } },
      displays,
      primaryDisplayId: "a",
      size,
    });
    expect(restored?.entry).toEqual(saved);
    const nearEdge = resolvePlacement({
      placements: { lastDisplayId: "a", byDisplay: { a: { x: 990, y: 700, edge: null } } },
      displays,
      primaryDisplayId: "a",
      size,
    });
    expect(nearEdge?.entry.x).toBeLessThan(990);
  });

  it("uses the primary corner when nothing is saved, and clamps a stale spot", () => {
    const size = { width: 240, height: 260 };
    const fresh = resolvePlacement({
      placements: { lastDisplayId: null, byDisplay: {} },
      displays,
      primaryDisplayId: "a",
      size,
    });
    expect(fresh).toMatchObject({ displayId: "a" });
    const bounds = boundsFromAnchor(fresh!.entry, size);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1000);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);

    const stale = resolvePlacement({
      placements: { lastDisplayId: "a", byDisplay: { a: { x: 5000, y: 5000, edge: null } } },
      displays,
      primaryDisplayId: "a",
      size,
    });
    const staleBounds = boundsFromAnchor(stale!.entry, size);
    expect(staleBounds.x + staleBounds.width).toBeLessThanOrEqual(1000);
    expect(staleBounds.y + staleBounds.height).toBeLessThanOrEqual(800);
  });

  it("has nowhere to go without a display", () => {
    expect(
      resolvePlacement({
        placements: { lastDisplayId: null, byDisplay: {} },
        displays: [],
        primaryDisplayId: null,
        size: { width: 10, height: 10 },
      }),
    ).toBeNull();
  });
});

describe("snapToEdge", () => {
  const area = { x: 0, y: 25, width: 1440, height: 800 };
  it("docks against the nearest side edge within the threshold", () => {
    expect(snapToEdge({ x: 18, y: 300, width: 240, height: 260 }, area)).toEqual({
      rect: { x: 0, y: 300, width: 240, height: 260 },
      edge: "left",
    });
    expect(snapToEdge({ x: 1200 - 10, y: 300, width: 240, height: 260 }, area)).toEqual({
      rect: { x: 1200, y: 300, width: 240, height: 260 },
      edge: "right",
    });
  });

  it("leaves a window far from the edges alone", () => {
    expect(snapToEdge({ x: 500, y: 300, width: 240, height: 260 }, area)).toEqual({
      rect: { x: 500, y: 300, width: 240, height: 260 },
      edge: null,
    });
  });

  it("does not dock to the bottom, and clamps before judging", () => {
    expect(snapToEdge({ x: 500, y: 900, width: 240, height: 260 }, area)).toEqual({
      rect: { x: 500, y: 565, width: 240, height: 260 },
      edge: null,
    });
    expect(snapToEdge({ x: -90, y: 100, width: 240, height: 260 }, area).edge).toBe("left");
  });

  it("tucks a docked orb half past its edge", () => {
    const orb = { x: 0, y: 300, width: 80, height: 80 };
    expect(dockedOrbRect(orb, area, "left").x).toBe(-40);
    expect(dockedOrbRect({ ...orb, x: 1360 }, area, "right").x).toBe(1400);
  });
});

describe("stepWalk", () => {
  const area = { x: 0, y: 0, width: 1000, height: 800 };
  const rect = { x: 500, y: 540, width: 240, height: 260 };

  it("stands still until its timer runs out, then walks", () => {
    const standing = { direction: null, untilChangeMs: 1000 } as const;
    const wait = stepWalk({ state: standing, rect, area, elapsedMs: 400, random: () => 0.9 });
    expect(wait.state).toEqual({ direction: null, untilChangeMs: 600 });
    expect(wait.x).toBe(500);
    const start = stepWalk({ state: standing, rect, area, elapsedMs: 1000, random: () => 0.1 });
    expect(start.state.direction).toBe("left");
    const startRight = stepWalk({
      state: standing,
      rect,
      area,
      elapsedMs: 1000,
      random: () => 0.9,
    });
    expect(startRight.state.direction).toBe("right");
  });

  it("moves at a fixed speed in its direction", () => {
    const walking = { direction: "right", untilChangeMs: 5000 } as const;
    const result = stepWalk({ state: walking, rect, area, elapsedMs: 1000, random: () => 0.5 });
    expect(result.x).toBe(536);
    const left = stepWalk({
      state: { direction: "left", untilChangeMs: 5000 },
      rect,
      area,
      elapsedMs: 1000,
      random: () => 0.5,
    });
    expect(left.x).toBe(464);
  });

  it("turns around at an edge instead of leaving the display", () => {
    const atRight = stepWalk({
      state: { direction: "right", untilChangeMs: 5000 },
      rect: { ...rect, x: 755 },
      area,
      elapsedMs: 1000,
      random: () => 0.5,
    });
    expect(atRight.x).toBe(760);
    expect(atRight.state.direction).toBe("left");
    const atLeft = stepWalk({
      state: { direction: "left", untilChangeMs: 5000 },
      rect: { ...rect, x: 5 },
      area,
      elapsedMs: 1000,
      random: () => 0.5,
    });
    expect(atLeft.x).toBe(0);
    expect(atLeft.state.direction).toBe("right");
  });

  it("stops after walking for a while", () => {
    const result = stepWalk({
      state: { direction: "left", untilChangeMs: 100 },
      rect,
      area,
      elapsedMs: 200,
      random: () => 0,
    });
    expect(result.state.direction).toBeNull();
    expect(result.x).toBe(500);
  });
});

describe("normalizePetPlacements", () => {
  it("keeps usable entries and drops the rest", () => {
    expect(
      normalizePetPlacements({
        lastDisplayId: "b",
        byDisplay: {
          a: { x: 10.4, y: 20, edge: "left" },
          b: { x: "far", y: 1 },
          c: null,
          d: { x: 1, y: 2, edge: "top" },
        },
      }),
    ).toEqual({
      lastDisplayId: "b",
      byDisplay: { a: { x: 10, y: 20, edge: "left" }, d: { x: 1, y: 2, edge: null } },
    });
  });

  it("falls back to nothing saved", () => {
    expect(normalizePetPlacements(null)).toEqual({ lastDisplayId: null, byDisplay: {} });
    expect(normalizePetPlacements({ lastDisplayId: 3, byDisplay: [] })).toEqual({
      lastDisplayId: null,
      byDisplay: {},
    });
  });
});

describe("isOuterEdge", () => {
  const left = { id: "a", workArea: { x: 0, y: 0, width: 1000, height: 800 } };
  const right = { id: "b", workArea: { x: 1000, y: 0, width: 1000, height: 800 } };
  const below = { id: "c", workArea: { x: 0, y: 800, width: 1000, height: 600 } };
  const rect = { x: 0, y: 500, width: 240, height: 260 };

  it("is true for an edge nothing continues past", () => {
    expect(isOuterEdge("left", left.workArea, [left, right], rect)).toBe(true);
    expect(isOuterEdge("right", right.workArea, [left, right], rect)).toBe(true);
  });

  it("is false for the edge two displays share", () => {
    expect(isOuterEdge("right", left.workArea, [left, right], rect)).toBe(false);
    expect(isOuterEdge("left", right.workArea, [left, right], rect)).toBe(false);
  });

  it("only looks at the height the window occupies", () => {
    const tall = { id: "d", workArea: { x: 1000, y: 0, width: 1000, height: 300 } };
    expect(isOuterEdge("right", left.workArea, [left, tall], rect)).toBe(true);
    expect(isOuterEdge("right", left.workArea, [left, tall, below], rect)).toBe(true);
  });
});

describe("the orb's corner and window", () => {
  const area = { x: 0, y: 25, width: 1440, height: 775 };
  const cell = (x: number, y: number) => ({ x, y, width: 80, height: 80 });

  it("grows toward the side of the display that has more room", () => {
    expect(orbCornerFor(cell(100, 600), null, area)).toEqual({ h: "left", v: "bottom" });
    expect(orbCornerFor(cell(1200, 600), null, area)).toEqual({ h: "right", v: "bottom" });
    expect(orbCornerFor(cell(1200, 60), null, area)).toEqual({ h: "right", v: "top" });
  });

  it("grows into the display from a docked orb, whatever its middle says", () => {
    expect(orbCornerFor(cell(-40, 600), "left", area).h).toBe("left");
    expect(orbCornerFor(cell(1400, 600), "right", area).h).toBe("right");
  });

  it("keeps the cell where it is while the window grows from its corner", () => {
    const bottomLeft = { h: "left", v: "bottom" } as const;
    const grown = orbWindowRect({
      cell: cell(100, 600),
      corner: bottomLeft,
      content: { width: 224, height: 200 },
      area,
    });
    expect(grown).toEqual({ x: 100, y: 480, width: 224, height: 200 });
    const topRight = orbWindowRect({
      cell: cell(1200, 60),
      corner: { h: "right", v: "top" },
      content: { width: 224, height: 200 },
      area,
    });
    expect(topRight).toEqual({ x: 1056, y: 60, width: 224, height: 200 });
  });

  it("does not move the cell for any content size, in any corner", () => {
    for (const corner of [
      { h: "left", v: "bottom" },
      { h: "right", v: "bottom" },
      { h: "left", v: "top" },
      { h: "right", v: "top" },
    ] as const) {
      const c = cell(700, 300);
      for (const [width, height] of [
        [80, 80],
        [236, 120],
        [236, 346],
        [999, 999],
      ] as const) {
        const rect = orbWindowRect({ cell: c, corner, content: { width, height }, area });
        const cellLeft = corner.h === "left" ? rect.x : rect.x + rect.width - c.width;
        const cellTop = corner.v === "top" ? rect.y : rect.y + rect.height - c.height;
        expect({ x: cellLeft, y: cellTop }).toEqual({ x: c.x, y: c.y });
      }
    }
  });

  it("is only as large as the room the display leaves on the growing side", () => {
    const rect = orbWindowRect({
      cell: cell(1300, 600),
      corner: { h: "left", v: "bottom" },
      content: { width: 300, height: 900 },
      area,
    });
    expect(rect.x).toBe(1300);
    expect(rect.x + rect.width).toBe(1440);
    expect(rect.y).toBe(25);
    expect(rect.y + rect.height).toBe(680);
  });

  it("is just the cell when there is no content", () => {
    expect(
      orbWindowRect({
        cell: cell(-40, 600),
        corner: { h: "left", v: "bottom" },
        content: { width: 0, height: 0 },
        area,
      }),
    ).toEqual(cell(-40, 600));
  });
});
