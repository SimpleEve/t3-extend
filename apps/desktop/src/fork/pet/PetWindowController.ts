// @effect-diagnostics globalTimers:off -- The controller is plain code behind a host port; the Electron host owns the real timers.
// fork: desktop pet. Decides where the pet window is and which form (pet or orb) it shows. One
// window carries both forms: a second renderer process costs hundreds of megabytes, and with
// click-through already in place a swap is only a resize around the same bottom center. It talks
// to the window through a small port, so the rules (mode changes, anchoring, drag, edge docking,
// the stroll) are tested with fakes; the Electron adapter lives in DesktopPet.ts.
import {
  clampPetScale,
  type PetResizeGrab,
  PET_SCALE_MAX,
  PET_SCALE_MIN,
  type PetSettings,
  type PetStatusReport,
  type PetWindowEvent,
} from "@t3tools/shared/desktopPet";
import {
  anchorOf,
  boundsFromAnchor,
  clampRectToArea,
  displayForPoint,
  dockedOrbRect,
  initialPetModeState,
  petWindowSize,
  reducePetMode,
  resolvePlacement,
  snapToEdge,
  orbCellOf,
  orbCornerFor,
  ORB_WINDOW_ROOM,
  orbWindowRect,
  isOuterEdge,
  ORB_SIDE,
  PET_BUBBLE_ROOM,
  stepWalk,
  visiblePetWindow,
  type PetDisplay,
  type PetEdge,
  type PetMode,
  type PetOrbCorner,
  type PetModeEvent,
  type PetModeState,
  type PetPlacements,
  type PetPoint,
  type PetRect,
  type PetShownMode,
  type PetWalkState,
} from "@t3tools/shared/petWindow";

export interface PetWindowPort {
  getBounds(): PetRect;
  setBounds(rect: PetRect): void;
  /** Shows the window without taking focus. */
  show(): void;
  hide(): void;
  isVisible(): boolean;
  /** An ignoring window lets clicks through to what is beneath it, but still hears the mouse move. */
  setIgnoreMouseEvents(ignore: boolean): void;
  setVisibleOnFullScreen(visible: boolean): void;
  /** The page draws itself at the size it is told in a `scale` event; the port never zooms it. */
  send(event: PetWindowEvent): void;
  /** Loads the page again, which also drops everything the old page held. */
  reload(): void;
  close(): void;
}

export interface PetHost {
  createWindow(bounds: PetRect): PetWindowPort;
  displays(): readonly PetDisplay[];
  primaryDisplayId(): string | null;
  setInterval(run: () => void, ms: number): () => void;
  setTimeout(run: () => void, ms: number): () => void;
  now(): number;
  random(): number;
}

export interface PetControllerListener {
  modeChanged(mode: PetMode): void;
  placementsChanged(placements: PetPlacements): void;
  visibleChanged(visible: PetShownMode | null): void;
  statusChanged(report: PetStatusReport): void;
  /** The user dragged the pet's resize handle; the controller already applied the size. */
  scaleChanged(scale: number): void;
}

const WALK_TICK_MS = 33;
const RETUCK_DELAY_MS = 600;
/** Halvings of the size range a resize searches: far finer than a pixel. */
const RESIZE_SEARCH_STEPS = 24;

interface PetPlacement {
  readonly rect: PetRect;
  /** How far right of the window's centre the pet stands, in screen points. */
  readonly shift: number;
}

interface DragState {
  readonly startX: number;
  readonly startY: number;
  readonly startBounds: PetRect;
}

/** A page that crashes this many times in this long is left closed until the user acts. */
const CRASH_LIMIT = 3;
const CRASH_WINDOW_MS = 60_000;

export class PetWindowController {
  private settings: PetSettings;
  private modeState: PetModeState;
  private placements: PetPlacements;
  private window: PetWindowPort | undefined;
  private anchor: PetPoint | null = null;
  private displayId: string | null = null;
  private edge: PetEdge | null = null;
  private orbCornerState: PetOrbCorner = { h: "left", v: "bottom" };
  /** The pet's offset from the window's centre as the page last heard it (it starts at 0). */
  private sentShift = 0;
  private interactive = false;
  private drag: DragState | null = null;
  /** While the resize handle is held: where on the pet the pointer grabbed it. */
  private resizeGrab: PetResizeGrab | null = null;
  private status: PetStatusReport = { resident: "idle", attention: 0 };
  private walkState: PetWalkState = { direction: null, untilChangeMs: 3_000 };
  private walkLast = 0;
  private walkMoved = false;
  private cancelWalk: (() => void) | null = null;
  private cancelRetuck: (() => void) | null = null;
  private shown: PetShownMode | null = null;
  private crashTimes: number[] = [];
  private readonly host: PetHost;
  private readonly listener: PetControllerListener;

