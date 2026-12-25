import { describe, expect, it } from "vite-plus/test";
import { effectiveHiddenNavigationTabs, visibleNavigationTabs } from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("keeps the other shared entry available when its remembered holder is hidden", () => {
    const hidden = effectiveHiddenNavigationTabs(
      ["usage", "pullRequests"],
      "threads",
      "pullRequests",
    );
    expect(visibleNavigationTabs(undefined, hidden)).toEqual(["threads", "issues", "board"]);
    const activeHidden = effectiveHiddenNavigationTabs(["issues"], "issues", "issues");
    expect(visibleNavigationTabs(undefined, activeHidden)).toEqual([
      "threads",
      "pullRequests",
      "board",
      "usage",
    ]);
    expect(
      visibleNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["issues", "pullRequests"], "threads", "issues"),
      ),
    ).toEqual(["threads", "board", "usage"]);
    expect(
      visibleNavigationTabs(undefined, effectiveHiddenNavigationTabs([], "threads", "issues")),
    ).toEqual(["threads", "issues", "board", "usage"]);
  });

  // fork: board/bot shared slot
  it("shares one workspace slot between board and bot", () => {
    expect(
      visibleNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs([], "threads", "pullRequests", "bot"),
      ),
    ).toEqual(["threads", "pullRequests", "bot", "usage"]);
    expect(
      visibleNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["board"], "threads", "pullRequests", "board"),
      ),
    ).toEqual(["threads", "pullRequests", "bot", "usage"]);
    expect(
      visibleNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["board", "bot"], "threads", "pullRequests", "board"),
      ),
    ).toEqual(["threads", "pullRequests", "usage"]);
  });
});
