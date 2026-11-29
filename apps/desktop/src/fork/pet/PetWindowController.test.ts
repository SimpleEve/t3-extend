import {
  DEFAULT_PET_SETTINGS,
  type PetSettings,
  type PetWindowEvent,
} from "@t3tools/shared/desktopPet";
import {
  orbCellOf,
  ORB_WINDOW_ROOM,
  petPageZoom,
  petWindowSize,
  type PetMode,
  type PetPlacements,
  type PetRect,
  type PetShownMode,
} from "@t3tools/shared/petWindow";
import { describe, expect, it } from "vite-plus/test";

import {
  PetWindowController,
  type PetControllerListener,
  type PetHost,
  type PetWindowPort,
} from "./PetWindowController.ts";

class FakeWindow implements PetWindowPort {
  bounds: PetRect;
  visible = false;
  ignoring = true;
  closed = false;
  visibleOnFullScreen = false;
  reloads = 0;
  readonly events: PetWindowEvent[] = [];
  constructor(bounds: PetRect) {
    this.bounds = bounds;
  }
  getBounds() {
    return this.bounds;
  }
  setBounds(rect: PetRect) {
    this.bounds = rect;
  }
  show() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  isVisible() {
    return this.visible;
  }
  setIgnoreMouseEvents(ignore: boolean) {
    this.ignoring = ignore;
  }
  setVisibleOnFullScreen(visible: boolean) {
    this.visibleOnFullScreen = visible;
  }
  /** The size the page was last told to draw itself at; the window itself is never zoomed. */
  get pageScale() {
    return this.events.findLast((event) => event.type === "scale")?.scale;
  }
  /** How much bigger than its design canvas the page draws the pet now. */
  get pageZoom() {
    return petPageZoom("pet", this.pageScale ?? 1);
  }
  send(event: PetWindowEvent) {
    this.events.push(event);
  }
  reload() {
    this.reloads += 1;
  }
  close() {
    this.closed = true;
  }
}

interface Timer {
  readonly run: () => void;
  readonly ms: number;
  readonly repeat: boolean;
  cancelled: boolean;
}

