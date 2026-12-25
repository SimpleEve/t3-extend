import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  toggleNavigationTabVisibility,
  visibleNavigationTabs,
} from "./navigation-tab-order";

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

  // fork: old tab orders and visibility preferences may still contain Bot.
  it("keeps Bot out of the tab bar without losing its visibility preference", () => {
    const hidden = toggleNavigationTabVisibility(["bot"], "board");
    expect(hidden).toEqual(["bot", "board"]);
    expect(
      visibleNavigationTabs(
        ["threads", "bot", "board"],
        effectiveHiddenNavigationTabs(hidden, "threads", "pullRequests"),
      ),
    ).toEqual(["threads", "pullRequests", "usage"]);
    expect(
      visibleNavigationTabs(
        ["threads", "bot", "board"],
        effectiveHiddenNavigationTabs([], "threads", "pullRequests"),
      ),
    ).toEqual(["threads", "board", "pullRequests", "usage"]);
  });
});
