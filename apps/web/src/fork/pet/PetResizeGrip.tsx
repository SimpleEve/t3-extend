// fork: desktop pet. The handle in the pet's bottom-right corner: drag it to resize the pet.
import { useEffect, useRef, type PointerEvent } from "react";

import { useT } from "~/hooks/useT";
import { cn } from "~/lib/utils";
import { petScaleFromHandleDrag } from "./petResize";

interface Drag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startScale: number;
  readonly startWidth: number;
}

/**
 * The handle lies in the corner of the sprite's cell, and is the one part of the pet besides the
 * sprite itself that takes the pointer from a click-through window (`data-pet-hit`). It follows
 * the pointer by screen position, because the window moves under it as the pet changes size.
 * Sizes go out once per frame, so a fast drag does not queue up work behind the pointer.
 */
export function PetResizeGrip({
  visible,
  zoom,
  scale,
  measureWidth,
  onScale,
  onActiveChange,
}: {
  /** Whether the pointer has rested near the pet, or the handle is being dragged. */
  readonly visible: boolean;
  /** How much the page draws the pet bigger than its layout; the handle undoes it to keep its size. */
  readonly zoom: number;
  /** The pet's size now; a drag measures from it. */
  readonly scale: number;
  /** The sprite's width on screen right now. */
  readonly measureWidth: () => number;
  readonly onScale: (scale: number) => void;
  readonly onActiveChange: (active: boolean) => void;
}) {
  const t = useT();
  const drag = useRef<Drag | null>(null);
  const pending = useRef<number | null>(null);
  const frame = useRef<number | null>(null);

  const flush = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    if (pending.current !== null) onScale(pending.current);
    pending.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame callback left behind by a handle that unmounts mid-drag
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const end = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    drag.current = null;
    flush();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onActiveChange(false);
  };

  return (
    <div
      aria-label={t("Drag to resize")}
      data-pet-hit=""
      data-pet-resize-grip=""
      role="separator"
      style={{ transform: `scale(${1 / zoom})`, transformOrigin: "100% 100%" }}
      className={cn(
        "absolute -right-1 -bottom-1 flex size-5 cursor-nwse-resize touch-none items-center justify-center rounded-md border border-border/70 bg-popover/85 text-muted-foreground shadow-sm transition-opacity duration-150",
        visible ? "opacity-100" : "pointer-events-none opacity-0",
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // The pet beneath must not take this press for the start of a drag or a click.
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          startX: event.screenX,
          startScale: scale,
          startWidth: measureWidth(),
        };
        onActiveChange(true);
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (current === null || current.pointerId !== event.pointerId) return;
        pending.current = petScaleFromHandleDrag({
          startScale: current.startScale,
          startWidth: current.startWidth,
          deltaX: event.screenX - current.startX,
        });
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
      <svg aria-hidden viewBox="0 0 10 10" className="size-2.5" fill="none">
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
