// @effect-diagnostics globalTimers:off -- The controller is plain code behind a host port; the Electron host owns the real timers.
// fork: desktop pet. Decides where the two pet windows are and which one shows. It talks to the
// windows through a small port, so the rules (mode changes, anchoring, drag, edge docking, the
// stroll) are tested with fakes; the Electron adapter lives in DesktopPet.ts.
import type { PetSettings, PetStatusReport, PetWindowEvent } from "@t3tools/shared/desktopPet";
import {
  anchorOf,
  boundsFromAnchor,
  clampRectToArea,
  displayForPoint,
  dockedOrbRect,
  isOuterEdge,
  initialPetModeState,
  petWindowSize,
  reducePetMode,
  resolvePlacement,
  snapToEdge,
  stepWalk,
  visiblePetWindow,
  type PetDisplay,
  type PetEdge,
  type PetMode,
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
  setZoomFactor(factor: number): void;
  send(event: PetWindowEvent): void;
  close(): void;
}

export interface PetHost {
  createWindow(kind: PetShownMode, bounds: PetRect): PetWindowPort;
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
}

const WALK_TICK_MS = 33;
const RETUCK_DELAY_MS = 600;
/** The orb is designed on an 80 pixel square; its window zoom follows its real side. */
const ORB_DESIGN_SIDE = 80;
const PET_DESIGN_WIDTH = 240;
const MAX_CONTENT_SIDE = 640;

type Size = { readonly width: number; readonly height: number };

interface DragState {
  readonly kind: PetShownMode;
  readonly startX: number;
  readonly startY: number;
  readonly startBounds: PetRect;
}

export class PetWindowController {
  private settings: PetSettings;
  private modeState: PetModeState;
  private placements: PetPlacements;
  private readonly windows: Partial<Record<PetShownMode, PetWindowPort>> = {};
  private anchor: PetPoint | null = null;
  private displayId: string | null = null;
  private edge: PetEdge | null = null;
  private readonly contentSize: Record<PetShownMode, Size | null> = { pet: null, orb: null };
  private readonly interactive: Record<PetShownMode, boolean> = { pet: false, orb: false };
  private drag: DragState | null = null;
  private status: PetStatusReport = { resident: "idle", attention: 0 };
  private walkState: PetWalkState = { direction: null, untilChangeMs: 3_000 };
  private walkLast = 0;
  private cancelWalk: (() => void) | null = null;
  private cancelRetuck: (() => void) | null = null;
  private shown: PetShownMode | null = null;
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

  get visibleKind(): PetShownMode | null {
    return this.shown;
  }

  /** The window that keeps following thread status: the shown one, else the one shown last. */
  trackedKind(): PetShownMode {
    return this.shown ?? this.modeState.lastShown;
  }

  get mode(): PetMode {
    return this.modeState.mode;
  }

  /** The first draw, after construction; also the way to resync after anything outside changed. */
  start(): void {
    this.sync();
  }

  updateSettings(settings: PetSettings): void {
    const previous = this.settings;
    this.settings = settings;
    // macOS only honors "not over full screen apps" for windows that were not made as panels.
    if (previous.hideOnFullscreen !== settings.hideOnFullscreen) this.destroyWindows();
    if (previous.mode !== settings.mode && settings.mode !== this.modeState.mode) {
      this.modeState = { ...this.modeState, mode: settings.mode };
    }
    this.sync();
  }

  dispatch(event: PetModeEvent): void {
    const previous = this.modeState;
    this.modeState = reducePetMode(previous, event);
    if (previous.mode !== this.modeState.mode) {
      // A list or bubble belongs to the form it was opened in.
      this.contentSize.pet = null;
      this.contentSize.orb = null;
      this.listener.modeChanged(this.modeState.mode);
    }
    this.sync();
  }

  setInteractive(kind: PetShownMode, interactive: boolean): void {
    this.windows[kind]?.setIgnoreMouseEvents(!interactive);
    this.interactive[kind] = interactive;
    this.updateWalk();
    if (this.edge === null) return;
    // A tucked window slides out while the pointer is on it and back in shortly after it leaves.
    this.cancelRetuck?.();
    this.cancelRetuck = null;
    if (interactive) {
      this.reposition(kind);
    } else {
      this.cancelRetuck = this.host.setTimeout(() => {
        this.cancelRetuck = null;
        this.reposition(kind);
      }, RETUCK_DELAY_MS);
    }
  }

  setContentSize(kind: PetShownMode, size: Size | null): void {
    this.contentSize[kind] =
      size === null
        ? null
        : {
            width: Math.min(MAX_CONTENT_SIDE, Math.max(1, Math.round(size.width))),
            height: Math.min(MAX_CONTENT_SIDE, Math.max(1, Math.round(size.height))),
          };
    this.reposition(kind);
  }

  dragStart(kind: PetShownMode, screenX: number, screenY: number): void {
    const window = this.windows[kind];
    if (window === undefined) return;
    this.drag = { kind, startX: screenX, startY: screenY, startBounds: window.getBounds() };
    this.broadcast({ type: "drag", active: true });
    this.updateWalk();
  }

  dragMove(screenX: number, screenY: number): void {
    const drag = this.drag;
    const window = drag && this.windows[drag.kind];
    if (!drag || !window) return;
    window.setBounds({
      ...drag.startBounds,
      x: Math.round(drag.startBounds.x + screenX - drag.startX),
      y: Math.round(drag.startBounds.y + screenY - drag.startY),
    });
  }

