import type { ScopedRuntimeCache } from "@t3tools/client-runtime/fork/runtime/summary";
import type { EnvironmentId, IsoDateTime, ProjectId } from "@t3tools/contracts";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { RuntimeCachesView } from "./RuntimeCachesView";

const ENV_LOCAL = "env:local" as EnvironmentId;
const NOW_MS = Date.UTC(2026, 11, 25, 10, 0, 0);

const SAMPLE_CACHES: readonly ScopedRuntimeCache[] = [
  {
    id: "ws:/repo/demo:vite-cache",
    scope: "workspace",
    kind: "vite-cache",
    projectId: "proj-1" as ProjectId,
    projectName: "demo-app",
    repositoryPath: "/repo/demo",
    workspacePath: "/repo/demo",
    displayPath: "node_modules/.vite",
    paths: ["/repo/demo/node_modules/.vite"],
    itemCount: 8,
    bytes: 5_000_000,
    lastModifiedAt: "2026-12-25T09:00:00.000Z" as IsoDateTime,
    safety: "safe",
    status: "safe",
    lockReason: null,
    environmentId: ENV_LOCAL,
    environmentLabel: "Local",
    isLocalEnvironment: true,
    projectKey: `${ENV_LOCAL}:proj-1`,
    selectionKey: `cache:${ENV_LOCAL}:ws:/repo/demo:vite-cache`,
  },
  {
    id: "runtime:t3-rotated-logs",
    scope: "t3-runtime",
    kind: "t3-rotated-logs",
    projectId: null,
    projectName: null,
    repositoryPath: null,
    workspacePath: null,
    displayPath: "/Users/alice/.t3extend/userdata/logs",
    paths: ["/Users/alice/.t3extend/userdata/logs/server.trace.ndjson.1"],
    itemCount: 4,
    bytes: 12_000_000,
    lastModifiedAt: "2026-12-24T09:00:00.000Z" as IsoDateTime,
    safety: "safe",
    status: "safe",
    lockReason: null,
    environmentId: ENV_LOCAL,
    environmentLabel: "Local",
    isLocalEnvironment: true,
    projectKey: null,
    selectionKey: `cache:${ENV_LOCAL}:runtime:t3-rotated-logs`,
  },
  {
    id: "ws:/repo/demo:rust-target",
    scope: "workspace",
    kind: "rust-target",
    projectId: "proj-1" as ProjectId,
    projectName: "demo-app",
    repositoryPath: "/repo/demo",
    workspacePath: "/repo/demo",
    displayPath: "native/target",
    paths: ["/repo/demo/native/target"],
    itemCount: 200,
    bytes: 250_000_000,
    lastModifiedAt: "2026-12-23T09:00:00.000Z" as IsoDateTime,
    safety: "caution",
    status: "caution",
    lockReason: null,
    environmentId: ENV_LOCAL,
    environmentLabel: "Local",
    isLocalEnvironment: true,
    projectKey: `${ENV_LOCAL}:proj-1`,
    selectionKey: `cache:${ENV_LOCAL}:ws:/repo/demo:rust-target`,
  },
  {
    id: "runtime:t3-server-browser-cache",
    scope: "t3-runtime",
    kind: "t3-server-browser-cache",
    projectId: null,
    projectName: null,
    repositoryPath: null,
    workspacePath: null,
    displayPath: "/Users/alice/.t3extend/userdata/server-browser/profiles",
    paths: ["/Users/alice/.t3extend/userdata/server-browser/profiles/default/Default/Cache"],
    itemCount: 15,
    bytes: 8_000_000,
    lastModifiedAt: "2026-12-25T09:50:00.000Z" as IsoDateTime,
    safety: "safe",
    status: "protected",
    lockReason: "active-browser",
    environmentId: ENV_LOCAL,
    environmentLabel: "Local",
    isLocalEnvironment: true,
    projectKey: null,
    selectionKey: `cache:${ENV_LOCAL}:runtime:t3-server-browser-cache`,
  },
  {
    id: "toolchain:npm-cache",
    scope: "toolchain",
    kind: "npm-cache",
    projectId: null,
    projectName: null,
    repositoryPath: null,
    workspacePath: null,
    displayPath: "/Users/alice/.npm/_cacache",
    paths: ["/Users/alice/.npm/_cacache"],
    itemCount: 4,
    bytes: 7_700_000,
    lastModifiedAt: "2026-12-24T08:00:00.000Z" as IsoDateTime,
    safety: "caution",
    status: "caution",
    lockReason: null,
    environmentId: ENV_LOCAL,
    environmentLabel: "Local",
    isLocalEnvironment: true,
    projectKey: null,
    selectionKey: `cache:${ENV_LOCAL}:toolchain:npm-cache`,
  },
];

