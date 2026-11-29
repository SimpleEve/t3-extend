// fork: desktop pet. The page the pet window shows: the sprite or the orb, its badge, the hover
// bubble and the orb's thread list. The status it draws is handed to it: by the main window while
// that is open, and by a connection of its own (petSelfSource) only while it is not. Nothing here
// loads the thread runtime, which is what keeps this page light.
import { setUiLocale } from "@t3tools/client-runtime/i18n";
import type {
  PetBridge,
  PetPackPayload,
  PetSettings,
  PetStatusSource,
  PetWindowEnv,
  PetWindowEvent,
  PetWindowInit,
} from "@t3tools/shared/desktopPet";
import { resolvePetReaction, resolvePetStates, type PetStateId } from "@t3tools/shared/petPack";
import {
  PET_CATEGORIES,
  type PetCategory,
  type PetStatus,
  type PetStatusUpdate,
  type PetThreadEntry,
} from "@t3tools/shared/petStatus";
import {
  petPageZoom,
  petWindowSize,
  type PetOrbCorner,
  type PetShownMode,
} from "@t3tools/shared/petWindow";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type ReactNode,
} from "react";

import { useT } from "~/hooks/useT";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import { opaqueTop, orbCropFromPixels, orbDrawRects } from "./orbCrop";
import { OrbLife } from "./orbLife";
import { PetAnimator } from "./petAnimator";
import { petCycleAdvance, petCycleList, petCycleNext, type PetCycleCursor } from "./petCycle";
import { PetResizeGrip } from "./PetResizeGrip";
import { usePetPointer, type PetPointerPoint } from "./usePetPointer";

const PetSelfSource = lazy(() => import("./petSelfSource"));

const PET_WINDOW_SIZE = { width: 240, height: 260 } as const;
const ORB_WINDOW_SIZE = { width: 80, height: 80 } as const;
const BUBBLE_WIDTH = 208;
const LIST_WIDTH = 236;
const LIST_MAX_HEIGHT = 260;
const BUBBLE_GAP = 6;
/** Where the badge's top sits in the pet's cell (`top-5`), so a bubble never covers it. */
const BADGE_TOP = 20;
const OPAQUE_ALPHA = 24;
/** An open orb list closes this long after the pointer leaves its window. */
const LIST_CLOSE_DELAY_MS = 1_500;

const RING: Readonly<Record<PetCategory | "idle", string>> = {
  waiting: "border-warning",
  failed: "border-error",
  review: "border-success",
  working: "border-info",
  idle: "border-muted-foreground/60",
};

/** The theme colour behind each status, as a CSS value the orb mixes its soft edges from. */
const STATUS_COLOR: Readonly<Record<PetCategory | "idle", string>> = {
  waiting: "var(--warning)",
  failed: "var(--error)",
  review: "var(--success)",
  working: "var(--info)",
  idle: "var(--muted-foreground)",
};
const mix = (color: string, percent: number) =>
  `color-mix(in srgb, ${color} ${percent}%, transparent)`;

function mimeOf(path: string) {
  return path.toLowerCase().endsWith(".png") ? "image/png" : "image/webp";
}

