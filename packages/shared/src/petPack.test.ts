// @effect-diagnostics nodeBuiltinImport:off -- The built-in pack test reads the shipped files directly.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { readPetImageSize } from "./petImageSize.ts";
import {
  inspectPetPack,
  isSafePackPath,
  parsePetManifest,
  pickPetText,
  PET_PACK_MAX_BYTES,
  resolvePetReaction,
  resolvePetStates,
  validatePetPackFiles,
  type PetManifest,
  type PetPackInspectionInput,
} from "./petPack.ts";

const SHEET = { width: 8 * 192, height: 12 * 208 };

function manifestJson(overrides: Record<string, unknown> = {}) {
  return {
    format: "t3pet/1",
    id: "lion-guardian",
    name: { default: "Guardian Lion", "zh-CN": "守门小狮" },
    license: { assets: "CC-BY-4.0" },
    atlas: { image: "spritesheet.webp", cell: [192, 208], grid: [8, 12], pixelArt: true },
    ...overrides,
  };
}

function packInput(overrides: Partial<PetPackInspectionInput> = {}): PetPackInspectionInput {
  return {
    files: [
      { path: "pet.json", size: 400 },
      { path: "spritesheet.webp", size: 500_000 },
      { path: "LICENSE", size: 100 },
    ],
    manifestJson: manifestJson(),
    imageSizes: { "spritesheet.webp": SHEET },
    ...overrides,
  };
}

const codes = (result: { readonly issues: readonly { readonly code: string }[] }) =>
  result.issues.map((issue) => issue.code);

describe("isSafePackPath", () => {
  it.each(["pet.json", "sounds/gong.mp3", "a/b/c.webp"])("accepts %s", (path) => {
    expect(isSafePackPath(path)).toBe(true);
  });
  it.each([
    "",
    "/etc/passwd",
    "../x.webp",
    "a/../b.webp",
    "a//b.webp",
    "./a.webp",
    "C:/x.webp",
    "a\\b.webp",
    "https://example.com/a.webp",
    "file:///a.webp",
    "a\0b.webp",
    "x".repeat(200),
  ])("rejects %j", (path) => {
    expect(isSafePackPath(path)).toBe(false);
  });
});

describe("validatePetPackFiles", () => {
  const ok = [
    { path: "pet.json", size: 1 },
    { path: "spritesheet.png", size: 1 },
    { path: "sounds/a.mp3", size: 1 },
    { path: "sounds/b.ogg", size: 1 },
    { path: "LICENSE", size: 1 },
  ];

  it("accepts the allowed file kinds", () => {
    expect(validatePetPackFiles(ok, { requireLicenseFile: true })).toEqual([]);
  });

  it("rejects extra files", () => {
    const issues = validatePetPackFiles([...ok, { path: "run.js", size: 1 }], {
      requireLicenseFile: true,
    });
    expect(issues).toEqual([{ code: "disallowed-file", path: "run.js" }]);
  });

  it("rejects a pack without a LICENSE file when one is required", () => {
    const files = ok.filter((file) => file.path !== "LICENSE");
    expect(codes({ issues: validatePetPackFiles(files, { requireLicenseFile: true }) })).toEqual([
      "license-file-missing",
    ]);
    expect(validatePetPackFiles(files, { requireLicenseFile: false })).toEqual([]);
  });

  it("rejects an unsafe path", () => {
    const issues = validatePetPackFiles([...ok, { path: "../escape.webp", size: 1 }], {
      requireLicenseFile: true,
    });
    expect(issues).toEqual([{ code: "unsafe-path", path: "../escape.webp" }]);
  });

  it("rejects a pack over 20 MiB and accepts exactly 20 MiB", () => {
    const base = [
      { path: "pet.json", size: 1 },
      { path: "LICENSE", size: 1 },
    ];
    const exact = [...base, { path: "a.webp", size: PET_PACK_MAX_BYTES - 2 }];
    expect(validatePetPackFiles(exact, { requireLicenseFile: true })).toEqual([]);
    const over = [...base, { path: "a.webp", size: PET_PACK_MAX_BYTES - 1 }];
    expect(codes({ issues: validatePetPackFiles(over, { requireLicenseFile: true }) })).toEqual([
      "pack-too-large",
    ]);
  });

  it("ignores folder-browser leftovers instead of counting or rejecting them", () => {
    const files = [
      { path: "pet.json", size: 1 },
      { path: "LICENSE", size: 1 },
      { path: ".DS_Store", size: PET_PACK_MAX_BYTES },
      { path: "__MACOSX/._pet.json", size: 10 },
      { path: "sounds/._gong.mp3", size: 10 },
      { path: "Thumbs.db", size: 10 },
    ];
    expect(validatePetPackFiles(files, { requireLicenseFile: true })).toEqual([]);
  });

  it("rejects a pack with no pet.json", () => {
    const issues = validatePetPackFiles([{ path: "LICENSE", size: 1 }], {
      requireLicenseFile: true,
    });
    expect(codes({ issues })).toEqual(["manifest-missing"]);
  });
});

