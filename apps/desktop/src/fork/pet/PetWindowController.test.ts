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
  readonly events: PetWindowEvent[] = [];
  readonly kind: PetShownMode;
  constructor(kind: PetShownMode, bounds: PetRect) {
    this.kind = kind;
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
  const windows: Partial<Record<PetShownMode, FakeWindow>> = {};
  const created: PetShownMode[] = [];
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
  const host: PetHost = {
    createWindow(kind, bounds) {
      created.push(kind);
      const window = new FakeWindow(kind, bounds);
      windows[kind] = window;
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
    windows,
    created,
    timers,
    clock,
    displays,
    modes,
    saved,
    visibleLog,
    statuses,
    fire,
    settings,
  };
}

const live = (t: ReturnType<typeof setup>) =>
  t.timers.filter((timer) => !timer.cancelled && timer.repeat);

describe("PetWindowController visibility", () => {
  it("creates nothing while the pet is off", () => {
    const t = setup({ enabled: false });
    t.controller.start();
    expect(t.created).toEqual([]);
    expect(t.visibleLog.at(-1)).toBeNull();
  });

  it("builds both windows once and shows only the pet", () => {
    const t = setup();
    t.controller.start();
    expect(t.created.sort()).toEqual(["orb", "pet"]);
    expect(t.windows.pet?.visible).toBe(true);
    expect(t.windows.orb?.visible).toBe(false);
    expect(t.visibleLog.at(-1)).toBe("pet");
    t.controller.start();
    expect(t.created).toHaveLength(2);
  });

  it("starts in the corner of the primary display's work area", () => {
    const t = setup();
    t.controller.start();
    const bounds = t.windows.pet!.bounds;
    expect(bounds.width).toBe(240);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
    expect(bounds.y).toBeGreaterThanOrEqual(25);
  });

  it("swaps pet and orb around the same bottom center, showing the new one first", () => {
    const t = setup();
    t.controller.start();
    const before = t.windows.pet!.bounds;
    t.controller.dispatch({ type: "collapse" });
    const orb = t.windows.orb!;
    expect(orb.visible).toBe(true);
    expect(t.windows.pet!.visible).toBe(false);
    expect(orb.bounds.y + orb.bounds.height).toBe(before.y + before.height);
    expect(orb.bounds.x + orb.bounds.width / 2).toBeCloseTo(before.x + before.width / 2, 0);
    expect(t.modes).toEqual(["orb"]);
    t.controller.dispatch({ type: "expand" });
    expect(t.windows.pet!.bounds).toEqual(before);
    expect(t.windows.orb!.visible).toBe(false);
  });

  it("hides both windows and brings back the form it left", () => {
    const t = setup();
    t.controller.start();
    t.controller.dispatch({ type: "collapse" });
    t.controller.dispatch({ type: "hide" });
    expect(t.windows.pet!.visible || t.windows.orb!.visible).toBe(false);
    expect(t.visibleLog.at(-1)).toBeNull();
    t.controller.dispatch({ type: "show" });
    expect(t.windows.orb!.visible).toBe(true);
    expect(t.modes).toEqual(["orb", "hidden", "orb"]);
  });

  it("tells each window whether it is the one on screen", () => {
    const t = setup();
    t.controller.start();
    expect(t.windows.pet!.events).toContainEqual({
      type: "visibility",
      visible: true,
      track: true,
    });
    expect(t.windows.orb!.events).toContainEqual({
      type: "visibility",
      visible: false,
      track: false,
    });
    t.controller.dispatch({ type: "hide" });
    expect(t.windows.pet!.events.at(-1)).toEqual({
      type: "visibility",
      visible: false,
      track: true,
    });
  });

  it("steps aside while the screen is locked or a fullscreen app is up, then returns", () => {
    const t = setup();
    t.controller.start();
    t.controller.dispatch({ type: "suppress", reason: "fullscreen" });
    expect(t.windows.pet!.visible).toBe(false);
    expect(t.modes).toEqual([]);
    t.controller.dispatch({ type: "suppress", reason: "locked" });
    t.controller.dispatch({ type: "release", reason: "fullscreen" });
    expect(t.windows.pet!.visible).toBe(false);
    t.controller.dispatch({ type: "release", reason: "locked" });
    expect(t.windows.pet!.visible).toBe(true);
  });

  it("follows the fullscreen setting on both windows", () => {
    const t = setup({ hideOnFullscreen: true });
    t.controller.start();
    expect(t.windows.pet!.visibleOnFullScreen).toBe(false);
    const first = t.windows.pet!;
    t.controller.updateSettings({ ...t.settings, hideOnFullscreen: false });
    expect(first.closed).toBe(true);
    expect(t.windows.pet!.visibleOnFullScreen).toBe(true);
    expect(t.windows.orb!.visibleOnFullScreen).toBe(true);
  });

  it("closes the windows when the pet is turned off and rebuilds them when it is turned on", () => {
    const t = setup();
    t.controller.start();
    const first = t.windows.pet!;
    t.controller.updateSettings({ ...t.settings, enabled: false });
    expect(first.closed).toBe(true);
    t.controller.updateSettings({ ...t.settings, enabled: true });
    expect(t.windows.pet).not.toBe(first);
    expect(t.windows.pet!.visible).toBe(true);
  });

  it("starts as an orb when it left as one", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    expect(t.windows.orb!.visible).toBe(true);
    expect(t.windows.pet!.visible).toBe(false);
  });

  it("scales the window and the page zoom together, and keeps the orb in 64 to 96 pixels", () => {
    const t = setup({ scale: 1.5 });
    t.controller.start();
    expect(t.windows.pet!.bounds).toMatchObject({ width: 360, height: 390 });
    expect(t.windows.pet!.zoom).toBe(1.5);
    t.controller.dispatch({ type: "collapse" });
    expect(t.windows.orb!.bounds).toMatchObject({ width: 96, height: 96 });
    expect(t.windows.orb!.zoom).toBeCloseTo(1.2, 5);
  });

  it("rebuilds a window the system closed", () => {
    const t = setup();
    t.controller.start();
    t.controller.windowGone("pet");
    expect(t.created.filter((kind) => kind === "pet")).toHaveLength(2);
    expect(t.windows.pet!.visible).toBe(true);
  });
});