function setup(overrides: Partial<PetSettings> = {}, placements?: PetPlacements) {
  const state: { window?: FakeWindow } = {};
  const created: FakeWindow[] = [];
  const timers: Timer[] = [];
  const clock = { now: 1_000 };
  const displays = {
    list: [
      { id: "main", workArea: { x: 0, y: 25, width: 1440, height: 775 } },
      { id: "side", workArea: { x: 1440, y: 0, width: 1000, height: 800 } },
    ],
  };
  const modes: PetMode[] = [];
  const saved: PetPlacements[] = [];
  const visibleLog: (PetShownMode | null)[] = [];
  const statuses: unknown[] = [];
  const scales: number[] = [];
  const host: PetHost = {
    createWindow(bounds) {
      const window = new FakeWindow(bounds);
      created.push(window);
      state.window = window;
      return window;
    },
    displays: () => displays.list,
    primaryDisplayId: () => "main",
    setInterval(run, ms) {
      const timer: Timer = { run, ms, repeat: true, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    setTimeout(run, ms) {
      const timer: Timer = { run, ms, repeat: false, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    now: () => clock.now,
    random: () => 0.9,
  };
  const listener: PetControllerListener = {
    modeChanged: (mode) => modes.push(mode),
    placementsChanged: (next) => saved.push(next),
    visibleChanged: (visible) => visibleLog.push(visible),
    statusChanged: (report) => statuses.push(report),
    scaleChanged: (scale) => scales.push(scale),
  };
  const settings: PetSettings = { ...DEFAULT_PET_SETTINGS, enabled: true, ...overrides };
  const controller = new PetWindowController(host, listener, {
    settings,
    placements: placements ?? { lastDisplayId: null, byDisplay: {} },
  });
  const fire = (predicate: (timer: Timer) => boolean = () => true) => {
    for (const timer of timers.slice()) {
      if (timer.cancelled || !predicate(timer)) continue;
      if (!timer.repeat) timer.cancelled = true;
      timer.run();
    }
  };
  return {
    controller,
    get window() {
      return state.window!;
    },
    created,
    timers,
    clock,
    displays,
    modes,
    saved,
    visibleLog,
    statuses,
    scales,
    fire,
    settings,
  };
}

const live = (t: ReturnType<typeof setup>) =>
  t.timers.filter((timer) => !timer.cancelled && timer.repeat);
const pending = (t: ReturnType<typeof setup>) =>
  t.timers.filter((timer) => !timer.cancelled && !timer.repeat);

describe("PetWindowController visibility", () => {
  it("creates nothing while the pet is off", () => {
    const t = setup({ enabled: false });
    t.controller.start();
    expect(t.created).toEqual([]);
    expect(t.visibleLog.at(-1)).toBeNull();
  });

  it("builds one window for both forms and shows it as the pet", () => {
    const t = setup();
    t.controller.start();
    expect(t.created).toHaveLength(1);
    expect(t.window.visible).toBe(true);
    expect(t.window.events).toContainEqual({ type: "form", form: "pet" });
    expect(t.visibleLog.at(-1)).toBe("pet");
    t.controller.start();
    expect(t.created).toHaveLength(1);
  });

  it("starts in the corner of the primary display's work area", () => {
    const t = setup();
    t.controller.start();
    const bounds = t.window.bounds;
    expect(bounds.width).toBe(160);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
    expect(bounds.y).toBeGreaterThanOrEqual(25);
  });

  it("swaps pet and orb in the same window around the same bottom center", () => {
    const t = setup();
    t.controller.start();
    const before = t.window.bounds;
    t.controller.dispatch({ type: "collapse" });
    expect(t.created).toHaveLength(1);
    const orb = cellOf(t);
    expect(t.window.events.some((event) => event.type === "form" && event.form === "orb")).toBe(
      true,
    );
    expect(orb.y + orb.height).toBe(before.y + before.height);
    expect(orb.x + orb.width / 2).toBeCloseTo(before.x + before.width / 2, 0);
    expect(t.modes).toEqual(["orb"]);
    t.controller.dispatch({ type: "expand" });
    expect(t.window.bounds).toEqual(before);
    expect(t.window.events).toContainEqual({ type: "form", form: "pet" });
  });

  it("hides the window and brings back the form it left", () => {
    const t = setup();
    t.controller.start();
    t.controller.dispatch({ type: "collapse" });
    t.controller.dispatch({ type: "hide" });
    expect(t.window.visible).toBe(false);
    expect(t.window.events.at(-1)).toEqual({ type: "visibility", visible: false });
    expect(t.visibleLog.at(-1)).toBeNull();
    t.controller.dispatch({ type: "show" });
    expect(t.window.visible).toBe(true);
    expect(t.controller.form).toBe("orb");
    expect(t.modes).toEqual(["orb", "hidden", "orb"]);
  });

  it("steps aside while the screen is locked or a fullscreen app is up, then returns", () => {
    const t = setup();
    t.controller.start();
    t.controller.dispatch({ type: "suppress", reason: "fullscreen" });
    expect(t.window.visible).toBe(false);
    expect(t.modes).toEqual([]);
    t.controller.dispatch({ type: "suppress", reason: "locked" });
    t.controller.dispatch({ type: "release", reason: "fullscreen" });
    expect(t.window.visible).toBe(false);
    t.controller.dispatch({ type: "release", reason: "locked" });
    expect(t.window.visible).toBe(true);
  });

  it("follows the fullscreen setting, making the window again when it changes", () => {
    const t = setup({ hideOnFullscreen: true });
    t.controller.start();
    expect(t.window.visibleOnFullScreen).toBe(false);
    const first = t.window;
    t.controller.updateSettings({ ...t.settings, hideOnFullscreen: false });
    expect(first.closed).toBe(true);
    expect(t.window.visibleOnFullScreen).toBe(true);
  });

  it("closes the window when the pet is turned off and rebuilds it when it is turned on", () => {
    const t = setup();
    t.controller.start();
    const first = t.window;
    t.controller.updateSettings({ ...t.settings, enabled: false });
    expect(first.closed).toBe(true);
    t.controller.updateSettings({ ...t.settings, enabled: true });
    expect(t.window).not.toBe(first);
    expect(t.window.visible).toBe(true);
  });

  it("starts as an orb when it left as one", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    expect(t.window.events).toContainEqual({ type: "form", form: "orb" });
    // The window has room beside the orb for a bubble or the list from the start.
    expect(t.window.bounds).toMatchObject(ORB_WINDOW_ROOM);
    expect(cellOf(t)).toMatchObject({ width: 80, height: 80 });
  });

  it("scales the pet window and tells the page the same size; the orb keeps one size", () => {
    const t = setup({ scale: 1.5 });
    t.controller.start();
    expect(t.window.bounds).toMatchObject({ width: 240, height: 260 });
    expect(t.window.pageScale).toBe(1.5);
    t.controller.dispatch({ type: "collapse" });
    expect(t.window.bounds).toMatchObject(ORB_WINDOW_ROOM);
    expect(t.window.events).toContainEqual({ type: "form", form: "orb" });
  });

  it("opens at two thirds of the size the first builds used", () => {
    const t = setup();
    t.controller.start();
    expect(t.window.bounds).toMatchObject({ width: 160, height: 173 });
    expect(t.window.pageZoom).toBeCloseTo(2 / 3, 5);
  });
  it("rebuilds a window the system closed", () => {
    const t = setup();
    t.controller.start();
    t.controller.windowGone();
    expect(t.created).toHaveLength(2);
    expect(t.window.visible).toBe(true);
  });

  it("reloads the page on request", () => {
    const t = setup();
    t.controller.start();
    t.controller.reloadPage();
    expect(t.window.reloads).toBe(1);
  });
});

describe("PetWindowController resize", () => {
  it("resizes around the bottom center and reports each size", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 600, edge: null } } },
    );
    t.controller.start();
    const before = t.window.bounds;
    t.controller.scaleTo(1.5);
    const after = t.window.bounds;
    expect(after.width).toBe(240);
    expect(after.y + after.height).toBe(before.y + before.height);
    expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2, 0);
    expect(t.window.pageScale).toBe(1.5);
    expect(t.window.pageZoom).toBeCloseTo(1, 5);
    expect(t.scales).toEqual([1.5]);
  });

  it("keeps the place a pet grown against a screen edge was pushed to", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 1400, y: 700, edge: null } } },
    );
    t.controller.start();
    t.controller.scaleTo(2);
    const grown = t.window.bounds;
    expect(grown.x + grown.width).toBe(1440);
    t.controller.scaleTo(0.5);
    const back = t.window.bounds;
    expect(back.x + back.width / 2).toBeCloseTo(grown.x + grown.width / 2, 0);
    expect(back.y + back.height).toBe(grown.y + grown.height);
  });

  it("does not creep sideways over many grow and shrink steps", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 600, edge: null } } },
    );
    t.controller.start();
    const centers: number[] = [];
    const record = () => centers.push(t.window.bounds.x + t.window.bounds.width / 2);
    record();
    for (let i = 0; i < 40; i += 1) {
      t.controller.scaleTo(1 + i * 0.025);
      record();
    }
    for (let i = 0; i < 80; i += 1) {
      t.controller.scaleTo(2 - i * 0.02);
      record();
    }
    for (let i = 0; i < 40; i += 1) {
      t.controller.scaleTo(0.4 + i * 0.04);
      record();
    }
    for (const center of centers) expect(Math.abs(center - 700)).toBeLessThanOrEqual(0.5);
    expect(t.window.bounds.y + t.window.bounds.height).toBe(600);
    expect(t.saved).toHaveLength(0);
  });

  it("returns to exactly the same size and place after growing and shrinking", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 600, edge: null } } },
    );
    t.controller.start();
    const start = t.window.bounds;
    for (let i = 1; i <= 15; i += 1) t.controller.scaleTo(1 + i * 0.04);
    for (let i = 14; i >= 0; i -= 1) t.controller.scaleTo(1 + i * 0.04);
    expect(t.window.bounds).toEqual(start);
  });

  it("tells the page each size, in step with the window, at the smallest, default and largest", () => {
    const t = setup();
    t.controller.start();
    for (const scale of [0.4, 1, 2]) {
      t.controller.scaleTo(scale);
      expect(t.window.pageScale).toBe(scale);
      expect(t.window.bounds.width).toBe(Math.round(240 * petPageZoom("pet", scale)));
      expect(t.window.bounds.height).toBe(Math.round(260 * petPageZoom("pet", scale)));
    }
  });

  it("applies a size set during a drag once the drag ends", () => {
    const t = setup();
    t.controller.start();
    t.controller.dragStart(0, 0);
    t.controller.scaleTo(1.5);
    expect(t.window.bounds.width).toBe(160);
    t.controller.dragEnd();
    expect(t.window.bounds.width).toBe(240);
    expect(t.window.pageScale).toBe(1.5);
  });

  it("writes down the place a resize pushed the pet to when told to", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 1400, y: 700, edge: null } } },
    );
    t.controller.start();
    t.controller.flushPlacement();
    expect(t.saved).toHaveLength(0);
    t.controller.scaleTo(2);
    expect(t.saved).toHaveLength(0);
    t.controller.flushPlacement();
    expect(t.saved).toHaveLength(1);
    expect(t.saved[0]!.byDisplay.main!.x).toBeLessThan(1400);
  });

  it("stops at the smallest and largest sizes", () => {
    const t = setup();
    t.controller.start();
    t.controller.scaleTo(10);
    t.controller.scaleTo(20);
    expect(t.scales).toEqual([2]);
    expect(t.window.bounds.width).toBe(320);
    t.controller.scaleTo(0.01);
    expect(t.scales.at(-1)).toBe(0.4);
    expect(t.window.bounds.width).toBe(64);
    t.controller.scaleTo(0.2);
    expect(t.scales.at(-1)).toBe(0.4);
    expect(t.scales).toHaveLength(2);
  });

  it("ignores a size that is not a number", () => {
    const t = setup();
    t.controller.start();
    for (const scale of [Number.NaN, Number.POSITIVE_INFINITY]) t.controller.scaleTo(scale);
    expect(t.scales).toEqual([]);
    expect(t.window.bounds.width).toBe(160);
  });

  it("leaves the orb alone but keeps the size for when the pet comes back", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    t.controller.scaleTo(1.5);
    expect(t.window.bounds).toMatchObject(ORB_WINDOW_ROOM);
    t.controller.dispatch({ type: "expand" });
    expect(t.window.bounds).toMatchObject({ width: 240, height: 260 });
  });

  it("keeps a bubble's room as it is while the pet is resized", () => {
    const t = setup();
    t.controller.start();
    t.controller.setContentSize({ width: 224, height: 70 });
    for (const scale of [0.4, 1.5, 2]) {
      t.controller.scaleTo(scale);
      const pet = petWindowSize("pet", scale);
      expect(t.window.bounds).toMatchObject({
        width: Math.max(pet.width, 224),
        height: pet.height + 70,
      });
    }
  });

  it("does nothing while the pet is off, and a settings update does not undo a resize", () => {
    const off = setup({ enabled: false });
    off.controller.start();
    off.controller.scaleTo(1.5);
    expect(off.scales).toEqual([]);
    const t = setup();
    t.controller.start();
    t.controller.scaleTo(1.5);
    t.controller.updateSettings({ ...t.settings, scale: 1.5, wander: true });
    expect(t.window.bounds.width).toBe(240);
  });
});

