import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { THEME_BACKGROUND_VEIL_VARIABLE, themeBackgroundVeil } from "@t3tools/shared/forkThemeLook"; // fork: theme look
import {
  renderBlurredBackground,
  type BlurredBackground,
  type BlurSpace,
} from "./fork/themeStudio/backgroundBlur"; // fork: theme look

import { appAtomRegistry, subscribeAtomChanges } from "./rpc/atomRegistry";
import { assetEnvironment } from "./state/assets";
import { localEnvironmentIdAtom } from "./state/primaryEnvironment";
import { themeServerEnvironmentThemesAtom } from "./state/server";
import { environmentSession } from "./state/session";
import { getCustomThemes } from "./themePalette";

const THEME_BACKGROUND_VARIABLE = "--theme-background-image";
const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];

// fork: a blurred copy of the image is made once and shown as a plain picture; see backgroundBlur.ts.
export type BackgroundBlur = { readonly px: number; readonly space: BlurSpace };
type DisplaySize = { readonly width: number; readonly height: number };
const NATURAL_SIZE_VARIABLE = "--theme-background-natural";
const NO_BLUR: BackgroundBlur = { px: 0, space: "view" };
let shownKey: string | null = null;
let loading: AbortController | null = null;
let objectUrl: string | null = null;
// The editor's draft preview replaces the root's theme id, so retries track this instead.
let requested: {
  themeId: string | undefined;
  hash: string | undefined;
  blur: BackgroundBlur; // fork: theme look
} = {
  themeId: undefined,
  hash: undefined,
  blur: NO_BLUR,
};
// fork: the last image downloaded. A preview that is left again must not download a large image twice.
let lastLoaded: { key: string; image: Blob } | null = null;

/** A slider drag changes the blur many times a second; only where it rests is rendered. */
const BLUR_DEBOUNCE_MS = 200;
let shownImageKey: string | null = null;
let blurTimer: ReturnType<typeof setTimeout> | null = null;
let lastBlurred: { key: string; result: BlurredBackground } | null = null;

async function blurredBackground(displayKey: string, image: Blob, blur: BackgroundBlur) {
  if (lastBlurred?.key === displayKey) return lastBlurred.result;
  const result = await renderBlurredBackground(
    image,
    blur.px,
    blur.space,
    undefined,
    () => shownKey !== displayKey,
  );
  if (result !== null) lastBlurred = { key: displayKey, result };
  return result;
}

/**
 * The picture is decoded before it replaces the one on screen, so there is no empty frame between
 * them. A picture that stopped being wanted while it decoded is dropped.
 */
async function reveal(displayKey: string, image: Blob, displaySize: DisplaySize | null) {
  const url = URL.createObjectURL(image);
  if (typeof Image !== "undefined") {
    const probe = new Image();
    probe.src = url;
    await probe.decode().catch(() => undefined);
  }
  if (shownKey !== displayKey) {
    URL.revokeObjectURL(url);
    return;
  }
  show(url, displaySize);
}

/** Shows `image` at `blur`. Only the picture still wanted (`shownKey`) is ever shown. */
function present(displayKey: string, image: Blob, blur: BackgroundBlur, debounce: boolean): void {
  if (blur.px === 0) {
    void reveal(displayKey, image, null);
    return;
  }
  const render = () => {
    blurTimer = null;
    blurredBackground(displayKey, image, blur).then(
      (rendered) =>
        rendered === null ? undefined : reveal(displayKey, rendered.blob, rendered.displaySize),
      // No canvas to blur on, or the picture was dropped meanwhile: the sharp one is better than none.
      () => (shownKey === displayKey ? reveal(displayKey, image, null) : undefined),
    );
  };
  if (debounce) blurTimer = setTimeout(render, BLUR_DEBOUNCE_MS);
  else render();
}

// fork: the image under a veil of the theme's background color (the look's backgroundOpacity).
// The gradient layer has no size, so it fills the box the image is painted on. The veil uses the
// root's --background, so a child that redefines it is not followed; transparent areas of an image
// show the page color and look a little darker than set.
function backgroundLayers(url: string): string {
  const veil = `var(${THEME_BACKGROUND_VEIL_VARIABLE}, ${themeBackgroundVeil()})`;
  return `linear-gradient(${veil}, ${veil}), url("${url}")`;
}

function show(nextUrl: string | null, displaySize: DisplaySize | null = null): void {
  const root = document.documentElement;
  if (nextUrl === null) root.style.removeProperty(THEME_BACKGROUND_VARIABLE);
  else root.style.setProperty(THEME_BACKGROUND_VARIABLE, backgroundLayers(nextUrl)); // fork: theme look
  // fork: a blurred copy made smaller than the picture is still shown at the picture's own size
  if (displaySize === null) root.style.removeProperty(NATURAL_SIZE_VARIABLE);
  else
    root.style.setProperty(NATURAL_SIZE_VARIABLE, `${displaySize.width}px ${displaySize.height}px`);
  if (nextUrl === null) delete root.dataset.themeBackground; // fork: theme look
  else root.dataset.themeBackground = ""; // fork: theme look
  if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
  objectUrl = nextUrl;
}

async function loadBackground(
  environmentId: EnvironmentId,
  resource: AssetResource, // fork: a stored image is asked for by its hash
  signal: AbortSignal,
): Promise<Blob | null> {
  const minted = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId,
      input: { resource },
    }),
    { label: "theme background", reportFailure: false, refresh: true, signal },
  );
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (minted._tag !== "Success" || connection._tag === "None") return null;
  const url = resolveAssetUrl(connection.value.httpBaseUrl, minted.value.relativeUrl);
  if (url === null) return null;
  const response = await fetch(url, { signal });
  if (!response.ok) return null;
  const image = await response.blob();
  return image.type.startsWith("image/") ? image : null;
}