describe("PetWindowController placement", () => {
  it("restores a saved spot on its display", () => {
    const t = setup(
      {},
      { lastDisplayId: "side", byDisplay: { side: { x: 2000, y: 700, edge: null } } },
    );
    t.controller.start();
    const bounds = t.windows.pet!.bounds;
    expect(bounds.x + bounds.width / 2).toBe(2000);
    expect(bounds.y + bounds.height).toBe(700);
  });

  it("falls back to the primary display when the saved one was unplugged", () => {
    const t = setup(
      {},
      { lastDisplayId: "gone", byDisplay: { gone: { x: 5000, y: 700, edge: null } } },
    );
    t.controller.start();
    expect(t.windows.pet!.bounds.x).toBeLessThan(1440);
  });

  it("moves to the primary display when its own display disappears", () => {
    const t = setup(
      {},
      { lastDisplayId: "side", byDisplay: { side: { x: 2000, y: 700, edge: null } } },
    );
    t.controller.start();
    t.displays.list = [t.displays.list[0]!];
    t.controller.displaysChanged();
    const bounds = t.windows.pet!.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
  });
});

describe("PetWindowController drag and edges", () => {
  function dragTo(t: ReturnType<typeof setup>, kind: PetShownMode, dx: number, dy: number) {
    t.controller.dragStart(kind, 500, 500);
    t.controller.dragMove(500 + dx, 500 + dy);
    t.controller.dragEnd();
  }

  it("moves the window with the pointer, whatever the window's own start", () => {
    const t = setup();
    t.controller.start();
    const start = t.windows.pet!.bounds;
    t.controller.dragStart("pet", 500, 500);
    t.controller.dragMove(450, 480);
    expect(t.windows.pet!.bounds).toMatchObject({ x: start.x - 50, y: start.y - 20 });
    expect(t.windows.pet!.events).toContainEqual({ type: "drag", active: true });
    t.controller.dragEnd();
    expect(t.windows.pet!.events.at(-2)).toEqual({ type: "drag", active: false });
  });

  it("settles flush against a side edge and docks", () => {
    const t = setup();
    t.controller.start();
    const start = t.windows.pet!.bounds;
    dragTo(t, "pet", -(start.x - 10), 0);
    // Docked and idle, the pet leans in with 40% of it past the edge.
    expect(t.windows.pet!.bounds.x).toBe(-96);
    expect(t.windows.pet!.events.at(-1)).toEqual({ type: "dock", edge: "left" });
    t.controller.setInteractive("pet", true);
    expect(t.windows.pet!.bounds.x).toBe(0);
    t.controller.setInteractive("pet", false);
    t.fire((timer) => !timer.repeat);
    expect(t.windows.pet!.bounds.x).toBe(-96);
    dragTo(t, "pet", 800, 0);
    expect(t.windows.pet!.events.at(-1)).toEqual({ type: "dock", edge: null });
  });

  it("does not dock at an edge the next display continues past", () => {
    const t = setup();
    t.controller.start();
    const start = t.windows.pet!.bounds;
    // Drop it against the right edge of the main display, which the side display continues from.
    dragTo(t, "pet", 1440 - start.x - start.width + 6, 0);
    expect(t.windows.pet!.events.at(-1)).toEqual({ type: "dock", edge: null });
    const bounds = t.windows.pet!.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
  });

  it("keeps the dropped window inside the work area", () => {
    const t = setup();
    t.controller.start();
    dragTo(t, "pet", -100, 3000);
    const bounds = t.windows.pet!.bounds;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
    dragTo(t, "pet", 0, -700);
    expect(t.windows.pet!.bounds.y).toBeGreaterThanOrEqual(25);
  });

  it("saves the spot per display and remembers the last one", () => {
    const t = setup();
    t.controller.start();
    const start = t.windows.pet!.bounds;
    // Drag onto the second display.
    dragTo(t, "pet", 1440 - start.x + 300 - 500 + 500, 0);
    const last = t.saved.at(-1)!;
    expect(last.lastDisplayId).toBe("side");
    expect(last.byDisplay.side).toBeDefined();
    dragTo(t, "pet", -1200, 0);
    expect(t.saved.at(-1)!.lastDisplayId).toBe("main");
    expect(Object.keys(t.saved.at(-1)!.byDisplay).sort()).toEqual(["main", "side"]);
  });

  it("tucks a docked orb half out of the display and slides it in while hovered", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = t.windows.orb!.bounds;
    dragTo(t, "orb", -(start.x - 5), 0);
    // Docked and idle: half the orb is past the edge.
    expect(t.windows.orb!.bounds.x).toBe(-40);
    t.controller.setInteractive("orb", true);
    expect(t.windows.orb!.ignoring).toBe(false);
    expect(t.windows.orb!.bounds.x).toBe(0);
    t.controller.setInteractive("orb", false);
    expect(t.windows.orb!.ignoring).toBe(true);
    expect(t.windows.orb!.bounds.x).toBe(0);
    t.fire((timer) => !timer.repeat);
    expect(t.windows.orb!.bounds.x).toBe(-40);
  });

  it("does not tuck an orb that is showing its list", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const start = t.windows.orb!.bounds;
    dragTo(t, "orb", -(start.x - 5), 0);
    t.controller.setContentSize("orb", { width: 220, height: 160 });
    expect(t.windows.orb!.bounds.x).toBeGreaterThanOrEqual(0);
    expect(t.windows.orb!.bounds).toMatchObject({ width: Math.round(220 * t.windows.orb!.zoom) });
  });
});

