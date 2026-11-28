import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { PetSizeSlider } from "./PetSizeSlider";

/** A settings page whose save finishes only when the test says so. */
function Harness(props: { readonly saves: { finish: () => void; value: number }[] }) {
  const [scale, setScale] = useState(1);
  return (
    <PetSizeSlider
      scale={scale}
      onCommit={(value) =>
        new Promise<void>((resolve) => {
          props.saves.push({
            value,
            finish: () => {
              setScale(value);
              resolve();
            },
          });
        })
      }
    />
  );
}

async function setup() {
  const saves: { finish: () => void; value: number }[] = [];
  const screen = await render(<Harness saves={saves} />, { router: false });
  const input = screen.container.querySelector("input")!;
  const output = screen.container.querySelector("output")!;
  const drag = (value: number) =>
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, String(value));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const release = () =>
    act(() => {
      input.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
    });
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const finish = (index: number) => act(async () => saves[index]!.finish());
  return { screen, saves, input, output, drag, release, wait, finish };
}

describe("PetSizeSlider", () => {
  it("shows the dragged size until the saved one has come back, and never the old one", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    expect(view.output.textContent).toBe("100%");
    await view.drag(1.5);
    expect(view.output.textContent).toBe("150%");
    await view.wait(130);
    expect(view.saves.map((save) => save.value)).toEqual([1.5]);
    // The save is still on its way: nothing flashes back to 100%.
    expect(view.output.textContent).toBe("150%");
    expect(view.input.value).toBe("1.5");
    await view.finish(0);
    expect(view.output.textContent).toBe("150%");
    expect(view.input.value).toBe("1.5");
  });

  it("sends the final size at once on release, and keeps it while that save is on its way", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.drag(0.8);
    await view.release();
    expect(view.saves.map((save) => save.value)).toEqual([0.8]);
    expect(view.output.textContent).toBe("80%");
    await view.finish(0);
    expect(view.output.textContent).toBe("80%");
  });

  it("keeps a newer drag when an older save comes back", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    await view.drag(1.2);
    await view.wait(130);
    await view.drag(1.6);
    await view.finish(0);
    expect(view.output.textContent).toBe("160%");
    expect(view.input.value).toBe("1.6");
    await view.wait(130);
    await view.finish(1);
    expect(view.output.textContent).toBe("160%");
  });

  it("sends a drag a few times a second, not on every step", async () => {
    const view = await setup();
    await using _screen = view.screen;
    using _timers = fakeTimers();
    for (const value of [1.05, 1.1, 1.15, 1.2]) {
      await view.drag(value);
      await view.wait(20);
    }
    expect(view.saves).toHaveLength(0);
    await view.wait(100);
    expect(view.saves.map((save) => save.value)).toEqual([1.2]);
  });
});