function useObjectUrl(bytes: Uint8Array | null, mime: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a blob URL is created and released with the bytes it exposes
  useEffect(() => {
    if (bytes === null) {
      // oxlint-disable-next-line react/set-state-in-effect -- the URL belongs to the bytes, so it clears when they do
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [bytes, mime]);
  return url;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
function subscribeReducedMotion(listener: () => void) {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}
const readReducedMotion = () => window.matchMedia(REDUCED_MOTION_QUERY).matches;

function useCategoryLabels() {
  const t = useT();
  return {
    waiting: t("Needs you"),
    failed: t("Failed"),
    review: t("Finished"),
    working: t("Working"),
  } satisfies Record<PetCategory, string>;
}

function PetBadge({
  status,
  className,
  onClick,
}: {
  readonly status: PetStatus;
  /** Where it sits, and anything that sets it apart from what it overlaps. */
  readonly className: string;
  /** Makes the badge a button of its own. */
  readonly onClick?: () => void;
}) {
  const t = useT();
  const { resident, counts } = status;
  if (resident === "idle" || resident === "working") return null;
  const look = cn(
    "absolute flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-semibold leading-none text-white shadow",
    resident === "review" ? "bg-success" : "bg-destructive",
    className,
  );
  const mark =
    resident === "waiting"
      ? counts.waiting > 1
        ? counts.waiting
        : "!"
      : resident === "failed"
        ? "×"
        : "✓";
  if (onClick === undefined) return <span className={look}>{mark}</span>;
  return (
    <button
      type="button"
      data-pet-badge=""
      aria-label={t("All threads")}
      onClick={onClick}
      className={cn(look, "cursor-pointer")}
    >
      {mark}
    </button>
  );
}

function Bubble({
  entry,
  others,
  onOpen,
  onShowAll,
  bubbleRef,
  spacing = "mb-1.5",
}: {
  /** The thread a click on the bubble opens. */
  readonly entry: PetThreadEntry;
  /** How many other threads need a look, as the status counts them. */
  readonly others: number;
  readonly onOpen: (entry: PetThreadEntry) => void;
  /** Adds an "All" button that opens the thread list. */
  readonly onShowAll?: () => void;
  readonly bubbleRef: React.Ref<HTMLDivElement>;
  /** The gap on the side that faces the pet or orb. */
  readonly spacing?: string;
}) {
  const t = useT();
  const labels = useCategoryLabels();
  return (
    <div
      ref={bubbleRef}
      data-pet-hit=""
      data-pet-bubble=""
      style={{ width: BUBBLE_WIDTH }}
      className={cn(
        spacing,
        "relative overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg",
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(entry)}
        className="block w-full cursor-pointer px-3 py-2 text-left"
      >
        <span className="line-clamp-2 block text-sm font-medium leading-snug">{entry.title}</span>
        <span className={cn("mt-1 block text-xs text-muted-foreground", onShowAll && "pr-10")}>
          {labels[entry.category]}
          {others > 0 ? ` · ${t("and {count} more", { count: others })}` : ""}
        </span>
      </button>
      {onShowAll ? (
        <button
          type="button"
          onClick={onShowAll}
          className="absolute right-1.5 bottom-1.5 cursor-pointer rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {t("All")}
        </button>
      ) : null}
    </div>
  );
}

/**
 * What a click opens: the threads that need a look, one per click, in order (see petCycle). Both
 * forms share it, so the bubble always shows what the next click opens.
 */
function usePetCycle(bridge: PetBridge, status: PetStatus) {
  const cycle = petCycleList(status);
  const [cursor, setCursor] = useState<PetCycleCursor | null>(null);
  const next = petCycleNext(cycle, cursor);
  const openNext = () => {
    if (next === null) {
      bridge.openApp();
      return;
    }
    bridge.openThread(next);
    setCursor(petCycleAdvance(cycle, next));
  };
  return { next, openNext };
}

/** The zoom the page inherits from the main window's, which shares its origin; usually 1. */
function useInheritedZoom(bridge: PetBridge) {
  const [zoom, setZoom] = useState(() => bridge.inheritedZoom());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the zoom is the browser's, and the page only learns of a change by being resized
  useEffect(() => {
    const read = () => setZoom(bridge.inheritedZoom());
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, [bridge]);
  return zoom;
}

/**
 * Lays everything out in screen points whatever zoom the main window gave their shared origin:
 * a box `zoom` times the viewport, drawn `1 / zoom` as big, fills the window exactly. Pointer
 * positions and rects stay in the viewport's own units.
 */
export function UndoInheritedZoom({
  bridge,
  children,
}: {
  readonly bridge: PetBridge;
  readonly children: ReactNode;
}) {
  const zoom = useInheritedZoom(bridge);
  return (
    <div className="h-full w-full overflow-hidden">
      <div
        className="h-full w-full"
        style={
          zoom === 1
            ? undefined
            : {
                width: `${zoom * 100}%`,
                height: `${zoom * 100}%`,
                transform: `scale(${1 / zoom})`,
                transformOrigin: "0 0",
              }
        }
      >
        {children}
      </div>
    </div>
  );
}

/**
 * Reports the room a bubble needs above the pet, in screen points. The bubble is never scaled
 * with the pet: it sits a fixed gap above the pet's head, reaching down into the clear space at
 * the top of the pet's frame (`overlap`), and the window grows only by what does not fit there.
 */
function useBubbleRoom(bridge: PetBridge, element: HTMLElement | null, overlap: number) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the window's real size is outside the page, so the page reports what it needs
  useEffect(() => {
    if (element === null) {
      bridge.setContentSize(null);
      return;
    }
    const report = () =>
      bridge.setContentSize({
        width: BUBBLE_WIDTH + 16,
        height: Math.max(0, element.offsetHeight + BUBBLE_GAP - overlap),
      });
    report();
    const stop = observeResize(element, report);
    return () => {
      stop();
      bridge.setContentSize(null);
    };
  }, [bridge, element, overlap]);
}

/**
 * Runs `act` once for each update that carries a reaction or a sound. The first update this
 * component sees is only the starting point, so a page that loads or a form that is swapped in
 * with a status already waiting does not act on it.
 */
function useOnUpdateEvent(update: PetStatusUpdate, act: (update: PetStatusUpdate) => void) {
  const handled = useRef(update.seq);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fires a one-off animation or sound when the main window reports a real change
  useEffect(() => {
    if (handled.current === update.seq) return;
    handled.current = update.seq;
    act(update);
  }, [update, act]);
}

function usePetSound(input: {
  readonly bridge: PetBridge;
  readonly pack: PetPackPayload;
  readonly settings: PetSettings;
  readonly update: PetStatusUpdate;
  readonly visible: boolean;
}) {
  const { bridge, pack, settings, update, visible } = input;
  useOnUpdateEvent(update, (heard) => {
    const state = heard.sound;
    if (state === null || !settings.sound || !visible) return;
    const path = pack.manifest.sounds[state];
    if (path === undefined) return;
    void bridge.getPackFile(pack.manifest.id, path).then((bytes) => {
      if (bytes === null) return;
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: path.endsWith(".ogg") ? "audio/ogg" : "audio/mpeg" }),
      );
      const audio = new Audio(url);
      audio.addEventListener("ended", () => URL.revokeObjectURL(url));
      audio.addEventListener("error", () => URL.revokeObjectURL(url));
      void audio.play().catch(() => URL.revokeObjectURL(url));
    });
  });
}

interface WindowState {
  readonly settings: PetSettings;
  readonly pack: PetPackPayload;
  readonly form: PetShownMode;
  readonly visible: boolean;
  readonly env: PetWindowEnv;
  readonly source: PetStatusSource;
  readonly update: PetStatusUpdate;
  readonly dragging: boolean;
  readonly walk: "left" | "right" | null;
  readonly docked: boolean;
  readonly orbCorner: PetOrbCorner;
  readonly scale: number;
  /** Which lower corner of the pet its resize handle is in: the side with room to grow. */
  readonly growSide: "left" | "right";
  /** How far right of the window's centre the pet stands, in screen points. */
  readonly shift: number;
}

function reduceWindowState(state: WindowState, event: PetWindowEvent): WindowState {
  switch (event.type) {
    case "settings":
      return { ...state, settings: event.settings, pack: event.pack ?? state.pack };
    case "env":
      return { ...state, env: event.env };
    case "form":
      return { ...state, form: event.form };
    case "visibility":
      return { ...state, visible: event.visible };
    case "dock":
      return { ...state, docked: event.edge !== null };
    case "orb":
      return { ...state, orbCorner: event.corner };
    case "scale":
      return event.scale === state.scale ? state : { ...state, scale: event.scale };
    case "grow":
      return event.side === state.growSide ? state : { ...state, growSide: event.side };
    case "shift":
      return event.x === state.shift ? state : { ...state, shift: event.x };
    case "drag":
      return { ...state, dragging: event.active };
    case "walk":
      return { ...state, walk: event.direction };
    case "source":
      return { ...state, source: event.source };
    case "status":
      return { ...state, update: event.update };
  }
}

export function PetWindowApp({
  bridge,
  init,
}: {
  readonly bridge: PetBridge;
  readonly init: PetWindowInit;
}) {
  const [state, setState] = useState<WindowState>({
    settings: init.settings,
    pack: init.pack,
    form: init.form,
    visible: init.visible,
    env: init.env,
    source: init.source,
    update: init.update,
    dragging: false,
    walk: null,
    docked: false,
    orbCorner: init.orbCorner,
    scale: init.scale,
    growSide: "right",
    shift: 0,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the desktop process pushes window events over IPC
  useEffect(
    () => bridge.onEvent((event) => setState((current) => reduceWindowState(current, event))),
    [bridge],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the app's language and look live outside the page
  useEffect(() => {
    void setUiLocale(state.env.language);
    document.documentElement.classList.toggle("dark", state.env.dark);
  }, [state.env]);

  const { update } = state;
  const handleSelfUpdate = (next: PetStatusUpdate) =>
    setState((current) => (current.update === next ? current : { ...current, update: next }));
  usePetSound({
    bridge,
    pack: state.pack,
    settings: state.settings,
    update,
    visible: state.visible,
  });

  const common = { bridge, status: update.status, update, state };
  return (
    <UndoInheritedZoom bridge={bridge}>
      {state.source === "self" ? (
        <Suspense fallback={null}>
          <PetSelfSource
            bridge={bridge}
            projectFilter={state.settings.projectFilter}
            onUpdate={handleSelfUpdate}
          />
        </Suspense>
      ) : null}
      {/* A hidden pet is unmounted: nothing is drawn, and an open list never greets the user the next time it shows. */}
      {state.visible ? (
        state.form === "pet" ? (
          <PetStage {...common} />
        ) : (
          <PetOrb {...common} />
        )
      ) : null}
    </UndoInheritedZoom>
  );
}

interface StageProps {
  readonly bridge: PetBridge;
  readonly status: PetStatus;
  readonly update: PetStatusUpdate;
  readonly state: WindowState;
}

function PetStage({ bridge, status, update, state }: StageProps) {
  const { pack, visible } = state;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [animator, setAnimator] = useState<PetAnimator | null>(null);
  const [bubbleElement, setBubbleElement] = useState<HTMLElement | null>(null);
  /** The top of the pet's head in its cell, measured once per pack on the resting frame. */
  const [headTop, setHeadTop] = useState<number | null>(null);
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, readReducedMotion);
  const sheetUrl = useObjectUrl(pack.spritesheet, mimeOf(pack.manifest.atlas.image));
  const [cellWidth, cellHeight] = pack.manifest.atlas.cell;
  const pixelArt = pack.manifest.atlas.pixelArt;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- builds the canvas animator once the sheet image has loaded
  useEffect(() => {
    const canvas = canvasRef.current;
    if (sheetUrl === null || canvas === null) return;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      const next = new PetAnimator(
        {
          draw: ({ row, column }) => {
            context.imageSmoothingEnabled = !pixelArt;
            context.clearRect(0, 0, cellWidth, cellHeight);
            context.drawImage(
              image,
              column * cellWidth,
              row * cellHeight,
              cellWidth,
              cellHeight,
              0,
              0,
              cellWidth,
              cellHeight,
            );
          },
          setTimer: (run, ms) => {
            const handle = setTimeout(run, ms);
            return () => clearTimeout(handle);
          },
        },
        resolvePetStates(pack.manifest),
      );
      setAnimator(next);
      const measure = document.createElement("canvas");
      measure.width = cellWidth;
      measure.height = cellHeight;
      const measureContext = measure.getContext("2d", { willReadFrequently: true });
      if (measureContext !== null) {
        const { row } = resolvePetStates(pack.manifest).idle;
        measureContext.drawImage(
          image,
          0,
          row * cellHeight,
          cellWidth,
          cellHeight,
          0,
          0,
          cellWidth,
          cellHeight,
        );
        setHeadTop(
          opaqueTop(
            measureContext.getImageData(0, 0, cellWidth, cellHeight).data,
            cellWidth,
            cellHeight,
          ),
        );
      }
    };
    image.src = sheetUrl;
    return () => {
      cancelled = true;
      setAnimator((current) => {
        current?.stop();
        return null;
      });
    };
  }, [sheetUrl, pack.manifest, cellWidth, cellHeight, pixelArt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and stops the canvas timers with the window's visibility
  useEffect(() => {
    if (animator === null) return;
    animator.setStill(reducedMotion);
    if (visible) animator.start();
    else animator.stop();
    return () => animator.stop();
  }, [animator, visible, reducedMotion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the animator plays whatever state the threads put the pet in
  useEffect(() => animator?.setResident(status.resident), [animator, status.resident]);

  const held: PetStateId | null = state.dragging
    ? "drag"
    : state.walk !== null
      ? state.walk === "left"
        ? "move-left"
        : "move-right"
      : state.docked
        ? "peek"
        : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drags, walks and docking override the resident animation while they last
  useEffect(() => {
    if (animator === null) return;
    if (held === null) animator.release();
    else animator.hold(held);
  }, [animator, held]);

  useOnUpdateEvent(update, (heard) => {
    if (heard.reaction !== null && visible) animator?.react(heard.reaction);
  });

  const alphaAt = (event: PetPointerPoint) => {
    const canvas = canvasRef.current;
    if (canvas === null || event.target !== canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((event.clientX - rect.left) * canvas.width) / rect.width);
    const y = Math.floor(((event.clientY - rect.top) * canvas.height) / rect.height);
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return 0;
    return (
      canvas.getContext("2d", { willReadFrequently: true })?.getImageData(x, y, 1, 1).data[3] ?? 0
    );
  };
  const isHit = (event: PetPointerPoint) =>
    (event.target as Element).closest("[data-pet-hit]") !== null || alphaAt(event) > OPAQUE_ALPHA;
  const isNear = (event: PetPointerPoint) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return (
      rect !== undefined &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom
    );
  };

  // A click, or one on the bubble, opens the thread the bubble shows and moves on to the next.
  const { next, openNext } = usePetCycle(bridge, status);
  const onClick = () => {
    if (!state.settings.openAppOnClick) animator?.react(resolvePetReaction(pack.manifest, "click"));
    else openNext();
  };
  const pointer = usePetPointer({
    bridge,
    isHit,
    isNear,
    onClick,
    onDoubleClick: () => animator?.react(resolvePetReaction(pack.manifest, "doubleClick")),
    onAttention: () => animator?.wake(),
  });

  const [resizing, setResizing] = useState(false);
  const showBubble = pointer.hovering && next !== null && !state.dragging && !resizing;
  // The page draws the pet's design canvas `zoom` times bigger itself, so the pet's frame is the
  // size of the pet on screen. The bubble keeps its own size at any scale.
  // The window's zoom is not ours to set: it is shared with the main window.
  const zoom = petPageZoom("pet", state.scale);
  const frame = petWindowSize("pet", state.scale);
  // The clear space above the pet (or its badge) grows with the pet; the bubble reaches into it.
  const petTop = Math.min(headTop ?? BADGE_TOP, BADGE_TOP);
  const overlap = Math.max(0, (PET_WINDOW_SIZE.height - cellHeight + petTop) * zoom);
  useBubbleRoom(bridge, showBubble ? bubbleElement : null, overlap);

  return (
    <div
      className="flex h-full w-full select-none flex-col items-center justify-end overflow-hidden"
      {...pointer.handlers}
    >
      {showBubble && next !== null ? (
        <div className="relative z-10" style={{ marginBottom: BUBBLE_GAP - overlap }}>
          <Bubble
            entry={next}
            others={status.others}
            onOpen={openNext}
            bubbleRef={setBubbleElement}
            spacing=""
          />
        </div>
      ) : null}
      <div
        data-pet-frame=""
        className="relative flex shrink-0 items-end justify-center"
        style={{ width: frame.width, height: frame.height, left: state.shift }}
      >
        <div
          className="flex shrink-0 items-end justify-center"
          style={{
            width: PET_WINDOW_SIZE.width,
            height: PET_WINDOW_SIZE.height,
            transform: `scale(${zoom})`,
            transformOrigin: "50% 100%",
          }}
        >
          <div className="relative" style={{ width: cellWidth, height: cellHeight }}>
            <canvas
              ref={canvasRef}
              width={cellWidth}
              height={cellHeight}
              className="block"
              style={{
                width: cellWidth,
                height: cellHeight,
                imageRendering: pixelArt ? "pixelated" : "auto",
              }}
            />
            <PetBadge status={status} className="right-3 top-5" />
            <PetResizeGrip
              visible={(pointer.resting && !state.dragging) || resizing}
              zoom={zoom}
              side={state.growSide}
              onStart={({ edge, offset }) => {
                setResizing(true);
                // The offset is in the page's units; the desktop process works in screen points.
                bridge.resizeStart({ edge, offset: offset * bridge.inheritedZoom() });
              }}
              onMove={bridge.resizeMove}
              onEnd={(event) => {
                setResizing(false);
                bridge.resizeEnd();
                pointer.release(event);
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The mini pet's square, in CSS pixels. */
const ORB_AVATAR = 62;
/** The room the mini pet, its glow and badge take on the 80 pixel window. */
const ORB_BOX = 70;

const DPR_QUERY = (ratio: number) => `(resolution: ${ratio}dppx)`;
function subscribeDevicePixelRatio(listener: () => void) {
  let query = window.matchMedia(DPR_QUERY(window.devicePixelRatio));
  const changed = () => {
    query.removeEventListener("change", changed);
    query = window.matchMedia(DPR_QUERY(window.devicePixelRatio));
    query.addEventListener("change", changed);
    listener();
  };
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}
const readDevicePixelRatio = () => window.devicePixelRatio;

/**
 * A pack's own orb strip: square cells with the whole pet already centred, drawn as they are. It
 * rests on the first cell and plays the rest now and then (OrbLife), whatever the pet is doing;
 * the glow and the badge carry the state.
 */
function OrbStripAvatar({
  orb,
  bytes,
  reducedMotion,
}: {
  readonly orb: NonNullable<PetPackPayload["manifest"]["orb"]>;
  readonly bytes: Uint8Array;
  readonly reducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [life, setLife] = useState<OrbLife | null>(null);
  const url = useObjectUrl(bytes, mimeOf(orb.image));
  const ratio = useSyncExternalStore(subscribeDevicePixelRatio, readDevicePixelRatio);
  const [cell] = orb.cell;
  const { durations, pixelArt } = orb;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- builds the orb's canvas player once the strip image has loaded
  useEffect(() => {
    const canvas = canvasRef.current;
    if (url === null || canvas === null) return;
    const context = canvas.getContext("2d");
    if (context === null) return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      const side = Math.round(ORB_AVATAR * ratio);
      canvas.width = side;
      canvas.height = side;
      // Pixel art stays crisp; the cells are not a multiple of the orb's size, so nothing else
      // would keep its edges.
      context.imageSmoothingEnabled = !pixelArt;
      context.imageSmoothingQuality = "high";
      setLife(
        new OrbLife(
          {
            draw: (column) => {
              context.clearRect(0, 0, side, side);
              context.drawImage(image, column * cell, 0, cell, cell, 0, 0, side, side);
            },
            setTimer: (run, ms) => {
              const handle = setTimeout(run, ms);
              return () => clearTimeout(handle);
            },
            random: () => Math.random(),
          },
          durations,
        ),
      );
    };
    image.src = url;
    return () => {
      cancelled = true;
      setLife(null);
    };
  }, [url, cell, durations, pixelArt, ratio]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the orb is only mounted while it is on screen, so its timers run exactly that long
  useEffect(() => {
    if (life === null) return;
    life.setStill(reducedMotion);
    life.start();
    return () => life.stop();
  }, [life, reducedMotion]);

  return (
    <canvas ref={canvasRef} className="block" style={{ width: ORB_AVATAR, height: ORB_AVATAR }} />
  );
}

/**
 * What the orb shows for a pack without an orb animation (a Codex pack, an imported or older
 * one): one still frame, the whole resting pose centred in the square. It is measured and drawn
 * once, so the orb never animates and never redraws.
 */
function OrbStillAvatar({ pack }: { readonly pack: PetPackPayload }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sheetUrl = useObjectUrl(pack.spritesheet, mimeOf(pack.manifest.atlas.image));
  const ratio = useSyncExternalStore(subscribeDevicePixelRatio, readDevicePixelRatio);
  const [cellWidth, cellHeight] = pack.manifest.atlas.cell;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the still frame once the sheet image has loaded
  useEffect(() => {
    const canvas = canvasRef.current;
    if (sheetUrl === null || canvas === null) return;
    const context = canvas.getContext("2d");
    if (context === null) return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      const side = Math.round(ORB_AVATAR * ratio);
      canvas.width = side;
      canvas.height = side;
      const { row } = resolvePetStates(pack.manifest).idle;
      const measure = document.createElement("canvas");
      measure.width = cellWidth;
      measure.height = cellHeight;
      const measureContext = measure.getContext("2d", { willReadFrequently: true });
      if (measureContext === null) return;
      measureContext.drawImage(
        image,
        0,
        row * cellHeight,
        cellWidth,
        cellHeight,
        0,
        0,
        cellWidth,
        cellHeight,
      );
      const crop = orbCropFromPixels(
        measureContext.getImageData(0, 0, cellWidth, cellHeight).data,
        cellWidth,
        cellHeight,
      );
      const rects = orbDrawRects(crop, { width: cellWidth, height: cellHeight }, side);
      if (rects === null) return;
      context.imageSmoothingEnabled = !pack.manifest.atlas.pixelArt;
      context.imageSmoothingQuality = "high";
      context.clearRect(0, 0, side, side);
      context.drawImage(
        image,
        rects.sx,
        row * cellHeight + rects.sy,
        rects.sw,
        rects.sh,
        rects.dx,
        rects.dy,
        rects.dw,
        rects.dh,
      );
    };
    image.src = sheetUrl;
    return () => {
      cancelled = true;
    };
  }, [sheetUrl, pack.manifest, cellWidth, cellHeight, ratio]);

  return (
    <canvas ref={canvasRef} className="block" style={{ width: ORB_AVATAR, height: ORB_AVATAR }} />
  );
}

function OrbAvatar({ pack }: { readonly pack: PetPackPayload }) {
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, readReducedMotion);
  const { orb } = pack.manifest;
  if (orb === undefined) return <OrbStillAvatar pack={pack} />;
  // The strip is read with the pack; until it arrives the orb is empty.
  return pack.orb === null ? (
    <div style={{ width: ORB_AVATAR, height: ORB_AVATAR }} />
  ) : (
    <OrbStripAvatar orb={orb} bytes={pack.orb} reducedMotion={reducedMotion} />
  );
}

/**
 * The orb's body: the mini pet with no frame round it, so there is nothing for its outline to sit
 * off-centre in. A status shows as a glow in its colour that follows the pet's outline; resting,
 * only a soft shadow, so it reads on a light or a dark desktop.
 */
function OrbBody({
  pack,
  status,
  onBadge,
}: {
  readonly pack: PetPackPayload;
  readonly status: PetStatus;
  readonly onBadge: () => void;
}) {
  const color = STATUS_COLOR[status.resident];
  const rest = "drop-shadow(0 1px 1.5px rgb(0 0 0 / 0.35)) drop-shadow(0 3px 5px rgb(0 0 0 / 0.2))";
  const glow = `drop-shadow(0 0 1px ${mix(color, 95)}) drop-shadow(0 0 3px ${mix(color, 70)})`;
  return (
    <div
      className="relative flex shrink-0 items-center justify-center"
      style={{ width: ORB_BOX, height: ORB_BOX }}
    >
      <div style={{ filter: status.resident === "idle" ? rest : `${glow} ${rest}` }}>
        <OrbAvatar pack={pack} />
      </div>
      <PetBadge
        status={status}
        className="-top-0.5 -right-0.5 ring-2 ring-popover"
        onClick={onBadge}
      />
    </div>
  );
}

function OrbList({
  status,
  onOpen,
  listRef,
  spacing,
}: {
  readonly status: PetStatus;
  readonly onOpen: (entry: PetThreadEntry) => void;
  readonly listRef: React.Ref<HTMLDivElement>;
  /** The gap on the side that faces the orb. */
  readonly spacing: string;
}) {
  const t = useT();
  const labels = useCategoryLabels();
  const order: readonly PetCategory[] = PET_CATEGORIES;
  return (
    <div
      ref={listRef}
      data-pet-hit=""
      data-pet-list=""
      style={{ width: LIST_WIDTH, maxHeight: LIST_MAX_HEIGHT }}
      className={cn(
        spacing,
        "overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-lg",
      )}
    >
      {status.entries.length === 0 ? (
        <p className="px-2 py-3 text-center text-sm text-muted-foreground">{t("All quiet")}</p>
      ) : (
        order.map((category) => {
          const rows = status.entries.filter((entry) => entry.category === category);
          if (rows.length === 0) return null;
          return (
            <div key={category} className="mb-1 last:mb-0">
              <p className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">
                {labels[category]}
              </p>
              {rows.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => onOpen(entry)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-accent"
                >
                  <span
                    className={cn("size-2 shrink-0 rounded-full border-2", RING[category])}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate">{entry.title}</span>
                </button>
              ))}
            </div>
          );
        })
      )}
    </div>
  );
}

function PetOrb({ bridge, status, state }: StageProps) {
  const { pack } = state;
  const [listOpen, setListOpen] = useState(false);
  const { next, openNext } = usePetCycle(bridge, status);

  const openEntry = (entry: PetThreadEntry) => {
    setListOpen(false);
    bridge.openThread(entry);
  };
  const toggleList = () => setListOpen((open) => !open);
  const pointer = usePetPointer({
    bridge,
    isHit: (event) => (event.target as Element).closest("[data-pet-hit]") !== null,
    // A click walks through the threads like the pet's; the badge and the bubble's "All" open the
    // list. With the click set not to open the app, it opens the list as it always did.
    onClick: () => {
      if (!state.settings.openAppOnClick) toggleList();
      else {
        setListOpen(false);
        openNext();
      }
    },
    onDoubleClick: () => {
      setListOpen(false);
      bridge.setMode("pet");
    },
    onDragChange: (dragging) => {
      if (dragging) setListOpen(false);
    },
  });

  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelClose = () => {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the pending close timer with the window
  useEffect(
    () => () => {
      if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    },
    [],
  );
  const handlers = {
    ...pointer.handlers,
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      cancelClose();
      pointer.handlers.onPointerMove(event);
    },
    onPointerLeave: () => {
      pointer.handlers.onPointerLeave();
      if (listOpen) closeTimer.current = setTimeout(() => setListOpen(false), LIST_CLOSE_DELAY_MS);
    },
  };

  const showBubble = pointer.hovering && !listOpen && next !== null && !state.dragging;
  // The window always has room for a bubble or the list, so nothing here reports a size: a window
  // that resized while pointed at would paint the orb in the wrong place for a frame.
  const { h, v } = state.orbCorner;
  const inset = state.docked ? ORB_WINDOW_SIZE.width / 2 : 0;
  const spacing = v === "bottom" ? "mb-1.5" : "mt-1.5";
  const side = (
    <div style={h === "left" ? { marginLeft: inset } : { marginRight: inset }}>
      {listOpen ? (
        <OrbList status={status} onOpen={openEntry} listRef={null} spacing={spacing} />
      ) : showBubble && next !== null ? (
        <Bubble
          entry={next}
          others={status.others}
          onOpen={() => {
            setListOpen(false);
            openNext();
          }}
          onShowAll={() => setListOpen(true)}
          bubbleRef={null}
          spacing={spacing}
        />
      ) : null}
    </div>
  );

  return (
    <div
      className={cn(
        "flex h-full w-full select-none flex-col",
        h === "left" ? "items-start" : "items-end",
        v === "bottom" ? "justify-end" : "justify-start",
      )}
      {...handlers}
    >
      {v === "bottom" ? side : null}
      <div className="flex shrink-0 items-center justify-center" style={ORB_WINDOW_SIZE}>
        <div data-pet-hit="">
          <OrbBody pack={pack} status={status} onBadge={toggleList} />
        </div>
      </div>
      {v === "top" ? side : null}
    </div>
  );
}
