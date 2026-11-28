import {
  DEFAULT_PET_SETTINGS,
  type PetSettings,
  type PetWindowEvent,
} from "@t3tools/shared/desktopPet";
import type { PetMode, PetPlacements, PetRect, PetShownMode } from "@t3tools/shared/petWindow";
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
  zoom = 1;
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
  setZoomFactor(factor: number) {
    this.zoom = factor;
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
    const orb = t.window.bounds;
    expect(t.window.events.at(-3)).toEqual({ type: "form", form: "orb" });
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
    expect(t.window.bounds).toMatchObject({ width: 80, height: 80 });
  });

  it("scales the pet window and its page zoom together; the orb keeps one size", () => {
    const t = setup({ scale: 1.5 });
    t.controller.start();
    expect(t.window.bounds).toMatchObject({ width: 240, height: 260 });
    expect(t.window.zoom).toBe(1);
    t.controller.dispatch({ type: "collapse" });
    expect(t.window.bounds).toMatchObject({ width: 80, height: 80 });
    expect(t.window.zoom).toBe(1);
  });

  it("opens at two thirds of the size the first builds used", () => {
    const t = setup();
    t.controller.start();
    expect(t.window.bounds).toMatchObject({ width: 160, height: 173 });
    expect(t.window.zoom).toBeCloseTo(2 / 3, 5);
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

describe("PetWindowController hover resize", () => {
  it("resizes around the bottom center and reports each size", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 600, edge: null } } },
    );
    t.controller.start();
    const before = t.window.bounds;
    t.controller.scaleBy(1.5);
    const after = t.window.bounds;
    expect(after.width).toBe(240);
    expect(after.y + after.height).toBe(before.y + before.height);
    expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2, 0);
    expect(t.window.zoom).toBeCloseTo(1, 5);
    expect(t.scales).toEqual([1.5]);
  });

  it("keeps the place a pet grown against a screen edge was pushed to", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 1400, y: 700, edge: null } } },
    );
    t.controller.start();
    t.controller.scaleBy(2);
    const grown = t.window.bounds;
    expect(grown.x + grown.width).toBe(1440);
    t.controller.scaleBy(0.5);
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
      t.controller.scaleBy(1.03);
      record();
    }
    for (let i = 0; i < 80; i += 1) {
      t.controller.scaleBy(0.97);
      record();
    }
    for (let i = 0; i < 40; i += 1) {
      t.controller.scaleBy(1 / 0.97);
      record();
    }
    for (const center of centers) expect(Math.abs(center - 700)).toBeLessThanOrEqual(0.5);
    expect(t.window.bounds.y + t.window.bounds.height).toBe(600);
    expect(t.saved).toHaveLength(0);
  });

  it("adds up very small steps instead of rounding them away", () => {
    const t = setup();
    t.controller.start();
    for (let i = 0; i < 100; i += 1) t.controller.scaleBy(0.9996);
    expect(t.scales.at(-1)).toBeLessThan(0.97);
    expect(t.scales.at(-1)).toBeGreaterThan(0.95);
  });

  it("returns to exactly the same size and place after growing and shrinking", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 600, edge: null } } },
    );
    t.controller.start();
    const start = t.window.bounds;
    for (let i = 0; i < 15; i += 1) t.controller.scaleBy(1.04);
    for (let i = 0; i < 15; i += 1) t.controller.scaleBy(1 / 1.04);
    expect(t.window.bounds).toEqual(start);
  });

  it("applies a size set during a drag once the drag ends", () => {
    const t = setup();
    t.controller.start();
    t.controller.dragStart(0, 0);
    t.controller.scaleBy(1.5);
    expect(t.window.bounds.width).toBe(160);
    t.controller.dragEnd();
    expect(t.window.bounds.width).toBe(240);
    expect(t.window.zoom).toBeCloseTo(1, 5);
  });

  it("writes down the place a resize pushed the pet to when told to", () => {
    const t = setup(
      {},
      { lastDisplayId: "main", byDisplay: { main: { x: 1400, y: 700, edge: null } } },
    );
    t.controller.start();
    t.controller.flushPlacement();
    expect(t.saved).toHaveLength(0);
    t.controller.scaleBy(2);
    expect(t.saved).toHaveLength(0);
    t.controller.flushPlacement();
    expect(t.saved).toHaveLength(1);
    expect(t.saved[0]!.byDisplay.main!.x).toBeLessThan(1400);
  });

  it("stops at the smallest and largest sizes", () => {
    const t = setup();
    t.controller.start();
    t.controller.scaleBy(10);
    t.controller.scaleBy(10);
    expect(t.scales).toEqual([2]);
    expect(t.window.bounds.width).toBe(320);
    t.controller.scaleBy(0.01);
    expect(t.scales.at(-1)).toBe(0.4);
    expect(t.window.bounds.width).toBe(64);
    t.controller.scaleBy(0.5);
    expect(t.scales.at(-1)).toBe(0.4);
    expect(t.scales).toHaveLength(2);
  });

  it("ignores a factor that is not a positive number", () => {
    const t = setup();
    t.controller.start();
    for (const factor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      t.controller.scaleBy(factor);
    expect(t.scales).toEqual([]);
    expect(t.window.bounds.width).toBe(160);
  });

  it("leaves the orb alone but keeps the size for when the pet comes back", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    t.controller.scaleBy(1.5);
    expect(t.window.bounds).toMatchObject({ width: 80, height: 80 });
    t.controller.dispatch({ type: "expand" });
    expect(t.window.bounds).toMatchObject({ width: 240, height: 260 });
  });

  it("keeps a bubble's room scaled with the pet", () => {
    const t = setup();
    t.controller.start();
    t.controller.setContentSize({ width: 224, height: 320 });
    t.controller.scaleBy(1.5);
    expect(t.window.bounds).toMatchObject({
      width: Math.round(224 * t.window.zoom),
      height: Math.round(320 * t.window.zoom),
    });
  });

  it("does nothing while the pet is off, and a settings update does not undo a resize", () => {
    const off = setup({ enabled: false });
    off.controller.start();
    off.controller.scaleBy(1.5);
    expect(off.scales).toEqual([]);
    const t = setup();
    t.controller.start();
    t.controller.scaleBy(1.5);
    t.controller.updateSettings({ ...t.settings, scale: 1.5, wander: true });
    expect(t.window.bounds.width).toBe(240);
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

describe("PetWindowController drag and edges", () => {
  function dragTo(t: ReturnType<typeof setup>, dx: number, dy: number) {
    t.controller.dragStart(500, 500);
    t.controller.dragMove(500 + dx, 500 + dy);
    t.controller.dragEnd();
  }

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

  it("tucks a docked orb half out of the display and slides it in while hovered", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = t.window.bounds;
    dragTo(t, -(start.x - 5), 0);
    // Docked and idle: half the orb is past the edge.
    expect(t.window.bounds.x).toBe(-40);
    t.controller.setInteractive(true);
    expect(t.window.ignoring).toBe(false);
    expect(t.window.bounds.x).toBe(0);
    t.controller.setInteractive(false);
    expect(t.window.ignoring).toBe(true);
    expect(t.window.bounds.x).toBe(0);
    t.fire((timer) => !timer.repeat);
    expect(t.window.bounds.x).toBe(-40);
  });

  it("rests a dropped orb on the nearer edge however far it was dropped from it", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = t.window.bounds;
    // Dropped in the middle of the main display, nearer the left edge.
    dragTo(t, 400 - start.x, 0);
    expect(t.window.events.at(-1)).toEqual({ type: "dock", edge: "left" });
    expect(t.window.bounds.x).toBe(-40);
    // Dropped nearer the main display's right edge, which the side display continues from.
    dragTo(t, 1300 - t.window.bounds.x, 0);
    expect(t.window.events.at(-1)).toEqual({ type: "dock", edge: "left" });
  });

  it("does not rest a dropped pet on an edge it was not dropped near", () => {
    const t = setup();
    t.controller.start();
    const start = t.window.bounds;
    dragTo(t, 400 - start.x, 0);
    expect(t.window.events.at(-1)).toEqual({ type: "dock", edge: null });
  });

  it("does not tuck an orb that is showing its list", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = t.window.bounds;
    dragTo(t, -(start.x - 5), 0);
    t.controller.setContentSize({ width: 220, height: 160 });
    expect(t.window.bounds.x).toBeGreaterThanOrEqual(0);
    expect(t.window.bounds).toMatchObject({ width: Math.round(220 * t.window.zoom) });
  });
});

describe("PetWindowController expanded content", () => {
  it("grows around the bottom center for a list and goes back exactly", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const orb = t.window.bounds;
    t.controller.setContentSize({ width: 240, height: 200 });
    const grown = t.window.bounds;
    expect(grown.y + grown.height).toBe(orb.y + orb.height);
    expect(grown.height).toBe(200);
    t.controller.setContentSize(null);
    expect(t.window.bounds).toEqual(orb);
  });

  it("keeps a wide list on screen near the right edge", () => {
    const t = setup(
      { mode: "orb" },
      { lastDisplayId: "main", byDisplay: { main: { x: 1430, y: 700, edge: null } } },
    );
    t.controller.start();
    t.controller.setContentSize({ width: 300, height: 100 });
    const bounds = t.window.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
  });

  it("drops an open list when the form changes", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    t.controller.setContentSize({ width: 240, height: 200 });
    t.controller.dispatch({ type: "expand" });
    t.controller.dispatch({ type: "collapse" });
    expect(t.window.bounds.height).toBe(80);
  });

  it("bounds a runaway size request", () => {
    const t = setup({ mode: "orb" });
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