describe("PetWindowController expanded content", () => {
  it("grows around the bottom center for a list and goes back exactly", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    const orb = t.windows.orb!.bounds;
    t.controller.setContentSize("orb", { width: 240, height: 200 });
    const grown = t.windows.orb!.bounds;
    expect(grown.y + grown.height).toBe(orb.y + orb.height);
    expect(grown.height).toBe(200);
    t.controller.setContentSize("orb", null);
    expect(t.windows.orb!.bounds).toEqual(orb);
  });

  it("keeps a wide list on screen near the right edge", () => {
    const t = setup(
      { mode: "orb" },
      { lastDisplayId: "main", byDisplay: { main: { x: 1430, y: 700, edge: null } } },
    );
    t.controller.start();
    t.controller.setContentSize("orb", { width: 300, height: 100 });
    const bounds = t.windows.orb!.bounds;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440);
  });

  it("drops an open list when the form changes", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    t.controller.setContentSize("orb", { width: 240, height: 200 });
    t.controller.dispatch({ type: "expand" });
    t.controller.dispatch({ type: "collapse" });
    expect(t.windows.orb!.bounds.height).toBe(80);
  });

  it("bounds a runaway size request", () => {
    const t = setup({ mode: "orb" });
    t.controller.start();
    t.controller.setContentSize("orb", { width: 99_999, height: 99_999 });
    expect(t.windows.orb!.bounds.width).toBeLessThanOrEqual(640);
  });
});

