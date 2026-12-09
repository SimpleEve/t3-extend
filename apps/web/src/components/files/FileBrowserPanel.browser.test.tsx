import { EnvironmentId, type ProjectEntry } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { COMPOSER_MENTION_DRAG_TYPE } from "~/components/chat/composerMentionDrag";
import { dismissContextMenu } from "~/contextMenuFallback";
import { render } from "../../../test/render";
import FileBrowserPanel from "./FileBrowserPanel";

const entries: readonly ProjectEntry[] = [
  { path: "src", kind: "directory" },
  { path: "README.md", kind: "file" },
];
const loadingDirectories: ReadonlySet<string> = new Set();
const directory: {
  entries: readonly ProjectEntry[];
  load: (path: string) => Promise<void>;
  refresh: () => void;
  revalidate: (directoryPath: string) => void;
  ready: boolean;
  error: null;
  isPending: boolean;
  loadingDirectories: ReadonlySet<string>;
} = {
  entries,
  load: () => Promise.resolve(),
  refresh: () => {},
  revalidate: () => {},
  ready: true,
  error: null,
  isPending: false,
  loadingDirectories,
};
const pathSearch = {
  entries: [],
  isPending: false,
  error: null,
  truncated: false,
  refresh: () => {},
};

vi.mock("./useDirectoryEntries", () => ({ useDirectoryEntries: () => directory }));
vi.mock("~/state/queries", () => ({ useProjectPathSearch: () => pathSearch }));
const fileMenu = {
  buildItems: (_target: { filePath: string; isDirectory?: boolean }) =>
    [] as Array<{ id: string; label: string }>,
};
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({
    buildItems: (target: { filePath: string; isDirectory?: boolean }) =>
      fileMenu.buildItems(target),
    activate: () => Promise.resolve(),
  }),
}));
const downloadFile = vi.fn();
vi.mock("./useFileDownload", () => ({ useFileDownload: () => downloadFile }));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: () => {} }));

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

function withDirectoryListing(listing: readonly ProjectEntry[]): Disposable {
  directory.entries = listing;
  return {
    [Symbol.dispose]: () => {
      directory.entries = entries;
      directory.ready = true;
    },
  };
}

