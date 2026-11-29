// fork: desktop pet. The `t3pet/1` resource pack format: schema, validation, default layout,
// extended-state fallback, and Codex pack import. Pure and I/O free, so the desktop process
// (import, built-in packs) and the web UI (settings, preview) run the same rules.
import type { PetImageSize } from "./petImageSize.ts";

const PET_FORMAT = "t3pet/1";
export const PET_PACK_MAX_BYTES = 20 * 1024 * 1024;
/** A 20 MiB PNG can decode to gigabytes; an image over this many pixels is refused outright. */
const PET_IMAGE_MAX_PIXELS = 64_000_000;

/** Animation states the app can ask for. The first nine match the rows of a Codex sprite sheet. */
const PET_BASE_STATES = [
  "idle",
  "move-right",
  "move-left",
  "greet",
  "jump",
  "failed",
  "waiting",
  "working",
  "review",
] as const;
/** Optional states. A pack that omits one plays the base state named in `PET_STATE_FALLBACK`. */
const PET_EXTENDED_STATES = ["sleep", "drag", "peek", "levelup"] as const;
const PET_STATE_IDS = [...PET_BASE_STATES, ...PET_EXTENDED_STATES] as const;

export type PetBaseState = (typeof PET_BASE_STATES)[number];
export type PetExtendedState = (typeof PET_EXTENDED_STATES)[number];
export type PetStateId = (typeof PET_STATE_IDS)[number];

const PET_STATE_FALLBACK: Readonly<Record<PetExtendedState, PetBaseState>> = {
  sleep: "idle",
  drag: "move-right",
  peek: "idle",
  levelup: "jump",
};

const LOOPING_BY_DEFAULT: ReadonlySet<PetStateId> = new Set([
  "idle",
  "move-right",
  "move-left",
  "waiting",
  "working",
  "review",
  "sleep",
  "drag",
  "peek",
]);

const PET_DEFAULT_CELL = [192, 208] as const;
const PET_DEFAULT_COLUMNS = 8;
const PET_DEFAULT_FRAMES = 8;
const PET_DEFAULT_FPS = 8;
/** Codex sprite sheets have 9 rows (v1) or 11 (v2, which adds 2 rows of look directions). */
const CODEX_PET_ROWS = [9, 11] as const;

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const MAX_PATH_LENGTH = 128;
const MAX_TEXT_LENGTH = 200;
const MAX_CELL_SIDE = 1024;
const MAX_ORB_FRAMES = 32;
const MAX_GRID_ROWS = 64;
const MIN_FRAME_MS = 16;
const MAX_FRAME_MS = 10_000;

const IMAGE_EXTENSIONS = [".webp", ".png"] as const;
const AUDIO_EXTENSIONS = [".mp3", ".ogg"] as const;
const LICENSE_FILE_NAMES = ["LICENSE", "LICENSE.md", "LICENSE.txt"] as const;

export type PetPackIssueCode =
  | "manifest-missing"
  | "manifest-invalid"
  | "unsupported-format"
  | "invalid-id"
  | "invalid-name"
  | "license-missing"
  | "license-file-missing"
  | "license-non-commercial"
  | "unsafe-path"
  | "disallowed-file"
  | "wrong-extension"
  | "file-missing"
  | "pack-too-large"
  | "invalid-atlas"
  | "atlas-size-mismatch"
  | "image-unreadable"
  | "state-out-of-range"
  | "state-invalid"
  | "durations-mismatch"
  | "orb-invalid"
  | "reaction-invalid"
  | "id-reserved"
  | "image-too-large"
  | "too-many-files"
  | "read-failed"
  | "codex-atlas-size";

export interface PetPackIssue {
  readonly code: PetPackIssueCode;
  /** Where the problem is: a manifest key path (`states.idle.row`) or a pack file path. */
  readonly path?: string;
  readonly detail?: string;
}

export type PetLocalizedText = Readonly<Record<string, string>> & { readonly default: string };

export interface PetStateSpec {
  readonly row: number;
  readonly frames: number;
  readonly fps?: number | undefined;
  readonly durations?: readonly number[] | undefined;
  readonly loop?: boolean | undefined;
  /** Accepted for Codex-style packs; the app ignores it, a one-off state always ends on the resident state. */
  readonly next?: PetStateId | undefined;
}

