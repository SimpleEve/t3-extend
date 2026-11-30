// fork: thread graph. The server's stream through the real subscription atoms to the panel.
import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ThreadId,
  ThreadRelationGraphStreamItem,
  type ThreadRelationNode,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

/** Stands in for the socket: the only part of the way from server to panel that is faked. */
const wire = vi.hoisted(() => ({
  push: null as unknown as (item: unknown) => void,
  inputs: [] as unknown[],
  open: 0,
}));

vi.mock("../../state/threadRelationGraph", async () => {
  const { AVAILABLE_CONNECTION_STATE, EnvironmentRegistry, EnvironmentSupervisor } =
    await import("@t3tools/client-runtime/connection");
  const { createThreadRelationGraphAtoms } =
    await import("@t3tools/client-runtime/state/threadRelationGraph");
  const { THREAD_RELATION_GRAPH_WS_METHODS: methods } = await import("@t3tools/contracts");
  const Effect = await import("effect/Effect");
  const Layer = await import("effect/Layer");
  const Option = await import("effect/Option");
  const Queue = await import("effect/Queue");
  const Stream = await import("effect/Stream");
  const SubscriptionRef = await import("effect/SubscriptionRef");
  const { Atom } = await import("effect/reactivity");

  const makeRegistry = Effect.gen(function* () {
    const items = yield* Queue.unbounded<unknown>();
    wire.push = (item) => void Queue.offerUnsafe(items, item);
    const client = {
      [methods.subscribe]: (input: unknown) =>
        Stream.suspend(() => {
          wire.inputs.push(input);
          wire.open += 1;
          return Stream.fromQueue(items).pipe(
            Stream.ensuring(Effect.sync(() => void (wire.open -= 1))),
          );
        }),
    };
    const session = { client, initialConfig: Effect.never, closed: Effect.never };
    const supervisor = {
      target: { environmentId: "local-env", label: "This Mac" },
      state: yield* SubscriptionRef.make({
        ...AVAILABLE_CONNECTION_STATE,
        phase: "connected" as const,
      }),
      session: yield* SubscriptionRef.make(Option.some(session)),
      prepared: yield* SubscriptionRef.make(Option.none()),
    } as unknown as typeof EnvironmentSupervisor.EnvironmentSupervisor.Service;
    return {
      followStream: (_environmentId: unknown, stream: never) =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    } as unknown as typeof EnvironmentRegistry.EnvironmentRegistry.Service;
  });
  return {
    threadRelationGraphEnvironment: createThreadRelationGraphAtoms(
      Atom.runtime(Layer.effect(EnvironmentRegistry.EnvironmentRegistry, makeRegistry)),
    ),
  };
});
vi.mock("../../state/entities", () => ({
  readThreadShell: () => null,
  useQuietThreadShell: () => null,
  readEnvironmentSupportsThreadGraph: () => true,
}));
vi.mock("../../state/environments", () => ({
  useEnvironment: () => ({
    label: "This Mac",
    connection: { phase: "connected" },
    serverConfig: { threadRelationGraph: true },
  }),
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("../../state/peerLinks", () => ({ useLinkedEnvironments: () => new Map() }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => {},
}));
vi.mock("../../hooks/useSettings", () => ({
  getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  useClientSettings: (select: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    select(DEFAULT_CLIENT_SETTINGS),
}));

import ThreadGraphPanel from "./ThreadGraphPanel";

const LOCAL = EnvironmentId.make("local-env");
const at = DateTime.makeUnsafe(Date.UTC(2026, 10, 30, 12));

const node = (
  id: string,
  title: string,
  status: ThreadRelationNode["status"],
): ThreadRelationNode => ({
  threadId: ThreadId.make(id),
  environmentId: LOCAL,
  title,
  driver: null,
  model: null,
  status,
  createdAt: at,
  startedAt: null,
  endedAt: null,
  promptHead: null,
  origin: null,
});

const spawn = (from: string, to: string) => ({
  kind: "spawn" as const,
  from: ThreadId.make(from),
  to: ThreadId.make(to),
});

const codec = Schema.toCodecJson(ThreadRelationGraphStreamItem);

/** What the server sends: the item as JSON, decoded by the contract on arrival. */
const send = (item: ThreadRelationGraphStreamItem) =>
  wire.push(
    Schema.decodeUnknownSync(codec)(JSON.parse(JSON.stringify(Schema.encodeSync(codec)(item)))),
  );

const rows = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-thread-graph-row]")].map((row) => [
    row.getAttribute("data-thread-graph-row"),
    row.querySelector("[data-thread-graph-status]")?.getAttribute("data-thread-graph-status"),
  ]);

it("builds the tree from the stream's snapshot and applies each change to it", async () => {
  const registry = AtomRegistry.make();
  const ui = (visible: boolean) => (
    <RegistryContext.Provider value={registry}>
      <div style={{ width: 520, height: 640 }}>
        <ThreadGraphPanel
          threadRef={{ environmentId: LOCAL, threadId: ThreadId.make("a") }}
          visible={visible}
        />
      </div>
    </RegistryContext.Provider>
  );
  await using screen = await render(ui(true));
  await expect.element(screen.getByText("Loading thread graph…")).toBeVisible();
  await expect.poll(() => wire.inputs).toEqual([{ threadId: "a" }]);

  send({
    kind: "snapshot",
    graph: {
      rootThreadId: ThreadId.make("a"),
      generatedAt: at,
      nodes: [node("a", "Lead the work", "idle"), node("b", "First helper", "running")],
      edges: [spawn("a", "b")],
    },
  });
  await expect
    .poll(() => rows(screen.container))
    .toEqual([
      ["a", "idle"],
      ["b", "running"],
    ]);

  // A delta carries only what changed; the rest of the tree has to survive it.
  send({
    kind: "delta",
    generatedAt: at,
    nodes: [node("b", "First helper", "attention"), node("c", "Second helper", "running")],
    removedThreadIds: [],
    edges: [spawn("a", "c")],
    removedEdges: [],
  });
  await expect
    .poll(() => rows(screen.container))
    .toEqual([
      ["a", "idle"],
      ["b", "attention"],
      ["c", "running"],
    ]);
  await expect.element(screen.getByText("3 threads")).toBeVisible();

  send({
    kind: "delta",
    generatedAt: at,
    nodes: [],
    removedThreadIds: [ThreadId.make("b")],
    edges: [],
    removedEdges: [spawn("a", "b")],
  });
  await expect
    .poll(() => rows(screen.container))
    .toEqual([
      ["a", "idle"],
      ["c", "running"],
    ]);

  expect(wire.open).toBe(1);
  await screen.rerender(ui(false));
  await expect.poll(() => wire.open).toBe(0);
});