describe("PetWindowController resize handle", () => {
  const place = (x: number, edge: "left" | "right" | null = null, y = 700) =>
    ({ lastDisplayId: "main", byDisplay: { main: { x, y, edge } } }) satisfies PetPlacements;

  /**
   * The handle is 20 points wide and sits 2 points inside the corner of the sprite's cell, which
   * ends at 90% of the window's width on the right and 10% on the left: its centre is a part of
   * the window's width and a fixed number of points.
   */
  const grabFor = (side: "left" | "right") =>
    side === "right" ? { edge: 0.9, offset: -12 } : { edge: 0.1, offset: 12 };

  /**
   * Presses the handle where the user would, drags the cursor to each stop in turn, and says how
   * far the handle's centre was from the cursor after each.
   */
  function dragHandle(
    t: ReturnType<typeof setup>,
    side: "left" | "right",
    cursorStops: readonly number[],
  ) {
    t.controller.setInteractive(true);
    const grab = grabFor(side);
    const centreOf = (rect: PetRect) => rect.x + grab.edge * rect.width + grab.offset;
    const press = centreOf(t.window.bounds);
    t.controller.resizeStart(grab);
    const gaps: number[] = [];
    for (const stop of cursorStops) {
      t.controller.resizeMove(stop);
      gaps.push(centreOf(t.window.bounds) - stop);
    }
    t.controller.resizeEnd();
    return { press, gaps };
  }

  it("keeps the handle under the cursor for a free pet, whichever way it is dragged", () => {
    const t = setup({}, place(700));
    t.controller.start();
    expect(t.controller.growSide).toBe("right");
    // A pet 160 wide on a bottom center of 700 has its right handle at 620 + 0.9 * 160 - 12.
    const { press, gaps } = dragHandle(t, "right", [740, 800, 780, 760]);
    expect(press).toBeCloseTo(752, 0);
    for (const gap of gaps) expect(Math.abs(gap)).toBeLessThanOrEqual(1);
    // The pet grew and shrank on the spot it stands on.
    const bounds = t.window.bounds;
    expect(Math.abs(bounds.x + bounds.width / 2 - 700)).toBeLessThanOrEqual(1);
    expect(bounds.y + bounds.height).toBe(700);
  });

  it("keeps the handle under the cursor for a pet docked to the left edge", () => {
    const t = setup({}, place(80, "left"));
    t.controller.start();
    expect(t.controller.growSide).toBe("right");
    // Interactive, a docked pet is flush with its edge.
    const { gaps } = dragHandle(t, "right", [100, 200, 270, 120]);
    for (const gap of gaps) expect(Math.abs(gap)).toBeLessThanOrEqual(1);
    expect(t.window.bounds.x).toBe(0);
  });

  it("keeps the handle under the cursor for a pet docked to the right edge, from its other corner", () => {
    const t = setup({}, place(1360, "right"));
    t.controller.start();
    expect(t.controller.growSide).toBe("left");
    const { gaps } = dragHandle(t, "left", [1380, 1300, 1200, 1250]);
    for (const gap of gaps) expect(Math.abs(gap)).toBeLessThanOrEqual(1);
    expect(t.window.bounds.x + t.window.bounds.width).toBe(1440);
  });

  it("keeps the handle under the cursor for a pet near the right edge that is not docked", () => {
    const t = setup({}, place(1400));
    t.controller.start();
    // The pet has no room to its right, so it grows the other way.
    expect(t.controller.growSide).toBe("left");
    // Already at the edge (it was moved in to fit), growing past 160 points wide pushes it in and the handle
    // keeps following the cursor from there; shrinking again leaves it where it was pushed to.
    const { gaps } = dragHandle(t, "left", [1330, 1250, 1180, 1200, 1230]);
    for (const gap of gaps) expect(Math.abs(gap)).toBeLessThanOrEqual(1);
    const bounds = t.window.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
    expect(bounds.y + bounds.height).toBe(700);
  });

  it("says which way each place grows, as the pet is placed and when it is pointed at", () => {
    const t = setup({}, place(300));
    t.controller.start();
    const grows = () =>
      t.window.events.filter((event) => event.type === "grow").map((event) => event.side);
    expect(grows()).toEqual(["right"]);
    t.controller.setInteractive(true);
    expect(grows()).toEqual(["right", "right"]);
    // Dropped against the right edge, it docks and grows leftward.
    t.controller.setInteractive(false);
    t.controller.dragStart(0, 0);
    t.controller.dragMove(2000, 0);
    t.controller.dragEnd();
    expect(grows().at(-1)).toBe("left");
  });

  it("asks for the smallest size when the cursor crosses the pivot, and the largest when far past it", () => {
    const t = setup({}, place(700));
    t.controller.start();
    t.controller.setInteractive(true);
    t.controller.resizeStart(grabFor("right"));
    t.controller.resizeMove(500);
    expect(t.window.bounds.width).toBe(64);
    t.controller.resizeMove(1400);
    expect(t.window.bounds.width).toBe(320);
  });

  it("ignores a drag that has not been started, one that was ended, and nonsense", () => {
    const t = setup({}, place(700));
    t.controller.start();
    t.controller.setInteractive(true);
    const start = t.window.bounds;
    t.controller.resizeMove(900);
    expect(t.window.bounds).toEqual(start);
    t.controller.resizeStart({ edge: Number.NaN, offset: 0 });
    t.controller.resizeMove(900);
    expect(t.window.bounds).toEqual(start);
    t.controller.resizeStart(grabFor("right"));
    t.controller.resizeMove(Number.NaN);
    expect(t.window.bounds).toEqual(start);
    t.controller.resizeEnd();
    t.controller.resizeMove(900);
    expect(t.window.bounds).toEqual(start);
  });

  it("does not resize the orb", () => {
    const t = setup({ mode: "orb" }, place(700));
    t.controller.start();
    t.controller.resizeStart(grabFor("right"));
    t.controller.resizeMove(900);
    expect(t.scales).toEqual([]);
  });

  it("reports the size it settled on, once per change", () => {
    const t = setup({}, place(700));
    t.controller.start();
    t.controller.setInteractive(true);
    t.controller.resizeStart(grabFor("right"));
    t.controller.resizeMove(780);
    t.controller.resizeMove(780);
    expect(t.scales).toHaveLength(1);
    // 700 + 0.4 * width - 12 = 780
    expect(t.scales[0]).toBeCloseTo(230 / 160, 1);
  });
});