/** fork: the picture published beside a theme, so the studio can store it for the theme's copy. */
export async function loadPublishedThemeBackground(
  themeId: string,
  signal: AbortSignal,
): Promise<Blob | null> {
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (environmentId === null) return null;
  return loadBackground(environmentId, { _tag: "environment-theme-background", themeId }, signal);
}

const storedKey = (environmentId: EnvironmentId, hash: string) =>
  JSON.stringify([environmentId, "stored", hash]);

/**
 * fork: the picture shown for the theme published as `themeId` is now also the stored picture
 * `hash`, because the server kept it. What is loaded and shown is renamed, so it is neither
 * downloaded again nor replaced on screen.
 */
export function handOverLoadedBackground(themeId: string, hash: string): void {
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  const revision = appAtomRegistry
    .get(themeServerEnvironmentThemesAtom)
    ?.find((theme) => theme.id === themeId)?.background;
  if (environmentId === null || revision === undefined) return;
  const from = JSON.stringify([environmentId, themeId, revision]);
  const to = storedKey(environmentId, hash);
  const rename = (key: string) => (key.startsWith(from) ? to + key.slice(from.length) : key);
  if (lastLoaded?.key === from) lastLoaded = { key: to, image: lastLoaded.image };
  if (lastBlurred !== null) lastBlurred = { ...lastBlurred, key: rename(lastBlurred.key) };
  if (shownKey !== null) shownKey = rename(shownKey);
  if (shownImageKey === from) shownImageKey = to;
}

/** fork: the picture the theme studio stored under `hash`, for its thumbnail. */
export async function loadStoredThemeBackground(
  hash: string,
  signal: AbortSignal,
): Promise<Blob | null> {
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (environmentId === null) return null;
  const key = storedKey(environmentId, hash);
  if (lastLoaded?.key === key) return lastLoaded.image;
  const image = await loadBackground(
    environmentId,
    { _tag: "theme-background-image", hash },
    signal,
  );
  if (image !== null) lastLoaded = { key, image };
  return image;
}

/**
 * Sets `--theme-background-image` to the image the theme asks for, or clears it. A look's stored
 * image (`hash`) wins over the image published beside `themeId`.
 * The image is copied into a blob URL once per revision, so the signed URL may expire.
 */
export function applyThemeBackground(
  themeId: string | undefined,
  hash?: string,
  blur: BackgroundBlur = NO_BLUR, // fork: theme look
): void {
  if (typeof document === "undefined") return;
  requested = { themeId, hash, blur };
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  // A saved theme wins its id over a published one, so the published image is not its.
  const revision =
    hash !== undefined
      ? hash
      : themeId === undefined || getCustomThemes().some((theme) => theme.id === themeId)
        ? undefined
        : appAtomRegistry
            .get(themeServerEnvironmentThemesAtom)
            ?.find((theme) => theme.id === themeId)?.background;
  const key =
    environmentId === null || revision === undefined
      ? null
      : hash !== undefined
        ? storedKey(environmentId, hash)
        : JSON.stringify([environmentId, themeId, revision]);
  const displayKey = key === null ? null : `${key}|${blur.px}|${blur.space}`; // fork: theme look
  if (displayKey === shownKey) return;
  // fork: only the blur changed, so the picture on screen stays until the new blur is ready
  const sameImage = key !== null && key === shownImageKey && objectUrl !== null;
  shownKey = displayKey;
  shownImageKey = key;
  if (blurTimer !== null) clearTimeout(blurTimer);
  blurTimer = null;
  loading?.abort();
  loading = null;
  // The previous image must not show under the next theme while it loads.
  if (!sameImage) show(null);
  const resource: AssetResource | null =
    hash !== undefined
      ? { _tag: "theme-background-image", hash }
      : themeId === undefined
        ? null
        : { _tag: "environment-theme-background", themeId };
  if (environmentId === null || key === null || displayKey === null || resource === null) return;
  if (lastLoaded?.key === key) {
    present(displayKey, lastLoaded.image, blur, sameImage);
    return;
  }
  const controller = new AbortController();
  loading = controller;
  let retries = 0;
  const failed = () => {
    if (controller.signal.aborted) return;
    const delay = RETRY_DELAYS_MS[retries++];
    if (delay !== undefined) {
      // Transient HTTP failures may never produce a browser online event.
      const timer = setTimeout(load, delay);
      controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      return;
    }
    loading = null;
    // Lets the next repaint or `online` event try again.
    shownKey = null;
    shownImageKey = null; // fork: theme look
  };
  const load = () => {
    loadBackground(environmentId, resource, controller.signal).then((image) => {
      if (controller.signal.aborted) return;
      if (image === null) failed();
      else {
        loading = null;
        lastLoaded = { key, image };
        present(displayKey, image, blur, false); // fork: theme look
      }
    }, failed);
  };
  load();
}

/**
 * A new image revision does not change the palette, so it does not repaint the theme.
 * Coming back online retries a download that failed; a shown image is left alone.
 */
export function startThemeBackground(): () => void {
  const reapply = () => applyThemeBackground(requested.themeId, requested.hash, requested.blur);
  const unsubscribe = subscribeAtomChanges(themeServerEnvironmentThemesAtom, reapply);
  window.addEventListener("online", reapply);
  return () => {
    unsubscribe();
    window.removeEventListener("online", reapply);
    loading?.abort();
    loading = null;
    shownKey = null;
    shownImageKey = null; // fork: theme look
    lastLoaded = null;
    lastBlurred = null; // fork: theme look
    if (blurTimer !== null) clearTimeout(blurTimer); // fork: theme look
    blurTimer = null; // fork: theme look
    show(null);
  };
}
