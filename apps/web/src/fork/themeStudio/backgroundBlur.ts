// fork: blurs a theme's background image once, on a canvas, and hands back a new image. The page then
// paints a plain picture: a CSS `filter: blur()` on a full-window fixed layer would be re-composited
// on every frame.

/** The picture is never worked on larger than this, which bounds the canvas memory. */
const MAX_SIDE = 4096;
/** A blur of N px is what N px looks like on a window this wide. */
const VIEW_WIDTH = 1440;
/** A blur wider than this many canvas pixels is done on a smaller canvas and stretched back. */
const MAX_CANVAS_RADIUS = 8;
const MEASURE_NAME = "theme-background-blur";

type Ctx = {
  filter?: string;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: "low" | "medium" | "high";
  drawImage: (image: unknown, ...rest: number[]) => void;
  getImageData?: (
    x: number,
    y: number,
    width: number,
    height: number,
  ) => { data: ArrayLike<number> };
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
  /** The picture's size from its header, without decoding it; null when the header says nothing. */
  size: (image: Blob) => Promise<{ readonly width: number; readonly height: number } | null>;
  /** Decodes at the given size when there is one, so a large picture is never held at full size. */
  decode: (
    image: Blob,
    size?: { readonly width: number; readonly height: number },
  ) => Promise<{
    readonly width: number;
    readonly height: number;
    readonly source: unknown;
    close: () => void;
  }>;
  surface: (width: number, height: number) => BlurSurface;
  viewport: () => { readonly width: number; readonly height: number; readonly ratio: number };
};

export type BlurSpace = "view" | "image";

export type BlurredBackground = {
  readonly blob: Blob;
  /** Set when the picture was made smaller than it is and has to be shown at its own size. */
  readonly displaySize: { readonly width: number; readonly height: number } | null;
};

const u16 = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u32 = (b: Uint8Array, at: number) => u16(b, at) * 65536 + u16(b, at + 2);
const le24 = (b: Uint8Array, at: number) =>
  (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16);
const ascii = (b: Uint8Array, at: number, text: string) =>
  [...text].every((char, index) => b[at + index] === char.charCodeAt(0));

/**
 * The EXIF orientation (1 to 8) in a JPEG's APP1 segment, which starts at `at`; 1 when there is none or
 * the block is not a well-formed one. Everything read stays inside the segment.
 */
