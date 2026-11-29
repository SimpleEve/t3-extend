// @effect-diagnostics globalTimers:off -- The scheduler takes its timers from the caller.
// fork: desktop pet. The orb's little bit of life, for a pack that ships an orb animation: it
// rests on the strip's first cell (eyes open) and now and then plays the rest of the strip once,
// which is the blink, before resting again. Whatever the pet's state, the orb plays only this;
// the ring and the badge carry the state. Between two plays it has one timer set and draws
// nothing, so an orb costs next to nothing; stopped, or under reduced motion, it has no timer at
// all.

export interface OrbLifeHost {
  /** Draws one cell of the strip. */
  draw(column: number): void;
  setTimer(run: () => void, ms: number): () => void;
  /** In [0, 1). */
  random(): number;
}

/** How long the orb rests between two blinks, in milliseconds. */
export const ORB_REST_MS = [3_000, 7_000] as const;

/** The rest before the next blink. */
export function nextOrbRestMs(random: number): number {
  const [min, max] = ORB_REST_MS;
  return Math.round(min + Math.min(Math.max(random, 0), 0.999_999) * (max - min));
}

/**
 * The cells a blink shows after the resting one, each with how long it stays. The first cell's
 * own duration is not used: it is the resting cell, which stays until the next blink.
 */
export function orbBlink(durations: readonly number[]): readonly { column: number; ms: number }[] {
  return durations.slice(1).map((ms, index) => ({ column: index + 1, ms }));
}

export class OrbLife {
  private readonly host: OrbLifeHost;
  private readonly blink: ReturnType<typeof orbBlink>;
  private running = false;
  private still = false;
  private cancel: (() => void) | null = null;
  private drawn: number | null = null;

  constructor(host: OrbLifeHost, durations: readonly number[]) {
    this.host = host;
    this.blink = orbBlink(durations);
  }

  /** Reduced motion keeps the orb on its resting cell for good. */
  setStill(still: boolean): void {
    if (this.still === still) return;
    this.still = still;
    this.rest();
  }

  start(): void {
    this.running = true;
    this.drawn = null;
    this.rest();
  }

  stop(): void {
    this.running = false;
    this.cancel?.();
    this.cancel = null;
  }

  private show(column: number): void {
    if (this.drawn === column) return;
    this.drawn = column;
    this.host.draw(column);
  }

  /** Shows the resting cell and waits for the next blink. */
  private rest(): void {
    this.cancel?.();
    this.cancel = null;
    if (!this.running) return;
    this.show(0);
    if (this.still || this.blink.length === 0) return;
    this.cancel = this.host.setTimer(() => this.play(0), nextOrbRestMs(this.host.random()));
  }

  private play(index: number): void {
    const cell = this.blink[index];
    if (cell === undefined) {
      this.rest();
      return;
    }
    this.show(cell.column);
    this.cancel = this.host.setTimer(() => this.play(index + 1), cell.ms);
  }
}
