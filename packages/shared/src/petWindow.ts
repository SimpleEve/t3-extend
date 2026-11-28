// fork: desktop pet. The window rules that need no Electron: the pet/orb/hidden state machine,
// placement on displays, edge snapping, and the walk planner. The desktop process applies the
// results to real windows; keeping the rules here lets them be tested without any.

export type PetMode = "pet" | "orb" | "hidden";
export type PetShownMode = Exclude<PetMode, "hidden">;
/** Reasons the pet steps aside without the user asking for it. */
export type PetSuppressReason = "fullscreen" | "locked";

export interface PetModeState {
  readonly mode: PetMode;
  /** What `show` brings back. */
  readonly lastShown: PetShownMode;
  readonly suppressed: readonly PetSuppressReason[];
}

export type PetModeEvent =
  | { readonly type: "show" }
  | { readonly type: "hide" }
  | { readonly type: "toggle" }
  | { readonly type: "collapse" }
  | { readonly type: "expand" }
  | { readonly type: "toggle-orb" }
  | { readonly type: "suppress"; readonly reason: PetSuppressReason }
  | { readonly type: "release"; readonly reason: PetSuppressReason };

export function initialPetModeState(mode: PetMode): PetModeState {
  return { mode, lastShown: mode === "orb" ? "orb" : "pet", suppressed: [] };
}

function withMode(state: PetModeState, mode: PetMode): PetModeState {
  return { ...state, mode, lastShown: mode === "hidden" ? state.lastShown : mode };
}

/** Pure transition for the user's choice of form; suppression only ever hides, never changes it. */
export function reducePetMode(state: PetModeState, event: PetModeEvent): PetModeState {
  switch (event.type) {
    case "show":
      return state.mode === "hidden" ? withMode(state, state.lastShown) : state;
    case "hide":
      return withMode(state, "hidden");
    case "toggle":
      return withMode(state, state.mode === "hidden" ? state.lastShown : "hidden");
    case "collapse":
      return withMode(state, "orb");
    case "expand":
      return withMode(state, "pet");
    case "toggle-orb":
      return withMode(state, state.mode === "orb" ? "pet" : "orb");
    case "suppress":
      return state.suppressed.includes(event.reason)
        ? state
        : { ...state, suppressed: [...state.suppressed, event.reason] };
    case "release":
      return state.suppressed.includes(event.reason)
        ? { ...state, suppressed: state.suppressed.filter((reason) => reason !== event.reason) }
        : state;
  }
}

/** Which window is on screen right now, or none. */
export function visiblePetWindow(state: PetModeState, enabled: boolean): PetShownMode | null {
  if (!enabled || state.mode === "hidden" || state.suppressed.length > 0) return null;
  return state.mode;
}

export interface PetRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PetPoint {
  readonly x: number;
  readonly y: number;
}

/** The pet page is laid out on this canvas; the window zoom maps it onto the real window. */
export const PET_DESIGN_SIZE = { width: 240, height: 260 } as const;
/** The orb's page and window are both this square, whatever the pet's size. */
export const ORB_SIDE = 80;
/** At scale 1 the pet is drawn at this share of its design size. */
const PET_DEFAULT_SHARE = 2 / 3;

/**
 * The window's size for a form. The pet follows the user's scale; the orb stays one fixed size,
 * because its bubble and thread list are text that must stay readable and its docking geometry
 * assumes one size.
 */
export function petWindowSize(kind: PetShownMode, scale: number) {
  if (kind === "orb") return { width: ORB_SIDE, height: ORB_SIDE };
  const factor = PET_DEFAULT_SHARE * scale;
  return {
    width: Math.round(PET_DESIGN_SIZE.width * factor),
    height: Math.round(PET_DESIGN_SIZE.height * factor),
  };
}

/** The bottom-center point windows keep fixed when they change size, so the pet stays put. */
export function anchorOf(rect: PetRect): PetPoint {
  return { x: Math.round(rect.x + rect.width / 2), y: rect.y + rect.height };
}

export function boundsFromAnchor(anchor: PetPoint, size: { width: number; height: number }) {
  return {
    x: Math.round(anchor.x - size.width / 2),
    y: anchor.y - size.height,
    width: size.width,
    height: size.height,
  } satisfies PetRect;
}