export interface PetManifest {
  readonly format: typeof PET_FORMAT;
  readonly id: string;
  readonly version?: string | undefined;
  readonly name: PetLocalizedText;
  readonly description?: PetLocalizedText | undefined;
  readonly author?: { readonly name: string; readonly url?: string | undefined } | undefined;
  readonly license: { readonly assets: string; readonly code?: string | undefined };
  readonly atlas: {
    readonly image: string;
    readonly cell: readonly [number, number];
    readonly grid: readonly [number, number];
    readonly pixelArt: boolean;
  };
  readonly states: Readonly<Partial<Record<PetStateId, PetStateSpec>>>;
  /**
   * The orb's own animation: one row of square cells, each with the whole pet centred in it, drawn
   * as it is with no frame round it. It plays whatever the pet's state; without it the orb shows one still
   * frame cut from the idle row.
   */
  readonly orb?:
    | {
        readonly image: string;
        readonly cell: readonly [number, number];
        readonly frames: number;
        /** How long each frame stays, from `durations` or from `fps`. */
        readonly durations: readonly number[];
        readonly pixelArt: boolean;
      }
    | undefined;
  readonly reactions: {
    readonly click?: PetStateId | undefined;
    readonly doubleClick?: PetStateId | undefined;
  };
  readonly sounds: Readonly<Record<string, string>>;
  readonly preview?: string | undefined;
}

export interface ResolvedPetState {
  readonly id: PetStateId;
  /** The state whose frames are actually played; differs from `id` for a fallback. */
  readonly playsAs: PetStateId;
  readonly source: "pack" | "default" | "fallback";
  readonly row: number;
  readonly frames: number;
  readonly frameMs: readonly number[];
  readonly loop: boolean;
  readonly next: PetStateId | null;
}

/** A path inside a pack: relative, forward slashes, no `..`, no scheme or drive. */
export function isSafePackPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PATH_LENGTH) {
    return false;
  }
  if (/[\\\0:]/u.test(value) || value.startsWith("/")) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function hasExtension(path: string, extensions: readonly string[]): boolean {
  const lower = path.toLowerCase();
  return extensions.some((extension) => lower.endsWith(extension));
}

export interface PetPackFile {
  readonly path: string;
  readonly size: number;
}

const JUNK_FILE_NAMES: ReadonlySet<string> = new Set([".ds_store", "__macosx", "thumbs.db"]);

/** Folder-browser leftovers (`.DS_Store`, `._x`, `__MACOSX`, `Thumbs.db`) are not part of a pack. */
export function isPetPackJunkName(name: string): boolean {
  return JUNK_FILE_NAMES.has(name.toLowerCase()) || name.startsWith("._");
}

function isJunkPackPath(path: string): boolean {
  return path.split("/").some(isPetPackJunkName);
}

function isLicenseFile(path: string): boolean {
  return (LICENSE_FILE_NAMES as readonly string[]).includes(path);
}

/** Checks the file listing only: names, types, total size, and the required files. */
export function validatePetPackFiles(
  files: readonly PetPackFile[],
  options: { readonly requireLicenseFile: boolean },
): PetPackIssue[] {
  const issues: PetPackIssue[] = [];
  let total = 0;
  let hasManifest = false;
  let hasLicense = false;
  for (const file of files) {
    if (isJunkPackPath(file.path)) continue;
    total += file.size;
    if (!isSafePackPath(file.path)) {
      issues.push({ code: "unsafe-path", path: file.path });
      continue;
    }
    if (file.path === "pet.json") hasManifest = true;
    else if (isLicenseFile(file.path)) hasLicense = true;
    else if (!hasExtension(file.path, [...IMAGE_EXTENSIONS, ...AUDIO_EXTENSIONS])) {
      issues.push({ code: "disallowed-file", path: file.path });
    }
  }
  if (!hasManifest) issues.push({ code: "manifest-missing", path: "pet.json" });
  if (options.requireLicenseFile && !hasLicense) {
    issues.push({ code: "license-file-missing", path: "LICENSE" });
  }
  if (total > PET_PACK_MAX_BYTES) {
    issues.push({ code: "pack-too-large", detail: `${total}` });
  }
  return issues;
}

type Json = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
}

function readPair(value: unknown, maxFirst: number, maxSecond: number): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [first, second] = value as unknown[];
  return isPositiveInt(first, maxFirst) && isPositiveInt(second, maxSecond)
    ? [first, second]
    : null;
}

function readText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_TEXT_LENGTH ? trimmed : null;
}

