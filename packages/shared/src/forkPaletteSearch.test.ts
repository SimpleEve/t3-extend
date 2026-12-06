import { describe, expect, it } from "vite-plus/test";

import { WORKTREE_BRANCH_PREFIX } from "./git.ts";
import { scoreThreadSearch, type ThreadSearchSubject } from "./paletteSearch.ts";

const NOW = Date.UTC(2026, 9, 23);
const DAY = 24 * 60 * 60 * 1000;

function thread(title: string, overrides: Partial<ThreadSearchSubject> = {}): ThreadSearchSubject {
  return { title, activityAt: NOW - 30 * DAY, ...overrides };
}

describe("scoreThreadSearch with the fork's worktree prefix", () => {
  it("ignores the app's own worktree prefix in what the branch says", () => {
    const subject = thread("Trim model lists", {
      branch: `${WORKTREE_BRANCH_PREFIX}/cleanup-payloads`,
      pullRequests: [{ number: 22889, title: "Smaller MCP payloads" }],
    });
    expect(scoreThreadSearch("cleanup", subject, NOW)?.explain?.()).toEqual({
      field: "branch",
      label: "Branch",
      text: "cleanup-payloads",
      ranges: [{ start: 0, end: 7 }],
    });
    expect(scoreThreadSearch("trim", subject, NOW)?.explain?.()).toBeUndefined();
  });

  it("ignores it in the flat <prefix>-<hex> form used when a prefix branch blocks nested refs", () => {
    const flat = thread("Add search", { branch: `${WORKTREE_BRANCH_PREFIX}-abcd1234` });
    expect(scoreThreadSearch(WORKTREE_BRANCH_PREFIX, flat, NOW)).toBeNull();
    expect(scoreThreadSearch(`${WORKTREE_BRANCH_PREFIX} connect`, flat, NOW)).toBeNull();
    expect(scoreThreadSearch("abcd1234", flat, NOW)).not.toBeNull();
    for (const query of [
      `${WORKTREE_BRANCH_PREFIX}-abcd`,
      `${WORKTREE_BRANCH_PREFIX}-abcd1234 connect`,
      `connect ${WORKTREE_BRANCH_PREFIX}-abcd1234`,
    ]) {
      expect(scoreThreadSearch(query, { ...flat, projectTitle: "connect" }, NOW)).not.toBeNull();
    }
  });
});
