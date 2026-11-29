// fork: desktop pet. What the desktop process, the pet windows, and the settings page tell one
// another.
import type { PetManifest, PetPackIssue } from "./petPack.ts";
import type { PetStatusUpdate } from "./petStatus.ts";
import type { PetEdge, PetMode, PetOrbCorner, PetShownMode } from "./petWindow.ts";

/**
 * The pet's size as a multiple of its default, which is two thirds of the size the first builds
 * drew at 100%. A size saved by those builds (0.5, 0.75, 1 or 1.5) therefore reads as the same
 * multiple of the smaller default; the sizes it could hold are all still inside this range.
 */
export const PET_SCALE_MIN = 0.4;
export const PET_SCALE_MAX = 2;
export const PET_SCALE_STEP = 0.05;

/** A size inside the allowed range, to three decimals so a stored value stays tidy. */
export function clampPetScale(value: number): number {
  const clamped = Math.min(PET_SCALE_MAX, Math.max(PET_SCALE_MIN, value));
  return Math.round(clamped * 1000) / 1000;
}

export const BUILTIN_PET_ID = "asou";

export interface PetSettings {
  /** Off until the user turns it on. */
  readonly enabled: boolean;
  readonly petId: string;
  /** The form last shown, so the pet comes back the way it left. */
  readonly mode: PetMode;
  /** A multiple of the default size, between `PET_SCALE_MIN` and `PET_SCALE_MAX`. */
  readonly scale: number;
  readonly wander: boolean;
  readonly hideOnFullscreen: boolean;
  /** A click on the pet brings the app forward; off, a click only makes the pet wave. */
  readonly openAppOnClick: boolean;
  readonly sound: boolean;
  /** `${environmentId}:${projectId}` keys the pet watches; empty means every project. */
  readonly projectFilter: readonly string[];
  /** The one-time intro card has been dismissed. */
  readonly introDismissed: boolean;
}

export const DEFAULT_PET_SETTINGS: PetSettings = {
  enabled: false,
  petId: BUILTIN_PET_ID,
  mode: "pet",
  scale: 1,
  wander: false,
  hideOnFullscreen: true,
  openAppOnClick: true,
  sound: false,
  projectFilter: [],
  introDismissed: false,
};

const MAX_PROJECT_FILTER = 500;

/** Reads settings from untrusted JSON; every field falls back on its own, so one bad key keeps the rest. */
export function normalizePetSettings(raw: unknown): PetSettings {
  const source = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const bool = (key: keyof PetSettings, fallback: boolean) =>
    typeof source[key] === "boolean" ? (source[key] as boolean) : fallback;
  const scale =
    typeof source.scale === "number" && Number.isFinite(source.scale)
      ? clampPetScale(source.scale)
      : DEFAULT_PET_SETTINGS.scale;
  const mode =
    source.mode === "pet" || source.mode === "orb" || source.mode === "hidden"
      ? source.mode
      : DEFAULT_PET_SETTINGS.mode;
  const petId =
    typeof source.petId === "string" && /^[a-z0-9][a-z0-9-]{1,63}$/u.test(source.petId)
      ? source.petId
      : DEFAULT_PET_SETTINGS.petId;
  const projectFilter = Array.isArray(source.projectFilter)
    ? [
        ...new Set(
          source.projectFilter.filter(
            (entry): entry is string =>
              typeof entry === "string" && entry.length > 0 && entry.length <= 300,
          ),
        ),
      ].slice(0, MAX_PROJECT_FILTER)
    : DEFAULT_PET_SETTINGS.projectFilter;
  return {
    enabled: bool("enabled", DEFAULT_PET_SETTINGS.enabled),
    petId,
    mode,
    scale,
    wander: bool("wander", DEFAULT_PET_SETTINGS.wander),
    hideOnFullscreen: bool("hideOnFullscreen", DEFAULT_PET_SETTINGS.hideOnFullscreen),
    openAppOnClick: bool("openAppOnClick", DEFAULT_PET_SETTINGS.openAppOnClick),
    sound: bool("sound", DEFAULT_PET_SETTINGS.sound),
    projectFilter,
    introDismissed: bool("introDismissed", DEFAULT_PET_SETTINGS.introDismissed),
  };
}