function readLocalized(value: unknown): PetLocalizedText | null {
  if (typeof value === "string") {
    const text = readText(value);
    return text === null ? null : { default: text };
  }
  if (!isRecord(value)) return null;
  const result: Record<string, string> = {};
  for (const [locale, text] of Object.entries(value)) {
    const read = readText(text);
    if (read === null) return null;
    result[locale] = read;
  }
  return typeof result.default === "string" ? (result as PetLocalizedText) : null;
}

function isStateId(value: unknown): value is PetStateId {
  return typeof value === "string" && (PET_STATE_IDS as readonly string[]).includes(value);
}

/** Picks the text for a locale: exact match, then the language, then `default`. */
export function pickPetText(text: PetLocalizedText, locale: string): string {
  const exact = text[locale];
  if (exact !== undefined) return exact;
  const language = locale.split("-")[0]?.toLowerCase() ?? "";
  for (const [key, value] of Object.entries(text)) {
    if (key !== "default" && key.split("-")[0]?.toLowerCase() === language) return value;
  }
  return text.default;
}

function parseStates(
  value: unknown,
  grid: readonly [number, number],
  issues: PetPackIssue[],
): Partial<Record<PetStateId, PetStateSpec>> {
  const states: Partial<Record<PetStateId, PetStateSpec>> = {};
  if (value === undefined) return states;
  if (!isRecord(value)) {
    issues.push({ code: "state-invalid", path: "states" });
    return states;
  }
  const [columns, rows] = grid;
  for (const [id, raw] of Object.entries(value)) {
    // Unknown ids are ignored so a newer pack still loads in an older app.
    if (!isStateId(id)) continue;
    const path = `states.${id}`;
    if (!isRecord(raw)) {
      issues.push({ code: "state-invalid", path });
      continue;
    }
    const { row, frames, fps, durations, loop, next } = raw;
    if (
      typeof row !== "number" ||
      !Number.isInteger(row) ||
      row < 0 ||
      row >= rows ||
      !isPositiveInt(frames, columns)
    ) {
      issues.push({ code: "state-out-of-range", path });
      continue;
    }
    if (
      (fps !== undefined && (typeof fps !== "number" || !(fps >= 1 && fps <= 60))) ||
      (loop !== undefined && typeof loop !== "boolean") ||
      (next !== undefined && !isStateId(next))
    ) {
      issues.push({ code: "state-invalid", path });
      continue;
    }
    let readDurations: number[] | undefined;
    if (durations !== undefined) {
      if (
        !Array.isArray(durations) ||
        durations.some(
          (ms) => typeof ms !== "number" || !(ms >= MIN_FRAME_MS && ms <= MAX_FRAME_MS),
        )
      ) {
        issues.push({ code: "state-invalid", path: `${path}.durations` });
        continue;
      }
      if (durations.length !== frames) {
        issues.push({ code: "durations-mismatch", path: `${path}.durations` });
        continue;
      }
      readDurations = durations as number[];
    }
    states[id] = {
      row,
      frames,
      fps: fps as number | undefined,
      durations: readDurations,
      loop: loop as boolean | undefined,
      next: next as PetStateId | undefined,
    };
  }
  return states;
}

/**
 * The orb is decoration: a problem anywhere in it leaves the orb without its own animation (it
 * shows one still frame) and is reported as a warning, never as a reason to refuse the pack.
 */
