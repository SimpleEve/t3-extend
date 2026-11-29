import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { PetResizeGrip } from "./PetResizeGrip";

async function setup(options: { visible?: boolean; side?: "left" | "right"; zoom?: number } = {}) {
  const onStart = vi.fn();
  const onMove = vi.fn();
  const onEnd = vi.fn();
  const screen = await render(
    // The page draws the pet `zoom` times bigger inside a window that clips what overflows it.
    <div
      data-testid="window"
      style={{
        width: 200 * (options.zoom ?? 1),
        height: 200 * (options.zoom ?? 1),
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "relative",
          width: 200,
          height: 200,
          transform: `scale(${options.zoom ?? 1})`,
          transformOrigin: "0 0",
        }}
      >
        <PetResizeGrip
          visible={options.visible ?? true}
          zoom={options.zoom ?? 1}
          side={options.side ?? "right"}
          onStart={onStart}
          onMove={onMove}
          onEnd={onEnd}
        />
      </div>
    </div>,
    { router: false },
  );
  const grip = screen.container.querySelector<HTMLElement>("[data-pet-resize-grip]")!;
  grip.setPointerCapture = () => {};
  grip.releasePointerCapture = () => {};
  grip.hasPointerCapture = () => true;
  const fire = (type: string, clientX = 0, pointerId = 1) =>
    act(() => {
      grip.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId, clientX, clientY: 0 }),
      );
    });
  return { screen, grip, onStart, onMove, onEnd, fire };
}

describe("PetResizeGrip", () => {
  it("is part of the hit region, so the rest of the window can click through", async () => {
    const view = await setup();
    await using _screen = view.screen;
    expect(view.grip.hasAttribute("data-pet-hit")).toBe(true);
  });

  it("says where it was grabbed against its cell's edge, then only that the pointer moved", async () => {
    // The harness's cell is 200 wide at zoom 1; the right handle sits against its right edge.
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    const cell = view.grip.parentElement!.getBoundingClientRect();
    await view.fire("pointerdown", cell.right - 12);
    expect(view.onStart).toHaveBeenCalledWith({
      edge: cell.right / window.innerWidth,
      offset: -12,
    });
    expect(view.onMove).not.toHaveBeenCalled();
    await view.fire("pointermove", 10);
    await act(() => vi.advanceTimersByTime(50));
    expect(view.onMove).toHaveBeenCalledTimes(1);
    await view.fire("pointerup", 10);
    expect(view.onEnd).toHaveBeenCalledTimes(1);
    // Nothing more once let go.
    const calls = view.onMove.mock.calls.length;
    await view.fire("pointermove", 200);
    await act(() => vi.advanceTimersByTime(50));
    expect(view.onMove).toHaveBeenCalledTimes(calls);
  });

  it("measures a left handle against its cell's left edge", async () => {
    const view = await setup({ side: "left" });
    await using _screen = view.screen;
    const cell = view.grip.parentElement!.getBoundingClientRect();
    await view.fire("pointerdown", cell.left + 12);
    expect(view.onStart).toHaveBeenCalledWith({
      edge: cell.left / window.innerWidth,
      offset: 12,
    });
  });

  it("sends at most one move per frame, and flushes the last one on release", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await view.fire("pointerdown", 0);
    await view.fire("pointermove", 4);
    await view.fire("pointermove", 8);
    await view.fire("pointermove", 16);
    expect(view.onMove).not.toHaveBeenCalled();
    await view.fire("pointerup", 16);
    expect(view.onMove).toHaveBeenCalledTimes(1);
    expect(view.onEnd).toHaveBeenCalledTimes(1);
  });

  it("hands the release to the page with where the pointer was let go", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await view.fire("pointerdown", 0);
    await view.fire("pointerup", 33);
    expect(view.onEnd.mock.calls[0]![0]).toMatchObject({ clientX: 33 });
  });

  it("ends once however the gesture stops", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await view.fire("pointerdown", 0);
    await view.fire("pointercancel", 0);
    await view.fire("pointerup", 0);
    expect(view.onEnd).toHaveBeenCalledTimes(1);
  });

  it("ignores moves of other pointers, and a press that is not the primary button", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await act(() => {
      view.grip.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 2, pointerId: 1 }),
      );
    });
    expect(view.onStart).not.toHaveBeenCalled();
    await view.fire("pointerdown", 0, 1);
    await view.fire("pointermove", 9, 2);
    await view.fire("pointerup", 9, 2);
    expect(view.onEnd).not.toHaveBeenCalled();
    expect(view.onMove).not.toHaveBeenCalled();
  });

  it("sits a fixed 2 points inside its corner on screen, whichever side it is on and however big the pet is drawn", async () => {
    // The page draws the pet `zoom` times bigger, so its layout offset is 2 / zoom. Giving it a
    // negative offset (as the first version did) clipped it at the window's bottom at large sizes.
    for (const side of ["right", "left"] as const) {
      for (const zoom of [0.4, 1, 2]) {
        const view = await setup({ side, zoom });
        await using _screen = view.screen;
        const { style } = view.grip;
        expect(view.grip.dataset.side).toBe(side);
        expect(Number.parseFloat(style.bottom)).toBeCloseTo(2 / zoom, 5);
        expect(Number.parseFloat(side === "right" ? style.right : style.left)).toBeCloseTo(
          2 / zoom,
          5,
        );
        expect(style.transformOrigin).toBe(side === "right" ? "100% 100%" : "0% 100%");
        expect(style.transform).toBe(`scale(${1 / zoom})`);
      }
    }
  });
});