describe("FileBrowserPanel", () => {
  it("dragging a file row carries a composer mention without opening it, and dragend releases it", async () => {
    const onOpenFile = vi.fn();
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={onOpenFile}
        workspaceMutationId={null}
      />,
    );
    await vi.waitFor(() => expect(findTreeRow("README.md")).not.toBeNull());
    const row = findTreeRow("README.md")!;

    const dataTransfer = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, dataTransfer }),
    );
    // The tree selects the row the drag picked up; mid-drag that must not open it.
    row.click();
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).toBe("true"));

    expect(dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toContain("README.md");
    expect(onOpenFile).not.toHaveBeenCalled();

    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, composed: true, dataTransfer }));
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).not.toBe("true"));

    row.click();
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(1));

    // The selection stays put, so reopening the selected file must not depend on a selection change.
    row.click();
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(2));
  });

  const linkListing: readonly ProjectEntry[] = [
    { path: "data", kind: "directory", symlink: { target: "/mnt/data" } },
    { path: "up", kind: "file", symlink: { target: "..", cycle: true } },
    { path: "gone.txt", kind: "file", symlink: { target: "missing.txt", broken: true } },
    { path: "slow.txt", kind: "file", symlink: { target: "/mnt/slow.txt", unresolved: true } },
    { path: "notes.txt", kind: "file", symlink: { target: "/mnt/notes.txt" } },
    { path: "alias.md", kind: "file", symlink: {} },
    { path: "README.md", kind: "file" },
  ];
  const renderLinks = (cwd: string, onOpenFile: (path: string) => void) => (
    <FileBrowserPanel
      environmentId={EnvironmentId.make("env-files-symlinks")}
      cwd={cwd}
      projectName="repo"
      selectedPath={null}
      selectedPathRevealId={0}
      onOpenFile={onOpenFile}
      workspaceMutationId={null}
    />
  );
  const decorations = (path: string) =>
    [...(findTreeRow(path)?.querySelectorAll<HTMLElement>("[title]") ?? [])].map((element) => [
      element.title,
      element.querySelector("svg")?.getAttribute("data-icon-name"),
    ]);

  it("marks symbolic links, opens ones that lead somewhere, and leaves the rest shut", async () => {
    const onOpenFile = vi.fn();
    using _listing = withDirectoryListing(linkListing);
    await using _screen = await render(renderLinks("/repo-symlinks", onOpenFile));
    await vi.waitFor(() => expect(findTreeRow("notes.txt")).not.toBeNull());

    expect(decorations("data/")).toEqual([["Symbolic link to /mnt/data", "t3-tree-icon-symlink"]]);
    expect(decorations("alias.md")).toEqual([["Symbolic link", "t3-tree-icon-symlink"]]);
    expect(decorations("gone.txt")).toEqual([
      ["Broken symbolic link to missing.txt", "t3-tree-icon-symlink-broken"],
    ]);
    expect(decorations("slow.txt")).toEqual([
      [
        "Symbolic link to /mnt/slow.txt (could not be resolved in time)",
        "t3-tree-icon-symlink-unresolved",
      ],
    ]);
    expect(decorations("README.md")).toEqual([]);
    // A link back to a parent folder is a leaf: no folder row to expand.
    expect(findTreeRow("up/")).toBeNull();
    expect(decorations("up")).toEqual([
      ["Symbolic link to .. (loops back to a parent folder)", "t3-tree-icon-symlink-cycle"],
    ]);
    // It still looks like a folder, not a file: Pierre's file icon is hidden under a folder one.
    const iconSlot = findTreeRow("up")!.querySelector<HTMLElement>('[data-item-section="icon"]')!;
    expect(getComputedStyle(iconSlot, "::after").maskImage).toContain("data:image/svg+xml");
    expect(getComputedStyle(iconSlot.firstElementChild!).visibility).toBe("hidden");

    for (const path of ["gone.txt", "slow.txt", "up"]) {
      findTreeRow(path)!.click();
      // The click still answers, by selecting the row.
      await vi.waitFor(() => expect(findTreeRow(path)!.getAttribute("aria-selected")).toBe("true"));
    }
    findTreeRow("notes.txt")!.click();
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(1));
    expect(onOpenFile).toHaveBeenCalledWith("notes.txt", "preview");
  });

  it("offers no way to open a broken or unresolved link, and treats a loop as a folder", async () => {
    using _listing = withDirectoryListing(linkListing);
    using buildItems = vi
      .spyOn(fileMenu, "buildItems")
      .mockReturnValue([{ id: "open", label: "Open it" }]);
    await using _screen = await render(renderLinks("/repo-symlink-menu", () => {}));
    using _menu = { [Symbol.dispose]: () => dismissContextMenu() };
    await vi.waitFor(() => expect(findTreeRow("notes.txt")).not.toBeNull());
    const openMenu = async (path: string) => {
      findTreeRow(path)!.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 2,
        }),
      );
      await expect
        .element(page.getByRole("menuitem", { name: "Copy mention", exact: true }))
        .toBeVisible();
    };
    const openItem = page.getByRole("menuitem", { name: "Open it", exact: true });

    for (const path of ["gone.txt", "slow.txt"]) {
      await openMenu(path);
      expect(openItem.query()).toBeNull();
      dismissContextMenu();
    }
    expect(buildItems).not.toHaveBeenCalled();

    await openMenu("up");
    await expect.element(openItem).toBeVisible();
    expect(buildItems).toHaveBeenLastCalledWith(
      expect.objectContaining({ filePath: "up", isDirectory: true }),
    );
  });

  it("does not expand all into links or anything behind them", async () => {
    using _listing = withDirectoryListing([
      { path: "src", kind: "directory" },
      { path: "src/deep", kind: "directory" },
      { path: "data", kind: "directory", symlink: { target: "/mnt/data" } },
      // Loaded because the user opened `data` earlier; what it holds is behind the link too.
      { path: "data/inner", kind: "directory" },
      { path: "data/notes.txt", kind: "file" },
      // The tree folds a folder that only holds one folder into that folder's row.
      { path: "solo", kind: "directory" },
      { path: "solo/only-link", kind: "directory", symlink: { target: "/mnt/only" } },
      { path: "solo/only-link/below", kind: "directory" },
      { path: "solo/only-link/note.txt", kind: "file" },
      // Here the link is the folder folded away, not the one the row ends at.
      { path: "chain", kind: "directory", symlink: { target: "/mnt/chain" } },
      { path: "chain/sub", kind: "directory" },
    ]);
    using load = vi.spyOn(directory, "load");
    await using _screen = await render(renderLinks("/repo-symlink-expand", () => {}));
    await vi.waitFor(() => expect(findTreeRow("data/")).not.toBeNull());

    await userEvent.click(page.getByRole("button", { name: "Expand all folders" }));
    await expect.element(page.getByRole("button", { name: "Collapse all folders" })).toBeVisible();
    // `solo` shares its row with the link below it; opening `solo` alone leaves the link shut.
    await vi.waitFor(() =>
      expect(load.mock.calls.map(([path]) => path).toSorted()).toEqual(["solo", "src", "src/deep"]),
    );
    expect(findTreeRow("solo/only-link/")!.getAttribute("aria-expanded")).toBe("false");
    expect(findTreeRow("data/")!.getAttribute("aria-expanded")).toBe("false");
    // A shared row keeps the mark whichever of its folders is the link.
    expect(decorations("solo/only-link/")).toEqual([
      ["Symbolic link to /mnt/only", "t3-tree-icon-symlink"],
    ]);
    expect(decorations("chain/sub/")).toEqual([
      ["Symbolic link to /mnt/chain", "t3-tree-icon-symlink"],
    ]);
    expect(findTreeRow("chain/sub/")!.getAttribute("aria-expanded")).toBe("false");

    // A link still opens by hand, and expand all leaves the folders inside it shut.
    findTreeRow("data/")!.click();
    await vi.waitFor(() => expect(findTreeRow("data/inner/")).not.toBeNull());
    expect(findTreeRow("data/inner/")!.getAttribute("aria-expanded")).toBe("false");
    expect(load.mock.calls.map(([path]) => path)).toContain("data");
    expect(load.mock.calls.map(([path]) => path)).not.toContain("data/inner");
  });

  it("keeps an open search accurate when a very large folder listing arrives", async () => {
    const renderPanel = () => (
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo-large-folder-3"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />
    );
    using _listing = withDirectoryListing([
      ...entries,
      { path: "lib", kind: "directory" },
      { path: "lib/generated-existing.ts", kind: "file" },
    ]);
    await using screen = await render(renderPanel());
    const search = page.getByRole("searchbox", { name: "Search repo files" });
    await userEvent.fill(search, "generated-");
    await vi.waitFor(() => expect(findTreeRow("lib/generated-existing.ts")).not.toBeNull());

    directory.entries = [
      ...directory.entries,
      ...Array.from({ length: 2_000 }, (_, index): ProjectEntry => {
        const name = String((index * 7_919) % 2_000).padStart(4, "0");
        return { path: `src/generated-${name}.ts`, kind: "file" };
      }),
    ];
    await screen.rerender(renderPanel());

    await vi.waitFor(() => expect(findTreeRow("src/generated-0000.ts")).not.toBeNull());
    expect(findTreeRow("lib/generated-existing.ts")).not.toBeNull();
    await expect.element(search).toHaveValue("generated-");
  });
});