function exifOrientation(b: Uint8Array, at: number): number {
  const end = at + 2 + u16(b, at + 2);
  const tiff = at + 10;
  if (!ascii(b, at + 4, "Exif") || b[at + 8] !== 0 || b[at + 9] !== 0) return 1;
  const little = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
  if (!little && !(b[tiff] === 0x4d && b[tiff + 1] === 0x4d)) return 1;
  const u16e = (offset: number) =>
    little ? (b[offset] ?? 0) | ((b[offset + 1] ?? 0) << 8) : u16(b, offset);
  if (u16e(tiff + 2) !== 42) return 1;
  const ifd = tiff + (little ? u16e(tiff + 4) + u16e(tiff + 6) * 65536 : u32(b, tiff + 4));
  if (ifd < tiff + 8 || ifd + 2 > end) return 1;
  const count = u16e(ifd);
  for (let entry = 0; entry < count; entry += 1) {
    const base = ifd + 2 + entry * 12;
    if (base + 12 > end) return 1;
    if (u16e(base) === 0x0112) {
      const value = u16e(base + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/**
 * Reads the size out of a PNG, JPEG or WebP header; null for anything else or a header cut short.
 * A JPEG turned by its EXIF orientation (5 to 8) reports the size it is shown at, which is the size a
 * browser decodes it to.
 */
export function readImageSize(bytes: Uint8Array): { width: number; height: number } | null {
  // PNG: the IHDR chunk follows the signature.
  if (bytes[0] === 0x89 && ascii(bytes, 1, "PNG") && bytes.length >= 24) {
    return { width: u32(bytes, 16), height: u32(bytes, 20) };
  }
  // WebP: a RIFF container around a VP8 (lossy), VP8L (lossless) or VP8X (extended) chunk.
  if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP")) {
    if (ascii(bytes, 12, "VP8X") && bytes.length >= 30) {
      return { width: le24(bytes, 24) + 1, height: le24(bytes, 27) + 1 };
    }
    if (ascii(bytes, 12, "VP8L") && bytes.length >= 25) {
      const bits =
        (bytes[21] ?? 0) |
        ((bytes[22] ?? 0) << 8) |
        ((bytes[23] ?? 0) << 16) |
        ((bytes[24] ?? 0) << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (ascii(bytes, 12, "VP8 ") && bytes.length >= 30) {
      return {
        width: ((bytes[26] ?? 0) | ((bytes[27] ?? 0) << 8)) & 0x3fff,
        height: ((bytes[28] ?? 0) | ((bytes[29] ?? 0) << 8)) & 0x3fff,
      };
    }
    return null;
  }
  // JPEG: walk the segments to the first start-of-frame marker.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    let orientation = 1;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1] ?? 0;
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        const width = u16(bytes, at + 7);
        const height = u16(bytes, at + 5);
        return orientation >= 5 ? { width: height, height: width } : { width, height };
      }
      if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(bytes, at);
      at += 2 + u16(bytes, at + 2);
    }
  }
  return null;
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
  // A header is a few hundred bytes in front; a JPEG with a large EXIF block needs more.
  size: async (image) => readImageSize(new Uint8Array(await image.slice(0, 262_144).arrayBuffer())),
  decode: async (image, size) => {
    const bitmap = await (size === undefined
      ? createImageBitmap(image)
      : createImageBitmap(image, {
          resizeWidth: size.width,
          resizeHeight: size.height,
          resizeQuality: "high",
        }));
    return {
      width: bitmap.width,
      height: bitmap.height,
      source: bitmap,
      close: () => bitmap.close(),
    };
  },
  surface: browserSurface,
  viewport: () => ({
    width: window.innerWidth,
    height: window.innerHeight,
    ratio: window.devicePixelRatio || 1,
  }),
};

function hasCanvasFilter(env: BlurEnvironment): boolean {
  const probe = env.surface(1, 1);
  const supported = typeof probe.ctx.filter === "string";
  probe.free();
  return supported;
}

/** Whether any part of the picture is see-through, looked for on a small copy that averages it. */
function hasTransparency(env: BlurEnvironment, picture: BlurSurface): boolean {
  const sample = env.surface(32, 32);
  try {
    sample.ctx.imageSmoothingEnabled = true;
    sample.ctx.imageSmoothingQuality = "high";
    sample.ctx.drawImage(picture.source, 0, 0, 32, 32);
    const data = sample.ctx.getImageData?.(0, 0, 32, 32)?.data;
    if (data === undefined) return true;
    for (let index = 3; index < data.length; index += 4)
      if ((data[index] ?? 255) < 255) return true;
    return false;
  } finally {
    sample.free();
  }
}

/** WebP keeps transparency and stays small. A browser that cannot encode it hands back a PNG instead. */
async function encode(env: BlurEnvironment, picture: BlurSurface): Promise<Blob> {
  const webp = await picture.toBlob("image/webp", 0.92);
  if (webp.type === "image/webp") return webp;
  return hasTransparency(env, picture) ? webp : picture.toBlob("image/jpeg", 0.92);
}

/**
 * `blur` px is as seen on a 1440 px window, or in the picture's own pixels for one shown at its own
 * size. The picture is decoded straight to about the size it needs, so a large one is never held
 * whole. Null when `isStale` says the picture is no longer wanted once decoded.
 */
export async function renderBlurredBackground(
  image: Blob,
  blur: number,
  space: BlurSpace,
  env: BlurEnvironment = browserBlurEnvironment,
  isStale: () => boolean = () => false,
): Promise<BlurredBackground | null> {
  const started = performance.now();
  const header = await env.size(image);
  // Without a header size the picture is decoded whole, once, to learn it.
  const whole = header === null ? await env.decode(image) : null;
  const natural = header ?? { width: whole?.width ?? 1, height: whole?.height ?? 1 };

  let target: { width: number; height: number };
  if (space === "view") {
    const view = env.viewport();
    const needed = Math.ceil(
      Math.max(view.width, (view.height * natural.width) / natural.height) * view.ratio,
    );
    const width = Math.max(1, Math.min(natural.width, needed, MAX_SIDE));
    target = { width, height: Math.max(1, Math.round((natural.height * width) / natural.width)) };
  } else {
    const fraction = Math.min(1, MAX_SIDE / Math.max(natural.width, natural.height));
    target = {
      width: Math.max(1, Math.round(natural.width * fraction)),
      height: Math.max(1, Math.round(natural.height * fraction)),
    };
  }
  // The radius in target pixels, then the smaller canvas a wide blur can be done on.
  const targetRadius = Math.max(
    0.5,
    space === "view" ? (blur * target.width) / VIEW_WIDTH : (blur * target.width) / natural.width,
  );
  const shrink = Math.max(1, Math.floor(targetRadius / MAX_CANVAS_RADIUS));
  const work = {
    width: Math.max(1, Math.round(target.width / shrink)),
    height: Math.max(1, Math.round(target.height / shrink)),
  };
  const radius = Math.max(0.5, targetRadius / shrink);

  const surfaces: BlurSurface[] = [];
  const make = (width: number, height: number) => {
    const surface = env.surface(width, height);
    surfaces.push(surface);
    return surface;
  };
  let decoded = whole;
  try {
    decoded ??= await env.decode(
      image,
      work.width === natural.width && work.height === natural.height ? undefined : work,
    );
    if (isStale()) return null;
    const source = decoded.source;
    const sw = decoded.width;
    const sh = decoded.height;
    const w = work.width;
    const h = work.height;

    const out = make(w, h);
    out.ctx.imageSmoothingEnabled = true;
    out.ctx.imageSmoothingQuality = "high";
    const filtered = hasCanvasFilter(env);
    if (filtered) {
      const margin = Math.ceil(radius * 3);
      const padded = make(w + 2 * margin, h + 2 * margin);
      const draw = padded.ctx.drawImage.bind(padded.ctx);
      draw(source, 0, 0, sw, sh, margin, margin, w, h);
      // Each border pixel is stretched outward, so the blur has something to average with.
      draw(source, 0, 0, 1, sh, 0, margin, margin, h);
      draw(source, sw - 1, 0, 1, sh, margin + w, margin, margin, h);
      draw(source, 0, 0, sw, 1, margin, 0, w, margin);
      draw(source, 0, sh - 1, sw, 1, margin, margin + h, w, margin);
      draw(source, 0, 0, 1, 1, 0, 0, margin, margin);
      draw(source, sw - 1, 0, 1, 1, margin + w, 0, margin, margin);
      draw(source, 0, sh - 1, 1, 1, 0, margin + h, margin, margin);
      draw(source, sw - 1, sh - 1, 1, 1, margin + w, margin + h, margin, margin);
      const blurred = make(w + 2 * margin, h + 2 * margin);
      blurred.ctx.filter = `blur(${radius}px)`;
      blurred.ctx.drawImage(padded.source, 0, 0);
      out.ctx.drawImage(blurred.source, margin, margin, w, h, 0, 0, w, h);
    } else {
      // No canvas filter (older Safari): shrinking and stretching back smooths about as well.
      const factor = Math.max(1, Math.round(radius * 1.2));
      const smallWidth = Math.max(1, Math.round(w / factor));
      const smallHeight = Math.max(1, Math.round(h / factor));
      const small = make(smallWidth, smallHeight);
      small.ctx.imageSmoothingEnabled = true;
      small.ctx.imageSmoothingQuality = "high";
      small.ctx.drawImage(source, 0, 0, sw, sh, 0, 0, smallWidth, smallHeight);
      out.ctx.drawImage(small.source, 0, 0, smallWidth, smallHeight, 0, 0, w, h);
    }

    const blob = await encode(env, out);
    if (typeof performance.measure === "function") {
      performance.measure(MEASURE_NAME, {
        start: started,
        end: performance.now(),
        detail: { blur, space, width: w, height: h, naturalWidth: natural.width, filter: filtered },
      });
    }
    const smaller = w !== natural.width || h !== natural.height;
    return {
      blob,
      displaySize:
        space === "image" && smaller ? { width: natural.width, height: natural.height } : null,
    };
  } finally {
    decoded?.close();
    for (const surface of surfaces) surface.free();
  }
}