describe("parsePetManifest", () => {
  it("parses a minimal manifest", () => {
    const result = parsePetManifest(manifestJson());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.id).toBe("lion-guardian");
    expect(result.manifest.atlas.grid).toEqual([8, 12]);
  });

  it("accepts a plain string name", () => {
    const result = parsePetManifest(manifestJson({ name: "Lion" }));
    expect(result.ok && result.manifest.name).toEqual({ default: "Lion" });
  });

  it.each(["A", "Upper", "-lead", "has space", "a".repeat(65), "under_score", ""])(
    "rejects id %j",
    (id) => {
      expect(codes(parsePetManifest(manifestJson({ id })))).toContain("invalid-id");
    },
  );

  it("requires license.assets", () => {
    expect(codes(parsePetManifest(manifestJson({ license: {} })))).toContain("license-missing");
    expect(codes(parsePetManifest(manifestJson({ license: undefined })))).toContain(
      "license-missing",
    );
  });

  it("refuses non-commercial licenses only when asked", () => {
    const nc = manifestJson({ license: { assets: "CC-BY-NC-4.0" } });
    expect(parsePetManifest(nc).ok).toBe(true);
    expect(codes(parsePetManifest(nc, { rejectNonCommercial: true }))).toEqual([
      "license-non-commercial",
    ]);
    const plain = manifestJson({ license: { assets: "CC-BY-4.0" } });
    expect(parsePetManifest(plain, { rejectNonCommercial: true }).ok).toBe(true);
    const words = manifestJson({ license: { assets: "Non-Commercial use only" } });
    expect(parsePetManifest(words, { rejectNonCommercial: true }).ok).toBe(false);
  });

  it("rejects another format version", () => {
    expect(codes(parsePetManifest(manifestJson({ format: "t3pet/2" })))).toEqual([
      "unsupported-format",
    ]);
  });

  it("rejects absolute, parent and URL paths", () => {
    for (const image of ["/a.webp", "../a.webp", "https://x.test/a.webp"]) {
      const result = parsePetManifest(
        manifestJson({ atlas: { image, cell: [192, 208], grid: [8, 12] } }),
      );
      expect(codes(result)).toContain("unsafe-path");
    }
  });

  it("rejects a non-image atlas", () => {
    const result = parsePetManifest(
      manifestJson({ atlas: { image: "sheet.gif", cell: [192, 208], grid: [8, 12] } }),
    );
    expect(codes(result)).toContain("wrong-extension");
  });

  it.each([
    ["row past the grid", { idle: { row: 12, frames: 4 } }],
    ["negative row", { idle: { row: -1, frames: 4 } }],
    ["more frames than columns", { idle: { row: 0, frames: 9 } }],
    ["zero frames", { idle: { row: 0, frames: 0 } }],
    ["fractional row", { idle: { row: 0.5, frames: 4 } }],
  ])("rejects a state with %s", (_name, states) => {
    expect(codes(parsePetManifest(manifestJson({ states })))).toContain("state-out-of-range");
  });

  it("rejects durations that do not match the frame count", () => {
    const states = { idle: { row: 0, frames: 3, durations: [100, 100] } };
    expect(codes(parsePetManifest(manifestJson({ states })))).toContain("durations-mismatch");
  });

  it("rejects an unreasonable fps and a bad `next`", () => {
    expect(
      codes(parsePetManifest(manifestJson({ states: { idle: { row: 0, frames: 2, fps: 0 } } }))),
    ).toContain("state-invalid");
    expect(
      codes(
        parsePetManifest(manifestJson({ states: { idle: { row: 0, frames: 2, next: "nope" } } })),
      ),
    ).toContain("state-invalid");
  });

  it("ignores state ids it does not know", () => {
    const result = parsePetManifest(manifestJson({ states: { "look-up": { row: 9, frames: 1 } } }));
    expect(result.ok && Object.keys(result.manifest.states)).toEqual([]);
  });

  it("rejects a reaction to an unknown state", () => {
    expect(codes(parsePetManifest(manifestJson({ reactions: { click: "dance" } })))).toContain(
      "reaction-invalid",
    );
  });

  it("only takes mp3 and ogg sounds", () => {
    expect(codes(parsePetManifest(manifestJson({ sounds: { waiting: "gong.wav" } })))).toContain(
      "wrong-extension",
    );
    expect(parsePetManifest(manifestJson({ sounds: { waiting: "sounds/gong.mp3" } })).ok).toBe(
      true,
    );
  });
});

