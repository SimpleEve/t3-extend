// fork: desktop pet. The square of a pack's sprite the orb shows, centred on the pixels the pet
// really covers (packs draw it at different places and sizes). Measured once, on the idle row's
// first frame, for a pack that has no orb animation of its own; a pack that has one frames its
// heads itself and is drawn as it is.

export interface OrbCrop {
  /** In pixels of one cell; may reach past the cell when the pet touches its edge. */
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

export interface OrbDrawRects {
  /** Inside the cell. */
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  /** Inside the square the orb is drawn on. */
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

/** Pixels at least this opaque count as the pet; the same limit the pet's click-through uses. */
const OPAQUE_ALPHA = 24;
/** The head is taken to be the top of the pet: this share of its height. */
const HEAD_SHARE = 0.6;
/** Room around the head, so its outline is not cut by the circle's edge. */
const MARGIN = 1.12;
/** With nothing to measure, the middle of the cell. */
const FALLBACK_SHARE = 0.74;

interface Bounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function opaqueBounds(
  rgba: ArrayLike<number>,
  width: number,
  fromRow: number,
  toRow: number,
): Bounds | null {
  let left = width;
  let right = -1;
  let top = -1;
  let bottom = -1;
  for (let y = fromRow; y < toRow; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((rgba[(y * width + x) * 4 + 3] ?? 0) <= OPAQUE_ALPHA) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (top === -1) top = y;
      bottom = y;
    }
  }
  return right === -1 ? null : { left, top, right: right + 1, bottom: bottom + 1 };
}

/** The first row of a cell's RGBA pixels the pet covers, or null when the cell is empty. */
export function opaqueTop(rgba: ArrayLike<number>, width: number, height: number): number | null {
  return opaqueBounds(rgba, width, 0, height)?.top ?? null;
}

/** The square to show, from the RGBA pixels of the pet's resting frame (one whole cell). */
export function orbCropFromPixels(rgba: ArrayLike<number>, width: number, height: number): OrbCrop {
  const whole = opaqueBounds(rgba, width, 0, height);
  if (whole === null) {
    const size = width * FALLBACK_SHARE;
    return { x: (width - size) / 2, y: height * 0.03, size };
  }
  const headRows = Math.max(1, Math.round((whole.bottom - whole.top) * HEAD_SHARE));
  const head = opaqueBounds(rgba, width, whole.top, whole.top + headRows) ?? whole;
  const size = Math.max(head.right - head.left, head.bottom - head.top) * MARGIN;
  return {
    x: (head.left + head.right) / 2 - size / 2,
    y: (head.top + head.bottom) / 2 - size / 2,
    size,
  };
}

/**
 * The drawImage rectangles for showing `crop` on a square of `out` pixels. The part of the crop
 * that lies past the cell is left empty rather than read from the next cell of the sheet.
 */
export function orbDrawRects(
  crop: OrbCrop,
  cell: { readonly width: number; readonly height: number },
  out: number,
): OrbDrawRects | null {
  const sx = Math.max(0, crop.x);
  const sy = Math.max(0, crop.y);
  const right = Math.min(cell.width, crop.x + crop.size);
  const bottom = Math.min(cell.height, crop.y + crop.size);
  if (right <= sx || bottom <= sy) return null;
  const scale = out / crop.size;
  return {
    sx,
    sy,
    sw: right - sx,
    sh: bottom - sy,
    dx: (sx - crop.x) * scale,
    dy: (sy - crop.y) * scale,
    dw: (right - sx) * scale,
    dh: (bottom - sy) * scale,
  };
}
