// fork: desktop pet. The handle in the pet's bottom corner: drag it to resize the pet.
import { useEffect, useRef, type PointerEvent } from "react";

import { useT } from "~/hooks/useT";
import { cn } from "~/lib/utils";

/** The handle stays this far inside the sprite's corner, in screen points, so no edge clips it. */
const INSET = 2;

/**
 * The handle sits in a lower corner of the sprite's cell, on the side with room to grow (`side`),
 * and is part of the hit region (`data-pet-hit`). It only reports the gesture, against the cell's
 * edge so what grows with the pet is told from what does not; the desktop process reads the
 * cursor and sizes the window. Moves go out at most once per frame.
 */
export function PetResizeGrip({
  visible,
  zoom,
  side,
  onStart,
  onMove,
  onEnd,
}: {
  /** Whether the pointer has rested near the pet, or the handle is being dragged. */
  readonly visible: boolean;
  /** How much the page draws the pet bigger than its layout; the handle undoes it to keep its size. */
  readonly zoom: number;
  /** Which lower corner of the sprite the handle is in. */
  readonly side: "left" | "right";
  /**
   * Where the pointer pressed: `edge` is how far across the pet's frame the sprite's cell ends on the
   * handle's side (0 to 1; it grows with the pet), `offset` how far the pointer is from that edge
   * in the page's units (the handle keeps its size, so this does not grow).
   */
  readonly onStart: (grab: { readonly edge: number; readonly offset: number }) => void;
  readonly onMove: () => void;
  /** The gesture is over; `event` is where the pointer was let go. */
  readonly onEnd: (event: PointerEvent<HTMLElement>) => void;
}) {
  const t = useT();
  const dragging = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const moved = useRef(false);

  const flush = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    if (moved.current) onMove();
    moved.current = false;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame callback left behind by a handle that unmounts mid-drag
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const end = (event: PointerEvent<HTMLElement>) => {
    if (dragging.current !== event.pointerId) return;
    dragging.current = null;
    flush();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onEnd(event);
  };

  return (
    <div
      aria-label={t("Drag to resize")}
      data-pet-hit=""
      data-pet-resize-grip=""
      data-side={side}
      role="separator"
      style={{
        transform: `scale(${1 / zoom})`,
        transformOrigin: side === "right" ? "100% 100%" : "0% 100%",
        // In layout points, which the page draws `zoom` times bigger: INSET on screen.
        bottom: INSET / zoom,
        [side]: INSET / zoom,
      }}
      className={cn(
        "absolute flex size-5 touch-none items-center justify-center rounded-md border border-border/70 bg-popover/85 text-muted-foreground shadow-sm transition-opacity duration-150",
        side === "right" ? "cursor-nwse-resize" : "cursor-nesw-resize",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // The pet beneath must not take this press for the start of a drag or a click.
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        dragging.current = event.pointerId;
        const cell = event.currentTarget.parentElement?.getBoundingClientRect();
        const edge = cell === undefined ? event.clientX : side === "right" ? cell.right : cell.left;
        // Against the pet's own frame, not the window: a bubble makes the window wider than the pet.
        const frame = event.currentTarget.closest("[data-pet-frame]")?.getBoundingClientRect();
        const left = frame?.left ?? 0;
        const width = frame?.width ?? window.innerWidth;
        onStart({ edge: (edge - left) / width, offset: event.clientX - edge });
      }}
      onPointerMove={(event) => {
        if (dragging.current !== event.pointerId) return;
        moved.current = true;
        if (frame.current === null) {
          frame.current = requestAnimationFrame(() => {
            frame.current = null;
            flush();
          });
        }
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <svg
        aria-hidden
        viewBox="0 0 10 10"
        className={cn("size-2.5", side === "left" && "-scale-x-100")}
        fill="none"
      >
        <path
          d="M9 2 2 9M9 5.5 5.5 9"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}
