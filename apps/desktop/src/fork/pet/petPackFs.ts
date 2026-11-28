// @effect-diagnostics nodeBuiltinImport:off -- Pack folders are plain directory trees read and copied with Node's fs.
// fork: desktop pet. Reads a pet pack from a folder and installs one into the app's pets folder.
// The source folder is only ever read: importing a Codex pack never touches ~/.codex.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { readPetImageSize, type PetImageSize } from "@t3tools/shared/petImageSize";
import {
  inspectPetPack,
  isPetPackJunkName,
  type PetManifest,
  type PetPackFile,
  type PetPackInspection,
  type PetPackIssue,
} from "@t3tools/shared/petPack";

/** Folders deeper than this are not a pet pack. */
const MAX_DEPTH = 3;
const MAX_ENTRIES = 200;
const IMAGE_HEADER_BYTES = 64;
const GENERATED_LICENSE =
  "This pet was imported from a Codex pet package that did not include a license file.\n" +
  "Its license is whatever its author declared; check where you got it before sharing it.\n";

export interface ReadPackOptions {
  readonly rejectNonCommercial: boolean;
}

export type ReadPackResult =
  | {
      readonly ok: true;
      readonly inspection: Extract<PetPackInspection, { ok: true }>;
      readonly files: readonly PetPackFile[];
    }
  | { readonly ok: false; readonly issues: readonly PetPackIssue[] };

/** Every regular file under `root` by its forward-slash path; a link or special file is a problem. */
async function listFiles(
  root: string,
): Promise<{ readonly files: PetPackFile[]; readonly rejected: PetPackIssue[] }> {
  const files: PetPackFile[] = [];
  const rejected: PetPackIssue[] = [];
  const walk = async (directory: string, prefix: string, depth: number) => {
    const entries = await NodeFSP.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (isPetPackJunkName(entry.name)) continue;
      if (files.length + rejected.length >= MAX_ENTRIES) {
        if (!rejected.some((issue) => issue.code === "too-many-files")) {
          rejected.push({ code: "too-many-files" });
        }
        return;
      }
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const full = NodePath.join(directory, entry.name);
      if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) {
        rejected.push({ code: "disallowed-file", path: relative });
      } else if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH) rejected.push({ code: "disallowed-file", path: relative });
        else await walk(full, relative, depth + 1);
      } else {
        files.push({ path: relative, size: (await NodeFSP.stat(full)).size });
      }
    }
  };
  await walk(root, "", 0);
  return { files, rejected };
}