  constructor(
    host: PetHost,
    listener: PetControllerListener,
    initial: { readonly settings: PetSettings; readonly placements: PetPlacements },
  ) {
    this.host = host;
    this.listener = listener;
    this.settings = initial.settings;
    this.placements = initial.placements;
    this.modeState = initialPetModeState(initial.settings.mode);
  }

  /** The form on screen, or null while the pet is hidden or off. */
  get visibleKind(): PetShownMode | null {
    return this.shown;
  }

  /** The form the window shows now, or last showed; what a page that loads now should start as. */
  get form(): PetShownMode {
    return this.shown ?? this.modeState.lastShown;
  }

  /** Where the orb sits in its window; the page lays the orb out by it. */
  get orbCorner(): PetOrbCorner {
    return this.orbCornerState;
  }

  get mode(): PetMode {
    return this.modeState.mode;
  }

  /** The pet's size now, which a page that loads starts drawn at. */
  get scale(): number {
    return this.settings.scale;
  }

  /** The first draw, after construction; also the way to resync after anything outside changed. */
  start(): void {
    this.sync();
  }

  updateSettings(settings: PetSettings): void {
    const previous = this.settings;
    this.settings = settings;
    this.crashTimes = [];
    // A panel is the only window macOS lets over a full screen app, and a panel cannot be told
    // to stay away from one, so the window is made again when the choice changes.
    if (previous.hideOnFullscreen !== settings.hideOnFullscreen) this.destroyWindow();
    if (previous.mode !== settings.mode && settings.mode !== this.modeState.mode) {
      this.modeState = { ...this.modeState, mode: settings.mode };
    }
    this.sync();
  }

  dispatch(event: PetModeEvent): void {
    const previous = this.modeState;
    this.modeState = reducePetMode(previous, event);
    this.crashTimes = [];
    if (previous.mode !== this.modeState.mode) {
      this.listener.modeChanged(this.modeState.mode);
    }
    this.sync();
  }

  setInteractive(interactive: boolean): void {
    this.window?.setIgnoreMouseEvents(!interactive);
    this.interactive = interactive;
    this.updateWalk();
    // The pointer has come to rest on the pet, which is where its handle is about to show up.
    if (interactive && this.shown === "pet") this.announceGrowSide();
    // Only the pet slides out of its edge; the orb never moves when it is pointed at.
    if (this.edge === null || this.shown !== "pet") return;
    // A tucked window slides out while the pointer is on it and back in shortly after it leaves.
    this.cancelRetuck?.();
    this.cancelRetuck = null;
    if (interactive) {
      this.reposition();
    } else {
      this.cancelRetuck = this.host.setTimeout(() => {
        this.cancelRetuck = null;
        this.reposition();
      }, RETUCK_DELAY_MS);
    }
  }

  /**
   * Sets the pet's size, around the bottom center it stands on. The window and the page follow at
   * once; the listener hears of it so the size is saved and shown in settings.
   */
  scaleTo(scale: number): void {
    if (!Number.isFinite(scale) || !this.settings.enabled) return;
    const next = clampPetScale(scale);
    if (next === this.settings.scale) return;
    this.settings = { ...this.settings, scale: next };
    this.listener.scaleChanged(next);
    this.applySize();
  }

  /**
   * The resize handle was pressed. From now on the pet is sized so that the pointer keeps the
   * place on it it grabbed (`resizeMove`).
   */
  resizeStart(grab: PetResizeGrab): void {
    const valid =
      this.shown === "pet" &&
      this.window !== undefined &&
      Number.isFinite(grab.edge) &&
      Number.isFinite(grab.offset);
    this.resizeGrab = valid ? grab : null;
  }

