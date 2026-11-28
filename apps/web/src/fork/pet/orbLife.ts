// @effect-diagnostics globalTimers:off -- The scheduler takes its timers from the caller.
// fork: desktop pet. The orb's little bit of life: it rests on the first frame of its status's
// row, and now and then plays that row once (a blink for the idle row of the packs that ship one)
// before resting again. Between two of those it has one timer set and draws nothing, so an orb
// costs next to nothing; stopped, or under reduced motion, it has no timer at all. Any pack
// works, because a row is a row: a pack with a plain idle row just moves a little.
import type { PetStateId, ResolvedPetState } from "@t3tools/shared/petPack";

import type { PetFrame, PetStateTable } from "./petAnimator.ts";

export interface OrbLifeHost {
  draw(frame: PetFrame): void;
  /**
   * Whether two frames of a row look exactly alike inside the orb. Every presented frame costs
   * the window the same whatever it shows, so a frame that would change nothing is never shown.
   */
  sameFrame?(row: number, left: number, right: number): boolean;
  setTimer(run: () => void, ms: number): () => void;
  /** In [0, 1). */
  random(): number;
}

/** How long the orb rests between two moves, by whether the pet is idle or has something to say. */
export const ORB_REST_MS = {
  idle: [3_000, 7_000],
  busy: [4_500, 8_500],
} as const;

/** The rest before the next move, in milliseconds. */
export function nextOrbRestMs(state: PetStateId, random: number): number {
  const [min, max] = state === "idle" ? ORB_REST_MS.idle : ORB_REST_MS.busy;
  return Math.round(min + Math.min(Math.max(random, 0), 0.999_999) * (max - min));
}

/**
 * The frames a move shows after the resting one, each with how long it stays. A frame that looks
 * like the one before it is not shown again; the time goes to the frame already on screen.
 */
export function orbMove(
  spec: ResolvedPetState,
  same: (left: number, right: number) => boolean = () => false,
): readonly { column: number; ms: number }[] {
  const frames: { column: number; ms: number }[] = [];
  let shown = 0;
  for (let column = 1; column < spec.frames; column += 1) {
    const ms = spec.frameMs[column] ?? spec.frameMs[0] ?? 125;
    const last = frames.at(-1);
    if (same(shown, column)) {
      if (last !== undefined) last.ms += ms;
      continue;
    }
    frames.push({ column, ms });
    shown = column;
  }
  return frames;
}

export class OrbLife {
  private readonly host: OrbLifeHost;
  private table: PetStateTable;
  private state: PetStateId = "idle";
  private running = false;
  private still = false;
  private cancel: (() => void) | null = null;
  private drawn: string | null = null;
  private readonly moves = new Map<number, ReturnType<typeof orbMove>>();

  constructor(host: OrbLifeHost, table: PetStateTable) {
    this.host = host;
    this.table = table;
  }

  setTable(table: PetStateTable): void {
    this.table = table;
    this.drawn = null;
    this.moves.clear();
    this.rest();
  }

  setState(state: PetStateId): void {
    // The same state again must not draw, nor throw away the wait for the next move.
    if (state === this.state) return;
    this.state = state;
    this.rest();
  }

  /** Reduced motion keeps the orb on its resting frame for good. */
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
    const row = this.table[this.state].row;
    const key = `${row}:${column}`;
    if (this.drawn === key) return;
    this.drawn = key;
    this.host.draw({ row, column });
  }

  /** Shows the resting frame and waits for the next move. */
  private rest(): void {
    this.cancel?.();
    this.cancel = null;
    if (!this.running) return;
    this.show(0);
    if (this.still) return;
    const move = this.moveFor();
    if (move.length === 0) return;
    this.cancel = this.host.setTimer(
      () => this.play(move, 0),
      nextOrbRestMs(this.state, this.host.random()),
    );
  }

  private moveFor(): ReturnType<typeof orbMove> {
    const spec = this.table[this.state];
    let move = this.moves.get(spec.row);
    if (move === undefined) {
      const { sameFrame } = this.host;
      move = orbMove(
        spec,
        sameFrame && ((left, right) => sameFrame.call(this.host, spec.row, left, right)),
      );
      this.moves.set(spec.row, move);
    }
    return move;
  }

  private play(move: ReturnType<typeof orbMove>, index: number): void {
    const frame = move[index];
    if (frame === undefined) {
      this.rest();
      return;
    }
    this.show(frame.column);
    this.cancel = this.host.setTimer(() => this.play(move, index + 1), frame.ms);
  }
}
