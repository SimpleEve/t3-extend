import type { PetBridge, PetPackPayload, PetWindowInit } from "@t3tools/shared/desktopPet";
import { DEFAULT_PET_SETTINGS } from "@t3tools/shared/desktopPet";
import { EMPTY_PET_STATUS, type PetStatus, type PetThreadEntry } from "@t3tools/shared/petStatus";
import { petPageZoom, petWindowSize } from "@t3tools/shared/petWindow";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { HOVER_DELAY_MS } from "./usePetPointer";
import { PetWindowApp } from "./PetWindowApp";

const entry = (key: string, category: PetThreadEntry["category"]): PetThreadEntry => ({
  key,
  environmentId: "env",
  threadId: key,
  projectId: "project",
  title: `Thread ${key}`,
  category,
  activityAt: 0,
});

function statusOf(entries: readonly PetThreadEntry[]): PetStatus {
  const counts = { waiting: 0, failed: 0, review: 0, working: 0 };
  for (const item of entries) counts[item.category] += 1;
  const top = entries[0] ?? null;
  return {
    ...EMPTY_PET_STATUS,
    resident: top?.category ?? "idle",
    counts,
    top,
    others: Math.max(0, counts.waiting + counts.failed + counts.review - 1),
    entries,
  };
}

const PACK = {
  origin: "builtin",
  manifest: {
    id: "test-pet",
    atlas: { image: "sheet.webp", cell: [120, 130], pixelArt: false },
    sounds: {},
  },
  spritesheet: new Uint8Array(),
  orb: null,
} as unknown as PetPackPayload;

async function setup(options: {
  form?: "pet" | "orb";
  scale?: number;
  entries: readonly PetThreadEntry[];
  openAppOnClick?: boolean;
}) {
  const status = statusOf(options.entries);
  const bridge = {
    getInit: vi.fn(),
    onEvent: () => () => {},
    setInteractive: vi.fn(),
    dragStart: vi.fn(),
    dragMove: vi.fn(),
    dragEnd: vi.fn(),
    setContentSize: vi.fn(),
    resizeStart: vi.fn(),
    resizeMove: vi.fn(),
    resizeEnd: vi.fn(),
    inheritedZoom: () => 1,
    showMenu: vi.fn(),
    openThread: vi.fn(),
    openApp: vi.fn(),
    setMode: vi.fn(),
    publishStatus: vi.fn(),
  };
  const init: PetWindowInit = {
    form: options.form ?? "pet",
    settings: {
      ...DEFAULT_PET_SETTINGS,
      enabled: true,
      scale: options.scale ?? 1,
      openAppOnClick: options.openAppOnClick ?? true,
    },
    pack: PACK,
    platform: "darwin",
    visible: true,
    env: { language: "en", dark: false },
    source: "main",
    update: { status, reaction: null, sound: null, seq: 1 },
    orbCorner: { h: "left", v: "bottom" },
    scale: options.scale ?? 1,
  };
  const screen = await render(
    <PetWindowApp bridge={bridge as unknown as PetBridge} init={init} />,
    {
      router: false,
    },
  );
  // The element that takes the pointer: the pet's stage, or the mini form's whole page.
  const root =
    options.form === "orb"
      ? screen.container.querySelector<HTMLElement>("[data-pet-hit]")!.parentElement!.parentElement!
      : screen.container.querySelector<HTMLElement>("[data-pet-frame]")!.parentElement!;
  root.setPointerCapture = () => {};
  root.releasePointerCapture = () => {};
  root.hasPointerCapture = () => true;
  const canvas = screen.container.querySelector<HTMLCanvasElement>("canvas")!;
  // The sprite sheet never loads here, so the sprite is a block of opaque pixels to point at.
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#f00";
  context.fillRect(0, 0, canvas.width, canvas.height);
  // Measured each time: a bubble that appears moves the pet within this unsized test page.
  const fire = (type: string, target: Element = canvas) =>
    act(() => {
      const rect = canvas.getBoundingClientRect();
      const at = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: at.x,
          clientY: at.y,
        }),
      );
    });
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const hover = async () => {
    await fire("pointermove");
    await wait(HOVER_DELAY_MS + 30);
  };
  const click = async () => {
    await fire("pointerdown");
    await fire("pointerup");
    await wait(400);
  };
  const bubble = () => screen.container.querySelector<HTMLElement>("[data-pet-bubble]");
  /** The bubble's main button, which opens the thread it shows. */
  const bubbleOpen = () => bubble()?.querySelector<HTMLButtonElement>("button") ?? null;
  return { screen, bridge, root, canvas, fire, wait, hover, click, bubble, bubbleOpen };
}

const ATTENTION = [entry("a", "waiting"), entry("b", "failed"), entry("c", "review")];

