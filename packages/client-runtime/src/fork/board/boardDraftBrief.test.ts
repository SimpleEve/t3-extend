import { describe, expect, it } from "vite-plus/test";

import {
  buildBoardTaskBriefMarkdown,
  buildSendToBotTaskPrompt,
  formatAttachedBoardTaskMessage,
  type BoardTaskBriefInput,
} from "./boardDraftBrief.ts";

const baseTask: BoardTaskBriefInput = {
  code: "T-12",
  title: "Fix mobile board send",
  description: "Send with an attached card.",
  taskKind: "bug",
  rawInput: "User typed this first",
  confirmedScope: "Only the draft screen",
  constraints: "Do not touch web",
  acceptance: [
    { id: "a1", text: "Empty prompt can send", done: false },
    { id: "a2", text: "Card detaches after send", done: true },
  ],
};

describe("buildBoardTaskBriefMarkdown", () => {
  it("renders every non-empty section with kind and acceptance checkboxes", () => {
    expect(buildBoardTaskBriefMarkdown(baseTask)).toBe(
      [
        "### T-12 · [bug] Fix mobile board send",
        "Send with an attached card.",
        "**已确认范围**\nOnly the draft screen",
        "**原始想法**\nUser typed this first",
        "**约束与待定**\nDo not touch web",
        "**验收标准**\n- [ ] Empty prompt can send\n- [x] Card detaches after send",
      ].join("\n\n"),
    );
  });

  it("omits empty sections and raw input that repeats the summary or title", () => {
    const minimal = buildBoardTaskBriefMarkdown({
      code: "T-1",
      title: "Same text",
      description: "  ",
      taskKind: null,
      rawInput: "Same text",
      confirmedScope: "",
      constraints: "   ",
      acceptance: [],
    });
    expect(minimal).toBe("### T-1 · Same text");

    const repeatedSummary = buildBoardTaskBriefMarkdown({
      ...baseTask,
      rawInput: "Send with an attached card.",
    });
    expect(repeatedSummary).not.toContain("**原始想法**");
    expect(repeatedSummary).toContain("**已确认范围**");
  });
});

describe("formatAttachedBoardTaskMessage", () => {
  it("appends the fallback instruction when the user text is empty", () => {
    const brief = buildBoardTaskBriefMarkdown(baseTask);
    expect(formatAttachedBoardTaskMessage(baseTask, "  \n ")).toBe(
      `${brief}\n\n请基于以上任务卡内容协助推进。`,
    );
  });

  it("puts trimmed user text before the brief separated by a rule", () => {
    const brief = buildBoardTaskBriefMarkdown(baseTask);
    expect(formatAttachedBoardTaskMessage(baseTask, "  Please start here  ")).toBe(
      `Please start here\n\n---\n${brief}`,
    );
  });
});

describe("buildSendToBotTaskPrompt", () => {
  it("builds a spec prompt with acceptance items and the task id", () => {
    const result = buildSendToBotTaskPrompt({ ...baseTask, id: "task-1" });
    expect(result.title).toBe("T-12 Fix mobile board send");
    expect(result.initialMessage).toBe(
      [
        "请帮我协调看板任务 T-12「Fix mobile board send」。",
        "摘要：Send with an attached card.",
        "原话：User typed this first",
        "已确认：Only the draft screen",
        "约束与未决：Do not touch web",
        "验收标准：\n- [ ] Empty prompt can send\n- [x] Card detaches after send",
        "任务 ID：task-1。",
      ].join("\n\n"),
    );
  });

  it("skips empty optional sections", () => {
    const result = buildSendToBotTaskPrompt({
      id: "task-2",
      code: "T-2",
      title: "Short",
      description: "",
      rawInput: "",
      confirmedScope: "",
      constraints: "",
      acceptance: [],
    });
    expect(result.initialMessage).toBe("请帮我协调看板任务 T-2「Short」。\n\n任务 ID：task-2。");
  });

  it("caps the topic title at 200 chars and the initial message at 20000 chars", () => {
    const result = buildSendToBotTaskPrompt({
      ...baseTask,
      id: "task-3",
      title: "x".repeat(400),
      description: "d".repeat(25_000),
    });
    expect(result.title.length).toBe(200);
    expect(result.title.endsWith("…")).toBe(true);
    expect(result.initialMessage.length).toBe(20_000);
    expect(result.initialMessage.endsWith("…")).toBe(true);
  });
});