describe("PetWindowController click-through and status", () => {
  it("lets clicks through until the pointer is on the pet", () => {
    const t = setup();
    t.controller.start();
    t.controller.setInteractive("pet", true);
    expect(t.windows.pet!.ignoring).toBe(false);
    t.controller.setInteractive("pet", false);
    expect(t.windows.pet!.ignoring).toBe(true);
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
  });

  it("walks only while the pet is idle, shown as a pet, and nobody is holding it", () => {
    const t = setup({ wander: true });
    t.controller.start();
    expect(live(t)).toHaveLength(1);
    expect(live(t)[0]!.ms).toBe(33);

    t.controller.reportStatus({ resident: "waiting", attention: 1 });
    expect(live(t)).toHaveLength(0);
    t.controller.reportStatus({ resident: "idle", attention: 0 });
    expect(live(t)).toHaveLength(1);

    t.controller.setInteractive("pet", true);
    expect(live(t)).toHaveLength(0);
    t.controller.setInteractive("pet", false);
    expect(live(t)).toHaveLength(1);

    t.controller.dispatch({ type: "collapse" });
    expect(live(t)).toHaveLength(0);
    t.controller.dispatch({ type: "expand" });
    t.controller.dispatch({ type: "hide" });
    expect(live(t)).toHaveLength(0);
  });

  it("does not walk off a docked edge", () => {
    const t = setup({ wander: true });
    t.controller.start();
    const start = t.windows.pet!.bounds;
    t.controller.dragStart("pet", 500, 500);
    t.controller.dragMove(500 - start.x + 5, 500);
    t.controller.dragEnd();
    expect(live(t)).toHaveLength(0);
  });

  it("moves along the bottom and tells the window which way", () => {
    const t = setup(
      { wander: true },
      { lastDisplayId: "main", byDisplay: { main: { x: 700, y: 790, edge: null } } },
    );
    t.controller.start();
    const startX = t.windows.pet!.bounds.x;
    // The first change flips the idle timer into a walk (random = 0.9 picks right).
    t.clock.now += 4_000;
    t.fire();
    expect(t.windows.pet!.events).toContainEqual({ type: "walk", direction: "right" });
    t.clock.now += 1_000;
    t.fire();
    expect(t.windows.pet!.bounds.x).toBeGreaterThanOrEqual(startX);
    t.controller.reportStatus({ resident: "working", attention: 0 });
    expect(t.windows.pet!.events.at(-1)).toEqual({ type: "walk", direction: null });
    expect(t.saved.length).toBeGreaterThan(0);
  });

  it("stops the timers when the controller is disposed", () => {
    const t = setup({ wander: true });
    t.controller.start();
    t.controller.dispose();
    expect(live(t)).toHaveLength(0);
    expect(t.windows.pet!.closed).toBe(true);
  });
});
