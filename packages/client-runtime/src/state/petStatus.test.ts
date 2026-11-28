import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  aggregatePetStatus,
  EMPTY_PET_STATUS,
  petCategoryOf,
  petStatusEqual,
  resolvePetStatusReaction,
  type PetThreadInput,
} from "./petStatus.ts";
import { resolveSidebarFolderDot, resolveSidebarRowStatus } from "./threadGrouping.ts";

const NOW = "2026-11-28T12:00:00.000Z";
const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");

interface ThreadOptions {
  readonly id: string;
  readonly environmentId?: EnvironmentId;
  readonly projectId?: string;
  readonly title?: string;
  readonly runtimeStatus?: "idle" | "running" | "preparing" | "failed" | "queued" | "starting";
  readonly lastErrorClass?: "usage_limit" | null;
  readonly runStatus?: "completed" | "failed" | "running" | "interrupted" | "cancelled";
  readonly completedAt?: string | null;
  readonly lastVisitedAt?: string | null;
  readonly updatedAt?: string;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly pendingGuestMessageCount?: number;
  readonly archivedAt?: string | null;
  readonly settledOverride?: "settled" | "active" | null;
  readonly snoozedUntil?: string | null;
  readonly blockedOnThreadWait?: boolean;
}

function thread(options: ThreadOptions): PetThreadInput {
  const hasRun = options.runStatus !== undefined;
  return {
    environmentId: options.environmentId ?? laptop,
    id: ThreadId.make(options.id),
    projectId: ProjectId.make(options.projectId ?? "p1"),
    title: options.title ?? options.id,
    updatedAt: options.updatedAt ?? "2026-11-28T10:00:00.000Z",
    archivedAt: options.archivedAt ?? null,
    deletedAt: null,
    settledOverride: options.settledOverride ?? null,
    snoozedUntil: options.snoozedUntil ?? null,
    snoozedAt: null,
    latestRun: hasRun
      ? {
          runId: RunId.make(`run-${options.id}`),
          status: options.runStatus!,
          requestedAt: "2026-11-28T09:00:00.000Z",
          startedAt: "2026-11-28T09:00:01.000Z",
          completedAt: options.completedAt ?? null,
          assistantMessageId: null,
        }
      : null,
    latestUserMessageAt: null,
    runtime:
      options.runtimeStatus === undefined
        ? null
        : {
            status: options.runtimeStatus,
            activeRunId: null,
            providerInstanceId: "codex" as never,
            providerName: null,
            lastError: options.runtimeStatus === "failed" ? "boom" : null,
            lastErrorClass: options.lastErrorClass ?? null,
            updatedAt: "2026-11-28T10:00:00.000Z",
          },
    ...(options.blockedOnThreadWait === undefined
      ? {}
      : { blockedOnThreadWait: options.blockedOnThreadWait }),
    hasPendingApprovals: options.hasPendingApprovals ?? false,
    hasPendingUserInput: options.hasPendingUserInput ?? false,
    pendingUserInputAt: null,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: options.pendingGuestMessageCount ?? 0,
    lastVisitedAt: options.lastVisitedAt ?? null,
  };
}

const working = (id: string, extra: Partial<ThreadOptions> = {}) =>
  thread({ id, runtimeStatus: "running", runStatus: "running", ...extra });
const unseenDone = (id: string, extra: Partial<ThreadOptions> = {}) =>
  thread({
    id,
    runStatus: "completed",
    completedAt: "2026-11-28T11:00:00.000Z",
    lastVisitedAt: "2026-11-28T10:30:00.000Z",
    ...extra,
  });
const seenDone = (id: string) =>
  thread({
    id,
    runStatus: "completed",
    completedAt: "2026-11-28T11:00:00.000Z",
    lastVisitedAt: "2026-11-28T11:30:00.000Z",
  });
const failed = (id: string, extra: Partial<ThreadOptions> = {}) =>
  thread({
    id,
    runtimeStatus: "failed",
    runStatus: "failed",
    completedAt: "2026-11-28T11:00:00.000Z",
    lastVisitedAt: "2026-11-28T10:30:00.000Z",
    ...extra,
  });
const asking = (id: string) => thread({ id, hasPendingApprovals: true });

const status = (threads: PetThreadInput[], projectKeys?: ReadonlySet<string> | null) =>
  aggregatePetStatus(threads, { now: NOW, projectKeys });

