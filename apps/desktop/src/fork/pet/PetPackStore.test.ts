// @effect-diagnostics nodeBuiltinImport:off -- The store works on real folders, so the tests build real ones.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { PetPackStore } from "./PetPackStore.ts";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const t3Manifest = (id: string, extra: Record<string, unknown> = {}) => ({
  format: "t3pet/1",
  id,
  name: { default: `Pet ${id}` },
  license: { assets: "CC-BY-4.0" },
  atlas: { image: "spritesheet.png", cell: [32, 32], grid: [8, 9], pixelArt: true },
  ...extra,
});

let root: string;
let builtinRoot: string;
let petsRoot: string;
let incoming: string;
let store: PetPackStore;

async function writePack(
  folder: string,
  files: Record<string, string | Uint8Array>,
): Promise<string> {
  await NodeFSP.mkdir(folder, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(folder, name)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(folder, name), contents);
  }
  return folder;
}

const validFiles = (id: string, manifest: Record<string, unknown> = {}) => ({
  "pet.json": JSON.stringify(t3Manifest(id, manifest)),
  "spritesheet.png": png(256, 288),
  LICENSE: "CC BY 4.0",
});

beforeEach(async () => {
  root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-pet-store-"));
  builtinRoot = NodePath.join(root, "builtin");
  petsRoot = NodePath.join(root, "pets");
  incoming = NodePath.join(root, "incoming");
  await writePack(NodePath.join(builtinRoot, "asou"), validFiles("asou"));
  store = new PetPackStore(builtinRoot, petsRoot);
});

afterEach(async () => {
  await NodeFSP.rm(root, { recursive: true, force: true });
});

