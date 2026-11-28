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
import type { PetOrbCorner, PetShownMode } from "@t3tools/shared/petWindow";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
} from "react";

import { useT } from "~/hooks/useT";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import { orbCropFromPixels, orbDrawRects } from "./orbCrop";
import { OrbLife } from "./orbLife";
import { PetAnimator } from "./petAnimator";
import { createWheelCoalescer, createWheelStreamGate, petScaleFactorFromWheel } from "./petWheel";
import { usePetPointer } from "./usePetPointer";

const PetSelfSource = lazy(() => import("./petSelfSource"));

const PET_WINDOW_SIZE = { width: 240, height: 260 } as const;
const ORB_WINDOW_SIZE = { width: 80, height: 80 } as const;
const BUBBLE_WIDTH = 208;
const LIST_WIDTH = 236;
const LIST_MAX_HEIGHT = 260;
const BUBBLE_GAP = 6;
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
}: {
  readonly status: PetStatus;
  /** Where it sits, and anything that sets it apart from what it overlaps. */
  readonly className: string;
}) {
  const { resident, counts } = status;
  if (resident === "idle" || resident === "working") return null;
  const base =
    "absolute flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-semibold leading-none text-white shadow";
  if (resident === "waiting") {
    return (
      <span className={cn(base, "bg-destructive", className)}>
        {counts.waiting > 1 ? counts.waiting : "!"}
      </span>
    );
  }
  if (resident === "failed") {
    return <span className={cn(base, "bg-destructive", className)}>×</span>;
  }
  return <span className={cn(base, "bg-success", className)}>✓</span>;
}

function Bubble({
  status,
  onOpen,
  bubbleRef,
  spacing = "mb-1.5",
}: {
  readonly status: PetStatus;
  readonly onOpen: (entry: PetThreadEntry) => void;
  readonly bubbleRef: React.Ref<HTMLButtonElement>;
  /** The gap on the side that faces the pet or orb. */
  readonly spacing?: string;
}) {
  const t = useT();
  const labels = useCategoryLabels();
  const top = status.top;
  if (top === null) return null;
  return (
    <button
      ref={bubbleRef}
      type="button"
      data-pet-hit=""
      onClick={() => onOpen(top)}
      style={{ width: BUBBLE_WIDTH }}
      className={cn(
        spacing,
        "cursor-pointer rounded-xl border border-border bg-popover px-3 py-2 text-left text-popover-foreground shadow-lg",
      )}
    >
      <span className="line-clamp-2 block text-sm font-medium leading-snug">{top.title}</span>
      <span className="mt-1 block text-xs text-muted-foreground">
        {labels[top.category]}
        {status.others > 0 ? ` · ${t("and {count} more", { count: status.others })}` : ""}
      </span>
    </button>
  );
}

/**
 * Resizes the pet on a wheel or pinch that starts once the pointer has rested on it (`allowed`),
 * so a pointer passing over it during a scroll beneath does not. The listener is native to cancel
 * a pinch's default; factors are multiplied and sent every few ms. `allowed` is stable.
 */
function useWheelResize(bridge: PetBridge, element: HTMLElement | null, allowed: () => boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a wheel listener on the pet's own element needs preventDefault, which React's passive handler cannot do
  useEffect(() => {
    if (element === null) return;
    const coalescer = createWheelCoalescer(
      (factor) => bridge.scaleBy(factor),
      (run, ms) => {
        const handle = setTimeout(run, ms);
        return () => clearTimeout(handle);
      },
    );
    const accept = createWheelStreamGate(allowed);
    const onWheel = (event: WheelEvent) => {
      if (!accept(event.timeStamp)) return;
      const factor = petScaleFactorFromWheel(event);
      if (factor === null) return;
      event.preventDefault();
      coalescer.push(factor);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onWheel);
      coalescer.cancel();
    };
  }, [bridge, element, allowed]);
}

