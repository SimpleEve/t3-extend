import type { PetBridge } from "@t3tools/shared/desktopPet";
import { describe, expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { UndoInheritedZoom } from "./PetWindowApp";

function setup(zoom: { current: number }) {
  const bridge = { inheritedZoom: () => zoom.current } as unknown as PetBridge;
  return render(
    <UndoInheritedZoom bridge={bridge}>
      <div data-testid="content" />
    </UndoInheritedZoom>,
    { router: false },
  );
}

const wrapperOf = (screen: { container: HTMLElement }) =>
  screen.container.querySelector<HTMLElement>('[data-testid="content"]')!.parentElement!;

describe("UndoInheritedZoom", () => {
  it("leaves a page with no zoom alone", async () => {
    await using screen = await setup({ current: 1 });
    expect(wrapperOf(screen).style.transform).toBe("");
    expect(wrapperOf(screen).style.width).toBe("");
  });

  it("lays a zoomed page out in screen points: a box that much bigger, drawn that much smaller", async () => {
    await using screen = await setup({ current: 1.25 });
    const style = wrapperOf(screen).style;
    expect(style.width).toBe("125%");
    expect(style.height).toBe("125%");
    expect(style.transform).toBe("scale(0.8)");
    expect(style.transformOrigin).toBe("0px 0px");
  });

  it("follows the zoom when the main window is zoomed again", async () => {
    const zoom = { current: 1 };
    await using screen = await setup(zoom);
    zoom.current = 1.2;
    await act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(wrapperOf(screen).style.width).toBe("120%");
    zoom.current = 1;
    await act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(wrapperOf(screen).style.transform).toBe("");
  });

  it("keeps what it holds mounted when the zoom changes, so nothing restarts", async () => {
    const zoom = { current: 1 };
    await using screen = await setup(zoom);
    const before = screen.container.querySelector('[data-testid="content"]');
    zoom.current = 1.5;
    await act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(screen.container.querySelector('[data-testid="content"]')).toBe(before);
  });
});