/** Keeps a rect inside an area; one larger than the area is pinned to its top-left corner. */
export function clampRectToArea(rect: PetRect, area: PetRect): PetRect {
  const x = Math.max(area.x, Math.min(rect.x, area.x + area.width - rect.width));
  const y = Math.max(area.y, Math.min(rect.y, area.y + area.height - rect.height));
  return { ...rect, x, y };
}

export interface PetDisplay {
  readonly id: string;
  readonly workArea: PetRect;
}

function distanceToRect(point: PetPoint, rect: PetRect): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
}

/** The display a point belongs to: the one containing it, else the closest. */
export function displayForPoint<T extends PetDisplay>(
  point: PetPoint,
  displays: readonly T[],
): T | null {
  let best: T | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const display of displays) {
    const distance = distanceToRect(point, display.workArea);
    if (distance < bestDistance) {
      best = display;
      bestDistance = distance;
    }
  }
  return best;
}

export type PetEdge = "left" | "right";

export interface PetPlacementEntry {
  /** Bottom-center of the window, in screen coordinates. */
  readonly x: number;
  readonly y: number;
  readonly edge: PetEdge | null;
}

export interface PetPlacements {
  readonly lastDisplayId: string | null;
  readonly byDisplay: Readonly<Record<string, PetPlacementEntry>>;
}

export const EMPTY_PET_PLACEMENTS: PetPlacements = { lastDisplayId: null, byDisplay: {} };

const DEFAULT_MARGIN = 24;
const SNAP_THRESHOLD = 28;

function defaultPlacement(area: PetRect, size: { width: number }): PetPlacementEntry {
  return {
    x: area.x + area.width - Math.round(size.width / 2) - DEFAULT_MARGIN,
    y: area.y + area.height - 12,
    edge: null,
  };
}

/** Where the pet goes at startup: its saved spot on the last display, else the primary's corner. */
export function resolvePlacement(input: {
  readonly placements: PetPlacements;
  readonly displays: readonly PetDisplay[];
  readonly primaryDisplayId: string | null;
  readonly size: { width: number; height: number };
}): { readonly displayId: string; readonly entry: PetPlacementEntry } | null {
  const { placements, displays, size } = input;
  const byId = new Map(displays.map((display) => [display.id, display]));
  const fallback = byId.get(input.primaryDisplayId ?? "") ?? displays[0];
  if (fallback === undefined) return null;
  const savedId =
    placements.lastDisplayId !== null && byId.has(placements.lastDisplayId)
      ? placements.lastDisplayId
      : fallback.id;
  const display = byId.get(savedId) ?? fallback;
  const saved = placements.byDisplay[display.id] ?? defaultPlacement(display.workArea, size);
  const wanted = boundsFromAnchor(saved, size);
  const bounds = clampRectToArea(wanted, display.workArea);
  // A saved anchor that fits is kept as it is: taking it back through the rounded window would
  // move a window with an odd width by a point at every start.
  const moved = bounds.x !== wanted.x || bounds.y !== wanted.y;
  return {
    displayId: display.id,
    entry: { ...(moved ? anchorOf(bounds) : { x: saved.x, y: saved.y }), edge: saved.edge },
  };
}

/**
 * Settles a window dropped near a side edge of its display: flush against it, and which edge.
 * Near the bottom the window just rests on the work area, so only left and right dock.
 */
export function snapToEdge(
  rect: PetRect,
  area: PetRect,
  threshold = SNAP_THRESHOLD,
): { readonly rect: PetRect; readonly edge: PetEdge | null } {
  const clamped = clampRectToArea(rect, area);
  if (clamped.x - area.x <= threshold) return { rect: { ...clamped, x: area.x }, edge: "left" };
  const rightGap = area.x + area.width - (clamped.x + clamped.width);
  if (rightGap <= threshold) {
    return { rect: { ...clamped, x: area.x + area.width - clamped.width }, edge: "right" };
  }
  return { rect: clamped, edge: null };
}

/**
 * Settles a dropped orb against the nearest side edge of the desktop, however far away it is: an
 * orb always ends up resting on an edge. An edge another display continues past is skipped, so
 * the orb takes the other side, or stays where it is if neither side is an outer edge.
 */
