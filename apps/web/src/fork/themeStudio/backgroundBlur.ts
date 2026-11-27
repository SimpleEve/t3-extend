// fork: blurs a theme's background image once, on a canvas, and hands back a new image. The page then
// paints a plain picture: a CSS `filter: blur()` on a full-window fixed layer would be re-composited
// on every frame.

/** The picture is never worked on larger than this, which bounds the canvas memory. */
const MAX_SIDE = 4096;
/** A blur of N px is what N px looks like on a window this wide. */
const VIEW_WIDTH = 1440;
const MEASURE_NAME = "theme-background-blur";

type Ctx = {
  filter?: string;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: "low" | "medium" | "high";
  drawImage: (image: unknown, ...rest: number[]) => void;
};

export type BlurSurface = {
  readonly ctx: Ctx;
  /** What `drawImage` takes. */
  readonly source: unknown;
  toBlob: (type: string, quality: number) => Promise<Blob>;
  /** Gives the pixel memory back. */
  free: () => void;
};

export type BlurEnvironment = {
  decode: (image: Blob) => Promise<{
    readonly width: number;
    readonly height: number;
    readonly source: unknown;
    close: () => void;
  }>;
  surface: (width: number, height: number) => BlurSurface;
};

export type BlurSpace = "view" | "image";

function hasCanvasFilter(env: BlurEnvironment): boolean {
  const probe = env.surface(1, 1);
  const supported = typeof probe.ctx.filter === "string";
  probe.free();
  return supported;
}

function browserSurface(width: number, height: number): BlurSurface {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("No 2d canvas.");
    return {
      ctx: ctx as unknown as Ctx,
      source: canvas,
      toBlob: (type, quality) => canvas.convertToBlob({ type, quality }),
      free: () => {
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("No 2d canvas.");
  return {
    ctx: ctx as unknown as Ctx,
    source: canvas,
    toBlob: (type, quality) =>
      new Promise((resolve, reject) =>
        canvas.toBlob(
          (blob) =>
            blob === null ? reject(new Error("The canvas gave no image.")) : resolve(blob),
          type,
          quality,
        ),
      ),
    free: () => {
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

export const browserBlurEnvironment: BlurEnvironment = {
  decode: async (image) => {
    const bitmap = await createImageBitmap(image);
    return {
      width: bitmap.width,
      height: bitmap.height,
      source: bitmap,
      close: () => bitmap.close(),
    };
  },
  surface: browserSurface,
};

/**
 * `blur` px as seen at a 1440 px wide window for fitted pictures, or in the picture's own pixels
 * for ones shown at their own size. The picture's edge is extended before blurring, so it does not
 * fade to transparent (dark) at the borders.
 */
export async function renderBlurredBackground(
  image: Blob,
  blur: number,
  space: BlurSpace,
  env: BlurEnvironment = browserBlurEnvironment,
): Promise<Blob> {
  const started = performance.now();
  const decoded = await env.decode(image);
  const surfaces: BlurSurface[] = [];
  const make = (width: number, height: number) => {
    const surface = env.surface(width, height);
    surfaces.push(surface);
    return surface;
  };
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(decoded.width, decoded.height));
    const w = Math.max(1, Math.round(decoded.width * scale));
    const h = Math.max(1, Math.round(decoded.height * scale));
    const radius = Math.max(0.5, space === "view" ? (blur * w) / VIEW_WIDTH : blur * scale);
    const out = make(w, h);
    out.ctx.imageSmoothingEnabled = true;
    out.ctx.imageSmoothingQuality = "high";

    const filtered = hasCanvasFilter(env);
    if (filtered) {
      const margin = Math.ceil(radius * 3);
      const padded = make(w + 2 * margin, h + 2 * margin);
      const dw = decoded.width;
      const dh = decoded.height;
      const draw = padded.ctx.drawImage.bind(padded.ctx);
      const src = decoded.source;
      draw(src, 0, 0, dw, dh, margin, margin, w, h);
      // Each border pixel is stretched outward, so the blur has something to average with.
      draw(src, 0, 0, 1, dh, 0, margin, margin, h);
      draw(src, dw - 1, 0, 1, dh, margin + w, margin, margin, h);
      draw(src, 0, 0, dw, 1, margin, 0, w, margin);
      draw(src, 0, dh - 1, dw, 1, margin, margin + h, w, margin);
      draw(src, 0, 0, 1, 1, 0, 0, margin, margin);
      draw(src, dw - 1, 0, 1, 1, margin + w, 0, margin, margin);
      draw(src, 0, dh - 1, 1, 1, 0, margin + h, margin, margin);
      draw(src, dw - 1, dh - 1, 1, 1, margin + w, margin + h, margin, margin);
      const blurred = make(w + 2 * margin, h + 2 * margin);
      blurred.ctx.filter = `blur(${radius}px)`;
      blurred.ctx.drawImage(padded.source, 0, 0);
      out.ctx.drawImage(blurred.source, margin, margin, w, h, 0, 0, w, h);
    } else {
      // No canvas filter (older Safari): shrinking and stretching back smooths about as well.
      const factor = Math.max(1, Math.round(radius * 1.2));
      const sw = Math.max(1, Math.round(w / factor));
      const sh = Math.max(1, Math.round(h / factor));
      const small = make(sw, sh);
      small.ctx.imageSmoothingEnabled = true;
      small.ctx.imageSmoothingQuality = "high";
      small.ctx.drawImage(decoded.source, 0, 0, decoded.width, decoded.height, 0, 0, sw, sh);
      out.ctx.drawImage(small.source, 0, 0, sw, sh, 0, 0, w, h);
    }

    const result = await out.toBlob("image/webp", 0.92);
    if (typeof performance.measure === "function") {
      performance.measure(MEASURE_NAME, {
        start: started,
        end: performance.now(),
        detail: { blur, space, width: w, height: h, filter: filtered },
      });
    }
    return result;
  } finally {
    decoded.close();
    for (const surface of surfaces) surface.free();
  }
}
