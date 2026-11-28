// @effect-diagnostics nodeBuiltinImport:off -- Only a folder name is taken from a path.
// fork: desktop pet. The packs the app can offer: the one built in, and those the user imported.
import type {
  PetImportResult,
  PetPackInfo,
  PetPackOrigin,
  PetPackPayload,
} from "@t3tools/shared/desktopPet";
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

export class PetPackStore {
  private readonly builtinRoot: string | null;
  private readonly petsRoot: string;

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
  private async read(location: PackLocation) {
    const result = await readPackFolder(location.folder, {
      rejectNonCommercial: location.origin === "builtin",
    });
    return result.ok ? { location, manifest: result.inspection.manifest } : null;
  }

  async list(): Promise<PetPackInfo[]> {
    const packs: PetPackInfo[] = [];
    const seen = new Set<string>();
    for (const location of await this.locations()) {
      const read = await this.read(location);
      if (read === null || seen.has(read.manifest.id)) continue;
      seen.add(read.manifest.id);
      packs.push({ origin: location.origin, manifest: read.manifest });
    }
    return packs;
  }

  private async find(id: string) {
    for (const location of await this.locations()) {
      const read = await this.read(location);
      if (read?.manifest.id === id) return read;
    }
    return null;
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

  /** Checks a folder and, when it passes, copies it in. The folder itself is never written. */
  async importFolder(source: string): Promise<PetImportResult> {
    const result = await readPackFolder(source, { rejectNonCommercial: false });
    if (!result.ok) return { ok: false, reason: "invalid", issues: result.issues };
    const { manifest, origin, needsGeneratedLicense } = result.inspection;
    const builtinIds = (await this.list())
      .filter((pack) => pack.origin === "builtin")
      .map((pack) => pack.manifest.id);
    if (builtinIds.includes(manifest.id)) {
      return {
        ok: false,
        reason: "invalid",
        issues: [{ code: "id-reserved", path: "id", detail: manifest.id }],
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
    }
    return { ok: true, pack: { origin: "community", manifest } };
  }

  /** Only imported packs can be removed. */
  async remove(id: string): Promise<boolean> {
    const found = await this.find(id);
    if (found === null || found.location.origin !== "community") return false;
    return removePackFolder(this.petsRoot, NodePath.basename(found.location.folder));
  }
}
