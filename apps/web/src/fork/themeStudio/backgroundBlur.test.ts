import { describe, expect, it, vi } from "vite-plus/test";

import {
  readImageSize,
  renderBlurredBackground,
  type BlurEnvironment,
  type BlurSurface,
} from "./backgroundBlur";

// fork: the canvas steps of the blur, on a recording stand-in for the canvas.

type Recorded = {
  width: number;
  height: number;
  draws: number[][];
  ctx: { filter?: string; getImageData?: () => { data: number[] } };
  freed: boolean;
  blobTypes: string[];
};

function environment(options: {
  filter?: boolean;
  width: number;
  height: number;
  headerKnown?: boolean;
  view?: { width: number; height: number; ratio: number };
  /** The types toBlob answers with, per call. */
  encoded?: string[];
  alpha?: number;
}) {
  const surfaces: Recorded[] = [];
  const close = vi.fn();
  const decodes: Array<{ width: number; height: number } | undefined> = [];
  const encoded = [...(options.encoded ?? ["image/webp"])];
  const env: BlurEnvironment = {
    size: async () =>
      options.headerKnown === false ? null : { width: options.width, height: options.height },
    decode: async (_image, size) => {
      decodes.push(size);
      return {
        width: size?.width ?? options.width,
        height: size?.height ?? options.height,
        source: "decoded",
        close,
      };
    },
    viewport: () => options.view ?? { width: 1440, height: 900, ratio: 1 },
    surface: (width, height): BlurSurface => {
      const record: Recorded = {
        width,
        height,
        draws: [],
        ctx: {
          ...(options.filter === false ? {} : { filter: "none" }),
          getImageData: () => ({ data: [0, 0, 0, options.alpha ?? 255] }),
        },
        freed: false,
        blobTypes: [],
      };
      surfaces.push(record);
      const ctx = {
        ...record.ctx,
        imageSmoothingEnabled: false,
        imageSmoothingQuality: "low" as const,
        drawImage: (_image: unknown, ...rest: number[]) => {
          record.draws.push(rest);
        },
      };
      record.ctx = ctx;
      return {
        ctx: ctx as never,
        source: `surface-${surfaces.length}`,
        toBlob: async (type) => {
          record.blobTypes.push(type);
          return new Blob(["blurred"], { type: encoded.shift() ?? type });
        },
        free: () => {
          record.freed = true;
        },
      };
    },
  };
  return { env, surfaces, close, decodes };
}

const blurFilter = (surfaces: Recorded[]) =>
  surfaces.find((surface) => surface.ctx.filter?.startsWith("blur"))?.ctx.filter;

