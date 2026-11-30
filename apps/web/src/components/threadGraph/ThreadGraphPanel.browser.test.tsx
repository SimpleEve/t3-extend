// fork: thread graph
import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  MessageId,
  ProviderDriverKind,
  ThreadId,
  ThreadRelationGraphError,
  type ThreadRelationEdge,
  type ThreadRelationGraph,
  type ThreadRelationMessagesResult,
  type ThreadRelationNode,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { isMessageJumpActivation } from "../../lib/assistantCitationNavigation";

const state = vi.hoisted(() => ({
  graphAtom: null as unknown,
  messagesAtom: null as unknown,
  messagesInput: vi.fn(),
  navigate: vi.fn(),
  openLinked: vi.fn(),
  environments: new Map<string, unknown>(),
  links: new Map<string, string>(),
  shells: new Map<string, unknown>(),
  providers: new Map<string, unknown>(),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => state.navigate,
}));
vi.mock("../../state/threadRelationGraph", () => ({
  threadRelationGraphEnvironment: {
    graph: () => state.graphAtom,
    messages: (target: { input: unknown }) => {
      state.messagesInput(target.input);
      return state.messagesAtom;
    },
  },
}));
vi.mock("../../state/entities", () => {
  const shell = (ref: { threadId: string }) => state.shells.get(ref.threadId) ?? null;
  return {
    readThreadShell: shell,
    useQuietThreadShell: shell,
    readEnvironmentSupportsThreadGraph: (id: string) =>
      (state.environments.get(id) as ReturnType<typeof environment> | undefined)?.serverConfig
        .threadRelationGraph === true,
  };
});
vi.mock("../../state/environments", () => ({
  useEnvironment: (id: string) => state.environments.get(id) ?? null,
  useEnvironmentProviders: () => state.providers,
}));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => state.links }));
vi.mock("../../lib/sideChatPane", async (original) => ({
  ...(await original<typeof import("../../lib/sideChatPane")>()),
  openLinkedThreadRead: state.openLinked,
}));
vi.mock("../../hooks/useSettings", () => ({
  getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  useClientSettings: (select: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    select(DEFAULT_CLIENT_SETTINGS),
}));

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import ThreadGraphPanel from "./ThreadGraphPanel";

const LOCAL = EnvironmentId.make("local-env");
const REMOTE = EnvironmentId.make("remote-env");

const EPOCH = Date.UTC(2026, 10, 30, 12);
const ago = (minutes: number) => DateTime.makeUnsafe(EPOCH - minutes * 60_000);

function node(
  id: string,
  title: string,
  status: ThreadRelationNode["status"],
  extra: Partial<ThreadRelationNode> = {},
): ThreadRelationNode {
  return {
    threadId: ThreadId.make(id),
    environmentId: LOCAL,
    title,
    driver: ProviderDriverKind.make("codex"),
    model: "model-large",
    status,
    createdAt: ago(60),
    startedAt: null,
    endedAt: null,
    promptHead: null,
    origin: null,
    ...extra,
  };
}

const edge = (
  kind: ThreadRelationEdge["kind"],
  from: string,
  to: string,
  extra: Partial<ThreadRelationEdge> = {},
): ThreadRelationEdge => ({ kind, from: ThreadId.make(from), to: ThreadId.make(to), ...extra });

/** A launched B and C; B delegated three agents, of which the test one has ended. */
const graph: ThreadRelationGraph = {
  rootThreadId: ThreadId.make("a"),
  generatedAt: ago(0),
  nodes: [
    node("a", "Ship the release", "idle", { model: "model-lead" }),
    node("b", "Batch one", "running", { createdAt: ago(50), origin: "launched" }),
    node("c", "Batch two", "idle", { createdAt: ago(40), origin: "launched" }),
    node("impl", "Build the panel", "idle", {
      createdAt: ago(30),
      promptHead: "Run /eo-implement for this batch.",
      origin: "subagent",
      model: "model-small",
    }),
    node("test", "Check the panel", "completed", {
      createdAt: ago(29),
      startedAt: ago(29),
      endedAt: ago(17),
      promptHead: "Run /eo-test for this batch.",
      origin: "subagent",
      model: "model-small",
    }),
    node("review", "Second pair of eyes", "running", {
      createdAt: ago(28),
      startedAt: ago(5),
      promptHead: "Run /eo-review for this batch.",
      origin: "subagent",
      model: "model-small",
    }),
    node("plain", "Gather notes", "attention", {
      createdAt: ago(20),
      origin: "subagent",
      model: "model-other",
    }),
  ],
  edges: [
    edge("launch", "a", "b"),
    edge("launch", "a", "c", { inferred: true }),
    edge("spawn", "b", "impl"),
    edge("spawn", "b", "test"),
    edge("spawn", "b", "review"),
    edge("spawn", "c", "plain"),
  ],
};

const environment = (label: string, phase: string) => ({
  label,
  connection: { phase },
  serverConfig: { threadRelationGraph: true },
});

interface MountOptions {
  readonly result?: AsyncResult.AsyncResult<ThreadRelationGraph, unknown>;
  /** Environments this client knows besides, or instead of, the panel's own. */
  readonly environments?: ReadonlyArray<readonly [EnvironmentId, unknown]>;
  readonly links?: ReadonlyArray<readonly [EnvironmentId, string]>;
}

function mount(current: string, options: MountOptions = {}) {
  state.navigate.mockReset();
  state.openLinked.mockReset();
  state.environments.clear();
  state.links.clear();
  state.shells.clear();
  state.providers.clear();
  useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
  for (const [id, value] of [
    [LOCAL, environment("This Mac", "connected")] as const,
    ...(options.environments ?? []),
  ]) {
    state.environments.set(id, value);
  }
  for (const [id, label] of options.links ?? []) state.links.set(id, label);
  const initial = options.result ?? AsyncResult.success(graph);
  const atom = Atom.make(initial);
  state.graphAtom = atom;
  const registry = AtomRegistry.make();
  const ui = (
    <RegistryContext.Provider value={registry}>
      <div style={{ width: 520, height: 640 }}>
        <ThreadGraphPanel
          threadRef={{ environmentId: LOCAL, threadId: ThreadId.make(current) }}
          visible
        />
      </div>
    </RegistryContext.Provider>
  );
  return { ui, set: (next: ThreadRelationGraph) => registry.set(atom, AsyncResult.success(next)) };
}

const rowIds = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-thread-graph-row]")].map((row) =>
    row.getAttribute("data-thread-graph-row"),
  );