describe("inspectPetPack", () => {
  it("accepts a valid pack", () => {
    const result = inspectPetPack(packInput());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.origin).toBe("t3pet");
      expect(result.needsGeneratedLicense).toBe(false);
    }
  });

  it("rejects a sheet whose size does not equal cell x grid", () => {
    const result = inspectPetPack(
      packInput({ imageSizes: { "spritesheet.webp": { width: 1536, height: 2000 } } }),
    );
    expect(codes(result)).toEqual(["atlas-size-mismatch"]);
  });

  it("rejects a sheet that would decode to too many pixels", () => {
    const grid = [32, 64];
    const result = inspectPetPack(
      packInput({
        manifestJson: manifestJson({
          atlas: { image: "spritesheet.webp", cell: [1024, 1024], grid },
        }),
        imageSizes: { "spritesheet.webp": { width: 32768, height: 65536 } },
      }),
    );
    expect(codes(result)).toEqual(["image-too-large"]);
  });

  it("rejects an unreadable sheet", () => {
    expect(codes(inspectPetPack(packInput({ imageSizes: { "spritesheet.webp": null } })))).toEqual([
      "image-unreadable",
    ]);
  });

  it("rejects a manifest that names a missing file", () => {
    const result = inspectPetPack(
      packInput({ manifestJson: manifestJson({ sounds: { waiting: "sounds/gong.mp3" } }) }),
    );
    expect(codes(result)).toEqual(["file-missing"]);
  });

  it("rejects a pack without a license file", () => {
    const files = packInput().files.filter((file) => file.path !== "LICENSE");
    expect(codes(inspectPetPack(packInput({ files })))).toEqual(["license-file-missing"]);
  });

  it("rejects a pack with an extra script", () => {
    const files = [...packInput().files, { path: "evil.js", size: 10 }];
    expect(codes(inspectPetPack(packInput({ files })))).toEqual(["disallowed-file"]);
  });

  describe("orb animation", () => {
    const orb = {
      image: "orb.webp",
      cell: [96, 96],
      frames: 6,
      durations: [120, 80, 80, 80, 80, 120],
    };
    const files = [...packInput().files, { path: "orb.webp", size: 1000 }];
    const inspect = (orbJson: unknown, size = { width: 576, height: 96 }, withFile = true) =>
      inspectPetPack(
        packInput({
          files: withFile ? files : packInput().files,
          manifestJson: manifestJson({ orb: orbJson }),
          imageSizes: { "spritesheet.webp": SHEET, "orb.webp": size },
        }),
      );

    it("reads a valid orb with its own durations", () => {
      const result = parsePetManifest(manifestJson({ orb: { ...orb, pixelArt: true } }));
      expect(result.ok && result.manifest.orb).toEqual({
        image: "orb.webp",
        cell: [96, 96],
        frames: 6,
        durations: [120, 80, 80, 80, 80, 120],
        pixelArt: true,
      });
      expect(inspect(orb).ok).toBe(true);
    });

    it("derives the durations from fps, or from the default rate", () => {
      const withFps = parsePetManifest(
        manifestJson({ orb: { image: "orb.webp", cell: [64, 64], frames: 3, fps: 10 } }),
      );
      expect(withFps.ok && withFps.manifest.orb?.durations).toEqual([100, 100, 100]);
      const plain = parsePetManifest(
        manifestJson({ orb: { image: "orb.webp", cell: [64, 64], frames: 2 } }),
      );
      expect(plain.ok && plain.manifest.orb).toMatchObject({
        durations: [125, 125],
        pixelArt: false,
      });
    });

    it("needs no orb at all", () => {
      const result = parsePetManifest(manifestJson());
      expect(result.ok && result.manifest.orb).toBeUndefined();
    });

    it.each([
      ["a cell that is not square", { ...orb, cell: [96, 64] }, "orb-invalid"],
      ["no frame count", { image: "orb.webp", cell: [96, 96] }, "orb-invalid"],
      ["a frame count of zero", { ...orb, frames: 0 }, "orb-invalid"],
      ["too many frames", { ...orb, frames: 33, durations: undefined }, "orb-invalid"],
      ["an orb that is not an object", "orb.webp", "orb-invalid"],
      ["an fps out of range", { ...orb, durations: undefined, fps: 120 }, "orb-invalid"],
      [
        "a duration that is not a number",
        { ...orb, durations: [120, "x", 80, 80, 80, 120] },
        "orb-invalid",
      ],
      [
        "a duration that is too short",
        { ...orb, durations: [1, 80, 80, 80, 80, 120] },
        "orb-invalid",
      ],
      ["a pixelArt that is not a boolean", { ...orb, pixelArt: "yes" }, "orb-invalid"],
      [
        "durations that do not match the frames",
        { ...orb, durations: [100, 100] },
        "durations-mismatch",
      ],
      ["an orb image outside the pack", { ...orb, image: "../orb.webp" }, "unsafe-path"],
      ["an orb image of the wrong type", { ...orb, image: "orb.gif" }, "wrong-extension"],
    ])("ignores %s: the pack still loads, without an orb, and warns", (_name, orbJson, code) => {
      const parsed = parsePetManifest(manifestJson({ orb: orbJson }));
      expect(parsed.ok && parsed.manifest.orb).toBeUndefined();
      expect(parsed.ok && parsed.warnings.map((warning) => warning.code)).toEqual([code]);
      const inspected = inspect(orbJson);
      expect(inspected.ok).toBe(true);
      expect(inspected.ok && inspected.manifest.orb).toBeUndefined();
      expect(inspected.ok && inspected.warnings.map((warning) => warning.code)).toEqual([code]);
      // The rest of the pack is untouched.
      expect(inspected.ok && inspected.manifest.id).toBe("lion-guardian");
    });

    it("still refuses a pack whose other fields are broken, orb or not", () => {
      const result = inspectPetPack(
        packInput({ manifestJson: manifestJson({ orb, id: "Not Valid" }) }),
      );
      expect(result.ok).toBe(false);
      expect(codes(result)).toContain("invalid-id");
    });

    it("warns and drops the orb when its image file is missing", () => {
      const result = inspect(orb, undefined, false);
      expect(result.ok && result.manifest.orb).toBeUndefined();
      expect(result.ok && result.warnings.map((warning) => warning.code)).toEqual(["file-missing"]);
    });

    it("warns and drops the orb when its strip does not match its cell and frame count", () => {
      for (const size of [
        { width: 96, height: 96 },
        { width: 576, height: 100 },
      ]) {
        const result = inspect(orb, size);
        expect(result.ok && result.manifest.orb).toBeUndefined();
        expect(result.ok && result.warnings.map((warning) => warning.code)).toEqual([
          "atlas-size-mismatch",
        ]);
      }
      const unreadable = inspectPetPack(
        packInput({
          files,
          manifestJson: manifestJson({ orb }),
          imageSizes: { "spritesheet.webp": SHEET, "orb.webp": null },
        }),
      );
      expect(unreadable.ok && unreadable.warnings.map((warning) => warning.code)).toEqual([
        "image-unreadable",
      ]);
    });

    it("keeps a good orb without any warning", () => {
      const result = inspect(orb);
      expect(result.ok && result.warnings).toEqual([]);
      expect(result.ok && result.manifest.orb?.frames).toBe(6);
    });

    describe("the older shape, a list of states instead of a frame count", () => {
      const legacy = { image: "orb.webp", cell: [96, 96], states: ["idle", "waiting", "failed"] };

      it("reads as that many frames at the default rate", () => {
        const result = parsePetManifest(manifestJson({ orb: legacy }));
        expect(result.ok && result.warnings).toEqual([]);
        expect(result.ok && result.manifest.orb).toEqual({
          image: "orb.webp",
          cell: [96, 96],
          frames: 3,
          durations: [125, 125, 125],
          pixelArt: false,
        });
        expect(inspect(legacy, { width: 288, height: 96 }).ok).toBe(true);
      });

      it("takes the frame count over the list when both are there", () => {
        const result = parsePetManifest(manifestJson({ orb: { ...legacy, frames: 2 } }));
        expect(result.ok && result.manifest.orb?.frames).toBe(2);
      });

      it("takes durations and fps beside the list", () => {
        const result = parsePetManifest(manifestJson({ orb: { ...legacy, fps: 10 } }));
        expect(result.ok && result.manifest.orb?.durations).toEqual([100, 100, 100]);
      });

      it("checks the strip against the list's length", () => {
        const wrong = inspect(legacy, { width: 576, height: 96 });
        expect(wrong.ok && wrong.manifest.orb).toBeUndefined();
        expect(wrong.ok && wrong.warnings.map((warning) => warning.code)).toEqual([
          "atlas-size-mismatch",
        ]);
      });

      it("ignores an empty or malformed list without refusing the pack", () => {
        for (const states of [[], "idle", [1, 2]]) {
          const result = parsePetManifest(manifestJson({ orb: { ...legacy, states } }));
          expect(result.ok && result.manifest.orb).toBeUndefined();
          expect(result.ok && result.warnings.map((warning) => warning.code)).toEqual([
            "orb-invalid",
          ]);
        }
      });
    });
  });

  it("reports nothing to inspect when pet.json is absent", () => {
    const result = inspectPetPack(
      packInput({
        files: [{ path: "spritesheet.webp", size: 1 }],
        manifestJson: undefined,
      }),
    );
    expect(codes(result)).toContain("manifest-missing");
  });
});