describe("PetPackStore", () => {
  it("lists built-in packs and loads their sheet", async () => {
    const packs = await store.list();
    expect(packs.map((pack) => [pack.manifest.id, pack.origin])).toEqual([["asou", "builtin"]]);
    const payload = await store.load("asou");
    expect(payload?.spritesheet.length).toBe(33);
    expect(payload?.orb).toBeNull();
    expect(await store.load("missing")).toBeNull();
  });

  it("refuses a built-in pack that carries a non-commercial license", async () => {
    await writePack(
      NodePath.join(builtinRoot, "nc-pet"),
      validFiles("nc-pet", { license: { assets: "CC-BY-NC-4.0" } }),
    );
    expect((await store.list()).map((pack) => pack.manifest.id)).toEqual(["asou"]);
  });

  it("imports a valid folder and lists it as a community pack", async () => {
    const source = await writePack(NodePath.join(incoming, "lion"), validFiles("lion"));
    const result = await store.importFolder(source);
    expect(result).toMatchObject({ ok: true, pack: { origin: "community" } });
    const ids = (await store.list()).map((pack) => [pack.manifest.id, pack.origin]);
    expect(ids).toEqual([
      ["asou", "builtin"],
      ["lion", "community"],
    ]);
    expect((await store.load("lion"))?.origin).toBe("community");
    // The source is left exactly as it was.
    expect((await NodeFSP.readdir(source)).sort()).toEqual([
      "LICENSE",
      "pet.json",
      "spritesheet.png",
    ]);
  });

  it("allows a community pack to use a non-commercial license", async () => {
    const source = await writePack(
      NodePath.join(incoming, "nc"),
      validFiles("nc-pet", { license: { assets: "CC-BY-NC-4.0" } }),
    );
    expect((await store.importFolder(source)).ok).toBe(true);
  });

  it("imports a Codex pack as a converted pack with a license note, and leaves the source alone", async () => {
    const source = await writePack(NodePath.join(incoming, "Cat Buddy"), {
      "pet.json": JSON.stringify({
        id: "cat-buddy",
        displayName: "Cat Buddy",
        spritesheetPath: "spritesheet.webp",
      }),
      "spritesheet.png": png(1536, 1872),
    });
    await NodeFSP.rename(
      NodePath.join(source, "spritesheet.png"),
      NodePath.join(source, "spritesheet.webp"),
    );
    // A webp header is needed for the .webp name; write a VP8X one.
    const webp = new Uint8Array(40);
    webp.set(new TextEncoder().encode("RIFF"), 0);
    webp.set(new TextEncoder().encode("WEBPVP8X"), 8);
    webp.set([0xff, 0x05, 0x00], 24);
    webp.set([0x4f, 0x07, 0x00], 27);
    await NodeFSP.writeFile(NodePath.join(source, "spritesheet.webp"), webp);
    const before = await NodeFSP.readFile(NodePath.join(source, "pet.json"), "utf8");

    const result = await store.importFolder(source);
    expect(result).toMatchObject({ ok: true, pack: { manifest: { id: "cat-buddy" } } });
    const installed = NodePath.join(petsRoot, "cat-buddy");
    expect((await NodeFSP.readdir(installed)).sort()).toEqual([
      "LICENSE",
      "pet.json",
      "spritesheet.webp",
    ]);
    const manifest = JSON.parse(
      await NodeFSP.readFile(NodePath.join(installed, "pet.json"), "utf8"),
    );
    expect(manifest.format).toBe("t3pet/1");
    expect(manifest.atlas.grid).toEqual([8, 9]);
    expect(await NodeFSP.readFile(NodePath.join(source, "pet.json"), "utf8")).toBe(before);
    expect((await NodeFSP.readdir(source)).sort()).toEqual(["pet.json", "spritesheet.webp"]);
    expect((await store.list()).some((pack) => pack.manifest.id === "cat-buddy")).toBe(true);
  });

  it("rejects an extra script, a missing license and an oversized sheet", async () => {
    const withScript = await writePack(NodePath.join(incoming, "a"), {
      ...validFiles("a-pet"),
      "run.sh": "echo hi",
    });
    expect(await store.importFolder(withScript)).toMatchObject({
      ok: false,
      reason: "invalid",
      issues: [{ code: "disallowed-file", path: "run.sh" }],
    });

    const { LICENSE: _license, ...withoutLicense } = validFiles("b-pet");
    const noLicense = await writePack(NodePath.join(incoming, "b"), withoutLicense);
    expect(await store.importFolder(noLicense)).toMatchObject({
      ok: false,
      issues: [{ code: "license-file-missing" }],
    });

    const wrongSize = await writePack(NodePath.join(incoming, "c"), {
      ...validFiles("c-pet"),
      "spritesheet.png": png(256, 100),
    });
    expect(await store.importFolder(wrongSize)).toMatchObject({
      ok: false,
      issues: [{ code: "atlas-size-mismatch" }],
    });
    expect(await store.list()).toHaveLength(1);
  });

  it("rejects a pack over 20 MiB", async () => {
    const source = await writePack(NodePath.join(incoming, "big"), validFiles("big-pet"));
    await NodeFSP.writeFile(NodePath.join(source, "huge.png"), new Uint8Array(21 * 1024 * 1024));
    expect(await store.importFolder(source)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "pack-too-large" })]),
    });
  });

  it("rejects a symbolic link instead of following it out of the pack", async () => {
    const source = await writePack(NodePath.join(incoming, "linked"), validFiles("linked-pet"));
    await NodeFSP.writeFile(NodePath.join(root, "secret.png"), png(1, 1));
    await NodeFSP.symlink(NodePath.join(root, "secret.png"), NodePath.join(source, "extra.png"));
    expect(await store.importFolder(source)).toMatchObject({
      ok: false,
      issues: [{ code: "disallowed-file", path: "extra.png" }],
    });
  });

  it("rejects a manifest that points outside the pack", async () => {
    const source = await writePack(NodePath.join(incoming, "esc"), {
      ...validFiles("esc-pet", {
        atlas: { image: "../secret.png", cell: [32, 32], grid: [8, 9] },
      }),
    });
    expect(await store.importFolder(source)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "unsafe-path" })]),
    });
  });

  it("will not let an import take a built-in id", async () => {
    const source = await writePack(NodePath.join(incoming, "fake"), validFiles("asou"));
    expect(await store.importFolder(source)).toMatchObject({
      ok: false,
      issues: [{ code: "id-reserved" }],
    });
  });

  it("replaces an imported pack that has the same id, whole", async () => {
    const first = await writePack(
      NodePath.join(incoming, "v1"),
      validFiles("lion", { version: "1.0.0" }),
    );
    await store.importFolder(first);
    const second = await writePack(NodePath.join(incoming, "v2"), {
      ...validFiles("lion", { version: "2.0.0", sounds: { waiting: "sounds/gong.mp3" } }),
      "sounds/gong.mp3": "mp3",
    });
    await store.importFolder(second);
    const lion = (await store.list()).find((pack) => pack.manifest.id === "lion");
    expect(lion?.manifest.version).toBe("2.0.0");
    expect((await NodeFSP.readdir(NodePath.join(petsRoot, "lion"))).sort()).toEqual([
      "LICENSE",
      "pet.json",
      "sounds",
      "spritesheet.png",
    ]);
    expect((await NodeFSP.readdir(petsRoot)).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("removes imported packs only", async () => {
    const source = await writePack(NodePath.join(incoming, "lion"), validFiles("lion"));
    await store.importFolder(source);
    expect(await store.remove("asou")).toBe(false);
    expect(await store.remove("missing")).toBe(false);
    expect(await store.remove("lion")).toBe(true);
    expect((await store.list()).map((pack) => pack.manifest.id)).toEqual(["asou"]);
    await expect(NodeFSP.stat(NodePath.join(petsRoot, "lion"))).rejects.toThrow();
  });

  it("serves only the files a manifest names", async () => {
    const source = await writePack(NodePath.join(incoming, "snd"), {
      ...validFiles("snd-pet", { sounds: { waiting: "sounds/gong.mp3" } }),
      "sounds/gong.mp3": "mp3",
      "sounds/other.mp3": "other",
    });
    await store.importFolder(source);
    expect(await store.file("snd-pet", "sounds/gong.mp3")).not.toBeNull();
    expect(await store.file("snd-pet", "sounds/other.mp3")).toBeNull();
    expect(await store.file("snd-pet", "../asou/pet.json")).toBeNull();
    expect(await store.file("snd-pet", "pet.json")).toBeNull();
  });

  it("previews with the preview image, else the whole sheet", async () => {
    expect((await store.preview("asou"))?.isSheet).toBe(true);
    const source = await writePack(NodePath.join(incoming, "pv"), {
      ...validFiles("pv-pet", { preview: "preview.png" }),
      "preview.png": png(64, 64),
    });
    await store.importFolder(source);
    expect((await store.preview("pv-pet"))?.isSheet).toBe(false);
  });
});