function parseOrb(value: unknown, warnings: PetPackIssue[]): PetManifest["orb"] {
  const cell = isRecord(value) ? readPair(value.cell, MAX_CELL_SIDE, MAX_CELL_SIDE) : null;
  if (!isRecord(value) || cell === null || cell[0] !== cell[1]) {
    warnings.push({ code: "orb-invalid", path: "orb" });
    return undefined;
  }
  if (!isSafePackPath(value.image)) {
    warnings.push({ code: "unsafe-path", path: "orb.image" });
    return undefined;
  }
  if (!hasExtension(value.image, IMAGE_EXTENSIONS)) {
    warnings.push({ code: "wrong-extension", path: "orb.image" });
    return undefined;
  }
  const { fps, durations, pixelArt, states } = value;
  // Packs written for the first draft of the format list `states` (one cell each) instead of
  // counting `frames`; that still reads as a strip of that many cells at the default rate.
  const frames =
    value.frames === undefined &&
    Array.isArray(states) &&
    states.length > 0 &&
    states.every((entry) => typeof entry === "string")
      ? states.length
      : value.frames;
  if (
    !isPositiveInt(frames, MAX_ORB_FRAMES) ||
    (fps !== undefined && (typeof fps !== "number" || !(fps >= 1 && fps <= 60))) ||
    (pixelArt !== undefined && typeof pixelArt !== "boolean")
  ) {
    warnings.push({ code: "orb-invalid", path: "orb" });
    return undefined;
  }
  let frameMs: number[];
  if (durations === undefined) {
    frameMs = Array.from({ length: frames }, () =>
      Math.round(1000 / ((fps as number | undefined) ?? PET_DEFAULT_FPS)),
    );
  } else if (
    !Array.isArray(durations) ||
    durations.some((ms) => typeof ms !== "number" || !(ms >= MIN_FRAME_MS && ms <= MAX_FRAME_MS))
  ) {
    warnings.push({ code: "orb-invalid", path: "orb.durations" });
    return undefined;
  } else if (durations.length !== frames) {
    warnings.push({ code: "durations-mismatch", path: "orb.durations" });
    return undefined;
  } else {
    frameMs = durations as number[];
  }
  return {
    image: value.image,
    cell,
    frames,
    durations: frameMs,
    pixelArt: pixelArt === true,
  };
}

function isNonCommercial(license: string): boolean {
  return /(^|[^a-z])nc([^a-z]|$)/iu.test(license) || /non-?commercial/iu.test(license);
}

export type PetManifestResult =
  | {
      readonly ok: true;
      readonly manifest: PetManifest;
      readonly issues: readonly [];
      /** Problems the pack lives with: the part they concern is left out. */
      readonly warnings: readonly PetPackIssue[];
    }
  | { readonly ok: false; readonly issues: readonly PetPackIssue[] };

/** Parses and checks a `t3pet/1` manifest on its own; the files it names are checked later. */
export function parsePetManifest(
  raw: unknown,
  options: { readonly rejectNonCommercial?: boolean } = {},
): PetManifestResult {
  if (!isRecord(raw)) return { ok: false, issues: [{ code: "manifest-invalid" }] };
  if (raw.format !== PET_FORMAT) {
    return { ok: false, issues: [{ code: "unsupported-format", detail: String(raw.format) }] };
  }
  const issues: PetPackIssue[] = [];

  const id = raw.id;
  if (typeof id !== "string" || !ID_PATTERN.test(id))
    issues.push({ code: "invalid-id", path: "id" });
  const name = readLocalized(raw.name);
  if (name === null) issues.push({ code: "invalid-name", path: "name" });
  const description = raw.description === undefined ? undefined : readLocalized(raw.description);
  if (description === null) issues.push({ code: "manifest-invalid", path: "description" });

  const licenseRaw = raw.license;
  const licenseAssets = isRecord(licenseRaw) ? readText(licenseRaw.assets) : null;
  if (licenseAssets === null) issues.push({ code: "license-missing", path: "license.assets" });
  else if (options.rejectNonCommercial === true && isNonCommercial(licenseAssets)) {
    issues.push({ code: "license-non-commercial", path: "license.assets" });
  }
  const licenseCode = isRecord(licenseRaw) ? readText(licenseRaw.code) : null;

  const atlasRaw = raw.atlas;
  let atlas: PetManifest["atlas"] | null = null;
  if (!isRecord(atlasRaw)) {
    issues.push({ code: "invalid-atlas", path: "atlas" });
  } else {
    const cell = readPair(atlasRaw.cell, MAX_CELL_SIDE, MAX_CELL_SIDE);
    const grid = readPair(atlasRaw.grid, 32, MAX_GRID_ROWS);
    if (!isSafePackPath(atlasRaw.image)) {
      issues.push({ code: "unsafe-path", path: "atlas.image" });
    } else if (!hasExtension(atlasRaw.image, IMAGE_EXTENSIONS)) {
      issues.push({ code: "wrong-extension", path: "atlas.image" });
    } else if (cell === null || grid === null) {
      issues.push({ code: "invalid-atlas", path: "atlas" });
    } else {
      atlas = {
        image: atlasRaw.image,
        cell,
        grid,
        pixelArt: atlasRaw.pixelArt === true,
      };
    }
  }

  const states = atlas === null ? {} : parseStates(raw.states, atlas.grid, issues);

  const warnings: PetPackIssue[] = [];
  const orb = raw.orb === undefined ? undefined : parseOrb(raw.orb, warnings);

  const reactions: { click?: PetStateId; doubleClick?: PetStateId } = {};
  if (raw.reactions !== undefined) {
    if (!isRecord(raw.reactions)) {
      issues.push({ code: "reaction-invalid", path: "reactions" });
    } else {
      for (const key of ["click", "doubleClick"] as const) {
        const value = raw.reactions[key];
        if (value === undefined) continue;
        if (isStateId(value)) reactions[key] = value;
        else issues.push({ code: "reaction-invalid", path: `reactions.${key}` });
      }
    }
  }

  const sounds: Record<string, string> = {};
  if (raw.sounds !== undefined) {
    if (!isRecord(raw.sounds)) {
      issues.push({ code: "manifest-invalid", path: "sounds" });
    } else {
      for (const [key, value] of Object.entries(raw.sounds)) {
        if (!isSafePackPath(value)) issues.push({ code: "unsafe-path", path: `sounds.${key}` });
        else if (!hasExtension(value, AUDIO_EXTENSIONS)) {
          issues.push({ code: "wrong-extension", path: `sounds.${key}` });
        } else sounds[key] = value;
      }
    }
  }

  let preview: string | undefined;
  if (raw.preview !== undefined) {
    if (!isSafePackPath(raw.preview)) issues.push({ code: "unsafe-path", path: "preview" });
    else if (!hasExtension(raw.preview, IMAGE_EXTENSIONS)) {
      issues.push({ code: "wrong-extension", path: "preview" });
    } else preview = raw.preview;
  }

  const authorRaw = raw.author;
  const authorName = isRecord(authorRaw) ? readText(authorRaw.name) : null;
  const authorUrl = isRecord(authorRaw) ? readText(authorRaw.url) : null;
  const version = readText(raw.version);

  if (issues.length > 0 || atlas === null || name === null || licenseAssets === null) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    issues: [],
    warnings,
    manifest: {
      format: PET_FORMAT,
      id: id as string,
      version: version ?? undefined,
      name,
      description: description ?? undefined,
      author: authorName === null ? undefined : { name: authorName, url: authorUrl ?? undefined },
      license: { assets: licenseAssets, code: licenseCode ?? undefined },
      atlas,
      states,
      orb,
      reactions,
      sounds,
      preview,
    },
  };
}

