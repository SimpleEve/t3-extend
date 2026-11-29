// @effect-diagnostics nodeBuiltinImport:off -- The store works on real folders, so the tests build real ones.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { PetPackStore } from "./PetPackStore.ts";
import { installPack, readPackFolder } from "./petPackFs.ts";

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

  it("lists and loads an installed pack written with the older orb shape", async () => {
    await writePack(NodePath.join(petsRoot, "old-orb"), {
      ...validFiles("old-orb", {
        orb: { image: "orb.png", cell: [16, 16], states: ["idle", "waiting"] },
      }),
      "orb.png": png(32, 16),
    });
    const listed = (await store.list()).find((pack) => pack.manifest.id === "old-orb");
    expect(listed?.manifest.orb).toMatchObject({ frames: 2, cell: [16, 16] });
    const payload = await store.load("old-orb");
    expect(payload?.orb?.length).toBe(33);
  });

  it("keeps an installed pack whose orb is malformed, without the orb", async () => {
    await writePack(NodePath.join(petsRoot, "bad-orb"), {
      ...validFiles("bad-orb", { orb: { image: "orb.png", cell: [16, 12], frames: 2 } }),
      "orb.png": png(32, 12),
    });
    const listed = (await store.list()).find((pack) => pack.manifest.id === "bad-orb");
    expect(listed).toBeDefined();
    expect(listed?.manifest.orb).toBeUndefined();
    const payload = await store.load("bad-orb");
    expect(payload?.spritesheet.length).toBe(33);
    expect(payload?.orb).toBeNull();
  });

  it("imports a pack with a bad orb and says what was left out", async () => {
    const source = await writePack(
      NodePath.join(incoming, "half"),
      validFiles("half", { orb: { image: "missing.png", cell: [16, 16], frames: 2 } }),
    );
    const result = await store.importFolder(source);
    expect(result).toMatchObject({
      ok: true,
      pack: { manifest: { id: "half" } },
      warnings: [{ code: "file-missing", path: "orb.image" }],
    });
    expect((await store.load("half"))?.orb).toBeNull();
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
    await store.importFolder(second, { replace: true });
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

  it("ignores .DS_Store, resource forks and __MACOSX when importing and listing", async () => {
    const source = await writePack(NodePath.join(incoming, "finder"), {
      ...validFiles("finder-pet"),
      ".DS_Store": "x",
      "._spritesheet.png": "x",
      "__MACOSX/._pet.json": "x",
      "Thumbs.db": "x",
    });
    expect(await store.importFolder(source)).toMatchObject({ ok: true });
    expect((await NodeFSP.readdir(NodePath.join(petsRoot, "finder-pet"))).sort()).toEqual([
      "LICENSE",
      "pet.json",
      "spritesheet.png",
    ]);
    await NodeFSP.writeFile(NodePath.join(petsRoot, "finder-pet", ".DS_Store"), "x");
    expect((await store.list()).map((pack) => pack.manifest.id)).toContain("finder-pet");
  });

  it("turns an unreadable subfolder into a refused pack instead of throwing", async () => {
    const source = await writePack(NodePath.join(incoming, "locked"), validFiles("locked-pet"));
    const sub = NodePath.join(source, "sounds");
    await NodeFSP.mkdir(sub);
    await NodeFSP.chmod(sub, 0o000);
    try {
      const result = await store.importFolder(source);
      expect(result).toMatchObject({ ok: false, reason: "invalid" });
      expect(result.ok === false && result.reason === "invalid" && result.issues[0]?.code).toBe(
        "read-failed",
      );
      await NodeFSP.mkdir(NodePath.join(petsRoot, "locked-pet"), { recursive: true });
      await NodeFSP.chmod(NodePath.join(petsRoot, "locked-pet"), 0o000);
      expect((await store.list()).map((pack) => pack.manifest.id)).toEqual(["asou"]);
    } finally {
      await NodeFSP.chmod(sub, 0o755);
      await NodeFSP.chmod(NodePath.join(petsRoot, "locked-pet"), 0o755).catch(() => undefined);
    }
  });

  it("refuses a pack whose file turns into a link between the check and the copy", async () => {
    const source = await writePack(NodePath.join(incoming, "swap"), validFiles("swap-pet"));
    const checked = await readPackFolder(source, { rejectNonCommercial: false });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    await NodeFSP.writeFile(NodePath.join(root, "outside.png"), png(256, 288));
    await NodeFSP.rm(NodePath.join(source, "spritesheet.png"));
    await NodeFSP.symlink(
      NodePath.join(root, "outside.png"),
      NodePath.join(source, "spritesheet.png"),
    );
    await expect(
      installPack({
        source,
        petsRoot,
        manifest: checked.inspection.manifest,
        files: checked.files,
        needsGeneratedLicense: false,
        converted: false,
      }),
    ).rejects.toThrow(/changed while it was being imported/u);
    expect((await NodeFSP.readdir(petsRoot)).filter((name) => name !== "asou")).toEqual([]);
  });

  it("refuses a file that grew after it was checked", async () => {
    const source = await writePack(NodePath.join(incoming, "grow"), validFiles("grow-pet"));
    const checked = await readPackFolder(source, { rejectNonCommercial: false });
    if (!checked.ok) throw new Error("expected a valid pack");
    await NodeFSP.appendFile(NodePath.join(source, "LICENSE"), "more");
    await expect(
      installPack({
        source,
        petsRoot,
        manifest: checked.inspection.manifest,
        files: checked.files,
        needsGeneratedLicense: false,
        converted: false,
      }),
    ).rejects.toThrow(/changed while it was being imported/u);
  });

  it("refuses a folder with too many files instead of cutting the list short", async () => {
    const source = await writePack(NodePath.join(incoming, "many"), validFiles("many-pet"));
    for (let index = 0; index < 205; index += 1) {
      await NodeFSP.writeFile(NodePath.join(source, `extra-${index}.png`), "x");
    }
    expect(await store.importFolder(source)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "too-many-files" })]),
    });
  });

  it("asks before replacing an imported pack with the same id", async () => {
    const first = await writePack(
      NodePath.join(incoming, "v1"),
      validFiles("lion", { version: "1.0.0" }),
    );
    await store.importFolder(first);
    const second = await writePack(
      NodePath.join(incoming, "v2"),
      validFiles("lion", { version: "2.0.0" }),
    );
    expect(await store.importFolder(second)).toMatchObject({
      ok: false,
      reason: "exists",
      existing: { manifest: { version: "1.0.0" } },
      incoming: { manifest: { version: "2.0.0" } },
    });
    expect((await store.list()).find((pack) => pack.manifest.id === "lion")?.manifest.version).toBe(
      "1.0.0",
    );
    expect(await store.importFolder(second, { replace: true })).toMatchObject({ ok: true });
    expect((await store.list()).find((pack) => pack.manifest.id === "lion")?.manifest.version).toBe(
      "2.0.0",
    );
  });

  it("looks packs up from the last scan until a pack is imported or removed", async () => {
    const source = await writePack(NodePath.join(incoming, "lion"), validFiles("lion"));
    await store.importFolder(source);
    expect(await store.load("lion")).not.toBeNull();
    // Breaking the pack's manifest on disk is not seen by a lookup that reuses the scan...
    await NodeFSP.writeFile(NodePath.join(petsRoot, "lion", "pet.json"), "{");
    expect(await store.file("lion", "pet.json")).toBeNull();
    expect(await store.load("lion")).not.toBeNull();
    // ...but the settings page's list rescans, and the broken pack drops out.
    expect((await store.list()).map((pack) => pack.manifest.id)).toEqual(["asou"]);
    expect(await store.load("lion")).toBeNull();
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
