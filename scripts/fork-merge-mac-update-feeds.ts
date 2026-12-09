// @effect-diagnostics nodeBuiltinImport:off - A dependency-free step of the release workflow.
// T3 Extend: the arm64 and x64 DMG jobs each write their own macOS manifest; an installed app reads one
// `latest-mac.yml`, and electron-updater on an Intel Mac skips the files whose name contains "arm64".
// The release job has no node_modules, so this uses the dependency-free manifest helpers directly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import {
  mergeUpdateManifests,
  parseUpdateManifest,
  serializeUpdateManifest,
} from "./lib/update-manifest.ts";

/** Folds `latest-mac-x64.yml` into `latest-mac.yml` in `directory` and removes the x64 file. */
export function mergeMacUpdateFeeds(directory: string): void {
  const arm64Path = NodePath.join(directory, "latest-mac.yml");
  const x64Path = NodePath.join(directory, "latest-mac-x64.yml");
  const read = (filePath: string) =>
    parseUpdateManifest(NodeFS.readFileSync(filePath, "utf8"), filePath, "macOS");
  const merged = mergeUpdateManifests(read(arm64Path), read(x64Path), "macOS");
  NodeFS.writeFileSync(arm64Path, serializeUpdateManifest(merged, { platformLabel: "macOS" }));
  NodeFS.rmSync(x64Path);
}

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({ options: { dir: { type: "string" } } });
  if (!values.dir) throw new Error("--dir is required.");
  mergeMacUpdateFeeds(values.dir);
  process.stdout.write(NodeFS.readFileSync(NodePath.join(values.dir, "latest-mac.yml"), "utf8"));
}
