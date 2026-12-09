// fork: guards the CJS evaluation order of the thread-list modules. Dev bundling reads every
// export of a module the moment it finishes (`registerExportsForReactRefresh`), so a module that
// re-exports a binding still being initialized throws at startup—before React runs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

const repoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../../../..",
);
const RUNTIME_STATE = "packages/client-runtime/src/state";
const MOBILE_SRC = "apps/mobile/src";

const packagesByName = (() => {
  const map = new Map<string, string>();
  const dir = NodePath.join(repoRoot, "packages");
  for (const name of NodeFS.readdirSync(dir)) {
    const manifest = NodePath.join(dir, name, "package.json");
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(manifest, "utf8")) as {
        name?: string;
        exports?: Record<string, string | { default?: string }>;
      };
      if (parsed.name) map.set(parsed.name, NodePath.join(dir, name));
    } catch {
      // A package without a readable manifest contributes no import target.
    }
  }
  return map;
})();

function resolveSpecifier(from: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith(".")) base = NodePath.resolve(NodePath.dirname(from), specifier);
  else {
    const packageName = specifier.startsWith("@")
      ? `@${specifier.split("/")[1] ?? ""}`
      : (specifier.split("/")[0] ?? "");
    const dir = packagesByName.get(packageName);
    if (!dir) return null;
    const manifest = JSON.parse(
      NodeFS.readFileSync(NodePath.join(dir, "package.json"), "utf8"),
    ) as {
      exports?: Record<string, string | { default?: string }>;
    };
    const key = `./${specifier.slice(packageName.length + 1)}`;
    const entry = manifest.exports?.[key];
    base = NodePath.join(dir, typeof entry === "string" ? entry : (entry?.default ?? ""));
    if (!entry) return null;
  }
  if (base === null) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, NodePath.join(base, "index.ts")]) {
    try {
      return NodeFS.statSync(candidate).isFile() ? candidate : null;
    } catch {
      continue;
    }
  }
  return null;
}

interface ExportSource {
  readonly kind: "self" | "module";
  readonly file?: string;
  readonly name?: string;
}

interface ModuleGraph {
  readonly imports: Map<string, string[]>;
  readonly exports: Map<string, Map<string, ExportSource>>;
  readonly stars: Map<string, string[]>;
  /** Names that exist only at type level, so the runtime never reads them. */
  readonly typeNames: Map<string, Set<string>>;
}

const IMPORT_FROM = /^[ \t]*import\s+(type\s+)?([\s\S]*?)\sfrom\s*"([^"]+)";?/gm;
const IMPORT_BARE = /^[ \t]*import\s+"([^"]+)";?/gm;
const EXPORT_FROM = /^[ \t]*export\s+(type\s+)?\{([\s\S]*?)\}\s*from\s*"([^"]+)";?/gm;
const EXPORT_STAR = /^[ \t]*export\s*\*\s*(?:as\s+\w+\s*)?from\s*"([^"]+)";?/gm;
const EXPORT_LOCAL_REEXPORT = /^[ \t]*export\s+(type\s+)?\{([\s\S]*?)\};?/gm;
const EXPORT_DECL =
  /^[ \t]*export\s+(?:const|let|var|function|class|async\s+function|type|interface|enum)\s+([A-Za-z0-9_$]+)/gm;