describe("PetWindowController crashes", () => {
  it("destroys and rebuilds a window whose page died, so no dead window eats clicks", () => {
    const t = setup();
    t.controller.start();
    const first = t.window;
    t.controller.setInteractive(true);
    t.controller.crashed();
    expect(first.closed).toBe(true);
    expect(t.created).toHaveLength(2);
    expect(t.window.visible).toBe(true);
    expect(t.window.ignoring).toBe(true);
  });

  it("stops rebuilding a window that keeps crashing, until the user acts", () => {
    const t = setup();
    t.controller.start();
    for (let index = 0; index < 3; index += 1) {
      t.clock.now += 1_000;
      t.controller.crashed();
    }
    expect(t.created).toHaveLength(3);
    expect(t.window.closed).toBe(true);
    t.controller.dispatch({ type: "hide" });
    t.controller.dispatch({ type: "show" });
    expect(t.created).toHaveLength(4);
    expect(t.window.visible).toBe(true);
  });

  it("forgives crashes that are far apart", () => {
    const t = setup();
    t.controller.start();
    for (let index = 0; index < 5; index += 1) {
      t.clock.now += 120_000;
      t.controller.crashed();
    }
    expect(t.created).toHaveLength(6);
    expect(t.window.visible).toBe(true);
  });
});

