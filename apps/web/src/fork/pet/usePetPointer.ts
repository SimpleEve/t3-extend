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
  /**
   * Whether the pointer is somewhere the pet's own controls belong (its resize handle appears
   * there), though it may be on a transparent part of the sprite. Counts as hit for `resting`
   * only; the window stays click-through there.
   */
  readonly isNear?: (event: ReactPointerEvent<HTMLElement>) => boolean;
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
  const [resting, setResting] = useState(false);
  const restTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setInteractive = (next: boolean) => {
    if (interactive.current === next) return;
    interactive.current = next;
    bridge.setInteractive(next);
  };
  const stopHover = () => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
    setHovering(false);
  };
  const stopRest = () => {
    if (restTimer.current !== null) clearTimeout(restTimer.current);
    restTimer.current = null;
    setResting(false);
  };
  const startRest = () => {
    if (restTimer.current !== null) return;
    restTimer.current = setTimeout(() => setResting(true), HOVER_DELAY_MS);
  };
  const startHover = () => {
    if (hoverTimer.current !== null) return;
    hoverTimer.current = setTimeout(() => setHovering(true), HOVER_DELAY_MS);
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
        stopRest();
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
    if (hit || options.isNear?.(event) === true) startRest();
    else stopRest();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !options.isHit(event)) return;
    // Buttons inside the pet's own lists take the click themselves.
    if ((event.target as Element).closest("button") !== null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    stopRest();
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
    stopRest();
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
    stopRest();
  };

  /** Back to a pointer that is nowhere on the pet: the window clicks through until it moves again. */
  const reset = () => {
    setInteractive(false);
    stopHover();
    stopRest();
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
    /** The pointer has rested on the pet, or near it (`isNear`), for the hover delay. */
    resting,
    reset,
    handlers: { onPointerMove, onPointerDown, onPointerUp, onPointerLeave, onContextMenu },
  };
}