export interface PetPackInspectionInput {
  readonly files: readonly PetPackFile[];
  /** The parsed `pet.json`, or undefined when the file is missing or not JSON. */
  readonly manifestJson: unknown;
  /** Pixel sizes of the pack's images by path; null marks an unreadable image. */
  readonly imageSizes: Readonly<Record<string, PetImageSize | null>>;
  /** Used to name a Codex pack that carries no id of its own. */
  readonly folderName?: string | undefined;
  /** Built-in and official packs refuse non-commercial licenses; local imports do not. */
  readonly rejectNonCommercial?: boolean | undefined;
}

export type PetPackInspection =
  | {
      readonly ok: true;
      readonly manifest: PetManifest;
      readonly origin: "t3pet" | "codex";
      /** True when the pack has no LICENSE file and the importer must write one. */
      readonly needsGeneratedLicense: boolean;
      readonly issues: readonly [];
      /** What was left out of the pack, such as an orb animation that did not check out. */
      readonly warnings: readonly PetPackIssue[];
    }
  | { readonly ok: false; readonly issues: readonly PetPackIssue[] };

function isCodexManifest(raw: unknown): raw is Json {
  return isRecord(raw) && raw.format === undefined;
}

/** A Codex pet.json names its sheet `spritesheetPath` and has no license or atlas section. */
function convertCodexManifest(
  raw: Json,
  input: {
    readonly folderName: string;
    readonly sheetPath: string;
    readonly rows: number;
  },
): PetManifest | null {
  const fromName = (value: unknown) => {
    const text = typeof value === "string" ? value : "";
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 64);
  };
  const candidates = [raw.id, input.folderName, "pet"].map(fromName);
  const id = candidates.find((candidate) => ID_PATTERN.test(candidate));
  if (id === undefined) return null;
  const label = readText(raw.displayName) ?? readText(raw.name) ?? readText(input.folderName) ?? id;
  const description = readText(raw.description);
  return {
    format: PET_FORMAT,
    id,
    version: readText(raw.version) ?? undefined,
    name: { default: label },
    description: description === null ? undefined : { default: description },
    author: undefined,
    license: { assets: "Unspecified (imported from a Codex pet package)" },
    atlas: {
      image: input.sheetPath,
      cell: [PET_DEFAULT_CELL[0], PET_DEFAULT_CELL[1]],
      grid: [PET_DEFAULT_COLUMNS, input.rows],
      pixelArt: true,
    },
    // Empty on purpose: the default layout is exactly a Codex sheet's layout.
    states: {},
    orb: undefined,
    reactions: {},
    sounds: {},
    preview: undefined,
  };
}