describe("renderBlurredBackground", () => {
  it("decodes straight to about the window's size, blurs a padded copy, crops it back, and gives every canvas back", async () => {
    // A 4000 px wide picture on a 1440 px window at 1x needs 1440 px, not 4000.
    const { env, surfaces, close, decodes } = environment({ width: 4000, height: 2500 });
    const result = await renderBlurredBackground(new Blob(["x"]), 8, "view", env);

    expect(result?.blob.type).toBe("image/webp");
    expect(result?.displaySize).toBeNull();
    expect(decodes).toEqual([{ width: 1440, height: 900 }]);
    // 8 px at a 1440 px window is 8 px on a 1440 px canvas; the margin is three radii.
    const [out, , padded, blurred] = surfaces;
    expect(out).toMatchObject({ width: 1440, height: 900 });
    expect(padded).toMatchObject({ width: 1440 + 48, height: 900 + 48 });
    expect(blurFilter(surfaces)).toBe("blur(8px)");
    expect(blurred?.draws).toEqual([[0, 0]]);
    // The picture, four stretched edges and four corners are drawn before blurring.
    expect(padded?.draws).toHaveLength(9);
    expect(padded?.draws[1]).toEqual([0, 0, 1, 900, 0, 24, 24, 900]);
    expect(out?.draws).toEqual([[24, 24, 1440, 900, 0, 0, 1440, 900]]);
    expect(surfaces.every((surface) => surface.freed)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("asks for more pixels on a denser screen, but never more than the picture has or 4096", async () => {
    const dense = environment({
      width: 6000,
      height: 4000,
      view: { width: 1440, height: 900, ratio: 2 },
    });
    await renderBlurredBackground(new Blob(["x"]), 4, "view", dense.env);
    expect(dense.decodes).toEqual([{ width: 2880, height: 1920 }]);

    const small = environment({ width: 800, height: 500 });
    await renderBlurredBackground(new Blob(["x"]), 4, "view", small.env);
    expect(small.decodes).toEqual([undefined]);

    const huge = environment({
      width: 6000,
      height: 4000,
      view: { width: 5000, height: 3000, ratio: 2 },
    });
    await renderBlurredBackground(new Blob(["x"]), 4, "view", huge.env);
    expect(huge.decodes[0]?.width).toBe(4096);
  });

  it("does a wide blur on a smaller canvas and stretches it back, so memory and time stay bounded", async () => {
    const { env, surfaces, decodes } = environment({
      width: 2880,
      height: 1800,
      view: { width: 1440, height: 900, ratio: 2 },
    });
    await renderBlurredBackground(new Blob(["x"]), 20, "view", env);
    // 20 px at 1440 is 40 px on 2880 canvas pixels: done on a canvas a fifth the size at 8 px.
    expect(decodes).toEqual([{ width: 576, height: 360 }]);
    expect(blurFilter(surfaces)).toBe("blur(8px)");
  });

  it("keeps the size of a picture shown at its own size, and says so when it had to be made smaller", async () => {
    const own = environment({ width: 2000, height: 1000 });
    const kept = await renderBlurredBackground(new Blob(["x"]), 5, "image", own.env);
    expect(blurFilter(own.surfaces)).toBe("blur(5px)");
    expect(kept?.displaySize).toBeNull();

    const big = environment({ width: 6000, height: 4000 });
    const shrunk = await renderBlurredBackground(new Blob(["x"]), 5, "image", big.env);
    expect(big.decodes).toEqual([{ width: 4096, height: 2731 }]);
    expect(shrunk?.displaySize).toEqual({ width: 6000, height: 4000 });
  });

  it("decodes the picture whole when its header cannot be read", async () => {
    const { env, decodes, surfaces } = environment({
      width: 1000,
      height: 500,
      headerKnown: false,
    });
    await renderBlurredBackground(new Blob(["x"]), 4, "view", env);
    expect(decodes).toEqual([undefined]);
    expect(surfaces.at(0)).toMatchObject({ width: 1000, height: 500 });
  });

  it("stops after decoding when the picture is no longer wanted, and still gives everything back", async () => {
    const { env, surfaces, close } = environment({ width: 2000, height: 1000 });
    await expect(
      renderBlurredBackground(new Blob(["x"]), 4, "view", env, () => true),
    ).resolves.toBeNull();
    expect(surfaces.every((surface) => surface.freed)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("shrinks and stretches back when the canvas has no filter", async () => {
    const { env, surfaces } = environment({ filter: false, width: 1440, height: 900 });
    await renderBlurredBackground(new Blob(["x"]), 10, "view", env);
    const [out, , small] = surfaces;
    expect(small?.width).toBeLessThan(200);
    expect(out?.draws).toEqual([[0, 0, small?.width, small?.height, 0, 0, 1440, 900]]);
    expect(surfaces.every((surface) => surface.freed)).toBe(true);
  });

  it("falls back to JPEG for a picture without transparency when WebP cannot be encoded, and keeps the PNG when it has some", async () => {
    // The browser answered the WebP request with a PNG.
    const opaque = environment({ width: 1000, height: 500, encoded: ["image/png", "image/jpeg"] });
    const jpeg = await renderBlurredBackground(new Blob(["x"]), 4, "view", opaque.env);
    expect(jpeg?.blob.type).toBe("image/jpeg");

    const see = environment({ width: 1000, height: 500, encoded: ["image/png"], alpha: 120 });
    const png = await renderBlurredBackground(new Blob(["x"]), 4, "view", see.env);
    expect(png?.blob.type).toBe("image/png");
  });

  it("gives the canvases back when drawing fails", async () => {
    const { env, surfaces, close } = environment({ width: 100, height: 100 });
    const failing: BlurEnvironment = {
      ...env,
      surface: (width, height) => ({
        ...env.surface(width, height),
        toBlob: async () => {
          throw new Error("no blob");
        },
      }),
    };
    await expect(renderBlurredBackground(new Blob(["x"]), 4, "view", failing)).rejects.toThrow(
      "no blob",
    );
    expect(surfaces.every((surface) => surface.freed)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("readImageSize", () => {
  const png = (width: number, height: number) => {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    new DataView(bytes.buffer).setUint32(16, width);
    new DataView(bytes.buffer).setUint32(20, height);
    return bytes;
  };
  const text = (value: string) => [...value].map((char) => char.charCodeAt(0));

  it("reads a PNG", () => {
    expect(readImageSize(png(6000, 4000))).toEqual({ width: 6000, height: 4000 });
  });

  it("reads the three WebP kinds", () => {
    const riff = (chunk: string, payload: number[]) =>
      Uint8Array.from([
        ...text("RIFF"),
        0,
        0,
        0,
        0,
        ...text("WEBP"),
        ...text(chunk),
        0,
        0,
        0,
        0,
        ...payload,
      ]);
    // VP8X stores width-1 and height-1 as 24-bit numbers after 4 flag bytes.
    const extended = riff("VP8X", [0, 0, 0, 0, 0xff, 0x0f, 0, 0x8f, 0x07, 0]);
    expect(readImageSize(extended)).toEqual({ width: 4096, height: 1936 });
    // VP8L packs both into 14 bits each after a signature byte.
    const bits = (3000 - 1) | ((2000 - 1) << 14);
    const lossless = riff("VP8L", [
      0x2f,
      bits & 0xff,
      (bits >> 8) & 0xff,
      (bits >> 16) & 0xff,
      (bits >>> 24) & 0xff,
    ]);
    expect(readImageSize(lossless)).toEqual({ width: 3000, height: 2000 });
    // VP8 (lossy) has a 3-byte frame tag, a start code, then 14-bit width and height.
    const lossy = riff("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 0x40, 0x06, 0xb0, 0x04]);
    expect(readImageSize(lossy)).toEqual({ width: 1600, height: 1200 });
  });

  describe("a JPEG with an EXIF orientation", () => {
    /** A JPEG whose APP1 segment carries one orientation entry, followed by a 6000 by 4000 frame header. */
    const jpegWithOrientation = (orientation: number, little: boolean) => {
      const word = (value: number) =>
        little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff];
      const long = (value: number) => (little ? [value, 0, 0, 0] : [0, 0, 0, value]);
      const tiff = [
        ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
        ...word(42),
        ...long(8),
        ...word(1),
        ...word(0x0112),
        ...word(3),
        ...long(1),
        ...word(orientation),
        0,
        0,
        ...long(0),
      ];
      const body = [...text("Exif"), 0, 0, ...tiff];
      return Uint8Array.from([
        0xff,
        0xd8,
        0xff,
        0xe1,
        (body.length + 2) >> 8,
        (body.length + 2) & 0xff,
        ...body,
        0xff,
        0xc0,
        0x00,
        0x11,
        0x08,
        0x0f,
        0xa0,
        0x17,
        0x70,
        0x03,
        ...new Array(9).fill(0),
      ]);
    };

    it.each([5, 6, 7, 8])("swaps the size for orientation %i", (orientation) => {
      expect(readImageSize(jpegWithOrientation(orientation, false))).toEqual({
        width: 4000,
        height: 6000,
      });
      expect(readImageSize(jpegWithOrientation(orientation, true))).toEqual({
        width: 4000,
        height: 6000,
      });
    });

    // The APP1 segment starts at byte 2: the Exif tag at 6, the TIFF header at 12 (byte order, 42, IFD offset).
    it.each([
      ["a wrong byte order mark", (b: Uint8Array) => (b[12] = 0x41)],
      ["a wrong magic number", (b: Uint8Array) => (b[15] = 43)],
      ["a missing Exif tag", (b: Uint8Array) => (b[8] = 0x76)],
      ["a nonzero byte after the Exif tag", (b: Uint8Array) => (b[11] = 1)],
      ["an IFD offset that points out of the segment", (b: Uint8Array) => (b[19] = 200)],
      ["an IFD offset that points into the header", (b: Uint8Array) => (b[19] = 2)],
    ])("does not swap the size for %s", (_name, damage) => {
      const jpeg = jpegWithOrientation(6, false);
      damage(jpeg);
      expect(readImageSize(jpeg)).toEqual({ width: 6000, height: 4000 });
    });

    it("reads the Exif block after an XMP block in front of it", () => {
      const exif = jpegWithOrientation(6, false).subarray(2);
      const xmpBody = [...text("http://ns.adobe.com/xap/1.0/"), 0, ...text("<x:xmpmeta/>")];
      const jpeg = Uint8Array.from([
        0xff,
        0xd8,
        0xff,
        0xe1,
        (xmpBody.length + 2) >> 8,
        (xmpBody.length + 2) & 0xff,
        ...xmpBody,
        ...exif,
      ]);
      expect(readImageSize(jpeg)).toEqual({ width: 4000, height: 6000 });
    });

    it.each([1, 2, 3, 4])("keeps the size for orientation %i", (orientation) => {
      expect(readImageSize(jpegWithOrientation(orientation, false))).toEqual({
        width: 6000,
        height: 4000,
      });
    });
  });

  it("walks past other JPEG segments to the frame header", () => {
    const jpeg = Uint8Array.from([
      0xff,
      0xd8,
      0xff,
      0xe1,
      0x00,
      0x08,
      0,
      0,
      0,
      0,
      0,
      0, // an EXIF-like segment of 8 bytes
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x0f,
      0xa0,
      0x17,
      0x70,
      0x03,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    // Height 0x0fa0 = 4000, width 0x1770 = 6000.
    expect(readImageSize(jpeg)).toEqual({ width: 6000, height: 4000 });
  });

  it("answers null for anything else or a header cut short", () => {
    expect(readImageSize(Uint8Array.from(text("GIF89a....")))).toBeNull();
    expect(readImageSize(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(readImageSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4]))).toBeNull();
  });
});