  /**
   * Sizes the pet so the grabbed spot is under the cursor (`cursorX`, screen points). It solves
   * against `petPlacement`, the one place that knows where the window stands at a size (free, docked
   * or pushed in); the spot moves steadily one way as the size grows, so a bisection is enough.
   */
  resizeMove(cursorX: number): void {
    const grab = this.resizeGrab;
    if (grab === null || this.drag !== null || !Number.isFinite(cursorX)) return;
    const spotAt = (scale: number) => {
      // The grab is measured against the pet alone, not the room its window keeps for a bubble.
      const rect = this.petRect(scale);
      return rect === null ? Number.NaN : rect.x + grab.edge * rect.width + grab.offset;
    };
    let low = PET_SCALE_MIN;
    let high = PET_SCALE_MAX;
    const rising = spotAt(high) > spotAt(low);
    for (let step = 0; step < RESIZE_SEARCH_STEPS; step += 1) {
      const middle = (low + high) / 2;
      if (spotAt(middle) < cursorX === rising) low = middle;
      else high = middle;
    }
    this.scaleTo((low + high) / 2);
  }

  resizeEnd(): void {
    this.resizeGrab = null;
  }

  /**
   * Which way the pet has room to grow, which is the corner its handle is in so that the cursor
   * can follow it: away from the edge it is docked to, else toward the more open side of its place.
   */
  get growSide(): "left" | "right" {
    if (this.edge !== null) return this.edge === "left" ? "right" : "left";
    const area = this.currentDisplay()?.workArea;
    if (area === undefined || this.anchor === null) return "right";
    return area.x + area.width - this.anchor.x >= this.anchor.x - area.x ? "right" : "left";
  }

  private announceGrowSide(): void {
    this.broadcast({ type: "grow", side: this.growSide });
  }

  /** Puts the window at the size the pet now has; a drag in progress gets it when it ends. */
  private applySize(): void {
    if (this.shown === null || this.window === undefined || this.drag !== null) return;
    // The orb has one fixed size, so a new scale only changes the pet's window.
    if (this.shown !== "pet") return;
    const placement = this.placementFor("pet");
    if (placement === null) return;
    this.window.send({ type: "scale", scale: this.settings.scale });
    this.place(this.window, placement);
    // The anchor stays exactly where it was, so many small steps cannot creep sideways. Only a
    // pet pushed back into the screen by growing at its edge takes the place it ended up in, so
    // shrinking it again does not send it back.
    // This is about the pet alone: a bubble's room is no reason to move it.
    const pet = this.petRect(this.settings.scale);
    if (this.edge === null && this.anchor !== null && pet !== null) {
      const unclamped = boundsFromAnchor(this.anchor, pet);
      if (unclamped.x !== pet.x || unclamped.y !== pet.y) {
        this.anchor = anchorOf(pet);
        this.walkMoved = true;
      }
    }
  }

  /** Writes down a place the pet moved to without being dragged (pushed in by a resize, a stroll). */
  flushPlacement(): void {
    if (this.walkMoved) this.persistPlacement();
  }

  dragStart(screenX: number, screenY: number): void {
    if (this.window === undefined || this.shown === null) return;
    const window = this.window;
    this.drag = { startX: screenX, startY: screenY, startBounds: window.getBounds() };
    this.broadcast({ type: "drag", active: true });
    this.updateWalk();
  }

  dragMove(screenX: number, screenY: number): void {
    const drag = this.drag;
    if (!drag || !this.window) return;
    this.window.setBounds({
      ...drag.startBounds,
      x: Math.round(drag.startBounds.x + screenX - drag.startX),
      y: Math.round(drag.startBounds.y + screenY - drag.startY),
    });
  }