function checkReferencedFiles(
  manifest: PetManifest,
  input: PetPackInspectionInput,
  issues: PetPackIssue[],
): void {
  const present = new Set(input.files.map((file) => file.path));
  const need = (path: string, label: string) => {
    if (!present.has(path)) issues.push({ code: "file-missing", path: label, detail: path });
  };
  need(manifest.atlas.image, "atlas.image");
  if (manifest.preview) need(manifest.preview, "preview");
  for (const [key, path] of Object.entries(manifest.sounds)) need(path, `sounds.${key}`);

  const atlasSize = input.imageSizes[manifest.atlas.image];
  if (present.has(manifest.atlas.image)) {
    if (atlasSize && atlasSize.width * atlasSize.height > PET_IMAGE_MAX_PIXELS) {
      issues.push({ code: "image-too-large", path: manifest.atlas.image });
    } else if (!atlasSize) {
      issues.push({ code: "image-unreadable", path: manifest.atlas.image });
    } else {
      const [cellW, cellH] = manifest.atlas.cell;
      const [columns, rows] = manifest.atlas.grid;
      if (atlasSize.width !== cellW * columns || atlasSize.height !== cellH * rows) {
        issues.push({
          code: "atlas-size-mismatch",
          path: manifest.atlas.image,
          detail: `${atlasSize.width}x${atlasSize.height} != ${cellW * columns}x${cellH * rows}`,
        });
      }
    }
  }
}

/**
 * Whether the orb's strip is there and as big as its cells say. A strip that is not is a warning
 * and the orb goes without its animation; it never refuses the pack.
 */
function orbFilesProblem(
  orb: NonNullable<PetManifest["orb"]>,
  input: PetPackInspectionInput,
): PetPackIssue | null {
  if (!input.files.some((file) => file.path === orb.image)) {
    return { code: "file-missing", path: "orb.image", detail: orb.image };
  }
  const size = input.imageSizes[orb.image];
  if (size && size.width * size.height > PET_IMAGE_MAX_PIXELS) {
    return { code: "image-too-large", path: orb.image };
  }
  if (!size) return { code: "image-unreadable", path: orb.image };
  const [cellWidth, cellHeight] = orb.cell;
  if (size.width !== cellWidth * orb.frames || size.height !== cellHeight) {
    return { code: "atlas-size-mismatch", path: orb.image, detail: `${size.width}x${size.height}` };
  }
  return null;
}

/**
 * Runs every rule on a pack: the file list, the manifest, and the images it names. Codex packs
 * (a `pet.json` without `format`) are converted to the default layout first.
 */
