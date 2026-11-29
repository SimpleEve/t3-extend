// @effect-diagnostics nodeBuiltinImport:off -- Packs are plain folders: paths are joined and folder times are read.
// fork: desktop pet. The packs the app can offer: the one built in, and those the user imported.
import type {
  PetImportResult,
  PetPackInfo,
  PetPackOrigin,
  PetPackPayload,
} from "@t3tools/shared/desktopPet";
import type { PetManifest } from "@t3tools/shared/petPack";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  installPack,
  listPackFolders,
  readPackFile,
  readPackFolder,
  removePackFolder,
} from "./petPackFs.ts";

interface PackLocation {
  readonly folder: string;
  readonly origin: PetPackOrigin;
}

interface ReadPack {
  readonly location: PackLocation;
  readonly manifest: PetManifest;
}

async function mtimeOf(folder: string | null): Promise<number> {
  if (folder === null) return 0;
  try {
    return (await NodeFSP.stat(folder)).mtimeMs;
  } catch {
    return 0;
  }
}

export class PetPackStore {
  private readonly builtinRoot: string | null;
  private readonly petsRoot: string;
  private cache: { readonly signature: string; readonly packs: readonly ReadPack[] } | null = null;

  /** `builtinRoot` holds one folder per built-in pack; it is read-only and may be missing in tests. */
  constructor(builtinRoot: string | null, petsRoot: string) {
    this.builtinRoot = builtinRoot;
    this.petsRoot = petsRoot;
  }

  private async locations(): Promise<PackLocation[]> {
    const builtin =
      this.builtinRoot === null
        ? []
        : (await listPackFolders(this.builtinRoot)).map((folder) => ({
            folder,
            origin: "builtin" as const,
          }));
    const community = (await listPackFolders(this.petsRoot)).map((folder) => ({
      folder,
      origin: "community" as const,
    }));
    return [...builtin, ...community];
  }

  /** A pack that fails the rules is left out rather than failing the list. */
  private async scan(): Promise<ReadPack[]> {
    const packs: ReadPack[] = [];
    const seen = new Set<string>();
    for (const location of await this.locations()) {
      const result = await readPackFolder(location.folder, {
        rejectNonCommercial: location.origin === "builtin",
      });
      if (!result.ok || seen.has(result.inspection.manifest.id)) continue;
      seen.add(result.inspection.manifest.id);
      packs.push({ location, manifest: result.inspection.manifest });
    }
    return packs;
  }

  /**
   * Looking a pack up must not re-read every pack, so the last scan is reused until a pack is
   * imported or removed, or until a pets folder changes underneath it. `fresh` rescans for the
   * settings page, which also picks up folders the user dropped in by hand.
   */
  private async scanned(fresh: boolean): Promise<readonly ReadPack[]> {
    const signature = `${await mtimeOf(this.builtinRoot)}|${await mtimeOf(this.petsRoot)}`;
    if (!fresh && this.cache !== null && this.cache.signature === signature) {
      return this.cache.packs;
    }
    const packs = await this.scan();
    this.cache = { signature, packs };
    return packs;
  }

  async list(): Promise<PetPackInfo[]> {
    return (await this.scanned(true)).map(({ location, manifest }) => ({
      origin: location.origin,
      manifest,
    }));
  }

  private async find(id: string) {
    return (await this.scanned(false)).find((pack) => pack.manifest.id === id) ?? null;
  }

  async load(id: string): Promise<PetPackPayload | null> {
    const found = await this.find(id);
    if (found === null) return null;
    const { location, manifest } = found;
    const spritesheet = await readPackFile(location.folder, manifest, manifest.atlas.image);
    if (spritesheet === null) return null;
    const orb =
      manifest.orb === undefined
        ? null
        : await readPackFile(location.folder, manifest, manifest.orb.image);
    return { origin: location.origin, manifest, spritesheet, orb };
  }

  async file(id: string, path: string): Promise<Uint8Array | null> {
    const found = await this.find(id);
    return found === null ? null : readPackFile(found.location.folder, found.manifest, path);
  }

  async preview(id: string): Promise<{ bytes: Uint8Array; isSheet: boolean } | null> {
    const found = await this.find(id);
    if (found === null) return null;
    const { location, manifest } = found;
    if (manifest.preview !== undefined) {
      const bytes = await readPackFile(location.folder, manifest, manifest.preview);
      if (bytes !== null) return { bytes, isSheet: false };
    }
    const sheet = await readPackFile(location.folder, manifest, manifest.atlas.image);
    return sheet === null ? null : { bytes: sheet, isSheet: true };
  }

  /**
   * Checks a folder and, when it passes, copies it in. The folder itself is never written. An
   * imported pack with the same id is only replaced when `replace` is set.
   */
  async importFolder(
    source: string,
    options: { readonly replace?: boolean } = {},
  ): Promise<PetImportResult> {
    const result = await readPackFolder(source, { rejectNonCommercial: false });
    if (!result.ok) return { ok: false, reason: "invalid", issues: result.issues };
    const { manifest, origin, needsGeneratedLicense, warnings } = result.inspection;
    const existing = (await this.scanned(true)).find((pack) => pack.manifest.id === manifest.id);
    if (existing?.location.origin === "builtin") {
      return {
        ok: false,
        reason: "invalid",
        issues: [{ code: "id-reserved", path: "id", detail: manifest.id }],
      };
    }
    if (existing !== undefined && options.replace !== true) {
      return {
        ok: false,
        reason: "exists",
        existing: { origin: "community", manifest: existing.manifest },
        incoming: { origin: "community", manifest },
      };
    }
    try {
      await installPack({
        source,
        petsRoot: this.petsRoot,
        manifest,
        files: result.files,
        needsGeneratedLicense,
        converted: origin === "codex",
      });
    } catch (error) {
      return {
        ok: false,
        reason: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      this.cache = null;
    }
    return { ok: true, pack: { origin: "community", manifest }, warnings };
  }

  /** Only imported packs can be removed. */
  async remove(id: string): Promise<boolean> {
    const found = await this.find(id);
    if (found === null || found.location.origin !== "community") return false;
    const removed = await removePackFolder(this.petsRoot, NodePath.basename(found.location.folder));
    this.cache = null;
    return removed;
  }
}
