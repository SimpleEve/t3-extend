import type { ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  ANTIGRAVITY_QUOTA_GROUPS,
  antigravityWindowQuotaGroup,
} from "@t3tools/shared/fork/antigravityQuotaGroups";
import { remainingPercent } from "@t3tools/shared/usageLimits";

export const USAGE_WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

/** A window whose reset time has passed has reset, whatever its last reading said. */
export function windowHasReset(window: ServerProviderUsageWindow, now: number): boolean {
  if (window.resetsAt === undefined) return false;
  const resetsAt = Date.parse(window.resetsAt);
  return Number.isFinite(resetsAt) && resetsAt <= now;
}

/** The unreset window with the least left, or full quota if all windows have reset. Ties go to the shorter kind (session before weekly). */
export function usageWindowSummary(windows: readonly ServerProviderUsageWindow[], now: number) {
  let tightest: ServerProviderUsageWindow | null = null;
  for (const window of windows) {
    if (windowHasReset(window, now)) continue;
    if (
      tightest === null ||
      window.usedPercent > tightest.usedPercent ||
      (window.usedPercent === tightest.usedPercent &&
        USAGE_WINDOW_KIND_ORDER[window.kind] < USAGE_WINDOW_KIND_ORDER[tightest.kind])
    ) {
      tightest = window;
    }
  }
  return { tightest, remaining: tightest === null ? 100 : remainingPercent(tightest) };
}

export function antigravityQuotaSummaries(
  windows: readonly ServerProviderUsageWindow[],
  now: number,
) {
  return ANTIGRAVITY_QUOTA_GROUPS.flatMap((group) => {
    const members = windows.filter((window) => antigravityWindowQuotaGroup(window.id) === group);
    return members.length === 0 ? [] : [{ group, ...usageWindowSummary(members, now) }];
  });
}
