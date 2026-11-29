import { describe, expect, it } from "vite-plus/test";

import { opaqueTop, orbCropFromPixels, orbDrawRects } from "./orbCrop.ts";

const W = 192;
const H = 208;

function cell(
  blocks: readonly { x: number; y: number; w: number; h: number; alpha?: number }[],
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(W * H * 4);
  for (const block of blocks) {
    for (let y = block.y; y < block.y + block.h; y += 1) {
      for (let x = block.x; x < block.x + block.w; x += 1) {
        data[(y * W + x) * 4 + 3] = block.alpha ?? 255;
      }
    }
  }
  return data;
}

const centerOf = (crop: { x: number; y: number; size: number }) => ({
  x: crop.x + crop.size / 2,
  y: crop.y + crop.size / 2,
});

describe("orbCropFromPixels", () => {
  it("centres the square on the pet's head wherever the pack drew it", () => {
    for (const [x, y] of [
      [20, 34],
      [60, 10],
      [4, 60],
    ] as const) {
      // A 100 by 80 head on top of a 100 by 20 body.
      const crop = orbCropFromPixels(
        cell([
          { x, y, w: 100, h: 80 },
          { x, y: y + 80, w: 100, h: 20 },
        ]),
        W,
        H,
      );
      expect(centerOf(crop).x).toBeCloseTo(x + 50, 5);
      expect(centerOf(crop).y).toBeCloseTo(y + 30, 5);
    }
  });

  it("is sized by the head, with a little room around it", () => {
    const crop = orbCropFromPixels(cell([{ x: 40, y: 30, w: 120, h: 100 }]), W, H);
    expect(crop.size).toBeGreaterThan(120);
    expect(crop.size).toBeLessThan(120 * 1.2);
  });

  it("ignores a tail or a prop low down, which would pull the head off centre", () => {
    const head = { x: 50, y: 20, w: 90, h: 70 };
    const alone = orbCropFromPixels(cell([head]), W, H);
    const withTail = orbCropFromPixels(
      cell([head, { x: 140, y: 150, w: 40, h: 40 }, { x: 50, y: 90, w: 90, h: 100 }]),
      W,
      H,
    );
    expect(centerOf(withTail).x).toBeCloseTo(centerOf(alone).x, 0);
  });

  it("does not count faint pixels, such as the soft edge of a shadow", () => {
    const solid = orbCropFromPixels(cell([{ x: 60, y: 40, w: 80, h: 80 }]), W, H);
    const shadowed = orbCropFromPixels(
      cell([
        { x: 60, y: 40, w: 80, h: 80 },
        { x: 0, y: 0, w: 192, h: 10, alpha: 20 },
      ]),
      W,
      H,
    );
    expect(shadowed).toEqual(solid);
  });

  it("falls back to the middle of the cell when nothing is drawn", () => {
    const crop = orbCropFromPixels(cell([]), W, H);
    expect(centerOf(crop).x).toBeCloseTo(W / 2, 5);
    expect(crop.size).toBeGreaterThan(0);
  });

  it("gives the same square for the same pixels, so every frame can share it", () => {
    const pixels = cell([{ x: 30, y: 30, w: 100, h: 120 }]);
    expect(orbCropFromPixels(pixels, W, H)).toEqual(orbCropFromPixels(pixels, W, H));
  });
});

describe("orbDrawRects", () => {
  it("maps a crop inside the cell onto the whole square", () => {
    expect(orbDrawRects({ x: 20, y: 30, size: 100 }, { width: W, height: H }, 50)).toEqual({
      sx: 20,
      sy: 30,
      sw: 100,
      sh: 100,
      dx: 0,
      dy: 0,
      dw: 50,
      dh: 50,
    });
  });

  it("leaves empty the part of the crop past the cell instead of reading the next cell", () => {
    const rects = orbDrawRects({ x: -20, y: -10, size: 100 }, { width: W, height: H }, 50)!;
    expect(rects).toMatchObject({ sx: 0, sy: 0, sw: 80, sh: 90, dx: 10, dy: 5, dw: 40, dh: 45 });
    const low = orbDrawRects({ x: 100, y: 150, size: 100 }, { width: W, height: H }, 50)!;
    expect(low.sx + low.sw).toBe(W);
    expect(low.sy + low.sh).toBe(H);
    expect(low.dx + low.dw).toBeCloseTo(((W - 100) / 100) * 50, 5);
  });

  it("has nothing to draw for a crop wholly outside the cell", () => {
    expect(orbDrawRects({ x: 300, y: 0, size: 50 }, { width: W, height: H }, 50)).toBeNull();
  });
});

describe("opaqueTop", () => {
  it("is the first row the pet covers, ignoring nearly clear pixels", () => {
    expect(
      opaqueTop(
        cell([
          { x: 10, y: 5, w: 4, h: 4, alpha: 20 },
          { x: 60, y: 34, w: 40, h: 100 },
        ]),
        W,
        H,
      ),
    ).toBe(34);
  });

  it("is null for an empty cell", () => {
    expect(opaqueTop(cell([]), W, H)).toBeNull();
  });
});
