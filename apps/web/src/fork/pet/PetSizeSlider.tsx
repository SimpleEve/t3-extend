// @effect-diagnostics globalTimers:off -- A drag is sent on a plain timer in the page.
// fork: Settings → Desktop pet → Size.
import { PET_SCALE_MAX, PET_SCALE_MIN, PET_SCALE_STEP } from "@t3tools/shared/desktopPet";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { useT } from "~/hooks/useT";

/** A drag over the slider reaches the pet at most this often. */
const SIZE_SEND_MS = 120;

export function PetSizeSlider({
  scale,
  onCommit,
}: {
  readonly scale: number;
  /** Resolves once the saved size has been handed back as `scale`. */
  readonly onCommit: (scale: number) => Promise<unknown>;
}) {
  const t = useT();
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(scale);
  const shown = draft ?? scale;
  const ratio = (shown - PET_SCALE_MIN) / (PET_SCALE_MAX - PET_SCALE_MIN);
  const send = (value: number) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    // The slider keeps the dragged value until the saved one has caught up, so it never jumps back.
    const caughtUp = () => setDraft((now) => (now === value ? null : now));
    void onCommit(value).then(caughtUp, caughtUp);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending send must not fire after the page is gone
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <div className="flex w-full items-center gap-3 sm:w-56">
      <output
        className="min-w-14 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
        htmlFor="pet-size-range"
      >
        {`${Math.round(shown * 100)}%`}
      </output>
      <input
        aria-label={t("Size")}
        className="settings-slider min-w-0 flex-1"
        id="pet-size-range"
        max={PET_SCALE_MAX}
        min={PET_SCALE_MIN}
        onChange={(event) => {
          const next = Number(event.currentTarget.value);
          if (!Number.isFinite(next)) return;
          setDraft(next);
          latest.current = next;
          // The pet follows the drag as it goes, a few times a second rather than on every pixel.
          if (timer.current === null) {
            timer.current = setTimeout(() => send(latest.current), SIZE_SEND_MS);
          }
        }}
        onPointerUp={(event) => send(Number(event.currentTarget.value))}
        step={PET_SCALE_STEP}
        style={
          {
            "--settings-slider-progress": `${ratio * 100}%`,
            "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
          } as CSSProperties
        }
        type="range"
        value={shown}
      />
    </div>
  );
}