  dragEnd(): void {
    const drag = this.drag;
    const window = this.window;
    this.drag = null;
    if (!drag || !window) return;
    // A size set while the pet was being dragged is applied now.
    window.send({ type: "scale", scale: this.settings.scale });
    const bounds = window.getBounds();
    // Either window is mostly room for a bubble: it is the pet or the orb itself that is dropped.
    const dropped =
      this.shown === "orb"
        ? orbCellOf(bounds, this.orbCornerState, ORB_SIDE)
        : this.petCellOf(bounds);
    const displays = this.host.displays();
    const display = displayForPoint(anchorOf(dropped), displays);
    if (display !== null) {
      // Either form stays where it is dropped, unless that is close to a side edge: then it docks.
      const snapped = snapToEdge(dropped, display.workArea);
      const dockable =
        snapped.edge !== null &&
        isOuterEdge(snapped.edge, display.workArea, displays, snapped.rect);
      this.displayId = display.id;
      this.edge = dockable ? snapped.edge : null;
      this.anchor = anchorOf(dockable ? snapped.rect : clampRectToArea(dropped, display.workArea));
      this.persistPlacement();
    }
    this.cancelRetuck?.();
    this.cancelRetuck = null;
    this.refreshOrbCorner();
    this.reposition();
    this.announceGrowSide();
    this.broadcast({ type: "drag", active: false });
    this.broadcast({ type: "dock", edge: this.edge });
    this.updateWalk();
  }

  reportStatus(report: PetStatusReport): void {
    const previous = this.status;
    this.status = report;
    this.updateWalk();
    if (previous.resident !== report.resident || previous.attention !== report.attention) {
      this.listener.statusChanged(report);
    }
  }

  /** Call when a display was added, removed, or resized. */
  displaysChanged(): void {
    this.anchor = null;
    this.sync();
  }

  /** Call when the system closed the window under us; it is rebuilt on the next sync. */
  windowGone(): void {
    this.window = undefined;
    this.sentShift = 0;
    this.shown = null;
    this.drag = null;
    this.resizeGrab = null;
    this.interactive = false;
    this.sync();
  }

  /**
   * Call when the page's renderer process died. A crash while the pointer was on the pet would
   * leave an invisible window swallowing clicks, so the window is destroyed and rebuilt, unless
   * it keeps crashing.
   */
  crashed(): void {
    const now = this.host.now();
    this.crashTimes = [...this.crashTimes.filter((at) => now - at < CRASH_WINDOW_MS), now];
    this.destroyWindow();
    this.shown = null;
    this.drag = null;
    this.resizeGrab = null;
    this.interactive = false;
    this.sync();
  }

  dispose(): void {
    this.cancelWalk?.();
    this.cancelRetuck?.();
    this.cancelWalk = null;
    this.cancelRetuck = null;
    if (this.walkMoved) this.persistPlacement();
    this.destroyWindow();
    this.shown = null;
  }

  reloadPage(): void {
    this.sentShift = 0;
    this.window?.reload();
  }

  /** Sends one event to the window. */
  broadcast(event: PetWindowEvent): void {
    this.window?.send(event);
  }

  private destroyWindow(): void {
    this.window?.close();
    this.window = undefined;
    this.sentShift = 0;
  }

  private currentDisplay(): PetDisplay | null {
    const displays = this.host.displays();
    return (
      displays.find((display) => display.id === this.displayId) ??
      (this.anchor === null ? null : displayForPoint(this.anchor, displays))
    );
  }

  private ensureAnchor(): boolean {
    if (this.anchor !== null && this.currentDisplay() !== null) return true;
    const resolved = resolvePlacement({
      placements: this.placements,
      displays: this.host.displays(),
      primaryDisplayId: this.host.primaryDisplayId(),
      size: petWindowSize(this.form, this.settings.scale),
    });
    if (resolved === null) return false;
    this.displayId = resolved.displayId;
    this.anchor = { x: resolved.entry.x, y: resolved.entry.y };
    this.edge = resolved.entry.edge;
    return true;
  }

  /** The orb alone, where it stands: no bubble, no list. */
  private orbCell(): PetRect | null {
    const display = this.currentDisplay();
    if (this.anchor === null || display === null) return null;
    const area = display.workArea;
    let rect = clampRectToArea(boundsFromAnchor(this.anchor, petWindowSize("orb", 1)), area);
    if (this.edge !== null) {
      rect = { ...rect, x: this.edge === "left" ? area.x : area.x + area.width - rect.width };
      // A docked orb is a half circle, and stays one whether or not it is pointed at.
      if (this.drag === null) rect = dockedOrbRect(rect, area, this.edge, 0.5);
    }
    return rect;
  }

  /** Works out which way the orb's bubble grows; only a new place for the orb changes it. */
  private refreshOrbCorner(): void {
    const cell = this.orbCell();
    const display = this.currentDisplay();
    if (cell === null || display === null) return;
    const next = orbCornerFor(cell, this.edge, display.workArea);
    if (next.h === this.orbCornerState.h && next.v === this.orbCornerState.v) return;
    this.orbCornerState = next;
    this.broadcast({ type: "orb", corner: next });
  }