describe("PetWindowController placement", () => {
  it("restores a saved spot on its display", () => {
    const t = setup(
      {},
      { lastDisplayId: "side", byDisplay: { side: { x: 2000, y: 700, edge: null } } },
    );
    t.controller.start();
    const bounds = t.window.bounds;
    expect(bounds.x + bounds.width / 2).toBe(2000);
    expect(bounds.y + bounds.height).toBe(700);
  });

  it("falls back to the primary display when the saved one was unplugged", () => {
    const t = setup(
      {},
      { lastDisplayId: "gone", byDisplay: { gone: { x: 5000, y: 700, edge: null } } },
    );
    t.controller.start();
    expect(t.window.bounds.x).toBeLessThan(1440);
  });

  it("moves to the primary display when its own display disappears", () => {
    const t = setup(
      {},
      { lastDisplayId: "side", byDisplay: { side: { x: 2000, y: 700, edge: null } } },
    );
    t.controller.start();
    t.displays.list = [t.displays.list[0]!];
    t.controller.displaysChanged();
    const bounds = t.window.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
  });
});

/** The orb's own cell inside its window, from the corner the page was told it sits in. */
function cellOf(t: ReturnType<typeof setup>) {
  return orbCellOf(t.window.bounds, t.controller.orbCorner, 80);
}

function dragTo(t: ReturnType<typeof setup>, dx: number, dy: number) {
  t.controller.dragStart(500, 500);
  t.controller.dragMove(500 + dx, 500 + dy);
  t.controller.dragEnd();
}

describe("PetWindowController drag and edges", () => {
  it("moves the window with the pointer, whatever the window's own start", () => {
    const t = setup();
    t.controller.start();
    const start = t.window.bounds;
    t.controller.dragStart(500, 500);
    t.controller.dragMove(450, 480);
    expect(t.window.bounds).toMatchObject({ x: start.x - 50, y: start.y - 20 });
    expect(t.window.events).toContainEqual({ type: "drag", active: true });
    t.controller.dragEnd();
    expect(t.window.events.at(-2)).toEqual({ type: "drag", active: false });
  });

  it("settles flush against a side edge and docks", () => {
    const t = setup();
    t.controller.start();
    const start = t.window.bounds;
    dragTo(t, -(start.x - 10), 0);
    // Docked and idle, the pet leans in with 40% of it past the edge.
    expect(t.window.bounds.x).toBe(-64);
    expect(t.window.events.at(-1)).toEqual({ type: "dock", edge: "left" });
    t.controller.setInteractive(true);
    expect(t.window.bounds.x).toBe(0);
    t.controller.setInteractive(false);
    t.fire((timer) => !timer.repeat);
    expect(t.window.bounds.x).toBe(-64);
    dragTo(t, 800, 0);
    expect(t.window.events.at(-1)).toEqual({ type: "dock", edge: null });
  });

  it("does not dock at an edge the next display continues past", () => {
    const t = setup();
    t.controller.start();
    const start = t.window.bounds;
    // Drop it against the right edge of the main display, which the side display continues from.
    dragTo(t, 1440 - start.x - start.width + 6, 0);
    expect(t.window.events.at(-1)).toEqual({ type: "dock", edge: null });
    const bounds = t.window.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
  });

  it("keeps the dropped window inside the work area", () => {
    const t = setup();
    t.controller.start();
    dragTo(t, -100, 3000);
    const bounds = t.window.bounds;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
    dragTo(t, 0, -700);
    expect(t.window.bounds.y).toBeGreaterThanOrEqual(25);
  });

  it("saves the spot per display and remembers the last one", () => {
    const t = setup();
    t.controller.start();
    const start = t.window.bounds;
    // Drag onto the second display.
    dragTo(t, 1440 - start.x + 300 - 500 + 500, 0);
    const last = t.saved.at(-1)!;
    expect(last.lastDisplayId).toBe("side");
    expect(last.byDisplay.side).toBeDefined();
    dragTo(t, -1200, 0);
    expect(t.saved.at(-1)!.lastDisplayId).toBe("main");
    expect(Object.keys(t.saved.at(-1)!.byDisplay).sort()).toEqual(["main", "side"]);
  });

  it("tucks a docked orb half out of the display, and leaves it there when it is pointed at", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = cellOf(t);
    dragTo(t, -(start.x - 5), 0);
    // Docked and idle: half the orb is past the edge.
    expect(cellOf(t).x).toBe(-40);
    const docked = t.window.bounds;
    t.controller.setInteractive(true);
    expect(t.window.ignoring).toBe(false);
    expect(t.window.bounds).toEqual(docked);
    t.controller.setInteractive(false);
    expect(t.window.ignoring).toBe(true);
    t.fire((timer) => !timer.repeat);
    expect(t.window.bounds).toEqual(docked);
    expect(live(t)).toHaveLength(0);
  });

  it("leaves a dropped orb where it was dropped", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = cellOf(t);
    dragTo(t, 400 - start.x, -300);
    expect(t.window.events.findLast((event) => event.type === "dock")).toEqual({
      type: "dock",
      edge: null,
    });
    expect(cellOf(t)).toEqual({ x: 400, y: start.y - 300, width: 80, height: 80 });
    expect(t.saved.at(-1)?.byDisplay.main).toEqual({ x: 440, y: start.y - 300 + 80, edge: null });
  });

  it("docks an orb dropped within the threshold of an outer edge, and only then", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const lastDock = () => t.window.events.findLast((event) => event.type === "dock");
    dragTo(t, 20 - cellOf(t).x, 0);
    expect(lastDock()).toEqual({ type: "dock", edge: "left" });
    expect(cellOf(t).x).toBe(-40);
    dragTo(t, 120 - cellOf(t).x, 0);
    expect(lastDock()).toEqual({ type: "dock", edge: null });
    expect(cellOf(t).x).toBe(120);
    // The right edge of the main display continues into the side display: no dock there.
    dragTo(t, 1400 - cellOf(t).x, 0);
    expect(lastDock()).toEqual({ type: "dock", edge: null });
  });

  it("keeps a dropped orb inside the display", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    dragTo(t, -5_000, -5_000);
    expect(cellOf(t).y).toBeGreaterThanOrEqual(25);
    expect(cellOf(t).x).toBe(-40);
  });

  it("restores a free orb where it was left", () => {
    const first = setup({ mode: "orb" });
    first.controller.start();
    dragTo(first, 400 - cellOf(first).x, -200);
    const saved = first.saved.at(-1)!;
    const second = setup({ mode: "orb" }, saved);
    second.controller.start();
    expect(second.window.bounds).toEqual(first.window.bounds);
    expect(cellOf(second)).toEqual(cellOf(first));
  });

  it("carries the orb's whole window, so a drag moves it by exactly the pointer's travel", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = t.window.bounds;
    t.controller.dragStart(500, 500);
    t.controller.dragMove(530, 470);
    expect(t.window.bounds).toMatchObject({ x: start.x + 30, y: start.y - 30 });
    expect(t.window.bounds).toMatchObject({ width: start.width, height: start.height });
  });
});