describe("aggregatePetStatus priority", () => {
  it("is idle with no threads and with only quiet ones", () => {
    expect(status([])).toBe(EMPTY_PET_STATUS);
    expect(status([seenDone("a"), thread({ id: "b" })]).resident).toBe("idle");
  });

  it("shows working when only runs are in progress", () => {
    const result = status([working("a"), seenDone("b")]);
    expect(result.resident).toBe("working");
    expect(result.counts).toEqual({ waiting: 0, failed: 0, review: 0, working: 1 });
    expect(result.top?.threadId).toBe("a");
    expect(result.others).toBe(0);
  });

  it("puts an unseen finish above working", () => {
    const result = status([working("a"), unseenDone("b")]);
    expect(result.resident).toBe("review");
    expect(result.top?.threadId).toBe("b");
  });

  it("puts a failure above a finish", () => {
    expect(status([unseenDone("a"), failed("b"), working("c")]).resident).toBe("failed");
  });

  it("puts a request for the user above everything", () => {
    const result = status([asking("a"), failed("b"), unseenDone("c"), working("d")]);
    expect(result.resident).toBe("waiting");
    expect(result.top?.threadId).toBe("a");
    expect(result.counts).toEqual({ waiting: 1, failed: 1, review: 1, working: 1 });
    expect(result.others).toBe(2);
  });

  it.each([
    ["an approval", asking("x")],
    ["a question", thread({ id: "x", hasPendingUserInput: true })],
    ["a guest message", thread({ id: "x", pendingGuestMessageCount: 2 })],
    [
      "a spent usage limit",
      thread({
        id: "x",
        runtimeStatus: "failed",
        runStatus: "failed",
        lastErrorClass: "usage_limit",
        completedAt: "2026-11-28T11:00:00.000Z",
      }),
    ],
  ])("treats %s as waiting", (_name, input) => {
    expect(petCategoryOf(input, NOW)).toBe("waiting");
  });

  it("treats preparing, queued and starting runs as working", () => {
    for (const runtimeStatus of ["preparing", "queued", "starting"] as const) {
      expect(petCategoryOf(thread({ id: "x", runtimeStatus }), NOW)).toBe("working");
    }
  });

  it("does not count a thread that waits on a child thread or sits idle", () => {
    expect(petCategoryOf(thread({ id: "x", runtimeStatus: "idle" }), NOW)).toBeNull();
    expect(
      petCategoryOf(thread({ id: "x", runtimeStatus: "running", blockedOnThreadWait: true }), NOW),
    ).toBeNull();
  });
});

describe("aggregatePetStatus matches the sidebar", () => {
  it("clears a failure the user has already opened, like the sidebar row", () => {
    const opened = failed("a", { lastVisitedAt: "2026-11-28T11:30:00.000Z" });
    expect(resolveSidebarRowStatus(opened)).toBe("ready");
    expect(status([opened]).resident).toBe("idle");
  });

  it("clears a finish once it has been visited", () => {
    expect(status([seenDone("a")]).resident).toBe("idle");
    expect(status([unseenDone("a")]).resident).toBe("review");
  });

  it("ignores a stopped run, which is not a finish to look at", () => {
    for (const runStatus of ["interrupted", "cancelled"] as const) {
      expect(status([unseenDone("a", { runStatus })]).resident).toBe("idle");
    }
  });

  it("agrees with the sidebar folder dot for every priority", () => {
    const dotToResident = {
      attention: "waiting",
      failed: "failed",
      unread: "review",
      working: "working",
    } as const;
    const cases = [
      [working("a")],
      [working("a"), unseenDone("b")],
      [working("a"), unseenDone("b"), failed("c")],
      [working("a"), unseenDone("b"), failed("c"), asking("d")],
      [seenDone("a")],
      [asking("a"), working("b")],
    ];
    for (const threads of cases) {
      const dot = resolveSidebarFolderDot(threads);
      expect(status(threads).resident).toBe(dot === null ? "idle" : dotToResident[dot]);
    }
  });
});