  private rectFor(kind: PetShownMode): PetRect | null {
    return this.placementFor(kind)?.rect ?? null;
  }

  private placementFor(kind: PetShownMode): PetPlacement | null {
    const display = this.currentDisplay();
    if (this.anchor === null || display === null) return null;
    if (kind === "orb") {
      const cell = this.orbCell();
      if (cell === null) return null;
      // Room for a bubble or the list is always there, so pointing at the orb never resizes it.
      const rect = orbWindowRect({
        cell,
        corner: this.orbCornerState,
        content: ORB_WINDOW_ROOM,
        area: display.workArea,
      });
      return { rect, shift: 0 };
    }
    return this.petPlacement(this.settings.scale);
  }

  /** A docked pet leans in from its edge while nothing is pointing at it or carrying it. */
  private tucked(): boolean {
    return this.edge !== null && !this.interactive && this.drag === null;
  }

  /** Where the pet itself stands at a size: free, docked, or tucked into its edge. */
  private petRect(scale: number): PetRect | null {
    const display = this.currentDisplay();
    if (this.anchor === null || display === null) return null;
    const area = display.workArea;
    const pet = clampRectToArea(boundsFromAnchor(this.anchor, petWindowSize("pet", scale)), area);
    if (this.edge === null) return pet;
    const docked = { ...pet, x: this.edge === "left" ? area.x : area.x + area.width - pet.width };
    // The pet leans in from the edge with most of itself showing.
    return this.tucked() ? dockedOrbRect(docked, area, this.edge, 0.4) : docked;
  }

  /**
   * The pet plus `PET_BUBBLE_ROOM` above it, kept whether or not a bubble shows so hovering never
   * resizes the window. The room may reach above the screen; across, the window stays on it and
   * `shift` is how far off its centre the pet is. A tucked pet's window is the pet alone.
   */
  private petPlacement(scale: number): PetPlacement | null {
    const pet = this.petRect(scale);
    const area = this.currentDisplay()?.workArea;
    if (pet === null || area === undefined) return null;
    if (this.tucked()) return { rect: pet, shift: 0 };
    // As wide as the bubble, and odd or even as the pet is, so the pet centres on a whole pixel.
    const room = PET_BUBBLE_ROOM.width + ((PET_BUBBLE_ROOM.width - pet.width) & 1);
    const width = Math.max(pet.width, room);
    const height = pet.height + PET_BUBBLE_ROOM.height;
    const centred = pet.x - (width - pet.width) / 2;
    const x = Math.max(area.x, Math.min(centred, area.x + area.width - width));
    const rect = { x, y: pet.y + pet.height - height, width, height };
    return { rect, shift: centred - x };
  }

  /** The pet inside its window's bounds: at the bottom, `shift` right of the centre. */
  private petCellOf(bounds: PetRect): PetRect {
    const size = petWindowSize("pet", this.settings.scale);
    return {
      x: bounds.x + (bounds.width - size.width) / 2 + this.sentShift,
      y: bounds.y + bounds.height - size.height,
      width: size.width,
      height: size.height,
    };
  }

  /**
   * Puts the window in place and tells the page where the pet stands in it. Whichever of the two
   * the page would draw wrongly for a moment goes second: a window that grows is wider than the
   * page expects, one that shrinks is narrower.
   */
  private place(window: PetWindowPort, placement: PetPlacement): void {
    const { rect, shift } = placement;
    const grows = rect.width > window.getBounds().width;
    const announce = () => {
      if (shift === this.sentShift) return;
      this.sentShift = shift;
      window.send({ type: "shift", x: shift });
    };
    if (!grows) announce();
    window.setBounds(rect);
    if (grows) announce();
  }

  private reposition(): void {
    const window = this.window;
    if (window === undefined || this.shown === null || this.drag !== null) return;
    const placement = this.placementFor(this.shown);
    if (placement !== null) this.place(window, placement);
  }