describe("PetWindowController orb does not move when pointed at", () => {
  function hoverCycle(t: ReturnType<typeof setup>) {
    const bounds = [t.window.bounds];
    const cells = [cellOf(t)];
    const record = () => {
      bounds.push(t.window.bounds);
      cells.push(cellOf(t));
    };
    t.controller.setInteractive(true);
    record();
    // What the page used to report when a bubble or the list opened and closed.
    t.controller.setContentSize({ width: 224, height: 90 });
    record();
    t.controller.setContentSize({ width: 236, height: 300 });
    record();
    t.controller.setContentSize(null);
    record();
    t.controller.setInteractive(false);
    record();
    t.fire((timer) => !timer.repeat);
    record();
    return { bounds, cells };
  }

  it.each([
    ["docked on the left", 5],
    ["in the middle", 600],
    ["near the right edge", 1350],
    ["docked on the right", 1430],
  ] as const)(
    "never changes the window, so the circle stays exactly in place, %s",
    (_name, target) => {
      const t = setup({ mode: "orb" });
      t.controller.start();
      dragTo(t, target - cellOf(t).x, 0);
      const { bounds, cells } = hoverCycle(t);
      for (const rect of bounds) expect(rect).toEqual(bounds[0]);
      for (const cell of cells) expect(cell).toEqual(cells[0]);
    },
  );

  it("keeps the circle in place near the top of the display, with the bubble below it", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    dragTo(t, 600 - cellOf(t).x, 30 - cellOf(t).y);
    expect(t.controller.orbCorner.v).toBe("top");
    const { bounds, cells } = hoverCycle(t);
    for (const rect of bounds) expect(rect).toEqual(bounds[0]);
    expect(t.window.bounds.y).toBe(cells[0]!.y);
    expect(t.window.bounds.height).toBe(ORB_WINDOW_ROOM.height);
  });

  it("extends a docked orb's window into the display, from the orb's visible half", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    dragTo(t, 5 - cellOf(t).x, 0);
    expect(t.controller.orbCorner).toEqual({ h: "left", v: "bottom" });
    expect(t.window.bounds.x).toBe(-40);
    expect(t.window.bounds.width).toBe(ORB_WINDOW_ROOM.width);
  });

  it("tells the page where the orb sits whenever that changes, and only then", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const corners = () => t.window.events.filter((event) => event.type === "orb");
    expect(t.controller.orbCorner).toEqual({ h: "right", v: "bottom" });
    dragTo(t, 600 - cellOf(t).x, 0);
    expect(corners().at(-1)).toEqual({ type: "orb", corner: { h: "left", v: "bottom" } });
    const count = corners().length;
    hoverCycle(t);
    expect(corners()).toHaveLength(count);
  });
});

