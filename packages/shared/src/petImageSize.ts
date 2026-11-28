// fork: desktop pet. Reads the pixel size of a PNG or WebP from its header, so a pack can be
// checked without decoding it. Pure, so the desktop process and the web UI can both use it.

export interface PetImageSize {
  readonly width: number;
  readonly height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function startsWith(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  return readU16LE(bytes, offset) | ((bytes[offset + 2] ?? 0) << 16);
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readPngSize(bytes: Uint8Array): PetImageSize | null {
  if (bytes.length < 24) return null;
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) return null;
  }
  if (!startsWith(bytes, 12, "IHDR")) return null;
  return { width: readU32BE(bytes, 16), height: readU32BE(bytes, 20) };
}

function readWebpSize(bytes: Uint8Array): PetImageSize | null {
  if (bytes.length < 30 || !startsWith(bytes, 0, "RIFF") || !startsWith(bytes, 8, "WEBP")) {
    return null;
  }
  if (startsWith(bytes, 12, "VP8X")) {
    return { width: readU24LE(bytes, 24) + 1, height: readU24LE(bytes, 27) + 1 };
  }
  if (startsWith(bytes, 12, "VP8L")) {
    if (bytes[20] !== 0x2f) return null;
    const bits = readU16LE(bytes, 21) | (readU16LE(bytes, 23) << 16);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (startsWith(bytes, 12, "VP8 ")) {
    // The frame header starts after a 3 byte tag; its start code is 9d 01 2a.
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return { width: readU16LE(bytes, 26) & 0x3fff, height: readU16LE(bytes, 28) & 0x3fff };
  }
  return null;
}

/** The pixel size of a PNG or WebP image, or null when the bytes are neither. */
export function readPetImageSize(bytes: Uint8Array): PetImageSize | null {
  const size = readPngSize(bytes) ?? readWebpSize(bytes);
  if (size === null || size.width <= 0 || size.height <= 0) return null;
  return size;
}