  dragEnd(): void {
    const drag = this.drag;
    const window = drag && this.windows[drag.kind];
    this.drag = null;
    if (!drag || !window) return;
    const dropped = window.getBounds();
    const display = displayForPoint(anchorOf(dropped), this.host.displays());
    if (display !== null) {
      const snapped = snapToEdge(dropped, display.workArea);
      const dockable =
        snapped.edge !== null &&
        isOuterEdge(snapped.edge, display.workArea, this.host.displays(), snapped.rect);
      this.displayId = display.id;
      this.edge = dockable ? snapped.edge : null;
      this.anchor = anchorOf(dockable ? snapped.rect : clampRectToArea(dropped, display.workArea));
      this.persistPlacement();
    }
    this.cancelRetuck?.();
    this.cancelRetuck = null;
    this.reposition(drag.kind);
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

  /** Call when the system closed a window under us; it is rebuilt on the next sync. */
  windowGone(kind: PetShownMode): void {
    delete this.windows[kind];
    if (this.shown === kind) this.shown = null;
    this.sync();
  }

  dispose(): void {
    this.cancelWalk?.();
    this.cancelRetuck?.();
    this.cancelWalk = null;
    this.cancelRetuck = null;
    this.destroyWindows();
    this.shown = null;
  }

  /** Sends one event to both windows; a hidden one ignores what it does not need. */
  broadcast(event: PetWindowEvent): void {
    for (const window of Object.values(this.windows)) window.send(event);
  }

  private destroyWindows(): void {
    for (const kind of ["pet", "orb"] as const) {
      this.windows[kind]?.close();
      delete this.windows[kind];
    }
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
      size: petWindowSize("pet", this.settings.scale),
    });
    if (resolved === null) return false;
    this.displayId = resolved.displayId;
    this.anchor = { x: resolved.entry.x, y: resolved.entry.y };
    this.edge = resolved.entry.edge;
    return true;
  }

  private zoomFor(kind: PetShownMode): number {
    const size = petWindowSize(kind, this.settings.scale);
    return size.width / (kind === "orb" ? ORB_DESIGN_SIDE : PET_DESIGN_WIDTH);
  }

  private rectFor(kind: PetShownMode): PetRect | null {
    const display = this.currentDisplay();
    if (this.anchor === null || display === null) return null;
    const content = this.contentSize[kind];
    const zoom = this.zoomFor(kind);
    const size =
      content === null
        ? petWindowSize(kind, this.settings.scale)
        : { width: Math.round(content.width * zoom), height: Math.round(content.height * zoom) };
    const area = display.workArea;
    let rect = clampRectToArea(boundsFromAnchor(this.anchor, size), area);
    if (this.edge !== null) {
      rect = {
        ...rect,
        x: this.edge === "left" ? area.x : area.x + area.width - rect.width,
      };
      const tucked = content === null && !this.interactive[kind] && this.drag === null;
      // The orb reads as a half circle; the pet leans in from the edge with most of itself showing.
      if (tucked) rect = dockedOrbRect(rect, area, this.edge, kind === "orb" ? 0.5 : 0.4);
    }
    return rect;
  }

  private reposition(kind: PetShownMode): void {
    const window = this.windows[kind];
    if (window === undefined || this.shown !== kind || this.drag !== null) return;
    const rect = this.rectFor(kind);
    if (rect !== null) window.setBounds(rect);
  }

  private ensureWindows(): void {
    for (const kind of ["pet", "orb"] as const) {
      if (this.windows[kind] !== undefined) continue;
      const bounds = this.rectFor(kind);
      if (bounds === null) continue;
      this.windows[kind] = this.host.createWindow(kind, bounds);
    }
  }

  private sync(): void {
    const visible = visiblePetWindow(this.modeState, this.settings.enabled);
    if (!this.settings.enabled) {
      this.destroyWindows();
      this.shown = null;
      this.updateWalk();
      this.notifyVisible(null);
      return;
    }
    if (!this.ensureAnchor()) return;
    this.ensureWindows();
    const tracked = visible ?? this.modeState.lastShown;
    const order: PetShownMode[] = visible === "orb" ? ["orb", "pet"] : ["pet", "orb"];
    for (const kind of order) {
      const window = this.windows[kind];
      if (window === undefined) continue;
      window.setVisibleOnFullScreen(!this.settings.hideOnFullscreen);
      if (kind === visible) {
        const rect = this.rectFor(kind);
        window.setZoomFactor(this.zoomFor(kind));
        if (rect !== null) window.setBounds(rect);
        if (!window.isVisible()) window.show();
        window.send({ type: "visibility", visible: true, track: true });
        window.send({ type: "dock", edge: this.edge });
      } else {
        if (window.isVisible()) window.hide();
        window.send({ type: "visibility", visible: false, track: kind === tracked });
      }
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
      !this.interactive.pet &&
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
        this.persistPlacement();
      }
      return;
    }
    if (this.cancelWalk !== null) return;
    this.walkLast = this.host.now();
    this.cancelWalk = this.host.setInterval(() => this.walkTick(), WALK_TICK_MS);
  }

  private walkTick(): void {
    const window = this.windows.pet;
    const display = this.currentDisplay();
    if (window === undefined || display === null || this.anchor === null) return;
    const now = this.host.now();
    const rect = window.getBounds();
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
      if (step.state.direction === null) this.persistPlacement();
    }
    this.walkState = step.state;
    if (step.x !== rect.x) {
      window.setBounds({ ...rect, x: step.x });
      this.anchor = { x: step.x + Math.round(rect.width / 2), y: this.anchor.y };
    }
  }
}