const row = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-thread-graph-row="${id}"]`)!;

/** Animations that never finish; a one-off hover or toggle transition is fine. */
const endlessAnimations = (container: HTMLElement) =>
  container
    .getAnimations({ subtree: true })
    .filter((animation) => animation.effect?.getComputedTiming().endTime === Infinity);

it("shows the same tree from any member and highlights the current thread", async () => {
  for (const current of ["a", "b", "impl", "plain"]) {
    await using screen = await render(mount(current).ui);
    await expect.element(screen.getByRole("tree")).toBeVisible();
    // Needs-you sorts before running, running before idle.
    expect(rowIds(screen.container)).toEqual(["a", "b", "review", "impl", "c", "plain"]);
    const highlighted = screen.container.querySelectorAll('[aria-current="true"]');
    expect([...highlighted].map((item) => item.getAttribute("data-thread-graph-row"))).toEqual([
      current,
    ]);
  }
});

it("opens the ended group when it holds the current thread", async () => {
  await using screen = await render(mount("test").ui);
  await expect.element(screen.getByRole("button", { name: "1 ended" })).toBeVisible();
  expect(row(screen.container, "test").getAttribute("aria-current")).toBe("true");
});

it("marks each status with its own static shape and folds ended threads", async () => {
  await using screen = await render(mount("a").ui);
  await expect.element(screen.getByRole("tree")).toBeVisible();
  const status = (id: string) =>
    row(screen.container, id)
      .querySelector("[data-thread-graph-status]")!
      .getAttribute("data-thread-graph-status");
  expect([status("b"), status("impl"), status("plain")]).toEqual(["running", "idle", "attention"]);

  const ended = screen.getByRole("button", { name: "1 ended" });
  await expect.element(ended).toHaveAttribute("aria-expanded", "false");
  expect(rowIds(screen.container)).not.toContain("test");
  await ended.click();
  await expect.poll(() => rowIds(screen.container)).toContain("test");
  expect(status("test")).toBe("completed");
  // A finished thread keeps how long it took.
  expect(row(screen.container, "test").textContent).toContain("12m");
  await ended.click();
  await expect.poll(() => rowIds(screen.container)).not.toContain("test");

  expect(endlessAnimations(screen.container)).toEqual([]);
});

it("collapses and reopens a branch", async () => {
  await using screen = await render(mount("a").ui);
  await screen.getByRole("button", { name: "Collapse Batch one" }).click();
  await expect.poll(() => rowIds(screen.container)).toEqual(["a", "b", "c", "plain"]);
  await screen.getByRole("button", { name: "Expand Batch one" }).click();
  await expect.poll(() => rowIds(screen.container)).toContain("impl");
});

it("labels roles from the tree and the prompt, and omits a job it cannot tell", async () => {
  await using screen = await render(mount("a").ui);
  await screen.getByRole("button", { name: "1 ended" }).click();
  await expect.poll(() => rowIds(screen.container)).toContain("test");
  const role = (id: string) =>
    row(screen.container, id).querySelector("[data-thread-graph-role]")?.textContent;
  expect(Object.fromEntries(rowIds(screen.container).map((id) => [id!, role(id!)]))).toEqual({
    a: "Lead",
    b: "Coordinator",
    c: "Coordinator",
    impl: "Worker · Implement",
    review: "Worker · Review",
    test: "Worker · Test",
    plain: "Worker",
  });
});

it("names a shared model once above its group", async () => {
  await using screen = await render(mount("a").ui);
  await screen.getByRole("button", { name: "1 ended" }).click();
  await expect.element(screen.getByText("3 threads, all on model-small")).toBeVisible();
  expect(row(screen.container, "impl").textContent).not.toContain("model-small");
  expect(row(screen.container, "plain").textContent).toContain("model-other");
});

it("dashes a guessed link and says what the dash means", async () => {
  await using screen = await render(mount("a").ui);
  await expect
    .element(screen.getByText("Dashed line: launcher guessed from the first message"))
    .toBeVisible();
  const link = (id: string) => row(screen.container, id).querySelector("[data-thread-graph-link]")!;
  expect(link("c").getAttribute("data-thread-graph-link")).toBe("inferred");
  expect(getComputedStyle(link("c")).borderBottomStyle).toBe("dashed");
  expect(getComputedStyle(link("b")).borderBottomStyle).toBe("solid");
});

it("shows the prompt, start time and machine on hover", async () => {
  await using screen = await render(mount("a").ui);
  await screen.getByText("Build the panel").hover();
  await expect.element(page.getByText("Run /eo-implement for this batch.")).toBeVisible();
  await expect.element(page.getByText("Runs on This Mac")).toBeVisible();
  await expect.element(page.getByText(/^Started /)).toBeVisible();
});

it("applies live changes without a reload", async () => {
  const mounted = mount("a");
  await using screen = await render(mounted.ui);
  await expect.poll(() => rowIds(screen.container)).toContain("review");
  mounted.set({
    ...graph,
    nodes: [
      ...graph.nodes.map((item) =>
        item.threadId === "review"
          ? { ...item, status: "completed" as const, endedAt: ago(0) }
          : item,
      ),
      node("fresh", "Late helper", "running", { createdAt: ago(0), origin: "subagent" }),
    ],
    edges: [...graph.edges, edge("spawn", "b", "fresh")],
  });
  await expect.element(screen.getByRole("button", { name: "2 ended" })).toBeVisible();
  expect(rowIds(screen.container)).toEqual(["a", "b", "fresh", "impl", "c", "plain"]);
});

it("opens a local thread on click and stays put on the current one", async () => {
  await using screen = await render(mount("a").ui);
  await screen.getByText("Ship the release").click();
  expect(state.navigate).not.toHaveBeenCalled();
  await screen.getByText("Build the panel").click();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: LOCAL, threadId: "impl" },
  });
});

const remoteGraph: ThreadRelationGraph = {
  rootThreadId: ThreadId.make("a"),
  generatedAt: ago(0),
  nodes: [
    node("a", "Ship the release", "idle"),
    node("far", "Far worker", "running", {
      environmentId: REMOTE,
      environmentLabel: "Studio Mac",
      origin: "remote",
    }),
  ],
  edges: [edge("spawn", "a", "far")],
};

it("greys a thread on a machine it cannot reach, and does not navigate", async () => {
  await using screen = await render(mount("a", { result: AsyncResult.success(remoteGraph) }).ui);
  const button = screen.getByRole("button", { name: /Far worker/ });
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  await button.hover();
  await expect.element(page.getByText("This device is not connected to Studio Mac.")).toBeVisible();
  await button.click({ force: true });
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.openLinked).not.toHaveBeenCalled();
});

it("opens a remote thread directly when connected to its machine", async () => {
  const mounted = mount("a", {
    result: AsyncResult.success(remoteGraph),
    environments: [[REMOTE, environment("Studio Mac", "connected")]],
  });
  await using screen = await render(mounted.ui);
  await screen.getByText("Far worker").click();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: REMOTE, threadId: "far" },
  });
});

it("opens a remote thread through a link the panel's machine holds", async () => {
  const mounted = mount("a", {
    result: AsyncResult.success(remoteGraph),
    links: [[REMOTE, "Studio Mac"]],
  });
  await using screen = await render(mounted.ui);
  await screen.getByText("Far worker").click();
  expect(state.openLinked).toHaveBeenCalledWith(
    expect.objectContaining({
      target: expect.objectContaining({
        viaEnvironmentId: LOCAL,
        environmentId: REMOTE,
        threadId: "far",
      }),
    }),
  );
});

it("explains a failed load and offers a retry", async () => {
  const failure = AsyncResult.failure<ThreadRelationGraph, ThreadRelationGraphError>(
    Cause.fail(new ThreadRelationGraphError({ threadId: ThreadId.make("a"), reason: "not_found" })),
  );
  await using screen = await render(mount("a", { result: failure }).ui);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This thread is no longer here.");
  await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
});

it("asks for an update on a server without the thread graph", async () => {
  const older = { ...environment("This Mac", "connected"), serverConfig: {} };
  await using screen = await render(mount("a", { environments: [[LOCAL, older]] }).ui);
  await expect.element(screen.getByText("Thread graph is not available")).toBeVisible();
  expect(screen.container.querySelector("[data-thread-graph-row]")).toBeNull();
});

/** C sent A two messages, and A sent B eight. */
const talking: ThreadRelationGraph = {
  ...graph,
  edges: [
    ...graph.edges,
    edge("message", "c", "a", { count: 2, lastAt: ago(3) }),
    edge("message", "a", "b", { count: 8, lastAt: ago(2) }),
  ],
};

const message = (id: string, preview: string) => ({
  messageId: MessageId.make(id),
  threadId: ThreadId.make("a"),
  senderThreadId: ThreadId.make("c"),
  createdAt: ago(4),
  preview,
});

/** Counts how often the list is read from the server. */
function stubMessages(result: ThreadRelationMessagesResult) {
  const reads = { count: 0 };
  state.messagesInput.mockReset();
  state.messagesAtom = Atom.make(() => {
    reads.count += 1;
    return AsyncResult.success(result);
  });
  return reads;
}

const twoMessages: ThreadRelationMessagesResult = {
  hasEarlier: false,
  messages: [
    message("m1", "Batch two is ready.\nAll checks pass."),
    message("m2", "Waiting on your decision."),
  ],
};

const line = (container: HTMLElement, a: string, b: string) =>
  container.querySelector<SVGGElement>(`[data-thread-graph-line="${a} ${b}"]`)!;

it("draws the threads that messaged each other, wider for more messages", async () => {
  await using screen = await render(mount("a", { result: AsyncResult.success(talking) }).ui);
  await screen.getByRole("button", { name: "Messages", exact: true }).click();
  await expect
    .element(
      screen.getByRole("button", { name: "2 messages between Ship the release and Batch two" }),
    )
    .toHaveTextContent("2");
  await expect
    .element(
      screen.getByRole("button", { name: "8 messages between Ship the release and Batch one" }),
    )
    .toHaveTextContent("8");
  const width = (a: string, b: string) =>
    Number(line(screen.container, a, b).querySelector("path")!.getAttribute("stroke-width"));
  expect(width("a", "b")).toBeGreaterThan(width("a", "c"));
  // Threads that sent and received nothing stay out of the drawing.
  expect(
    [...screen.container.querySelectorAll("[data-thread-graph-comms-node]")].map((item) =>
      item.getAttribute("data-thread-graph-comms-node"),
    ),
  ).toEqual(["a", "b", "c"]);
  expect(endlessAnimations(screen.container)).toEqual([]);
});

it("lists a line's messages and jumps to the one clicked", async () => {
  const mounted = mount("c", { result: AsyncResult.success(talking) });
  stubMessages(twoMessages);
  await using screen = await render(mounted.ui);
  await screen.getByRole("button", { name: "Messages", exact: true }).click();
  const count = screen.getByRole("button", {
    name: "2 messages between Ship the release and Batch two",
  });
  await count.click();
  await expect.element(count).toHaveAttribute("aria-pressed", "true");
  expect(state.messagesInput).toHaveBeenLastCalledWith({ a: "a", b: "c" });
  const first = screen.getByRole("button", { name: /Batch two is ready/ });
  await expect.element(first).toBeVisible();
  // Sender, recipient and time, then both previewed lines.
  expect(first.element().textContent).toMatch(
    /^Batch two.*Ship the release.*\d{1,2}:\d{2}.*Batch two is ready\.\s+All checks pass\.$/s,
  );
  await first.click();
  const [navigation] = state.navigate.mock.calls.at(-1)!;
  expect(navigation).toMatchObject({
    to: "/$environmentId/$threadId",
    params: { environmentId: LOCAL, threadId: "a" },
  });
  expect(navigation.hash).toContain("assistant-citation=");
  expect(isMessageJumpActivation(navigation.state.assistantCitationActivation)).toBe(true);

  await screen.getByRole("button", { name: "Close message list" }).click();
  await expect.element(first).not.toBeInTheDocument();
});

it("selects a line by clicking the line itself", async () => {
  const mounted = mount("a", { result: AsyncResult.success(talking) });
  stubMessages(twoMessages);
  await using screen = await render(mounted.ui);
  await screen.getByRole("button", { name: "Messages", exact: true }).click();
  await expect.poll(() => line(screen.container, "a", "c")).not.toBeNull();
  const hit = line(screen.container, "a", "c").querySelectorAll("path")[1]!;
  hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await expect.element(screen.getByText("Waiting on your decision.")).toBeVisible();
});

it("reads the list again when a selected pair gets another message", async () => {
  const mounted = mount("a", { result: AsyncResult.success(talking) });
  const reads = stubMessages(twoMessages);
  await using screen = await render(mounted.ui);
  await screen.getByRole("button", { name: "Messages", exact: true }).click();
  await screen
    .getByRole("button", { name: "2 messages between Ship the release and Batch two" })
    .click();
  await expect.element(screen.getByText("Waiting on your decision.")).toBeVisible();
  const before = reads.count;
  // An unrelated change leaves the list alone.
  mounted.set({ ...talking, generatedAt: ago(1) });
  mounted.set({
    ...talking,
    edges: talking.edges.map((item) =>
      item.kind === "message" && item.from === "c" ? { ...item, count: 3, lastAt: ago(0) } : item,
    ),
  });
  await expect
    .element(
      screen.getByRole("button", { name: "3 messages between Ship the release and Batch two" }),
    )
    .toBeVisible();
  await expect.poll(() => reads.count).toBe(before + 1);
});

it("says so when nobody in the tree has sent a message", async () => {
  await using screen = await render(mount("a").ui);
  await screen.getByRole("button", { name: "Messages", exact: true }).click();
  await expect.element(screen.getByText("No messages between these threads yet.")).toBeVisible();
});

/** The tabs of a thread's right panel, and the one on show. */
function panelOf(threadId: string, environmentId = LOCAL) {
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, {
    environmentId,
    threadId: ThreadId.make(threadId),
  });
  return {
    open: panel.isOpen,
    tabs: panel.surfaces.map((surface) => surface.id),
    active: panel.activeSurfaceId,
  };
}

const graphTab = { open: true, tabs: ["thread-graph"], active: "thread-graph" };

it("opens the graph beside the thread it jumps to, before going there", async () => {
  await using screen = await render(mount("a").ui);
  await expect.element(screen.getByRole("tree")).toBeVisible();
  let atNavigation: unknown;
  state.navigate.mockImplementation(() => {
    atNavigation = panelOf("impl");
  });
  await screen.getByText("Build the panel").click();
  expect(atNavigation).toEqual(graphTab);
  // Only the thread jumped to is touched.
  expect(panelOf("b").tabs).toEqual([]);
});

const sideGraph: ThreadRelationGraph = {
  rootThreadId: ThreadId.make("a"),
  generatedAt: ago(0),
  nodes: [
    node("a", "Ship the release", "idle"),
    node("b", "Batch one", "running", { origin: "launched" }),
    node("aside", "A quick question", "idle", { origin: "side-chat" }),
  ],
  edges: [edge("launch", "a", "b"), edge("fork", "b", "aside")],
};

it("labels a side chat, and opens the graph on the parent that shows it", async () => {
  const mounted = mount("a", { result: AsyncResult.success(sideGraph) });
  state.shells.set("aside", {
    lineage: { sideChat: true, parentThreadId: ThreadId.make("b") },
  });
  await using screen = await render(mounted.ui);
  await expect.element(screen.getByText("A quick question")).toBeVisible();
  expect(
    row(screen.container, "aside").querySelector("[data-thread-graph-role]")?.textContent,
  ).toBe("Side chat");
  await screen.getByText("A quick question").click();
  expect(state.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: LOCAL, threadId: "b" },
  });
  // The side chat is a tab of that panel too, so it is the one left on show.
  expect(panelOf("b")).toEqual({
    open: true,
    tabs: ["thread-graph", "thread:aside"],
    active: "thread:aside",
  });
  expect(panelOf("aside").tabs).toEqual([]);
});

it.each([
  { supported: true, expected: graphTab },
  { supported: false, expected: { open: false, tabs: [], active: null } },
])(
  "opens the graph on a connected machine only where it has one ($supported)",
  async ({ supported, expected }) => {
    const remote = environment("Studio Mac", "connected");
    const mounted = mount("a", {
      result: AsyncResult.success(remoteGraph),
      environments: [[REMOTE, supported ? remote : { ...remote, serverConfig: {} }]],
    });
    await using screen = await render(mounted.ui);
    await screen.getByText("Far worker").click();
    expect(state.navigate).toHaveBeenCalled();
    expect(panelOf("far", REMOTE)).toEqual(expected);
  },
);

it("opens the graph beside the thread a message jump lands on", async () => {
  const mounted = mount("c", { result: AsyncResult.success(talking) });
  stubMessages(twoMessages);
  await using screen = await render(mounted.ui);
  await screen.getByRole("button", { name: "Messages", exact: true }).click();
  await screen
    .getByRole("button", { name: "2 messages between Ship the release and Batch two" })
    .click();
  await screen.getByRole("button", { name: /Batch two is ready/ }).click();
  expect(panelOf("a")).toEqual(graphTab);
});

it("marks the message that launched a thread, and no other opening message", async () => {
  const mounted = mount("a", { result: AsyncResult.success(talking) });
  stubMessages({
    hasEarlier: false,
    messages: [
      // A launched B, so what A sent B first is the launch.
      {
        ...message("m-launch", "Own batch one."),
        senderThreadId: ThreadId.make("a"),
        threadId: ThreadId.make("b"),
        opening: true,
      },
      // C did not launch A, though this may be the first thing A ever received.
      { ...message("m-first", "A is done."), opening: true },
      {
        ...message("m-later", "Keep going."),
        senderThreadId: ThreadId.make("a"),
        threadId: ThreadId.make("b"),
      },
    ],
  });
  await using screen = await render(mounted.ui);
  await screen.getByRole("button", { name: "Messages", exact: true }).click();
  await screen
    .getByRole("button", { name: "8 messages between Ship the release and Batch one" })
    .click();
  await expect.element(screen.getByText("Keep going.")).toBeVisible();
  expect(
    [...screen.container.querySelectorAll("[data-thread-graph-message]")]
      .filter((item) => item.textContent?.includes("Launch message"))
      .map((item) => item.getAttribute("data-thread-graph-message")),
  ).toEqual(["m-launch"]);
});

it("shows the provider's name for a model, and the id where it has none", async () => {
  const mounted = mount("a");
  state.providers.set(LOCAL, [
    {
      instanceId: "codex",
      driver: ProviderDriverKind.make("codex"),
      models: [
        { slug: "model-lead", name: "Lead Model" },
        { slug: "small-1", name: "Small Model", aliases: ["model-small"] },
      ],
    },
  ]);
  await using screen = await render(mounted.ui);
  await screen.getByRole("button", { name: "1 ended" }).click();
  await expect.element(screen.getByText("3 threads, all on Small Model")).toBeVisible();
  expect(row(screen.container, "a").textContent).toContain("Lead Model");
  expect(row(screen.container, "plain").textContent).toContain("model-other");
  await screen.getByText("Ship the release").hover();
  await expect.element(page.getByText("Idle · Lead · Lead Model")).toBeVisible();
});

const deletedGraph: ThreadRelationGraph = {
  rootThreadId: ThreadId.make("a"),
  generatedAt: ago(0),
  nodes: [
    node("a", "Ship the release", "idle"),
    node("gone", "", "stopped", { title: null, driver: null, model: null, deleted: true }),
    node("impl", "Build the panel", "running", { origin: "subagent" }),
  ],
  edges: [edge("launch", "a", "gone"), edge("spawn", "gone", "impl")],
};

it("keeps a deleted thread's place, greyed, uncounted and closed", async () => {
  await using screen = await render(mount("a", { result: AsyncResult.success(deletedGraph) }).ui);
  await expect.element(screen.getByText("Build the panel")).toBeVisible();
  expect(rowIds(screen.container)).toEqual(["a", "gone", "impl"]);
  await expect.element(screen.getByText("2 threads")).toBeVisible();
  const gone = row(screen.container, "gone");
  expect(gone.textContent).toBe("Deleted thread");
  expect(gone.querySelector("[data-thread-graph-status]")).toBeNull();
  const button = screen.getByRole("button", { name: "Deleted thread", exact: true });
  await expect.element(button).toHaveAttribute("aria-disabled", "true");
  await button.hover();
  await expect.element(page.getByText("This thread was deleted.")).toBeVisible();
  await button.click({ force: true });
  expect(state.navigate).not.toHaveBeenCalled();
  expect(panelOf("gone").tabs).toEqual([]);
});