export type PetPackOrigin = "builtin" | "community";

export interface PetPackInfo {
  readonly origin: PetPackOrigin;
  readonly manifest: PetManifest;
}

export interface PetPackPayload extends PetPackInfo {
  readonly spritesheet: Uint8Array;
  readonly orb: Uint8Array | null;
}

export type PetImportResult =
  | {
      readonly ok: true;
      readonly pack: PetPackInfo;
      /** What the importer left out of the pack, such as an orb animation that did not check out. */
      readonly warnings: readonly PetPackIssue[];
    }
  | { readonly ok: false; readonly reason: "cancelled" }
  /** An imported pack with this id is already installed; confirm before replacing it. */
  | {
      readonly ok: false;
      readonly reason: "exists";
      readonly existing: PetPackInfo;
      readonly incoming: PetPackInfo;
    }
  | { readonly ok: false; readonly reason: "invalid"; readonly issues: readonly PetPackIssue[] }
  | { readonly ok: false; readonly reason: "error"; readonly message: string };

/** What a pet window cannot learn for itself: the app's language and light or dark look. */
export interface PetWindowEnv {
  readonly language: "en" | "zh-Hans";
  readonly dark: boolean;
}

/**
 * Where the pet window gets thread status from. While the main window is open it computes the
 * status and hands it over, so the pet page loads no connection runtime of its own; only when
 * the main window is gone does the pet page connect to the servers itself.
 */
export type PetStatusSource = "main" | "self";

export interface PetWindowInit {
  /** The form the window shows now, or showed last. */
  readonly form: PetShownMode;
  readonly settings: PetSettings;
  readonly pack: PetPackPayload;
  readonly platform: string;
  readonly visible: boolean;
  readonly env: PetWindowEnv;
  readonly source: PetStatusSource;
  /** The latest status the main window handed over; empty before it has. */
  readonly update: PetStatusUpdate;
  /** Where the orb sits in its window, which the page lays the orb and its bubble out by. */
  readonly orbCorner: PetOrbCorner;
  /** The pet's size as it is now, which the page draws itself at (see `petPageZoom`). */
  readonly scale: number;
}

/** What the desktop process pushes to the pet window. */
export type PetWindowEvent =
  /** `pack` is present only when the pet in use changed; the sprite sheet is large. */
  | {
      readonly type: "settings";
      readonly settings: PetSettings;
      readonly pack: PetPackPayload | null;
    }
  | { readonly type: "env"; readonly env: PetWindowEnv }
  | { readonly type: "form"; readonly form: PetShownMode }
  | { readonly type: "visibility"; readonly visible: boolean }
  | { readonly type: "dock"; readonly edge: PetEdge | null }
  | { readonly type: "orb"; readonly corner: PetOrbCorner }
  | { readonly type: "scale"; readonly scale: number }
  /** Which way the pet has room to grow, and so which corner its resize handle is in. */
  | { readonly type: "grow"; readonly side: "left" | "right" }
  /**
   * How far right of the window's centre the pet stands, in screen points: 0 unless the window is
   * wider than the pet (a bubble's room) and was pushed against a screen or dock edge.
   */
  | { readonly type: "shift"; readonly x: number }
  | { readonly type: "drag"; readonly active: boolean }
  | { readonly type: "walk"; readonly direction: "left" | "right" | null }
  | { readonly type: "source"; readonly source: PetStatusSource }
  | { readonly type: "status"; readonly update: PetStatusUpdate };

/** What the tray and the walk planner need to know of the pet's state. */
export interface PetStatusReport {
  readonly resident: "idle" | "waiting" | "failed" | "review" | "working";
  readonly attention: number;
}

export interface PetOpenThreadTarget {
  readonly environmentId: string;
  readonly threadId: string;
}

/** Where on the pet the resize handle was grabbed; see `PetBridge.resizeStart`. */
export interface PetResizeGrab {
  readonly edge: number;
  readonly offset: number;
}