function parseModule(file: string, graph: ModuleGraph): void {
  if (graph.imports.has(file)) return;
  graph.imports.set(file, []);
  const text = NodeFS.readFileSync(file, "utf8");
  const imports = graph.imports.get(file)!;
  const names = new Map<string, ExportSource>();
  const stars: string[] = [];
  graph.exports.set(file, names);
  graph.stars.set(file, stars);
  const typeNames = new Set<string>();
  graph.typeNames.set(file, typeNames);
  for (const match of text.matchAll(/^[ \t]*export\s+(?:type|interface)\s+([A-Za-z0-9_$]+)/gm)) {
    typeNames.add(match[1]!);
  }
  const imported = new Map<string, { file: string; name: string }>();
  const push = (specifier: string) => {
    const target = resolveSpecifier(file, specifier);
    if (target !== null && !imports.includes(target)) imports.push(target);
    return target;
  };
  const parseImportClause = (clause: string, target: string) => {
    for (const part of clause.replace(/^\{|\}$/g, "").split(",")) {
      const piece = part.trim().replace(/^type\s+/, "");
      if (piece.length === 0) continue;
      const [local, alias] = piece.split(/\s+as\s+/);
      if (local !== undefined) {
        imported.set((alias ?? local).trim(), { file: target, name: local.trim() });
      }
    }
  };

  for (const match of text.matchAll(IMPORT_FROM)) {
    if (match[1] !== undefined) continue;
    const target = push(match[3]!);
    if (target !== null) parseImportClause(match[2]!, target);
  }
  for (const match of text.matchAll(IMPORT_BARE)) push(match[1]!);
  for (const match of text.matchAll(EXPORT_FROM)) {
    if (match[1] !== undefined) continue;
    const target = push(match[3]!);
    for (const part of match[2]!.split(",")) {
      const piece = part.trim();
      if (piece.length === 0) continue;
      const [local, alias] = piece.split(/\s+as\s+/);
      if (local === undefined) continue;
      const name = (alias ?? local).trim();
      names.set(
        name,
        target === null ? { kind: "self" } : { kind: "module", file: target, name: local.trim() },
      );
    }
  }
  for (const match of text.matchAll(EXPORT_STAR)) {
    const target = push(match[1]!);
    if (target !== null && !stars.includes(target)) stars.push(target);
  }
  const withoutFrom = text.replace(EXPORT_FROM, "");
  for (const match of withoutFrom.matchAll(EXPORT_LOCAL_REEXPORT)) {
    if (match[1] !== undefined) continue;
    for (const part of match[2]!.split(",")) {
      const piece = part.trim().replace(/^type\s+/, "");
      if (piece.length === 0) continue;
      const [local, alias] = piece.split(/\s+as\s+/);
      if (local === undefined) continue;
      const name = (alias ?? local).trim();
      const source = imported.get(local.trim());
      names.set(
        name,
        source === undefined
          ? { kind: "self" }
          : { kind: "module", file: source.file, name: source.name },
      );
    }
  }
  for (const match of text.matchAll(EXPORT_DECL)) {
    if (!names.has(match[1]!)) names.set(match[1]!, { kind: "self" });
  }
  for (const dep of imports) parseModule(dep, graph);
}

function ownerOf(graph: ModuleGraph, file: string, name: string, seen = new Set<string>()): string {
  const key = `${file}\u0000${name}`;
  if (seen.has(key)) return file;
  seen.add(key);
  const direct = graph.exports.get(file)?.get(name);
  if (direct !== undefined) {
    return direct.kind === "module" && direct.file !== undefined
      ? ownerOf(graph, direct.file, direct.name ?? name, seen)
      : file;
  }
  for (const star of graph.stars.get(file) ?? []) {
    if (graph.exports.get(star)?.has(name) === true) return ownerOf(graph, star, name, seen);
  }
  return file;
}

/** A module's load in Metro's dev runtime: its body, then React Refresh reads every export. */
function violationsFrom(graph: ModuleGraph, entry: string): string[] {
  const state = new Map<string, "loading" | "done">();
  const violations: string[] = [];
  const load = (file: string) => {
    if (state.has(file)) return;
    state.set(file, "loading");
    for (const dep of graph.imports.get(file) ?? []) load(dep);
    state.set(file, "done");
    const exportedNames = (module: string, seen = new Set<string>()): string[] => {
      if (seen.has(module)) return [];
      seen.add(module);
      return [
        ...(graph.exports.get(module)?.keys() ?? []),
        ...(graph.stars.get(module) ?? []).flatMap((star) => exportedNames(star, seen)),
      ];
    };
    for (const name of exportedNames(file)) {
      const owner = ownerOf(graph, file, name);
      if (graph.typeNames.get(owner)?.has(name) === true) continue;
      if (state.get(owner) !== "done") {
        violations.push(
          `${NodePath.relative(repoRoot, file)} re-exports ${name}, owned by ${NodePath.relative(repoRoot, owner)}, before it finished loading`,
        );
      }
    }
  };
  load(entry);
  return violations;
}

const ENTRIES = [
  `${MOBILE_SRC}/persistence/mobile-preferences.ts`,
  `${MOBILE_SRC}/persistence/imperative.ts`,
  `${MOBILE_SRC}/fork/threadListProjectView.ts`,
  `${MOBILE_SRC}/fork/threadListViewState.ts`,
  `${MOBILE_SRC}/features/threads/useThreadListV2.ts`,
  `${MOBILE_SRC}/features/threads/thread-list-v2-items.tsx`,
  `${MOBILE_SRC}/features/home/HomeScreen.tsx`,
  `${RUNTIME_STATE}/threadGrouping.ts`,
  `${RUNTIME_STATE}/threadList.ts`,
  `${RUNTIME_STATE}/threadStatus.ts`,
];

describe("thread list module cycles", () => {
  it("loads every early entry without reading an export that is still initializing", () => {
    const graph: ModuleGraph = {
      imports: new Map(),
      exports: new Map(),
      stars: new Map(),
      typeNames: new Map(),
    };
    const failures: string[] = [];
    for (const entry of ENTRIES) {
      try {
        parseModule(NodePath.join(repoRoot, entry), graph);
      } catch {
        continue;
      }
      failures.push(...violationsFrom(graph, NodePath.join(repoRoot, entry)));
    }
    expect(failures).toEqual([]);
  });
});
