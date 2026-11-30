import { EnvironmentId, ThreadId, type ThreadRelationEdge } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { inferThreadRoles, findThreadSkill, inferThreadSubRole } from "./threadRoles.ts";

describe("inferThreadSubRole", () => {
  it.each([
    ["/eo-change draft the plan", "plan"],
    ["/eo-change-review the plan", "review"],
    ["$eo-implement batch two", "implement"],
    // A named skill outranks the words around it.
    ["Review what changed, then run /eo-test on it", "test"],
    ["Please use eo-review on the diff", "review"],
    ["/eo-fix the broken test", "fix"],
    ["Act as the implementation sub-agent for this task.", "implement"],
    ["独立测试这批改动", "test"],
    ["审查 Batch 2 的实现", "review"],
    ["实现会话关系图，之后会有人审查", "implement"],
    ["修复登录问题", "fix"],
    ["起草方案", "plan"],
    ["Look into the latest numbers\nThen test and review them", null],
    ["Summarize the contest results", null],
    ["Load the eo-fixture-loader prefix list", null],
  ] as const)("reads %j as %s", (promptHead, expected) => {
    expect(inferThreadSubRole(null, promptHead)).toBe(expected);
  });

  it("prefers the title to the prompt's first line", () => {
    expect(inferThreadSubRole("Review batch one", "Implement nothing, read the diff")).toBe(
      "review",
    );
  });
});

describe("inferThreadRoles", () => {
  const id = (name: string) => ThreadId.make(name);
  const node = (name: string, promptHead: string | null = null) => ({
    threadId: id(name),
    environmentId: EnvironmentId.make("here"),
    title: name,
    driver: null,
    model: null,
    status: "idle" as const,
    createdAt: null,
    startedAt: null,
    endedAt: null,
    promptHead,
    origin: null,
  });
  const edge = (kind: ThreadRelationEdge["kind"], from: string, to: string) => ({
    kind,
    from: id(from),
    to: id(to),
  });

  it("reads the main role from the tree's shape and the sub role from workers' prompts", () => {
    const roles = inferThreadRoles({
      rootThreadId: id("A"),
      nodes: [
        node("A"),
        // A coordinator's brief names the skills it hands out; that is not its own job.
        node("B", "Dispatch /eo-implement, then /eo-test"),
        node("C"),
        node("implementer", "/eo-implement"),
        node("tester", "/eo-test"),
        node("reviewer", "/eo-review"),
        node("helper", "Count the files"),
        node("branch"),
      ],
      edges: [
        edge("launch", "A", "B"),
        edge("launch", "A", "C"),
        edge("spawn", "B", "implementer"),
        edge("spawn", "B", "tester"),
        edge("spawn", "B", "reviewer"),
        edge("spawn", "B", "helper"),
        edge("fork", "C", "branch"),
        edge("message", "C", "A"),
      ],
    });
    expect(
      Object.fromEntries([...roles].map(([key, role]) => [key, [role.main, role.sub]])),
    ).toEqual({
      A: ["lead", null],
      B: ["coordinator", null],
      C: ["coordinator", null],
      implementer: ["worker", "implement"],
      tester: ["worker", "test"],
      reviewer: ["worker", "review"],
      helper: ["worker", null],
      branch: [null, null],
    });
  });

  it("gives a lone session no role", () => {
    const roles = inferThreadRoles({ rootThreadId: id("A"), nodes: [node("A")], edges: [] });
    expect(roles.get(id("A"))).toEqual({ main: null, sub: null });
  });
});

it("takes a skill the server found past the prompt's bounded start", () => {
  const later = `${"Read the plan first. ".repeat(20)}Then run /EO-Review on it.`;
  expect(findThreadSkill(later)).toBe("eo-review");
  expect(findThreadSkill("eo-fixture-loader")).toBeNull();
  // It wins over a keyword in what was sent, as it would had the whole prompt been.
  expect(inferThreadSubRole("Fix it", "Read the plan first.", "eo-review")).toBe("review");
});