async function readHeader(file: string): Promise<Uint8Array> {
  const handle = await NodeFSP.open(file, "r");
  try {
    const buffer = new Uint8Array(IMAGE_HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, IMAGE_HEADER_BYTES, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Reads and checks a pack folder with the same rules whether it is built in or imported. A
 * folder that cannot be read (no permission, a file vanishing mid-read) is a refused pack, never
 * a thrown error: one bad folder must not stop the app from starting.
 */
export async function readPackFolder(
  folder: string,
  options: ReadPackOptions,
): Promise<ReadPackResult> {
  try {
    return await checkPackFolder(folder, options);
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          code: "read-failed",
          path: NodePath.basename(folder),
          detail: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
}

async function checkPackFolder(folder: string, options: ReadPackOptions): Promise<ReadPackResult> {
  const { files, rejected } = await listFiles(folder);
  let manifestJson: unknown;
  if (files.some((file) => file.path === "pet.json")) {
    try {
      manifestJson = JSON.parse(await NodeFSP.readFile(NodePath.join(folder, "pet.json"), "utf8"));
    } catch {
      return { ok: false, issues: [...rejected, { code: "manifest-invalid", path: "pet.json" }] };
    }
  }
  const imageSizes: Record<string, PetImageSize | null> = {};
  for (const file of files) {
    if (!/\.(webp|png)$/iu.test(file.path)) continue;
    imageSizes[file.path] = readPetImageSize(await readHeader(NodePath.join(folder, file.path)));
  }
  const inspection = inspectPetPack({
    files,
    manifestJson,
    imageSizes,
    folderName: NodePath.basename(folder),
    rejectNonCommercial: options.rejectNonCommercial,
  });
  if (!inspection.ok || rejected.length > 0) {
    return { ok: false, issues: [...rejected, ...(inspection.ok ? [] : inspection.issues)] };
  }
  return { ok: true, inspection, files };
}

export async function readPackFile(
  folder: string,
  manifest: PetManifest,
  path: string,
): Promise<Uint8Array | null> {
  const known = new Set([
    manifest.atlas.image,
    manifest.orb?.image,
    manifest.preview,
    ...Object.values(manifest.sounds),
  ]);
  if (!known.has(path)) return null;
  try {
    return new Uint8Array(await NodeFSP.readFile(NodePath.join(folder, path)));
  } catch {
    return null;
  }
}

/**
 * Reads a file that was checked earlier, refusing it if it has since become a link or changed
 * size. Opening without following links and checking the opened file closes the gap between the
 * check and the copy.
 */
async function readCheckedFile(file: string, expected: PetPackFile): Promise<Uint8Array> {
  const changed = () => new Error(`${expected.path} changed while it was being imported.`);
  if (!(await NodeFSP.lstat(file)).isFile()) throw changed();
  const handle = await NodeFSP.open(
    file,
    NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== expected.size) throw changed();
    return new Uint8Array(await handle.readFile());
  } finally {
    await handle.close();
  }
}

function insideFolder(parent: string, child: string): boolean {
  const relative = NodePath.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !NodePath.isAbsolute(relative);
}

/**
 * Copies a checked pack into `petsRoot/<id>`, replacing a pack with the same id. The copy is
 * built beside the target and renamed into place, so a failure leaves the old pack as it was.
 * A Codex pack is saved with the converted manifest and a license note.
 */
export async function installPack(input: {
  readonly source: string;
  readonly petsRoot: string;
  readonly manifest: PetManifest;
  readonly files: readonly PetPackFile[];
  readonly needsGeneratedLicense: boolean;
  readonly converted: boolean;
}): Promise<void> {
  const target = NodePath.join(input.petsRoot, input.manifest.id);
  if (!insideFolder(input.petsRoot, target)) throw new Error("Pet id escapes the pets folder.");
  await NodeFSP.mkdir(input.petsRoot, { recursive: true });
  const staging = await NodeFSP.mkdtemp(NodePath.join(input.petsRoot, ".import-"));
  try {
    for (const file of input.files) {
      if (file.path === "pet.json" && input.converted) continue;
      const to = NodePath.join(staging, file.path);
      if (!insideFolder(staging, to)) throw new Error("Pack file escapes the staging folder.");
      await NodeFSP.mkdir(NodePath.dirname(to), { recursive: true });
      await NodeFSP.writeFile(
        to,
        await readCheckedFile(NodePath.join(input.source, file.path), file),
      );
    }
    if (input.converted) {
      await NodeFSP.writeFile(
        NodePath.join(staging, "pet.json"),
        `${JSON.stringify(input.manifest, null, 2)}\n`,
      );
    }
    if (input.needsGeneratedLicense) {
      await NodeFSP.writeFile(NodePath.join(staging, "LICENSE"), GENERATED_LICENSE);
    }
    await NodeFSP.rm(target, { recursive: true, force: true });
    await NodeFSP.rename(staging, target);
  } catch (error) {
    await NodeFSP.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export async function removePackFolder(petsRoot: string, id: string): Promise<boolean> {
  const target = NodePath.join(petsRoot, id);
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/u.test(id) || !insideFolder(petsRoot, target)) return false;
  try {
    await NodeFSP.rm(target, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

export async function listPackFolders(petsRoot: string): Promise<string[]> {
  try {
    const entries = await NodeFSP.readdir(petsRoot, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => NodePath.join(petsRoot, entry.name));
  } catch {
    return [];
  }
}
