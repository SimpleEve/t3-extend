// @effect-diagnostics globalTimers:off -- Pointer handlers outside any Effect runtime.
// fork: desktop pet. Turns raw pointer events on a pet window into the pet's gestures: hover,
// click, double click and drag. Each window is click-through except where `isHit` says the
// pointer is on the pet, so this also tells the desktop process when to start listening. A press
// that moved, or was held, is not a click.
import type { PetBridge } from "@t3tools/shared/desktopPet";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

const DRAG_THRESHOLD_PX = 4;
const DOUBLE_CLICK_MS = 260;
export const HOVER_DELAY_MS = 280;
/** Letting go after holding this long is not a click. */
export const HOLD_CANCELS_CLICK_MS = 300;

interface PetPointerOptions {
  readonly bridge: PetBridge;
  readonly isHit: (event: ReactPointerEvent<HTMLElement>) => boolean;
  readonly onClick: () => void;
  readonly onDoubleClick: () => void;
  /** The pointer came onto the pet, or pressed it. */
  readonly onAttention?: () => void;
  readonly onDragChange?: (dragging: boolean) => void;
}

export function usePetPointer(options: PetPointerOptions) {
  const { bridge } = options;
  const [hovering, setHovering] = useState(false);
  const interactive = useRef(false);
  const press = useRef<{ x: number; y: number; dragging: boolean; at: number } | null>(null);
  const pendingClick = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverSettled = useRef(false);

  // One function for the life of the pet, so a listener holding it never needs to be replaced.
  const [canResize] = useState(() => () => hoverSettled.current && press.current === null);

  const setInteractive = (next: boolean) => {
    if (interactive.current === next) return;
    interactive.current = next;
    bridge.setInteractive(next);
  };
  const stopHover = () => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    hoverSettled.current = false;
    setHovering(false);
  };
  const startHover = () => {
    if (hoverTimer.current !== null) return;
    hoverTimer.current = setTimeout(() => {
      hoverSettled.current = true;
      setHovering(true);
    }, HOVER_DELAY_MS);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = press.current;
    if (current !== null) {
      if (
        !current.dragging &&
        Math.hypot(event.clientX - current.x, event.clientY - current.y) > DRAG_THRESHOLD_PX
      ) {
        current.dragging = true;
        stopHover();
        bridge.dragStart();
        options.onDragChange?.(true);
      }
      if (current.dragging) bridge.dragMove();
      return;
    }
    const hit = options.isHit(event);
    if (hit && !interactive.current) options.onAttention?.();
    setInteractive(hit);
    if (hit) startHover();
    else stopHover();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !options.isHit(event)) return;
    // Buttons inside the pet's own lists take the click themselves.
    if ((event.target as Element).closest("button") !== null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    press.current = { x: event.clientX, y: event.clientY, dragging: false, at: Date.now() };
    options.onAttention?.();
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const current = press.current;
    press.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (current === null) return;
    if (current.dragging) {
      bridge.dragEnd();
      options.onDragChange?.(false);
      setInteractive(options.isHit(event));
      return;
    }
    stopHover();
    if (Date.now() - current.at >= HOLD_CANCELS_CLICK_MS) return;
    if (pendingClick.current !== null) {
      clearTimeout(pendingClick.current);
      pendingClick.current = null;
      options.onDoubleClick();
      return;
    }
    pendingClick.current = setTimeout(() => {
      pendingClick.current = null;
      options.onClick();
    }, DOUBLE_CLICK_MS);
  };

  const onPointerLeave = () => {
    if (press.current !== null) return;
    setInteractive(false);
    stopHover();
  };

  const onContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (options.isHit(event as unknown as ReactPointerEvent<HTMLElement>)) {
      stopHover();
      bridge.showMenu();
    }
  };

  return {
    hovering,
    stopHover,
    /**
     * Whether a wheel over the pet is a resize: the pointer has rested on it for the hover delay
     * and no press or drag is going on. A pointer only passing over it while the user scrolls
     * something beneath (or still coasting after such a scroll) has not rested yet.
     */
    canResize,
    handlers: { onPointerMove, onPointerDown, onPointerUp, onPointerLeave, onContextMenu },
  };
}