export function inspectPetPack(input: PetPackInspectionInput): PetPackInspection {
  const codex = isCodexManifest(input.manifestJson);
  const issues: PetPackIssue[] = validatePetPackFiles(input.files, {
    requireLicenseFile: !codex,
  });
  if (input.manifestJson === undefined) {
    return { ok: false, issues: dedupe(issues) };
  }

  const warnings: PetPackIssue[] = [];
  let manifest: PetManifest | null = null;
  if (codex) {
    const raw = input.manifestJson as Json;
    const sheetCandidate =
      typeof raw.spritesheetPath === "string"
        ? raw.spritesheetPath
        : input.files.find((file) => /^spritesheet\.(webp|png)$/u.test(file.path))?.path;
    if (!isSafePackPath(sheetCandidate) || !hasExtension(sheetCandidate, IMAGE_EXTENSIONS)) {
      issues.push({ code: "file-missing", path: "spritesheet", detail: String(sheetCandidate) });
    } else {
      const size = input.imageSizes[sheetCandidate];
      const rows = size ? size.height / PET_DEFAULT_CELL[1] : 0;
      if (!size) {
        issues.push({ code: "image-unreadable", path: sheetCandidate });
      } else if (
        size.width !== PET_DEFAULT_COLUMNS * PET_DEFAULT_CELL[0] ||
        !(CODEX_PET_ROWS as readonly number[]).includes(rows)
      ) {
        issues.push({
          code: "codex-atlas-size",
          path: sheetCandidate,
          detail: `${size.width}x${size.height}`,
        });
      } else {
        manifest = convertCodexManifest(raw, {
          folderName: input.folderName ?? "pet",
          sheetPath: sheetCandidate,
          rows,
        });
        if (manifest === null) issues.push({ code: "invalid-id", path: "id" });
      }
    }
  } else {
    const parsed = parsePetManifest(input.manifestJson, {
      rejectNonCommercial: input.rejectNonCommercial === true,
    });
    if (parsed.ok) {
      manifest = parsed.manifest;
      warnings.push(...parsed.warnings);
    } else issues.push(...parsed.issues);
  }

  if (manifest !== null) checkReferencedFiles(manifest, input, issues);
  if (issues.length > 0 || manifest === null) return { ok: false, issues: dedupe(issues) };
  if (manifest.orb !== undefined) {
    const problem = orbFilesProblem(manifest.orb, input);
    if (problem !== null) {
      warnings.push(problem);
      manifest = { ...manifest, orb: undefined };
    }
  }
  return {
    ok: true,
    manifest,
    warnings: dedupe(warnings),
    origin: codex ? "codex" : "t3pet",
    needsGeneratedLicense: !input.files.some((file) => isLicenseFile(file.path)),
    issues: [],
  };
}

function dedupe(issues: readonly PetPackIssue[]): PetPackIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.code}|${issue.path ?? ""}|${issue.detail ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function resolveOwnState(manifest: PetManifest, id: PetStateId): ResolvedPetState | null {
  const declared = manifest.states[id];
  const baseIndex = (PET_BASE_STATES as readonly string[]).indexOf(id);
  const [columns, rows] = manifest.atlas.grid;
  let spec: PetStateSpec | undefined = declared;
  let source: ResolvedPetState["source"] = "pack";
  if (spec === undefined) {
    // The default layout only covers base states, and only rows the sheet actually has.
    if (baseIndex < 0 || baseIndex >= rows) return null;
    spec = { row: baseIndex, frames: Math.min(PET_DEFAULT_FRAMES, columns), fps: PET_DEFAULT_FPS };
    source = "default";
  }
  const frameMs =
    spec.durations !== undefined
      ? [...spec.durations]
      : Array.from({ length: spec.frames }, () => Math.round(1000 / (spec.fps ?? PET_DEFAULT_FPS)));
  return {
    id,
    playsAs: id,
    source,
    row: spec.row,
    frames: spec.frames,
    frameMs,
    loop: spec.loop ?? LOOPING_BY_DEFAULT.has(id),
    next: spec.next ?? null,
  };
}

/**
 * Every state the app may ask for, resolved to rows and timings. A state the pack leaves out
 * plays its default-layout row, or the fallback state for an extended one, so the app never
 * has to ask whether a pack provides something.
 */
export function resolvePetStates(
  manifest: PetManifest,
): Readonly<Record<PetStateId, ResolvedPetState>> {
  const idle = resolveOwnState(manifest, "idle");
  const result = {} as Record<PetStateId, ResolvedPetState>;
  for (const id of PET_STATE_IDS) {
    const own = resolveOwnState(manifest, id);
    if (own !== null) {
      result[id] = own;
      continue;
    }
    const fallbackId = (PET_STATE_FALLBACK as Readonly<Record<string, PetBaseState>>)[id] ?? "idle";
    const fallback = resolveOwnState(manifest, fallbackId) ?? idle;
    // A sheet with no idle row at all is already rejected by the grid rules; row 0 is the floor.
    const base = fallback ?? {
      id: "idle" as const,
      playsAs: "idle" as const,
      source: "default" as const,
      row: 0,
      frames: 1,
      frameMs: [Math.round(1000 / PET_DEFAULT_FPS)],
      loop: true,
      next: null,
    };
    result[id] = { ...base, id, playsAs: base.playsAs, source: "fallback", next: null };
  }
  return result;
}

/**
 * The state a reaction plays; the pack may override the defaults. `click` is what a single click
 * plays when it does not open the app; both wave.
 */
export function resolvePetReaction(
  manifest: PetManifest,
  reaction: "click" | "doubleClick",
): PetStateId {
  return manifest.reactions[reaction] ?? "greet";
}