function Harness(props: {
  readonly onCleanSelected: (caches: readonly ScopedRuntimeCache[]) => void;
  readonly onCleanSingle: (cache: ScopedRuntimeCache) => void;
}) {
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(() => new Set());
  const [includedCaution, setIncludedCaution] = useState<ReadonlySet<string>>(() => new Set());

  const isCacheChecked = (cache: ScopedRuntimeCache) => {
    if (cache.status === "safe") return !excluded.has(cache.selectionKey);
    if (cache.status === "caution") return includedCaution.has(cache.selectionKey);
    return false;
  };

  return (
    <div className="flex h-[560px] flex-col">
      <RuntimeCachesView
        caches={SAMPLE_CACHES}
        allCaches={SAMPLE_CACHES}
        effectiveProjectKey={null}
        isLoading={false}
        hasLoaded
        nowMs={NOW_MS}
        busyKey={null}
        visualForProject={() => null}
        isCacheChecked={isCacheChecked}
        onToggleCache={(cache) => {
          if (cache.status === "safe") {
            setExcluded((prev) => {
              const next = new Set(prev);
              if (next.has(cache.selectionKey)) next.delete(cache.selectionKey);
              else next.add(cache.selectionKey);
              return next;
            });
          } else if (cache.status === "caution") {
            setIncludedCaution((prev) => {
              const next = new Set(prev);
              if (next.has(cache.selectionKey)) next.delete(cache.selectionKey);
              else next.add(cache.selectionKey);
              return next;
            });
          }
        }}
        onSelectSafeCaches={(items) => {
          setExcluded((prev) => {
            const next = new Set(prev);
            for (const item of items) next.delete(item.selectionKey);
            return next;
          });
        }}
        onClearCacheSelection={(items) => {
          setExcluded((prev) => {
            const next = new Set(prev);
            for (const item of items) {
              if (item.status === "safe") next.add(item.selectionKey);
            }
            return next;
          });
          setIncludedCaution(new Set());
        }}
        onClearProjectFilter={() => {}}
        onOpenFolder={() => {}}
        onCleanSingle={props.onCleanSingle}
        onCleanSelected={props.onCleanSelected}
      />
    </div>
  );
}

describe("RuntimeCachesView", () => {
  it("pre-selects safe caches, keeps slow-rebuild caches opt-in, locks protected caches, and dispatches cleanup", async () => {
    const onCleanSelected = vi.fn();
    const onCleanSingle = vi.fn();

    await using _screen = await render(
      <Harness onCleanSelected={onCleanSelected} onCleanSingle={onCleanSingle} />,
      { router: false },
    );

    // Both safe caches are pre-selected (2), while caution and protected are not.
    await expect.element(page.getByText("Vite cache")).toBeVisible();
    await expect.element(page.getByText("Rotated logs & snapshots")).toBeVisible();
    await expect.element(page.getByText("Rust target build")).toBeVisible();
    await expect.element(page.getByText("Preview browser disk cache")).toBeVisible();

    const cleanBtn = page.getByRole("button", { name: "Clean selected (2)" });
    await expect.element(cleanBtn).toBeEnabled();

    // Opt in to the heavy Rust target build cache.
    await userEvent.click(page.getByRole("checkbox", { name: "Select Rust target build" }));
    const updatedBtn = page.getByRole("button", { name: "Clean selected (3)" });
    await expect.element(updatedBtn).toBeVisible();

    await userEvent.click(updatedBtn);
    expect(onCleanSelected).toHaveBeenCalledTimes(1);
    const cleanedCall = (onCleanSelected.mock.calls[0]?.[0] ?? []) as readonly ScopedRuntimeCache[];
    const cleanedIds = cleanedCall.map((c) => c.kind);
    expect(cleanedIds).toEqual(["vite-cache", "t3-rotated-logs", "rust-target"]);

    // Section headers collapse and re-expand their rows on click.
    const runtimeHeader = page.getByRole("button", { name: /Runtime environment caches \(2\)/ });
    await expect.element(runtimeHeader).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(runtimeHeader);
    await expect.element(runtimeHeader).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText("Rotated logs & snapshots")).not.toBeInTheDocument();
    await userEvent.click(runtimeHeader);
    await expect.element(page.getByText("Rotated logs & snapshots")).toBeVisible();

    // Toolchain tab is strictly separated from Runtime tab.
    await userEvent.click(page.getByRole("button", { name: /Toolchain 1/ }));
    await expect.element(page.getByText("npm cache")).toBeVisible();
    await expect.element(page.getByText("Rotated logs & snapshots")).not.toBeInTheDocument();

    // Filter to Runtime scope hides workspace and toolchain entries.
    await userEvent.click(page.getByRole("button", { name: /Runtime 2/ }));
    await expect.element(page.getByText("Rotated logs & snapshots")).toBeVisible();
    await expect.element(page.getByText("Vite cache")).not.toBeInTheDocument();
    await expect.element(page.getByText("npm cache")).not.toBeInTheDocument();

    // Single-row clean button invokes onCleanSingle for non-protected entries.
    await userEvent.click(page.getByRole("button", { name: "Clean cache" }));
    expect(onCleanSingle).toHaveBeenCalledTimes(1);
    const singleTarget = onCleanSingle.mock.calls[0]?.[0] as ScopedRuntimeCache | undefined;
    expect(singleTarget?.kind).toBe("t3-rotated-logs");
  });
});
