import { expect, it } from "vite-plus/test";

import { buildFileTree, flattenFileTree } from "./fileTree";

it("prunes unmatched subtrees without losing adjacent rows or their depths", () => {
  const nodes = buildFileTree([
    { kind: "file", path: "root/a/hidden.txt" },
    { kind: "file", path: "root/b/match.txt" },
    { kind: "file", path: "root/b/other.txt" },
    { kind: "file", path: "root/c/hidden.txt" },
    { kind: "file", path: "tail.txt" },
  ]);
  const expanded = new Set(["root", "root/a", "root/b", "root/c"]);
  const rows = (searchResultPaths: ReadonlySet<string> | null) =>
    flattenFileTree({ nodes, expanded, searchResultPaths }).map(
      ({ node, depth }) => `${depth}:${node.path}`,
    );

  expect(rows(new Set(["root/b/match.txt", "tail.txt"]))).toEqual([
    "0:root",
    "1:root/b",
    "2:root/b/match.txt",
    "0:tail.txt",
  ]);
  expect(rows(new Set(["root/b"]))).toEqual(["0:root", "1:root/b"]);
  expect(rows(new Set())).toEqual([]);
  expect(rows(null)).toEqual([
    "0:root",
    "1:root/a",
    "2:root/a/hidden.txt",
    "1:root/b",
    "2:root/b/match.txt",
    "2:root/b/other.txt",
    "1:root/c",
    "2:root/c/hidden.txt",
    "0:tail.txt",
  ]);
  expect(flattenFileTree({ nodes, expanded: new Set() }).map(({ node }) => node.path)).toEqual([
    "root",
    "tail.txt",
  ]);
});

it("carries each link on its node, sorts loops with folders and never walks into one", () => {
  const nodes = buildFileTree([
    { kind: "file", path: "gone", symlink: { target: "missing", broken: true } },
    { kind: "file", path: "plain.txt" },
    { kind: "file", path: "up", symlink: { target: "..", cycle: true } },
    { kind: "directory", path: "data", symlink: { target: "/mnt/data" } },
  ]);
  expect(nodes.map((node) => node.path)).toEqual(["data", "up", "gone", "plain.txt"]);
  expect(nodes[0]?.symlink).toEqual({ target: "/mnt/data" });
  expect(nodes.at(-1)).not.toHaveProperty("symlink");
  // Even when a stale expansion names the loop, its row is not followed.
  const withChild = nodes.map((node) =>
    node.path === "up"
      ? { ...node, children: [{ path: "up/x", name: "x", kind: "file" as const, children: [] }] }
      : node,
  );
  expect(
    flattenFileTree({ nodes: withChild, expanded: new Set(["up"]) }).map((row) => row.node.path),
  ).toEqual(["data", "up", "gone", "plain.txt"]);
});