describe("aggregatePetStatus scope", () => {
  it("leaves out archived, settled and snoozed threads", () => {
    expect(status([asking("a")]).resident).toBe("waiting");
    expect(status([{ ...asking("a"), archivedAt: "2026-11-27T00:00:00.000Z" }]).resident).toBe(
      "idle",
    );
    expect(status([{ ...asking("a"), settledOverride: "settled" as const }]).resident).toBe("idle");
    expect(status([working("a", { snoozedUntil: "2026-11-29T00:00:00.000Z" })]).resident).toBe(
      "idle",
    );
    // A snooze that already ran out no longer hides anything.
    expect(status([working("a", { snoozedUntil: "2026-11-27T00:00:00.000Z" })]).resident).toBe(
      "working",
    );
  });

  it("merges every environment", () => {
    const result = status([
      working("a", { environmentId: laptop }),
      asking("b"),
      { ...asking("c"), environmentId: server },
    ]);
    expect(result.counts.waiting).toBe(2);
    expect(result.entries.map((entry) => entry.key)).toContain("server:c");
  });

  it("can watch only some projects", () => {
    const threads = [
      working("a", { projectId: "p1" }),
      thread({ id: "b", projectId: "p2", hasPendingApprovals: true }),
    ];
    expect(status(threads).resident).toBe("waiting");
    expect(status(threads, new Set(["laptop:p1"])).resident).toBe("working");
    expect(status(threads, new Set(["laptop:p2"])).resident).toBe("waiting");
    expect(status(threads, new Set(["laptop:other"])).resident).toBe("idle");
    // An empty filter means no filter, not "watch nothing".
    expect(status(threads, new Set()).resident).toBe("waiting");
    expect(status(threads, null).resident).toBe("waiting");
  });

  it("orders a category newest first and breaks ties by key", () => {
    const result = status([
      unseenDone("old", {
        updatedAt: "2026-11-28T08:00:00.000Z",
        completedAt: "2026-11-28T08:30:00.000Z",
        lastVisitedAt: "2026-11-28T07:00:00.000Z",
      }),
      unseenDone("new", {
        updatedAt: "2026-11-28T11:45:00.000Z",
        completedAt: "2026-11-28T11:50:00.000Z",
      }),
    ]);
    expect(result.entries.map((entry) => entry.threadId)).toEqual(["new", "old"]);
    expect(result.top?.threadId).toBe("new");
    expect(result.others).toBe(1);
  });

  it("counts working threads in `others` only when nothing needs attention", () => {
    expect(status([working("a"), working("b")]).others).toBe(1);
    expect(status([asking("a"), working("b"), working("c")]).others).toBe(0);
  });
});

describe("resolvePetStatusReaction", () => {
  it("has no reaction on the first status", () => {
    expect(resolvePetStatusReaction(null, status([asking("a")]))).toBeNull();
  });

  it("greets when a request for the user appears", () => {
    const before = status([working("a")]);
    const after = status([working("a"), asking("b")]);
    expect(resolvePetStatusReaction(before, after)).toBe("greet");
  });

  it("jumps when a thread finishes and the pet lands on review", () => {
    const before = status([working("a")]);
    const after = status([unseenDone("a")]);
    expect(resolvePetStatusReaction(before, after)).toBe("jump");
  });

  it("does not jump for a finish while something more urgent holds the pet", () => {
    const before = status([working("a"), asking("b")]);
    const after = status([unseenDone("a"), asking("b")]);
    expect(resolvePetStatusReaction(before, after)).toBeNull();
  });

  it("goes straight to failed without a reaction", () => {
    const before = status([working("a")]);
    const after = status([failed("a")]);
    expect(after.resident).toBe("failed");
    expect(resolvePetStatusReaction(before, after)).toBeNull();
  });

  it("stays quiet when nothing new appeared", () => {
    const same = status([asking("a"), unseenDone("b")]);
    expect(resolvePetStatusReaction(same, status([asking("a"), unseenDone("b")]))).toBeNull();
    expect(resolvePetStatusReaction(same, status([unseenDone("b")]))).toBeNull();
  });

  it("greets in preference to jumping when both appear at once", () => {
    const before = status([working("a"), working("b")]);
    const after = status([unseenDone("a"), asking("b")]);
    expect(resolvePetStatusReaction(before, after)).toBe("greet");
  });
});

describe("petStatusEqual", () => {
  it("compares what is drawn", () => {
    const a = status([asking("a"), working("b")]);
    expect(petStatusEqual(a, status([asking("a"), working("b")]))).toBe(true);
    expect(petStatusEqual(a, status([asking("a")]))).toBe(false);
    expect(petStatusEqual(a, status([asking("a"), working("c")]))).toBe(false);
    expect(petStatusEqual(a, status([{ ...asking("a"), title: "renamed" }, working("b")]))).toBe(
      false,
    );
  });
});
