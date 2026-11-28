// @effect-diagnostics globalTimers:off -- The animator takes its timers from the caller.
// fork: desktop pet. Plays a pack's states one frame at a time. It sets a timer for the next
// frame and draws only when the frame changes, so a still pet costs nothing and a hidden or
// reduced-motion pet never wakes up.
import type { PetStateId, ResolvedPetState } from "@t3tools/shared/petPack";

export interface PetFrame {
  readonly row: number;
  readonly column: number;
}

export interface PetAnimatorHost {
  draw(frame: PetFrame): void;
  setTimer(run: () => void, ms: number): () => void;
}

export type PetStateTable = Readonly<Record<PetStateId, ResolvedPetState>>;

/** Idle this long and the pet dozes off, when its pack has a sleep animation of its own. */
export const PET_SLEEP_AFTER_MS = 60_000;

export class PetAnimator {
  private readonly host: PetAnimatorHost;
  private table: PetStateTable;
  private resident: PetStateId = "idle";
  private active: PetStateId = "idle";
  private frameIndex = 0;
  private oneShot = false;
  private running = false;
  private still = false;
  private cancelFrame: (() => void) | null = null;
  private cancelSleep: (() => void) | null = null;
  private drawn: string | null = null;

  constructor(host: PetAnimatorHost, table: PetStateTable) {
    this.host = host;
    this.table = table;
  }

  get state(): PetStateId {
    return this.active;
  }

  setTable(table: PetStateTable): void {
    this.table = table;
    this.drawn = null;
    this.begin(this.active, this.oneShot);
  }

  /** The state the pet goes back to after any reaction. */
  setResident(state: PetStateId): void {
    this.resident = state;
    if (!this.oneShot) this.begin(this.pickResident(), false);
    this.armSleep();
  }

  /** Plays a state for the duration of one pass, then falls back to the resident state. */
  react(state: PetStateId): void {
    this.begin(state, true);
  }

  /** Holds a state while something (a drag, a walk) lasts; `release` returns to normal. */
  hold(state: PetStateId): void {
    this.oneShot = false;
    this.begin(state, false);
  }

  release(): void {
    this.oneShot = false;
    this.begin(this.pickResident(), false);
  }

  setStill(still: boolean): void {
    if (this.still === still) return;
    this.still = still;
    this.begin(this.active, this.oneShot);
  }

  /**
   * Starts or resumes drawing. Nothing is drawn or scheduled until the first call. A pet that was
   * asleep when it was stopped wakes, and its wait for the next doze begins again.
   */
  start(): void {
    this.running = true;
    this.drawn = null;
    this.sleeping = false;
    this.begin(this.active === "sleep" ? this.pickResident() : this.active, this.oneShot);
    this.armSleep();
  }

  /** Stops every timer; `start` picks up where the pet was. */
  stop(): void {
    this.running = false;
    this.cancelFrame?.();
    this.cancelFrame = null;
    this.cancelSleep?.();
    this.cancelSleep = null;
  }

  private pickResident(): PetStateId {
    if (this.resident === "idle" && this.sleeping) return "sleep";
    return this.resident;
  }

  private sleeping = false;

  private armSleep(): void {
    this.cancelSleep?.();
    this.cancelSleep = null;
    this.sleeping = false;
    if (!this.running || this.still || this.resident !== "idle") return;
    // A pack without its own sleep row would only replay idle, so there is nothing to wait for.
    if (this.table.sleep.source === "fallback") return;
    this.cancelSleep = this.host.setTimer(() => {
      this.cancelSleep = null;
      this.sleeping = true;
      if (!this.oneShot) this.begin(this.pickResident(), false);
    }, PET_SLEEP_AFTER_MS);
  }

  private begin(state: PetStateId, oneShot: boolean): void {
    this.cancelFrame?.();
    this.cancelFrame = null;
    this.active = state;
    this.oneShot = oneShot;
    this.frameIndex = 0;
    if (!this.running) return;
    this.showFrame();
  }

  private showFrame(): void {
    const spec = this.table[this.active];
    const key = `${this.active}:${spec.row}:${this.frameIndex}`;
    if (this.drawn !== key) {
      this.drawn = key;
      this.host.draw({ row: spec.row, column: this.frameIndex });
    }
    // Reduced motion keeps the first frame of whatever state the pet is in.
    if (this.still || spec.frames <= 1) return;
    // A resident state that does not loop rests on its last frame with no timer left running.
    if (this.frameIndex >= spec.frames - 1 && !spec.loop && !this.oneShot) return;
    const ms = spec.frameMs[this.frameIndex] ?? spec.frameMs[0] ?? 125;
    this.cancelFrame = this.host.setTimer(() => {
      this.cancelFrame = null;
      this.advance();
    }, ms);
  }

  private advance(): void {
    const spec = this.table[this.active];
    const last = this.frameIndex >= spec.frames - 1;
    if (!last) {
      this.frameIndex += 1;
      this.showFrame();
      return;
    }
    if (!this.oneShot) {
      // A resident state that does not loop stays on its last frame.
      if (spec.loop) {
        this.frameIndex = 0;
        this.showFrame();
      }
      return;
    }
    // A reaction ends after one pass and always lands on what the threads say now. A pack's
    // `next` cannot override that: greet then `next: "idle"` would leave the pet idle while a
    // request is waiting.
    this.oneShot = false;
    this.begin(this.pickResident(), false);
    this.armSleep();
  }
}
