import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { HOLD_CANCELS_CLICK_MS, HOVER_DELAY_MS, usePetPointer } from "./usePetPointer";

type Bridge = Parameters<typeof usePetPointer>[0]["bridge"];

let canResize: (() => boolean) | null = null;

function Harness(props: {
  readonly bridge: Bridge;
  readonly onClick: () => void;
  readonly onDoubleClick: () => void;
  readonly onReady: (canResize: () => boolean) => void;
}) {
  const pointer = usePetPointer({
    bridge: props.bridge,
    isHit: () => true,
    onClick: props.onClick,
    onDoubleClick: props.onDoubleClick,
  });
  const { onReady } = props;
  const resizeProbe = pointer.canResize;
  useEffect(() => onReady(resizeProbe), [onReady, resizeProbe]);
  return (
    <div
      data-testid="pet"
      style={{ width: 100, height: 100 }}
      ref={(element) => {
        if (element === null) return;
        element.setPointerCapture = () => {};
        element.releasePointerCapture = () => {};
        element.hasPointerCapture = () => true;
      }}
      {...pointer.handlers}
    />
  );
}

async function setup() {
  const bridge = {
    setInteractive: vi.fn(),
    dragStart: vi.fn(),
    dragMove: vi.fn(),
    dragEnd: vi.fn(),
    showMenu: vi.fn(),
  };
  const onClick = vi.fn();
  const onDoubleClick = vi.fn();
  const screen = await render(
    <Harness
      bridge={bridge as never}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onReady={(probe) => {
        canResize = probe;
      }}
    />,
    { router: false },
  );
  const target = screen.container.querySelector('[data-testid="pet"]')!;
  const fire = (type: string, x: number) =>
    act(() => {
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: x, clientY: 5 }),
      );
    });
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  return { screen, bridge, onClick, onDoubleClick, fire, wait };
}

describe("usePetPointer resizing", () => {
  it("allows a resize only after the pointer has rested on the pet, never during a press", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    const allowed = () => canResize!();
    expect(allowed()).toBe(false);
    await view.fire("pointermove", 5);
    await view.wait(HOVER_DELAY_MS - 30);
    // Passing over the pet while scrolling something beneath it is not a resize.
    expect(allowed()).toBe(false);
    await view.wait(60);
    expect(allowed()).toBe(true);
    await view.fire("pointerdown", 5);
    expect(allowed()).toBe(false);
    await view.fire("pointerup", 5);
    expect(allowed()).toBe(false);
    await view.fire("pointermove", 6);
    await view.wait(HOVER_DELAY_MS + 30);
    expect(allowed()).toBe(true);
    await view.fire("pointerout", 6);
    expect(allowed()).toBe(false);
  });

  it("keeps the same function for as long as the pet lives", async () => {
    const view = await setup();
    await using _screen = view.screen;
    const first = canResize;
    await view.fire("pointermove", 5);
    expect(canResize).toBe(first);
  });
});

describe("usePetPointer", () => {
  it("treats a quick press and release as one click, after the double click window", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.fire("pointerdown", 5);
    await view.fire("pointerup", 5);
    expect(view.onClick).not.toHaveBeenCalled();
    await view.wait(400);
    expect(view.onClick).toHaveBeenCalledTimes(1);
    expect(view.onDoubleClick).not.toHaveBeenCalled();
  });

  it("treats two quick presses as a double click and no click", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    for (let round = 0; round < 2; round += 1) {
      await view.fire("pointerdown", 5);
      await view.fire("pointerup", 5);
      await view.wait(80);
    }
    await view.wait(400);
    expect(view.onDoubleClick).toHaveBeenCalledTimes(1);
    expect(view.onClick).not.toHaveBeenCalled();
  });

  it("does not click when the press was held and then let go", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.fire("pointerdown", 5);
    await view.wait(HOLD_CANCELS_CLICK_MS + 50);
    await view.fire("pointerup", 5);
    await view.wait(600);
    expect(view.onClick).not.toHaveBeenCalled();
    expect(view.onDoubleClick).not.toHaveBeenCalled();
  });

  it("does not click after a drag, however short", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.fire("pointerdown", 5);
    await view.fire("pointermove", 40);
    await view.fire("pointerup", 40);
    await view.wait(600);
    expect(view.bridge.dragStart).toHaveBeenCalledTimes(1);
    expect(view.bridge.dragEnd).toHaveBeenCalledTimes(1);
    expect(view.onClick).not.toHaveBeenCalled();
    expect(view.onDoubleClick).not.toHaveBeenCalled();
  });
});