export function snapToNearestOuterEdge(
  rect: PetRect,
  area: PetRect,
  displays: readonly PetDisplay[],
): { readonly rect: PetRect; readonly edge: PetEdge | null } {
  const clamped = clampRectToArea(rect, area);
  const leftGap = clamped.x - area.x;
  const rightGap = area.x + area.width - (clamped.x + clamped.width);
  const order: readonly PetEdge[] = leftGap <= rightGap ? ["left", "right"] : ["right", "left"];
  for (const edge of order) {
    if (isOuterEdge(edge, area, displays, clamped)) {
      const x = edge === "left" ? area.x : area.x + area.width - clamped.width;
      return { rect: { ...clamped, x }, edge };
    }
  }
  return { rect: clamped, edge: null };
}

/**
 * Whether a side edge of `area` is the outer edge of the desktop. An edge another display
 * continues past is no place to dock: a tucked window would show up on that display.
 */
export function isOuterEdge(
  edge: PetEdge,
  area: PetRect,
  displays: readonly PetDisplay[],
  rect: PetRect,
): boolean {
  const probe = {
    x: edge === "left" ? area.x - 1 : area.x + area.width,
    y: rect.y + Math.round(rect.height / 2),
  };
  return !displays.some(
    (display) =>
      display.workArea.x <= probe.x &&
      probe.x < display.workArea.x + display.workArea.width &&
      display.workArea.y <= probe.y &&
      probe.y < display.workArea.y + display.workArea.height,
  );
}

/** A docked orb tucks partly past its edge so it reads as a half circle. */
export function dockedOrbRect(rect: PetRect, area: PetRect, edge: PetEdge, hiddenShare = 0.5) {
  const hidden = Math.round(rect.width * hiddenShare);
  return {
    ...rect,
    x: edge === "left" ? area.x - hidden : area.x + area.width - rect.width + hidden,
  } satisfies PetRect;
}

export interface PetWalkState {
  readonly direction: "left" | "right" | null;
  /** Milliseconds until the pet starts or stops walking. */
  readonly untilChangeMs: number;
}

const WALK_SPEED_PX_PER_SECOND = 36;

/**
 * Advances the pet's idle stroll along the bottom of its display. It walks for a few seconds,
 * stands for a few more, and turns around at the display's edges. `random` is injected so
 * the plan is reproducible.
 */
export function stepWalk(input: {
  readonly state: PetWalkState;
  readonly rect: PetRect;
  readonly area: PetRect;
  readonly elapsedMs: number;
  readonly random: () => number;
}): { readonly state: PetWalkState; readonly x: number } {
  const { rect, area, elapsedMs, random } = input;
  let { direction, untilChangeMs } = input.state;
  untilChangeMs -= elapsedMs;
  if (untilChangeMs <= 0) {
    if (direction === null) {
      direction = random() < 0.5 ? "left" : "right";
      untilChangeMs = 2_500 + random() * 4_000;
    } else {
      direction = null;
      untilChangeMs = 4_000 + random() * 8_000;
    }
  }
  let x = rect.x;
  if (direction !== null) {
    x += ((direction === "left" ? -1 : 1) * (WALK_SPEED_PX_PER_SECOND * elapsedMs)) / 1000;
    const min = area.x;
    const max = area.x + area.width - rect.width;
    if (x <= min) {
      x = min;
      direction = "right";
    } else if (x >= max) {
      x = max;
      direction = "left";
    }
  }
  return { state: { direction, untilChangeMs }, x: Math.round(x) };
}

/** Reads saved placements from untrusted JSON, dropping any entry that is not a usable point. */
export function normalizePetPlacements(raw: unknown): PetPlacements {
  if (typeof raw !== "object" || raw === null) return EMPTY_PET_PLACEMENTS;
  const source = raw as Record<string, unknown>;
  const byDisplay: Record<string, PetPlacementEntry> = {};
  if (typeof source.byDisplay === "object" && source.byDisplay !== null) {
    for (const [id, value] of Object.entries(source.byDisplay).slice(0, 32)) {
      if (typeof value !== "object" || value === null) continue;
      const { x, y, edge } = value as Record<string, unknown>;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      byDisplay[id] = {
        x: Math.round(x as number),
        y: Math.round(y as number),
        edge: edge === "left" || edge === "right" ? edge : null,
      };
    }
  }
  return {
    lastDisplayId: typeof source.lastDisplayId === "string" ? source.lastDisplayId : null,
    byDisplay,
  };
}
