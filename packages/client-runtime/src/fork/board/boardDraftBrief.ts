// fork: shared Markdown brief formatters for attaching a board task to a draft chat or sending to Bot.
import type { ForkBoardAcceptanceItem, ForkBoardTask, ForkBoardTaskKind } from "@t3tools/contracts";

const MAX_BOT_TOPIC_TITLE_LEN = 200;
const MAX_BOT_INITIAL_MESSAGE_LEN = 20_000;

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export interface BoardTaskBriefInput {
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly taskKind: ForkBoardTaskKind | null;
  readonly rawInput: string;
  readonly confirmedScope: string;
  readonly constraints: string;
  readonly acceptance: ReadonlyArray<ForkBoardAcceptanceItem>;
}

export function buildBoardTaskBriefMarkdown(task: BoardTaskBriefInput): string {
  const kindPrefix = task.taskKind ? `[${task.taskKind}] ` : "";
  const sections: Array<string> = [`### ${task.code} · ${kindPrefix}${task.title}`];
  const summary = task.description.trim();
  if (summary.length > 0) {
    sections.push(summary);
  }
  const confirmed = task.confirmedScope.trim();
  if (confirmed.length > 0) {
    sections.push(`**已确认范围**\n${confirmed}`);
  }
  const raw = task.rawInput.trim();
  if (raw.length > 0 && raw !== summary && raw !== task.title.trim()) {
    sections.push(`**原始想法**\n${raw}`);
  }
  const constraints = task.constraints.trim();
  if (constraints.length > 0) {
    sections.push(`**约束与待定**\n${constraints}`);
  }
  if (task.acceptance.length > 0) {
    sections.push(
      `**验收标准**\n${task.acceptance.map((item) => `- [${item.done ? "x" : " "}] ${item.text}`).join("\n")}`,
    );
  }
  return sections.join("\n\n");
}

export function formatAttachedBoardTaskMessage(
  attached: BoardTaskBriefInput,
  userMessageText: string,
): string {
  const brief = buildBoardTaskBriefMarkdown(attached);
  const trimmedUser = userMessageText.trim();
  if (trimmedUser.length === 0) {
    return `${brief}\n\n请基于以上任务卡内容协助推进。`;
  }
  return `${trimmedUser}\n\n---\n${brief}`;
}

export function buildSendToBotTaskPrompt(
  task: Pick<
    ForkBoardTask,
    | "id"
    | "code"
    | "title"
    | "description"
    | "rawInput"
    | "confirmedScope"
    | "constraints"
    | "acceptance"
  >,
): { readonly title: string; readonly initialMessage: string } {
  const specLines = [
    `请帮我协调看板任务 ${task.code}「${task.title}」。`,
    task.description ? `摘要：${task.description}` : "",
    task.rawInput ? `原话：${task.rawInput}` : "",
    task.confirmedScope ? `已确认：${task.confirmedScope}` : "",
    task.constraints ? `约束与未决：${task.constraints}` : "",
    task.acceptance.length > 0
      ? `验收标准：\n${task.acceptance.map((item) => `- [${item.done ? "x" : " "}] ${item.text}`).join("\n")}`
      : "",
    `任务 ID：${task.id}。`,
  ].filter(Boolean);

  return {
    title: truncateText(`${task.code} ${task.title}`, MAX_BOT_TOPIC_TITLE_LEN),
    initialMessage: truncateText(specLines.join("\n\n"), MAX_BOT_INITIAL_MESSAGE_LEN),
  };
}