  private ensureWindow(): PetWindowPort | undefined {
    if (this.window !== undefined) return this.window;
    if (this.crashTimes.length >= CRASH_LIMIT) return undefined;
    const bounds = this.rectFor(this.form);
    if (bounds === null) return undefined;
    this.window = this.host.createWindow(bounds);
    return this.window;
  }

  private sync(): void {
    const visible = visiblePetWindow(this.modeState, this.settings.enabled);
    if (!this.settings.enabled) {
      this.destroyWindow();
      this.shown = null;
      this.updateWalk();
      this.notifyVisible(null);
      return;
    }
    if (!this.ensureAnchor()) return;
    const window = this.ensureWindow();
    if (window === undefined) return;
    window.setVisibleOnFullScreen(!this.settings.hideOnFullscreen);
    if (visible === null) {
      if (window.isVisible()) window.hide();
      window.send({ type: "visibility", visible: false });
    } else {
      if (visible === "orb") this.refreshOrbCorner();
      const placement = this.placementFor(visible);
      window.send({ type: "scale", scale: this.settings.scale });
      if (placement !== null) this.place(window, placement);
      window.send({ type: "form", form: visible });
      if (!window.isVisible()) window.show();
      window.send({ type: "visibility", visible: true });
      window.send({ type: "grow", side: this.growSide });
      window.send({ type: "dock", edge: this.edge });
    }
    this.shown = visible;
    this.updateWalk();
    this.notifyVisible(visible);
  }

  private notifyVisible(visible: PetShownMode | null): void {
    this.listener.visibleChanged(visible);
  }

  private persistPlacement(): void {
    if (this.anchor === null || this.displayId === null) return;
    this.walkMoved = false;
    this.placements = {
      lastDisplayId: this.displayId,
      byDisplay: {
        ...this.placements.byDisplay,
        [this.displayId]: { x: this.anchor.x, y: this.anchor.y, edge: this.edge },
      },
    };
    this.listener.placementsChanged(this.placements);
  }

  private shouldWalk(): boolean {
    return (
      this.settings.wander &&
      this.settings.enabled &&
      this.shown === "pet" &&
      this.status.resident === "idle" &&
      this.drag === null &&
      !this.interactive &&
      this.edge === null
    );
  }

  private updateWalk(): void {
    if (!this.shouldWalk()) {
      if (this.cancelWalk !== null) {
        this.cancelWalk();
        this.cancelWalk = null;
        const wasWalking = this.walkState.direction !== null;
        this.walkState = { direction: null, untilChangeMs: 3_000 };
        if (wasWalking) this.broadcast({ type: "walk", direction: null });
      }
      return;
    }
    if (this.cancelWalk !== null) return;
    this.walkLast = this.host.now();
    this.armWalk();
  }

  /**
   * A strolling pet needs frequent steps; a standing one needs nothing until it is time to start
   * again, so it sleeps on a single timeout instead of ticking thirty times a second.
   */
  private armWalk(): void {
    this.cancelWalk?.();
    this.cancelWalk =
      this.walkState.direction !== null
        ? this.host.setInterval(() => this.walkTick(), WALK_TICK_MS)
        : this.host.setTimeout(
            () => this.walkTick(),
            Math.max(WALK_TICK_MS, Math.round(this.walkState.untilChangeMs)),
          );
  }

  private walkTick(): void {
    const window = this.window;
    const display = this.currentDisplay();
    if (window === undefined || display === null || this.anchor === null) return;
    const now = this.host.now();
    // The pet walks, not its window: the window's room for a bubble may be pinned to the screen.
    const rect = this.petRect(this.settings.scale);
    if (rect === null) return;
    const wasWalking = this.walkState.direction !== null;
    const step = stepWalk({
      state: this.walkState,
      rect,
      area: display.workArea,
      elapsedMs: now - this.walkLast,
      random: () => this.host.random(),
    });
    this.walkLast = now;
    if (step.state.direction !== this.walkState.direction) {
      this.broadcast({ type: "walk", direction: step.state.direction });
    }
    this.walkState = step.state;
    if (step.x !== rect.x) {
      this.anchor = { x: step.x + Math.round(rect.width / 2), y: this.anchor.y };
      this.walkMoved = true;
      const placement = this.petPlacement(this.settings.scale);
      if (placement !== null) this.place(window, placement);
    }
    if (!wasWalking || this.walkState.direction === null) this.armWalk();
  }
}