describe("Codex packs", () => {
  const codexFiles = [
    { path: "pet.json", size: 200 },
    { path: "spritesheet.webp", size: 400_000 },
  ];
  const codexJson = {
    id: "Cat Buddy",
    displayName: "Cat Buddy",
    description: "A cat.",
    spritesheetPath: "spritesheet.webp",
  };

  it.each([
    ["v1", 9],
    ["v2", 11],
  ])("imports a %s pack (%i rows) in the default layout", (_version, rows) => {
    const result = inspectPetPack({
      files: codexFiles,
      manifestJson: codexJson,
      imageSizes: { "spritesheet.webp": { width: 1536, height: rows * 208 } },
      folderName: "cat-buddy",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.origin).toBe("codex");
    expect(result.needsGeneratedLicense).toBe(true);
    expect(result.manifest.id).toBe("cat-buddy");
    expect(result.manifest.name.default).toBe("Cat Buddy");
    expect(result.manifest.atlas.grid).toEqual([8, rows]);
    const states = resolvePetStates(result.manifest);
    expect(states.working).toMatchObject({ row: 7, frames: 8, source: "default" });
    expect(states.review).toMatchObject({ row: 8, source: "default" });
    expect(states.sleep).toMatchObject({ source: "fallback", playsAs: "idle", row: 0 });
  });

  it("falls back to the folder name for the id", () => {
    const result = inspectPetPack({
      files: codexFiles,
      manifestJson: { spritesheetPath: "spritesheet.webp" },
      imageSizes: { "spritesheet.webp": { width: 1536, height: 1872 } },
      folderName: "My Pet!",
    });
    expect(result.ok && result.manifest.id).toBe("my-pet");
  });

  it("rejects a sheet that is not 8 columns of 192x208 with 9 or 11 rows", () => {
    for (const size of [
      { width: 1536, height: 2080 },
      { width: 1500, height: 1872 },
    ]) {
      const result = inspectPetPack({
        files: codexFiles,
        manifestJson: codexJson,
        imageSizes: { "spritesheet.webp": size },
        folderName: "x",
      });
      expect(codes(result)).toEqual(["codex-atlas-size"]);
    }
  });

  it("still rejects extra files", () => {
    const result = inspectPetPack({
      files: [...codexFiles, { path: "install.sh", size: 10 }],
      manifestJson: codexJson,
      imageSizes: { "spritesheet.webp": { width: 1536, height: 1872 } },
      folderName: "x",
    });
    expect(codes(result)).toEqual(["disallowed-file"]);
  });
});

describe("resolvePetStates", () => {
  function manifestOf(overrides: Record<string, unknown> = {}): PetManifest {
    const result = parsePetManifest(manifestJson(overrides));
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    return result.manifest;
  }

  it("lays the nine base states out by the default table", () => {
    const states = resolvePetStates(manifestOf());
    expect(states.idle).toMatchObject({ row: 0, frames: 8, source: "default", loop: true });
    expect(states["move-left"].row).toBe(2);
    expect(states.jump).toMatchObject({ row: 4, loop: false });
    expect(states.failed).toMatchObject({ row: 5, loop: false });
    expect(states.review.row).toBe(8);
    expect(states.idle.frameMs).toEqual(Array.from({ length: 8 }, () => 125));
  });

  it("uses what the pack declares and ignores the default for that state", () => {
    const states = resolvePetStates(
      manifestOf({
        states: {
          sleep: { row: 9, frames: 4, fps: 4, loop: true },
          idle: { row: 0, frames: 3, durations: [100, 200, 300] },
        },
      }),
    );
    expect(states.sleep).toMatchObject({ row: 9, frames: 4, source: "pack" });
    expect(states.sleep.frameMs).toEqual([250, 250, 250, 250]);
    expect(states.idle.frameMs).toEqual([100, 200, 300]);
  });

  it("falls back for extended states a pack leaves out", () => {
    const states = resolvePetStates(manifestOf());
    expect(states.drag).toMatchObject({ source: "fallback", playsAs: "move-right", row: 1 });
    expect(states.peek).toMatchObject({ source: "fallback", playsAs: "idle" });
    expect(states.levelup).toMatchObject({ source: "fallback", playsAs: "jump", row: 4 });
    expect(states.drag.loop).toBe(true);
  });

  it("keeps a declared fallback target's own timing", () => {
    const states = resolvePetStates(
      manifestOf({ states: { "move-right": { row: 1, frames: 5, fps: 20 } } }),
    );
    expect(states.drag).toMatchObject({ frames: 5, playsAs: "move-right" });
    expect(states.drag.frameMs).toEqual([50, 50, 50, 50, 50]);
  });

  it("copes with a sheet that has fewer rows than the default table", () => {
    const states = resolvePetStates(
      manifestOf({ atlas: { image: "s.webp", cell: [64, 64], grid: [4, 2] } }),
    );
    expect(states.idle).toMatchObject({ row: 0, frames: 4, source: "default" });
    expect(states["move-right"]).toMatchObject({ row: 1, source: "default" });
    // Row 4 does not exist, so jump plays the idle row instead of reading past the sheet.
    expect(states.jump).toMatchObject({ source: "fallback", row: 0 });
    for (const state of Object.values(states)) {
      expect(state.row).toBeLessThan(2);
      expect(state.frames).toBeLessThanOrEqual(4);
    }
  });

  it("resolves reactions with the app defaults", () => {
    expect(resolvePetReaction(manifestOf(), "click")).toBe("greet");
    expect(resolvePetReaction(manifestOf(), "doubleClick")).toBe("greet");
    const custom = manifestOf({ reactions: { click: "jump" } });
    expect(resolvePetReaction(custom, "click")).toBe("jump");
    expect(resolvePetReaction(custom, "doubleClick")).toBe("greet");
  });
});

describe("pickPetText", () => {
  const text = { default: "Lion", "zh-CN": "狮子", "pt-BR": "Leão" };
  it("prefers the exact locale, then the language, then the default", () => {
    expect(pickPetText(text, "zh-CN")).toBe("狮子");
    expect(pickPetText(text, "zh")).toBe("狮子");
    expect(pickPetText(text, "zh-TW")).toBe("狮子");
    expect(pickPetText(text, "pt")).toBe("Leão");
    expect(pickPetText(text, "en")).toBe("Lion");
  });
});

describe("readPetImageSize", () => {
  it("reads a PNG header", () => {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    new DataView(bytes.buffer).setUint32(16, 1536);
    new DataView(bytes.buffer).setUint32(20, 1872);
    expect(readPetImageSize(bytes)).toEqual({ width: 1536, height: 1872 });
  });

  it("returns null for other data", () => {
    expect(readPetImageSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(readPetImageSize(new TextEncoder().encode("GIF89a".padEnd(40, " ")))).toBeNull();
  });

  it("reads VP8X, VP8 and VP8L WebP headers", () => {
    const riff = (chunk: string) => {
      const bytes = new Uint8Array(40);
      bytes.set(new TextEncoder().encode("RIFF"), 0);
      bytes.set(new TextEncoder().encode("WEBP"), 8);
      bytes.set(new TextEncoder().encode(chunk), 12);
      return bytes;
    };
    const x = riff("VP8X");
    x.set([0xff, 0x05, 0x00], 24); // 1535 -> 1536
    x.set([0x4f, 0x07, 0x00], 27); // 1871 -> 1872
    expect(readPetImageSize(x)).toEqual({ width: 1536, height: 1872 });

    const lossy = riff("VP8 ");
    lossy.set([0x9d, 0x01, 0x2a], 23);
    lossy.set([0x00, 0x06, 0x50, 0x07], 26); // 0x0600 = 1536, 0x0750 = 1872
    expect(readPetImageSize(lossy)).toEqual({ width: 1536, height: 1872 });

    const lossless = riff("VP8L");
    lossless[20] = 0x2f;
    const bits = (1536 - 1) | ((1872 - 1) << 14);
    new DataView(lossless.buffer).setUint32(21, bits, true);
    expect(readPetImageSize(lossless)).toEqual({ width: 1536, height: 1872 });
  });
});

describe.each(["asou", "floppy-guardian", "retro-computer"])("built-in %s pack", (id) => {
  const dir = new URL(`../../../apps/desktop/resources/pets/${id}/`, import.meta.url);
  const read = (name: string) => NodeFS.readFileSync(new URL(name, dir));

  it("passes the same checks as any imported pack, and refuses non-commercial terms", () => {
    const sheet = read("spritesheet.webp");
    const size = readPetImageSize(new Uint8Array(sheet));
    expect(size).toEqual({ width: 1536, height: 2496 });
    const orb = read("orb.webp");
    const orbSize = readPetImageSize(new Uint8Array(orb));
    const result = inspectPetPack({
      files: [
        { path: "pet.json", size: read("pet.json").length },
        { path: "spritesheet.webp", size: sheet.length },
        { path: "orb.webp", size: orb.length },
        { path: "LICENSE", size: read("LICENSE").length },
      ],
      manifestJson: JSON.parse(read("pet.json").toString("utf8")),
      imageSizes: { "spritesheet.webp": size, "orb.webp": orbSize },
      rejectNonCommercial: true,
    });
    expect(result).toMatchObject({ ok: true, origin: "t3pet" });
    if (!result.ok) return;
    expect(result.manifest.id).toBe(id);
    expect(result.manifest.license.assets).toBe("CC-BY-4.0");
    const states = resolvePetStates(result.manifest);
    expect(states.sleep).toMatchObject({ source: "pack", row: 9 });
    expect(states.drag).toMatchObject({ source: "pack", row: 10 });
    expect(states.peek).toMatchObject({ source: "pack", row: 11 });
    // The pack ships no levelup row, so the app plays jump for it.
    expect(states.levelup).toMatchObject({ source: "fallback", playsAs: "jump" });
    expect(states.idle.frameMs).toEqual([260, 200, 260, 120, 120, 320]);
    // The orb ships its own blink: a square strip of framed heads, open eyes first.
    const orbSpec = result.manifest.orb;
    expect(orbSpec).toMatchObject({ image: "orb.webp", frames: 4, pixelArt: true });
    expect(orbSpec?.cell[0]).toBe(orbSpec?.cell[1]);
    expect(orbSpec?.durations).toEqual([90, 70, 130, 70]);
    expect(orbSize).toEqual({
      width: (orbSpec?.cell[0] ?? 0) * 4,
      height: orbSpec?.cell[1],
    });
  });
});
