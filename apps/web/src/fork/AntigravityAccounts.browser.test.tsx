import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, fakeTimers, render } from "../../test/render";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  authState: null as unknown,
}));

vi.mock(import("~/state/use-atom-command"), async (original) => {
  const { serverEnvironment } = await import("~/state/server");
  return {
    ...(await original()),
    useAtomCommand: ((command: unknown) =>
      command === serverEnvironment.startProviderAuth ? mocks.start : vi.fn()) as never,
  };
});
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: mocks.authState })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "primary") as never,
  usePrimaryEnvironment: (() => ({
    serverConfig: { environment: { label: "Mac Studio" } },
  })) as never,
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => true) as never,
}));

import { AntigravityAccounts } from "./AntigravityAccounts";

const NOW = Date.parse("2026-12-02T12:00:00.000Z");
const hour = 3_600_000;
const at = (hours: number) => new Date(NOW + hours * hour).toISOString();
const environmentId = EnvironmentId.make("env-a");
const instanceId = ProviderInstanceId.make("antigravity");

const provider = (accounts: NonNullable<ServerProvider["auth"]["accounts"]>): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("antigravity"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", accounts },
  checkedAt: at(0),
  models: [],
  slashCommands: [],
  skills: [],
});

const reading = (usedPercent: number) => ({
  checkedAt: at(-1),
  windows: [
    {
      id: "gemini-5h",
      kind: "session" as const,
      label: "Gemini · 5-hour",
      usedPercent,
      resetsAt: at(3),
      windowDurationMins: 300,
    },
  ],
});

const accounts: NonNullable<ServerProvider["auth"]["accounts"]> = [
  { id: "a".repeat(16), email: "use@example.com", current: true },
  {
    id: "b".repeat(16),
    email: "gone@example.com",
    current: false,
    usageLimits: reading(20),
    usageProbeFailure: { at: at(0), reason: "expired" },
    exhaustedGroups: [{ group: "3p", until: at(48) }],
  },
  {
    id: "c".repeat(16),
    email: "spent@example.com",
    current: false,
    usageLimits: reading(20),
    exhaustedGroups: [
      { group: "gemini", until: at(-1) },
      { group: "3p", until: at(48) },
    ],
  },
];

describe("saved Antigravity accounts", () => {
  it("says what is spent per group, drops a mark whose time has passed, and shows no percentage for a dead sign-in", async () => {
    using _timers = fakeTimers();
    vi.setSystemTime(NOW);
    mocks.authState = null;
    await using screen = await render(
      <AntigravityAccounts
        environmentId={environmentId}
        provider={provider(accounts)}
        readOnly={false}
      />,
    );
    const rows = [...screen.container.querySelectorAll("li")].map((row) => row.textContent ?? "");
    const rowOf = (email: string) => rows.find((text) => text.includes(email)) ?? "";

    const dead = rowOf("gone@example.com");
    expect(dead).toContain("Sign-in needed");
    expect(dead).toContain("Claude & GPT out of quota until");
    expect(dead).not.toContain("% left");

    const spent = rowOf("spent@example.com");
    expect(spent).toContain("Claude & GPT out of quota until");
    // Gemini's mark ran out an hour ago: it is no longer listed, and Gemini counts as free again.
    expect(spent).not.toContain("Gemini out of quota");
    expect(spent).toContain("% left");
  });

  it("signs in again to the instance and points at the sign-in link above while the flow runs", async () => {
    using _timers = fakeTimers();
    vi.setSystemTime(NOW);
    mocks.start.mockReset();
    mocks.start.mockResolvedValue(
      AsyncResult.success({ instanceId, phase: "waiting", flowId: "flow-1" }),
    );
    mocks.authState = { instanceId, phase: "waiting", flowId: "flow-1" };
    await using screen = await render(
      <AntigravityAccounts
        environmentId={environmentId}
        provider={provider(accounts)}
        readOnly={false}
      />,
    );
    expect(screen.container.textContent).not.toContain("Finish signing in as");
    await act(async () => {
      (screen.getByRole("button", { name: "Sign in again" }).element() as HTMLElement).click();
    });
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { instanceId },
    });
    expect(screen.container.textContent).toContain(
      "Finish signing in as gone@example.com with the sign-in link above.",
    );
  });
});
