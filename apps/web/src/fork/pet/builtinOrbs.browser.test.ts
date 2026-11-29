import { describe, expect, it } from "vite-plus/test";

import asouManifest from "../../../../desktop/resources/pets/asou/pet.json";
import asouOrb from "../../../../desktop/resources/pets/asou/orb.webp?url";
import floppyManifest from "../../../../desktop/resources/pets/floppy-guardian/pet.json";
import floppyOrb from "../../../../desktop/resources/pets/floppy-guardian/orb.webp?url";
import retroManifest from "../../../../desktop/resources/pets/retro-computer/pet.json";
import retroOrb from "../../../../desktop/resources/pets/retro-computer/orb.webp?url";

const PACKS = [
  ["asou", asouManifest, asouOrb],
  ["floppy-guardian", floppyManifest, floppyOrb],
  ["retro-computer", retroManifest, retroOrb],
] as const;

async function pixels(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

// The orb has no frame round it, so a mini pet that sits off-centre in its cell looks crooked.
describe("built-in orb strips", () => {
  it.each(PACKS)("%s: every cell holds the whole pet, centred", async (_id, manifest, url) => {
    const side = manifest.orb.cell[0]!;
    const data = await pixels(url);
    expect(data.width).toBe(side * manifest.orb.frames);
    for (let frame = 0; frame < manifest.orb.frames; frame += 1) {
      let left = side;
      let right = -1;
      let top = side;
      let bottom = -1;
      for (let y = 0; y < side; y += 1) {
        for (let x = 0; x < side; x += 1) {
          if (data.data[(y * data.width + frame * side + x) * 4 + 3]! <= 24) continue;
          left = Math.min(left, x);
          right = Math.max(right, x + 1);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y + 1);
        }
      }
      expect(Math.abs((left + right) / 2 / side - 0.5)).toBeLessThanOrEqual(0.02);
      expect(Math.abs((top + bottom) / 2 / side - 0.5)).toBeLessThanOrEqual(0.02);
      // Nothing touches the edge, so no part of the pet was cut off.
      expect(left).toBeGreaterThan(0);
      expect(top).toBeGreaterThan(0);
      expect(right).toBeLessThan(side);
      expect(bottom).toBeLessThan(side);
    }
  });
});
