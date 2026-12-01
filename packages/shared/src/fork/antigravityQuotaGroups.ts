import type { AntigravityQuotaGroup } from "@t3tools/contracts";

// fork: Antigravity meters two sets of models apart, each with its own 5-hour and weekly window:
// Gemini, and the third-party models (Claude and GPT). The groups are named after the bucket ids
// `agy -p /usage` reports (`gemini-5h`, `3p-weekly`, …). Everything that decides which group
// something belongs to is here.

export const ANTIGRAVITY_QUOTA_GROUPS: ReadonlyArray<AntigravityQuotaGroup> = ["gemini", "3p"];

/** Product names, so they read the same in every language. */
export const antigravityQuotaGroupName = (group: AntigravityQuotaGroup): string =>
  group === "gemini" ? "Gemini" : "Claude & GPT";

/**
 * The group a model draws on, from the id a turn asked for or the one Google's quota error names.
 * Undefined when the id does not say, such as `default` or an internal model name.
 */
export function antigravityModelQuotaGroup(
  modelId: string | null | undefined,
): AntigravityQuotaGroup | undefined {
  const name = modelId?.trim().toLowerCase().split("/").at(-1) ?? "";
  if (name.startsWith("gemini")) return "gemini";
  return /^(?:claude|gpt)\b/.test(name) ? "3p" : undefined;
}

/** The group a quota window of a reading belongs to, by its bucket id. */
export function antigravityWindowQuotaGroup(windowId: string): AntigravityQuotaGroup | undefined {
  if (windowId.startsWith("gemini-")) return "gemini";
  // `claude-` and `gpt-` are what readings saved by earlier builds may still carry.
  return /^(?:3p|claude|gpt)-/.test(windowId) ? "3p" : undefined;
}
