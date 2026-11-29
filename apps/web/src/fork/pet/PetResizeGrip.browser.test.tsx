import { PET_SCALE_MAX, PET_SCALE_MIN } from "@t3tools/shared/desktopPet";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { PetResizeGrip } from "./PetResizeGrip";

async function setup(visible = true) {
  const onScale = vi.fn();
  const onActiveChange = vi.fn();
  const screen = await render(
    <div style={{ position: "relative", width: 200, height: 200 }}>
      <PetResizeGrip
        visible={visible}
        zoom={1}
        scale={1}
        measureWidth={() => 128}
        onScale={onScale}
        onActiveChange={onActiveChange}
      />
    </div>,
    { router: false },
  );
  const grip = screen.container.querySelector<HTMLElement>("[data-pet-resize-grip]")!;
  grip.setPointerCapture = () => {};
  grip.releasePointerCapture = () => {};
  grip.hasPointerCapture = () => true;
  const fire = (type: string, screenX: number) =>
    act(() => {
      grip.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, screenX, screenY: 0 }),
      );
    });
  return { screen, grip, onScale, onActiveChange, fire };
}

describe("PetResizeGrip", () => {
  it("is part of the hit region, so the rest of the window can click through", async () => {
    const view = await setup();
    await using _screen = view.screen;
    expect(view.grip.hasAttribute("data-pet-hit")).toBe(true);
  });

  it("resizes continuously while dragged and ends the gesture on release", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await view.fire("pointerdown", 100);
    expect(view.onActiveChange).toHaveBeenLastCalledWith(true);
    await view.fire("pointermove", 116);
    await vi.waitFor(() => expect(view.onScale).toHaveBeenLastCalledWith(1.25));
    await view.fire("pointermove", 84);
    await vi.waitFor(() => expect(view.onScale).toHaveBeenLastCalledWith(0.75));
    await view.fire("pointerup", 84);
    expect(view.onActiveChange).toHaveBeenLastCalledWith(false);
    // Nothing more once let go.
    const calls = view.onScale.mock.calls.length;
    await view.fire("pointermove", 200);
    expect(view.onScale).toHaveBeenCalledTimes(calls);
  });

  it("sends at most one size per frame, the latest, and flushes it on release", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await view.fire("pointerdown", 0);
    await view.fire("pointermove", 4);
    await view.fire("pointermove", 8);
    await view.fire("pointermove", 16);
    expect(view.onScale).not.toHaveBeenCalled();
    await view.fire("pointerup", 16);
    expect(view.onScale).toHaveBeenCalledTimes(1);
    expect(view.onScale).toHaveBeenLastCalledWith(1.25);
  });

  it("stops at the smallest and largest sizes", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await view.fire("pointerdown", 0);
    await view.fire("pointermove", -5000);
    await vi.waitFor(() => expect(view.onScale).toHaveBeenLastCalledWith(PET_SCALE_MIN));
    await view.fire("pointermove", 5000);
    await vi.waitFor(() => expect(view.onScale).toHaveBeenLastCalledWith(PET_SCALE_MAX));
    await view.fire("pointerup", 5000);
  });

  it("ignores a press that is not the primary button", async () => {
    const view = await setup();
    await using _screen = view.screen;
    await act(() => {
      view.grip.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 2, pointerId: 1 }),
      );
    });
    expect(view.onActiveChange).not.toHaveBeenCalled();
  });
});