describe("PetWindowController orb across displays", () => {
  it("brings a free orb back onto the main display when its own display is unplugged", () => {
    const t = setup(
      { mode: "orb" },
      { lastDisplayId: "side", byDisplay: { side: { x: 2000, y: 700, edge: null } } },
    );
    t.controller.start();
    expect(cellOf(t).x).toBeGreaterThanOrEqual(1440);
    t.displays.list = [t.displays.list[0]!];
    t.controller.displaysChanged();
    const cell = cellOf(t);
    expect(cell.x + cell.width).toBeLessThanOrEqual(1440);
    expect(cell.x).toBeGreaterThanOrEqual(0);
    expect(cell.y).toBeGreaterThanOrEqual(25);
    expect(t.window.bounds.x + t.window.bounds.width).toBeLessThanOrEqual(1440);
  });

  it("remembers a free orb on each display separately", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    dragTo(t, 600 - cellOf(t).x, 0);
    dragTo(t, 1800 - cellOf(t).x, 0);
    const saved = t.saved.at(-1)!;
    expect(saved.byDisplay.main).toMatchObject({ edge: null });
    expect(saved.byDisplay.side).toMatchObject({ edge: null });
    expect(saved.lastDisplayId).toBe("side");
  });
});

describe("PetWindowController orb dock threshold", () => {
  it("is the same threshold the pet has", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const lastDock = () => t.window.events.findLast((event) => event.type === "dock");
    dragTo(t, 28 - cellOf(t).x, 0);
    expect(lastDock()).toEqual({ type: "dock", edge: "left" });
    dragTo(t, 29 - cellOf(t).x, 0);
    expect(lastDock()).toEqual({ type: "dock", edge: null });
  });
});

describe("PetWindowController pet drop", () => {
  it("does not rest a dropped pet on an edge it was not dropped near", () => {
    const t = setup();
    t.controller.start();
    const start = t.window.bounds;
    dragTo(t, 400 - start.x, 0);
    expect(t.window.events.at(-1)).toEqual({ type: "dock", edge: null });
  });
});

describe("PetWindowController expanded content", () => {
  it("lets the pet's window grow around its bottom center for a bubble, and go back exactly", () => {
    const t = setup();
    t.controller.start();
    const pet = t.window.bounds;
    t.controller.setContentSize({ width: 240, height: 320 });
    const grown = t.window.bounds;
    expect(grown.y + grown.height).toBe(pet.y + pet.height);
    t.controller.setContentSize(null);
    expect(t.window.bounds).toEqual(pet);
  });

  it("keeps the orb's window the same whatever a bubble or list asks for", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const orb = t.window.bounds;
    t.controller.setContentSize({ width: 240, height: 200 });
    expect(t.window.bounds).toEqual(orb);
    t.controller.setContentSize({ width: 99_999, height: 99_999 });
    expect(t.window.bounds).toEqual(orb);
  });

  it("keeps the orb's window on screen near the right edge", () => {
    const t = setup(
      { mode: "orb" },
      { lastDisplayId: "main", byDisplay: { main: { x: 1430, y: 700, edge: null } } },
    );
    t.controller.start();
    const bounds = t.window.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
    expect(cellOf(t).x + 80).toBeLessThanOrEqual(1440);
  });

  it("drops an open list when the form changes", () => {
    const t = setup();
    t.controller.start();
    t.controller.setContentSize({ width: 240, height: 320 });
    t.controller.dispatch({ type: "collapse" });
    t.controller.dispatch({ type: "expand" });
    expect(t.window.bounds.height).toBe(173);
  });

  describe("a bubble does not scale with the pet", () => {
    const place = (x: number, edge: "left" | "right" | null) =>
      ({ lastDisplayId: "main", byDisplay: { main: { x, y: 700, edge } } }) satisfies PetPlacements;
    const shiftOf = (t: ReturnType<typeof setup>) =>
      t.window.events.findLast((event) => event.type === "shift")?.x ?? 0;
    /** Where the pet itself stands on screen, from where the window is and what the page was told. */
    const petLeft = (t: ReturnType<typeof setup>, scale: number) => {
      const { x, width } = t.window.bounds;
      return x + width / 2 + shiftOf(t) - petWindowSize("pet", scale).width / 2;
    };
    const ROOM = { width: 224, height: 70 } as const;

    it.each([0.4, 1, 2])(
      "is the same size at scale %s, over the pet and flush with its feet",
      (scale) => {
        const t = setup({ scale }, place(700, null));
        t.controller.start();
        const pet = t.window.bounds;
        t.controller.setContentSize(ROOM);
        const grown = t.window.bounds;
        expect(grown.width).toBe(Math.max(pet.width, ROOM.width));
        expect(grown.height).toBe(pet.height + ROOM.height);
        expect(grown.y + grown.height).toBe(pet.y + pet.height);
        expect(petLeft(t, scale)).toBe(pet.x);
        t.controller.setContentSize(null);
        expect(t.window.bounds).toEqual(pet);
        expect(shiftOf(t)).toBe(0);
      },
    );

    it("keeps a docked pet against its edge, with the bubble inside the screen", () => {
      for (const [edge, x] of [
        ["left", 20],
        ["right", 1420],
      ] as const) {
        const t = setup({ scale: 0.4 }, place(x, edge));
        t.controller.start();
        t.controller.setInteractive(true);
        const pet = petWindowSize("pet", 0.4);
        t.controller.setContentSize(ROOM);
        const bounds = t.window.bounds;
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
        expect(bounds.width).toBe(ROOM.width);
        if (edge === "left") expect(petLeft(t, 0.4)).toBe(0);
        else expect(petLeft(t, 0.4) + pet.width).toBe(1440);
      }
    });

    it("keeps a pet that is not docked where it stands when the bubble does not fit beside it", () => {
      const t = setup({ scale: 0.4 }, place(1400, null));
      t.controller.start();
      const pet = t.window.bounds;
      t.controller.setContentSize(ROOM);
      expect(t.window.bounds.x + t.window.bounds.width).toBeLessThanOrEqual(1440);
      expect(petLeft(t, 0.4)).toBe(pet.x);
      expect(shiftOf(t)).toBeGreaterThan(0);
    });

    it("does not move the pet's place when it is resized with a bubble up", () => {
      const t = setup({ scale: 0.4 }, place(1400, null));
      t.controller.start();
      t.controller.setContentSize(ROOM);
      t.controller.scaleTo(0.5);
      t.controller.scaleTo(0.4);
      t.controller.setContentSize(null);
      expect(t.window.bounds.x + t.window.bounds.width / 2).toBeGreaterThan(1400 - 2);
      expect(t.window.bounds.y + t.window.bounds.height).toBe(700);
    });
  });

  it("bounds a runaway size request", () => {
    const t = setup();
    t.controller.start();
    t.controller.setContentSize({ width: 99_999, height: 99_999 });
    expect(t.window.bounds.width).toBeLessThanOrEqual(640);
  });
});