export interface PetBridge {
  readonly getInit: () => Promise<PetWindowInit | null>;
  readonly onEvent: (listener: (event: PetWindowEvent) => void) => () => void;
  readonly setInteractive: (interactive: boolean) => void;
  /** The desktop process follows the cursor itself, so a drag needs no coordinates. */
  readonly dragStart: () => void;
  readonly dragMove: () => void;
  readonly dragEnd: () => void;
  /**
   * The room a bubble needs above the pet, in screen points (the bubble is never scaled with the
   * pet): the window grows by its height and is at least as wide; null restores the pet's size.
   */
  readonly setContentSize: (
    size: { readonly width: number; readonly height: number } | null,
  ) => void;
  /**
   * The resize handle was pressed. The pointer is at `edge * width + offset` from the window's
   * left: `edge` is where the sprite's cell ends on the handle's side as a fraction of the width
   * (it grows with the pet), `offset` the distance from that edge in screen points (it does not).
   * The desktop process then keeps the pointer on that spot, reading the cursor itself.
   */
  readonly resizeStart: (grab: PetResizeGrab) => void;
  /** The pointer moved while the handle is held; the desktop process reads where it is. */
  readonly resizeMove: () => void;
  readonly resizeEnd: () => void;
  /**
   * The zoom this page inherited from its origin's other windows (the main window's own zoom);
   * 1 unless the user zoomed the app. The page undoes it so the pet keeps its size.
   */
  readonly inheritedZoom: () => number;
  readonly showMenu: () => void;
  readonly openThread: (target: PetOpenThreadTarget) => void;
  readonly openApp: () => void;
  readonly setMode: (mode: PetMode) => void;
  /** Show or hide the pet, or swap it between pet and orb; turns the pet on first if it was off. */
  readonly toggle: (what: "visibility" | "orb") => Promise<void>;
  /** A page that watches the threads itself (source `self`) tells the tray and the walk planner. */
  readonly reportStatus: (report: PetStatusReport) => void;
  /** The main window hands over the status it computed; ignored from any other window. */
  readonly publishStatus: (update: PetStatusUpdate) => void;
  /**
   * The menu action a pet click sent while the main window was still opening, if any. A page
   * that mounts after the message was sent asks for it instead of hearing it.
   */
  readonly takePendingAction: () => Promise<string | null>;
  readonly getPackFile: (petId: string, path: string) => Promise<Uint8Array | null>;
  readonly getSettings: () => Promise<PetSettings>;
  readonly updateSettings: (patch: Partial<PetSettings>) => Promise<PetSettings>;
  readonly listPacks: () => Promise<readonly PetPackInfo[]>;
  /** The pack's preview image, or its whole sprite sheet when it has none; the page crops a frame. */
  readonly getPackPreview: (
    petId: string,
  ) => Promise<{ readonly bytes: Uint8Array; readonly isSheet: boolean } | null>;
  /**
   * Picks a folder and imports it. `replace` answers an `exists` result: it imports the folder
   * picked a moment ago again over the installed pack, without asking for a folder a second time.
   */
  readonly importPack: (options?: { readonly replace?: boolean }) => Promise<PetImportResult>;
  readonly removePack: (petId: string) => Promise<boolean>;
  readonly onSettingsChanged: (listener: (settings: PetSettings) => void) => () => void;
}

/** Actions the pet sends to the main window through the menu-action channel. */
export const PET_MENU_ACTION_OPEN_SETTINGS = "pet.open-settings";
const PET_MENU_ACTION_OPEN_THREAD = "pet.open-thread:";

export function petOpenThreadAction(target: PetOpenThreadTarget): string {
  return `${PET_MENU_ACTION_OPEN_THREAD}${encodeURIComponent(JSON.stringify(target))}`;
}

export function parsePetOpenThreadAction(action: string): PetOpenThreadTarget | null {
  if (!action.startsWith(PET_MENU_ACTION_OPEN_THREAD)) return null;
  try {
    const value: unknown = JSON.parse(
      decodeURIComponent(action.slice(PET_MENU_ACTION_OPEN_THREAD.length)),
    );
    if (typeof value !== "object" || value === null) return null;
    const { environmentId, threadId } = value as Record<string, unknown>;
    return typeof environmentId === "string" &&
      environmentId.length > 0 &&
      typeof threadId === "string" &&
      threadId.length > 0
      ? { environmentId, threadId }
      : null;
  } catch {
    return null;
  }
}
