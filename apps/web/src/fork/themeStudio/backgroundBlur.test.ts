import { describe, expect, it, vi } from "vite-plus/test";

import { renderBlurredBackground, type BlurEnvironment, type BlurSurface } from "./backgroundBlur";

// fork: the canvas steps of the blur, on a recording stand-in for the canvas.

function environment(options: { filter: boolean; width: number; height: number }) {
  const surfaces: Array<{
    width: number;
    height: number;
    draws: number[][];
    ctx: { filter?: string };
    freed: boolean;
  }> = [];
  const close = vi.fn();
  const env: BlurEnvironment = {
    decode: async () => ({
      width: options.width,
      height: options.height,
      source: "decoded",
      close,
    }),
    surface: (width, height): BlurSurface => {
      const record = {
        width,
        height,
        draws: [] as number[][],
        ctx: {
          // A canvas that cannot filter has no such property at all.
          ...(options.filter ? { filter: "none" } : {}),
          imageSmoothingEnabled: false,
          imageSmoothingQuality: "low" as const,
          drawImage: (_image: unknown, ...rest: number[]) => {
            record.draws.push(rest);
          },
        },
        freed: false,
      };
      surfaces.push(record as never);
      return {
        ctx: record.ctx as never,
        source: `surface-${surfaces.length}`,
        toBlob: async (type) => new Blob(["blurred"], { type }),
        free: () => {
          record.freed = true;
        },
      };
    },
  };
  return { env, surfaces, close };
}

describe("renderBlurredBackground", () => {
  it("blurs a padded copy with the canvas filter, crops it back, and gives every canvas back", async () => {
    const { env, surfaces, close } = environment({ filter: true, width: 2880, height: 1620 });
    const result = await renderBlurredBackground(new Blob(["x"]), 8, "view", env);

    expect(result.type).toBe("image/webp");
    // 8 px at a 1440 px window is 16 px on a picture twice as wide; the margin is three radii.
    const [out, probe, padded, blurred] = surfaces;
    expect(probe).toMatchObject({ width: 1, height: 1 });
    expect(out).toMatchObject({ width: 2880, height: 1620 });
    expect(padded).toMatchObject({ width: 2880 + 96, height: 1620 + 96 });
    expect(blurred?.ctx.filter).toBe("blur(16px)");
    // The picture, four stretched edges and four corners are drawn before blurring.
    expect(padded?.draws).toHaveLength(9);
    expect(padded?.draws[1]).toEqual([0, 0, 1, 1620, 0, 48, 48, 1620]);
    // The blurred canvas is cropped back to the picture's own size.
    expect(out?.draws).toEqual([[48, 48, 2880, 1620, 0, 0, 2880, 1620]]);
    expect(surfaces.every((surface) => surface.freed)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("measures the radius in the picture's own pixels for one shown at its own size", async () => {
    const { env, surfaces } = environment({ filter: true, width: 2000, height: 1000 });
    await renderBlurredBackground(new Blob(["x"]), 5, "image", env);
    expect(surfaces.find((surface) => surface.ctx.filter?.startsWith("blur"))?.ctx.filter).toBe(
      "blur(5px)",
    );
  });

  it("works on a smaller copy of a very large picture", async () => {
    const { env, surfaces } = environment({ filter: true, width: 8192, height: 4096 });
    await renderBlurredBackground(new Blob(["x"]), 10, "view", env);
    expect(surfaces[0]).toMatchObject({ width: 4096, height: 2048 });
    expect(surfaces.find((surface) => surface.ctx.filter?.startsWith("blur"))?.ctx.filter).toBe(
      `blur(${(10 * 4096) / 1440}px)`,
    );
  });

  it("shrinks and stretches back when the canvas has no filter", async () => {
    const { env, surfaces } = environment({ filter: false, width: 1440, height: 900 });
    await renderBlurredBackground(new Blob(["x"]), 10, "view", env);
    const [out, , small] = surfaces;
    expect(small?.width).toBeLessThan(200);
    expect(out?.draws).toEqual([[0, 0, small?.width, small?.height, 0, 0, 1440, 900]]);
    expect(surfaces.every((surface) => surface.freed)).toBe(true);
  });

  it("gives the canvases back when drawing fails", async () => {
    const { env, surfaces, close } = environment({ filter: true, width: 100, height: 100 });
    const failing: BlurEnvironment = {
      ...env,
      surface: (width, height) => {
        const surface = env.surface(width, height);
        return {
          ...surface,
          toBlob: async () => {
            throw new Error("no blob");
          },
        };
      },
    };
    await expect(renderBlurredBackground(new Blob(["x"]), 4, "view", failing)).rejects.toThrow(
      "no blob",
    );
    expect(surfaces.every((surface) => surface.freed)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