describe("PetWindowController click-through and status", () => {
  it("lets clicks through until the pointer is on the pet", () => {
    const t = setup();
    t.controller.start();
    t.controller.setInteractive(true);
    expect(t.window.ignoring).toBe(false);
    t.controller.setInteractive(false);
    expect(t.window.ignoring).toBe(true);
  });

  it("passes status changes on, once per change", () => {
    const t = setup();
    t.controller.start();
    t.controller.reportStatus({ resident: "waiting", attention: 2 });
    t.controller.reportStatus({ resident: "waiting", attention: 2 });
    t.controller.reportStatus({ resident: "waiting", attention: 3 });
    expect(t.statuses).toHaveLength(2);
  });
});

describe("PetWindowController stroll", () => {
  it("is off by default", () => {
    const t = setup();
    t.controller.start();
    expect(live(t)).toHaveLength(0);
    expect(pending(t).filter((timer) => timer.ms > 1_000)).toHaveLength(0);
  });

  it("walks only while the pet is idle, shown as a pet, and nobody is holding it", () => {
    const t = setup({ wander: true });
    t.controller.start();
    const armed = () => live(t).length + pending(t).length;
    expect(armed()).toBe(1);

    t.controller.reportStatus({ resident: "waiting", attention: 1 });
    expect(armed()).toBe(0);
    t.controller.reportStatus({ resident: "idle", attention: 0 });
    expect(armed()).toBe(1);

    t.controller.setInteractive(true);
    expect(armed()).toBe(0);
    t.controller.setInteractive(false);
    expect(armed()).toBe(1);

    t.controller.dispatch({ type: "collapse" });
    expect(armed()).toBe(0);
    t.controller.dispatch({ type: "expand" });
    t.controller.dispatch({ type: "hide" });
    expect(armed()).toBe(0);
  });

  it("sleeps on one timeout while standing and only ticks while walking", () => {
    const t = setup(
      { wander: true },
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 790, edge: null } } },
    );
    t.controller.start();
    expect(live(t)).toHaveLength(0);
    const standing = pending(t);
    expect(standing).toHaveLength(1);
    expect(standing[0]!.ms).toBeGreaterThanOrEqual(2_000);
    t.clock.now += 4_000;
    t.fire();
    // Walking now: a fast interval replaces the timeout.
    expect(live(t)).toHaveLength(1);
    expect(live(t)[0]!.ms).toBe(33);
    t.clock.now += 9_000;
    t.fire();
    // Standing again: back to a single timeout.
    expect(live(t)).toHaveLength(0);
    expect(pending(t)).toHaveLength(1);
  });

  it("does not walk off a docked edge", () => {
    const t = setup({ wander: true });
    t.controller.start();
    const start = t.window.bounds;
    t.controller.dragStart(500, 500);
    t.controller.dragMove(500 - start.x + 5, 500);
    t.controller.dragEnd();
    expect(live(t)).toHaveLength(0);
    expect(pending(t).filter((timer) => timer.ms > 1_000)).toHaveLength(0);
  });

  it("moves along the bottom, tells the window which way, and writes nothing until it stops for good", () => {
    const t = setup(
      { wander: true },
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 790, edge: null } } },
    );
    t.controller.start();
    const startX = t.window.bounds.x;
    // The first change flips the idle timer into a walk (random = 0.9 picks right).
    t.clock.now += 4_000;
    t.fire();
    expect(t.window.events).toContainEqual({ type: "walk", direction: "right" });
    t.clock.now += 1_000;
    t.fire();
    expect(t.window.bounds.x).toBeGreaterThanOrEqual(startX);
    t.controller.reportStatus({ resident: "working", attention: 0 });
    expect(t.window.events.at(-1)).toEqual({ type: "walk", direction: null });
    expect(t.saved).toHaveLength(0);
    t.controller.dispose();
    expect(t.saved).toHaveLength(1);
    expect(t.saved[0]!.byDisplay.main!.x).toBeGreaterThan(700);
  });

  it("stops the timers when the controller is disposed", () => {
    const t = setup({ wander: true });
    t.controller.start();
    t.controller.dispose();
    expect(live(t)).toHaveLength(0);
    expect(pending(t)).toHaveLength(0);
    expect(t.window.closed).toBe(true);
  });
});
