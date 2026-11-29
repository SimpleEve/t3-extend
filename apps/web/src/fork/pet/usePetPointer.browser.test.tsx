import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { HOLD_CANCELS_CLICK_MS, HOVER_DELAY_MS, usePetPointer } from "./usePetPointer";

type Bridge = Parameters<typeof usePetPointer>[0]["bridge"];

type Pointer = ReturnType<typeof usePetPointer>;
let latest: Pointer | null = null;

function Harness(props: {
  readonly bridge: Bridge;
  readonly onClick: () => void;
  readonly onDoubleClick: () => void;
  readonly isHit: (x: number) => boolean;
  readonly isNear: (x: number) => boolean;
  readonly onPointer: (pointer: Pointer) => void;
}) {
  const pointer = usePetPointer({
    bridge: props.bridge,
    isHit: (event) => props.isHit(event.clientX),
    isNear: (event) => props.isNear(event.clientX),
    onClick: props.onClick,
    onDoubleClick: props.onDoubleClick,
  });
  const { onPointer } = props;
  useEffect(() => onPointer(pointer));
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

async function setup(where: { hit?: (x: number) => boolean; near?: (x: number) => boolean } = {}) {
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
      isHit={where.hit ?? (() => true)}
      isNear={where.near ?? (() => false)}
      onPointer={(pointer) => {
        latest = pointer;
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

describe("usePetPointer resting", () => {
  it("rests once the pointer has stayed on the pet for the hover delay, and not while pressed", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    expect(latest!.resting).toBe(false);
    await view.fire("pointermove", 5);
    await view.wait(HOVER_DELAY_MS - 30);
    // Passing over the pet is not resting on it.
    expect(latest!.resting).toBe(false);
    await view.wait(60);
    expect(latest!.resting).toBe(true);
    await view.fire("pointerdown", 5);
    expect(latest!.resting).toBe(false);
    await view.fire("pointerup", 5);
    expect(latest!.resting).toBe(false);
    await view.fire("pointermove", 6);
    await view.wait(HOVER_DELAY_MS + 30);
    expect(latest!.resting).toBe(true);
    await view.fire("pointerout", 6);
    await act(() => latest!.handlers.onPointerLeave());
    expect(latest!.resting).toBe(false);
  });

  it("rests near the pet too, where its sprite is transparent, and then reset puts it away", async () => {
    const view = await setup({ hit: () => false, near: (x) => x < 50 });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.fire("pointermove", 20);
    await view.wait(HOVER_DELAY_MS + 30);
    expect(latest!.resting).toBe(true);
    // The window still clicks through there: only a hit makes it listen.
    expect(view.bridge.setInteractive).not.toHaveBeenCalledWith(true);
    await view.fire("pointermove", 80);
    expect(latest!.resting).toBe(false);
    await view.fire("pointermove", 20);
    await view.wait(HOVER_DELAY_MS + 30);
    await act(() => latest!.reset());
    expect(latest!.resting).toBe(false);
  });
});

describe("usePetPointer release", () => {
  it("keeps the window listening, and the handle showing, when a gesture ends over the pet", async () => {
    const view = await setup({ hit: (x) => x < 50, near: (x) => x < 50 });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.fire("pointermove", 20);
    await view.wait(HOVER_DELAY_MS + 30);
    expect(latest!.resting).toBe(true);
    view.bridge.setInteractive.mockClear();
    await act(() => latest!.release({ clientX: 20, clientY: 5 }));
    expect(latest!.resting).toBe(true);
    expect(view.bridge.setInteractive).not.toHaveBeenCalledWith(false);
  });

  it("makes the window click through when a gesture ends away from the pet", async () => {
    const view = await setup({ hit: (x) => x < 50, near: (x) => x < 50 });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.fire("pointermove", 20);
    await view.wait(HOVER_DELAY_MS + 30);
    await act(() => latest!.release({ clientX: 80, clientY: 5 }));
    expect(view.bridge.setInteractive).toHaveBeenLastCalledWith(false);
    expect(latest!.resting).toBe(false);
  });

  it("makes the window click through when a gesture ends outside the window", async () => {
    const view = await setup({ hit: () => true });
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.fire("pointermove", 20);
    await view.wait(HOVER_DELAY_MS + 30);
    await act(() => latest!.release({ clientX: -40, clientY: -40 }));
    expect(view.bridge.setInteractive).toHaveBeenLastCalledWith(false);
    expect(latest!.resting).toBe(false);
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