/** Reports the window's size when a bubble or list makes it larger than the pet. */
function useContentSize(
  bridge: PetBridge,
  base: { readonly width: number; readonly height: number },
  element: HTMLElement | null,
  width: number,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the window's real size is outside the page, so the page reports what it needs
  useEffect(() => {
    if (element === null) {
      bridge.setContentSize(null);
      return;
    }
    const report = () =>
      bridge.setContentSize({
        width: Math.max(base.width, width),
        height: base.height + element.offsetHeight + BUBBLE_GAP,
      });
    report();
    const stop = observeResize(element, report);
    return () => {
      stop();
      bridge.setContentSize(null);
    };
  }, [bridge, base, element, width]);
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
    <>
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
    </>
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

  const alphaAt = (event: PointerEvent<HTMLElement>) => {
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
  const isHit = (event: PointerEvent<HTMLElement>) =>
    (event.target as Element).closest("[data-pet-hit]") !== null || alphaAt(event) > OPAQUE_ALPHA;

  const openTop = () => {
    if (!state.settings.openAppOnClick) animator?.react(resolvePetReaction(pack.manifest, "click"));
    else if (status.top !== null) bridge.openThread(status.top);
    else bridge.openApp();
  };
  const pointer = usePetPointer({
    bridge,
    isHit,
    onClick: openTop,
    onDoubleClick: () => animator?.react(resolvePetReaction(pack.manifest, "doubleClick")),
    onAttention: () => animator?.wake(),
  });

  const showBubble = pointer.hovering && status.top !== null && !state.dragging;
  useContentSize(bridge, PET_WINDOW_SIZE, showBubble ? bubbleElement : null, BUBBLE_WIDTH + 16);
  const [stageElement, setStageElement] = useState<HTMLElement | null>(null);
  useWheelResize(bridge, stageElement, pointer.canResize);

  return (
    <div
      ref={setStageElement}
      className="flex h-full w-full select-none flex-col items-center justify-end"
      {...pointer.handlers}
    >
      {showBubble ? (
        <Bubble status={status} onOpen={bridge.openThread} bubbleRef={setBubbleElement} />
      ) : null}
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
      </div>
    </div>
  );
}

/** The face inside the orb, in CSS pixels. */
const ORB_AVATAR = 50;
/** The room the orb's body, its edge and glow take on the 80 pixel window. */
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

/** A pack's own orb strip: one still image per status, nothing to animate. */
function OrbStripAvatar({
  pack,
  status,
  orbUrl,
}: {
  readonly pack: PetPackPayload;
  readonly status: PetStatus;
  readonly orbUrl: string;
}) {
  const orb = pack.manifest.orb;
  if (orb === undefined) return null;
  const index = Math.max(
    0,
    orb.states.indexOf(status.resident) >= 0
      ? orb.states.indexOf(status.resident)
      : orb.states.indexOf("idle"),
  );
  const [width, height] = orb.cell;
  return (
    <div
      className="rounded-full"
      style={{
        width: ORB_AVATAR,
        height: ORB_AVATAR,
        backgroundImage: `url(${orbUrl})`,
        backgroundSize: `${width * orb.states.length * (ORB_AVATAR / width)}px ${ORB_AVATAR * (height / width)}px`,
        backgroundPosition: `${-index * ORB_AVATAR}px center`,
        backgroundRepeat: "no-repeat",
        imageRendering: pack.manifest.atlas.pixelArt ? "pixelated" : "auto",
      }}
    />
  );
}

/**
 * The head of the pet's pose for the current status, cropped to a circle, drawn on a canvas at the
 * display's own pixel density. It rests on the first frame and now and then plays its row once
 * (see OrbLife), which is what makes it blink; every frame is a drawImage from a timer, so a
 * resting orb costs one timer and no redraws.
 */
function OrbSheetAvatar({
  pack,
  status,
  reducedMotion,
}: {
  readonly pack: PetPackPayload;
  readonly status: PetStatus;
  readonly reducedMotion: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [life, setLife] = useState<OrbLife | null>(null);
  const sheetUrl = useObjectUrl(pack.spritesheet, mimeOf(pack.manifest.atlas.image));
  const ratio = useSyncExternalStore(subscribeDevicePixelRatio, readDevicePixelRatio);
  const [cellWidth, cellHeight] = pack.manifest.atlas.cell;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- builds the orb's canvas player once the sheet image has loaded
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
      const states = resolvePetStates(pack.manifest);
      // One square for the whole pack, measured on the pet's resting frame: every frame the orb
      // plays is cropped the same way, so the head stays put.
      const measure = document.createElement("canvas");
      measure.width = cellWidth;
      measure.height = cellHeight;
      const measureContext = measure.getContext("2d", { willReadFrequently: true });
      if (measureContext === null) return;
      measureContext.drawImage(
        image,
        0,
        states.idle.row * cellHeight,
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
      const cell = { width: cellWidth, height: cellHeight };
      const drawFrame = (
        target: CanvasRenderingContext2D,
        out: number,
        { row, column }: { readonly row: number; readonly column: number },
      ) => {
        target.clearRect(0, 0, out, out);
        const rects = orbDrawRects(crop, cell, out);
        if (rects === null) return;
        target.drawImage(
          image,
          column * cellWidth + rects.sx,
          row * cellHeight + rects.sy,
          rects.sw,
          rects.sh,
          rects.dx,
          rects.dy,
          rects.dw,
          rects.dh,
        );
      };
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      // What the orb would show of a frame, at the sheet's own resolution, for telling frames apart.
      const probeSide = Math.max(1, Math.round(crop.size));
      const probe = document.createElement("canvas");
      probe.width = probeSide;
      probe.height = probeSide;
      const probeContext = probe.getContext("2d", { willReadFrequently: true });
      const pixelsOf = (row: number, column: number) => {
        if (probeContext === null) return null;
        drawFrame(probeContext, probeSide, { row, column });
        return probeContext.getImageData(0, 0, probeSide, probeSide).data;
      };
      setLife(
        new OrbLife(
          {
            draw: (frame) => drawFrame(context, side, frame),
            setTimer: (run, ms) => {
              const handle = setTimeout(run, ms);
              return () => clearTimeout(handle);
            },
            random: () => Math.random(),
            sameFrame: (row, left, right) => {
              const first = pixelsOf(row, left);
              const second = pixelsOf(row, right);
              if (first === null || second === null || first.length !== second.length) return false;
              for (let index = 0; index < first.length; index += 1) {
                if (first[index] !== second[index]) return false;
              }
              return true;
            },
          },
          states,
        ),
      );
    };
    image.src = sheetUrl;
    return () => {
      cancelled = true;
      setLife(null);
    };
  }, [sheetUrl, pack.manifest, cellWidth, cellHeight, ratio]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the orb is only mounted while it is on screen, so its timers run exactly that long
  useEffect(() => {
    if (life === null) return;
    life.setStill(reducedMotion);
    life.start();
    return () => life.stop();
  }, [life, reducedMotion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the orb shows the row of whatever state the threads put the pet in
  useEffect(() => life?.setState(status.resident), [life, status.resident]);

  return (
    <canvas
      ref={canvasRef}
      className="block rounded-full"
      style={{ width: ORB_AVATAR, height: ORB_AVATAR }}
    />
  );
}

function OrbAvatar({
  pack,
  status,
}: {
  readonly pack: PetPackPayload;
  readonly status: PetStatus;
}) {
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, readReducedMotion);
  const orb = pack.manifest.orb;
  const orbUrl = useObjectUrl(pack.orb, orb ? mimeOf(orb.image) : "image/webp");
  if (orb !== undefined) {
    return orbUrl === null ? (
      <div style={{ width: ORB_AVATAR, height: ORB_AVATAR }} />
    ) : (
      <OrbStripAvatar pack={pack} status={status} orbUrl={orbUrl} />
    );
  }
  return <OrbSheetAvatar pack={pack} status={status} reducedMotion={reducedMotion} />;
}

/**
 * The orb's body. A status shows as a thin edge in its colour with a faint glow, so it reads on
 * a light or a dark desktop without the weight of a thick hoop; resting, it is plain.
 */
function OrbBody({ pack, status }: { readonly pack: PetPackPayload; readonly status: PetStatus }) {
  const color = STATUS_COLOR[status.resident];
  const active = status.resident !== "idle";
  const rest = "0 1px 2px rgb(0 0 0 / 0.12), 0 4px 14px rgb(0 0 0 / 0.16)";
  return (
    <div
      className="relative flex shrink-0 items-center justify-center"
      style={{ width: ORB_BOX, height: ORB_BOX }}
    >
      <div
        className="flex items-center justify-center rounded-full border border-border bg-popover"
        style={{
          width: ORB_BOX - 6,
          height: ORB_BOX - 6,
          borderWidth: 1.5,
          borderColor: active ? mix(color, 72) : undefined,
          boxShadow: active ? `0 0 11px 1px ${mix(color, 30)}, ${rest}` : rest,
        }}
      >
        <OrbAvatar pack={pack} status={status} />
      </div>
      <PetBadge status={status} className="-top-0.5 -right-0.5 ring-2 ring-popover" />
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

  const openEntry = (entry: PetThreadEntry) => {
    setListOpen(false);
    bridge.openThread(entry);
  };
  const pointer = usePetPointer({
    bridge,
    isHit: (event) => (event.target as Element).closest("[data-pet-hit]") !== null,
    onClick: () => setListOpen((open) => !open),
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

  const showBubble = pointer.hovering && !listOpen && status.top !== null && !state.dragging;
  // The window always has room for a bubble or the list, so nothing here reports a size: a window
  // that resized while pointed at would paint the orb in the wrong place for a frame.
  const { h, v } = state.orbCorner;
  const inset = state.docked ? ORB_WINDOW_SIZE.width / 2 : 0;
  const spacing = v === "bottom" ? "mb-1.5" : "mt-1.5";
  const side = (
    <div style={h === "left" ? { marginLeft: inset } : { marginRight: inset }}>
      {listOpen ? (
        <OrbList status={status} onOpen={openEntry} listRef={null} spacing={spacing} />
      ) : showBubble ? (
        <Bubble status={status} onOpen={openEntry} bubbleRef={null} spacing={spacing} />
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
          <OrbBody pack={pack} status={status} />
        </div>
      </div>
      {v === "top" ? side : null}
    </div>
  );
}