describe("PetWindowApp bubble", () => {
  it.each([0.4, 1, 2])(
    "keeps its size at pet scale %s, above a pet that does grow",
    async (scale) => {
      const view = await setup({ scale, entries: ATTENTION });
      await using _screen = view.screen;
      using _timers = fakeTimers();
      await view.hover();
      const bubble = view.bubble()!;
      const box = bubble.getBoundingClientRect();
      expect(box.width).toBe(208);
      // Text-sm, as the orb's bubble: a scaled bubble would be 5 points at 0.4 and 27 at 2.
      const fontSize = parseFloat(getComputedStyle(bubble.querySelector("span")!).fontSize);
      expect(fontSize).toBeGreaterThan(12.5);
      expect(fontSize).toBeLessThan(14.5);
      const frame = view.screen.container
        .querySelector<HTMLElement>("[data-pet-frame]")!
        .getBoundingClientRect();
      const pet = petWindowSize("pet", scale);
      expect(frame.width).toBe(pet.width);
      expect(frame.height).toBe(pet.height);
      // The bubble reaches down into the clear space above the pet, which grows with it: the
      // 260-point design canvas over this pack's 130-point cell, plus the badge's 20 (the sheet never
      // loads, so the head is not measured). This page has no stylesheet to lay that out, so
      // the gap on screen is checked in the real app; here, what the page asks for.
      const overlap = (260 - 130 + 20) * petPageZoom("pet", scale);
      expect(parseFloat(getComputedStyle(bubble.parentElement!).marginBottom)).toBeCloseTo(
        6 - overlap,
        1,
      );
      // The window grows only by what does not fit in that space, whatever the pet's size.
      expect(view.bridge.setContentSize).toHaveBeenLastCalledWith({
        width: 224,
        height: Math.max(0, box.height + 6 - overlap),
      });
    },
  );

  it("is not part of the pet's frame, so the resize handle measures against the pet alone", async () => {
    const view = await setup({ scale: 0.4, entries: ATTENTION });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.hover();
    expect(view.bubble()!.closest("[data-pet-frame]")).toBeNull();
  });
});

describe("PetWindowApp click", () => {
  it("opens the threads that need a look one per click, in order, and wraps round", async () => {
    const view = await setup({ entries: [...ATTENTION, entry("w", "working")] });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    for (let round = 0; round < 4; round += 1) await view.click();
    expect(view.bridge.openThread.mock.calls.map(([target]) => target.threadId)).toEqual([
      "a",
      "b",
      "c",
      "a",
    ]);
    expect(view.bridge.openApp).not.toHaveBeenCalled();
  });

  it("shows the thread the next click opens, and a click on the bubble does the same", async () => {
    const view = await setup({ entries: ATTENTION });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.hover();
    expect(view.bubble()!.textContent).toContain("Thread a");
    await act(() => view.bubbleOpen()!.click());
    expect(view.bridge.openThread).toHaveBeenLastCalledWith(
      expect.objectContaining({ threadId: "a" }),
    );
    // The press ended the hover; pointing at the pet again shows what is next.
    await view.fire("pointerleave");
    await view.hover();
    expect(view.bubble()!.textContent).toContain("Thread b");
    await view.click();
    expect(view.bridge.openThread).toHaveBeenLastCalledWith(
      expect.objectContaining({ threadId: "b" }),
    );
  });

  it("opens a working thread when nothing else needs a look, and the app when there is nothing", async () => {
    const working = await setup({ entries: [entry("w", "working")] });
    {
      await using _screen = working.screen;
      using _timers = fakeTimers();
      await working.click();
      expect(working.bridge.openThread).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "w" }),
      );
    }
    const quiet = await setup({ entries: [] });
    await using _screen = quiet.screen;
    using _timers = fakeTimers();
    await quiet.click();
    expect(quiet.bridge.openThread).not.toHaveBeenCalled();
    expect(quiet.bridge.openApp).toHaveBeenCalledTimes(1);
  });

  it("only makes the pet react when the click is not set to open the app", async () => {
    const view = await setup({ entries: ATTENTION, openAppOnClick: false });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.click();
    expect(view.bridge.openThread).not.toHaveBeenCalled();
    expect(view.bridge.openApp).not.toHaveBeenCalled();
  });
});

describe("PetWindowApp mini form", () => {
  it("opens the threads that need a look one per click, like the pet", async () => {
    const view = await setup({ form: "orb", entries: [...ATTENTION, entry("w", "working")] });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    for (let round = 0; round < 4; round += 1) await view.click();
    expect(view.bridge.openThread.mock.calls.map(([target]) => target.threadId)).toEqual([
      "a",
      "b",
      "c",
      "a",
    ]);
    expect(view.screen.container.querySelector("[data-pet-list]")).toBeNull();
  });

  it("shows the next thread in its bubble, and the bubble's All opens the list", async () => {
    const view = await setup({ form: "orb", entries: ATTENTION });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.click();
    await view.hover();
    expect(view.bubbleOpen()!.textContent).toContain("Thread b");
    const all = [...view.bubble()!.querySelectorAll("button")].find(
      (button) => button.textContent === "All",
    )!;
    await act(() => all.click());
    expect(view.screen.container.querySelector("[data-pet-list]")).not.toBeNull();
    expect(view.bridge.openThread).toHaveBeenCalledTimes(1);
  });

  it("opens the list from its badge, and closes it again", async () => {
    const view = await setup({ form: "orb", entries: ATTENTION });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    const badge = view.screen.container.querySelector<HTMLButtonElement>("[data-pet-badge]")!;
    await act(() => badge.click());
    expect(view.screen.container.querySelector("[data-pet-list]")).not.toBeNull();
    await act(() => badge.click());
    expect(view.screen.container.querySelector("[data-pet-list]")).toBeNull();
    expect(view.bridge.openThread).not.toHaveBeenCalled();
  });

  it("opens the list on a click when the click is set not to open the app", async () => {
    const view = await setup({ form: "orb", entries: ATTENTION, openAppOnClick: false });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.click();
    expect(view.screen.container.querySelector("[data-pet-list]")).not.toBeNull();
    expect(view.bridge.openThread).not.toHaveBeenCalled();
  });
});
