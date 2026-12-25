import {
  displayLimitWindows,
  usageWindowName,
  remainingPercent,
  type LimitPool,
  type LimitPoolMember,
} from "@t3tools/shared/usageLimits";

// fork: which parts of Usage > Limits are folded, and what a folded part still says about itself.

/**
 * Folds are stored as a plain list of keys and never pruned by looking at what is loaded: an
 * offline environment has no sections loaded and its folds would be lost. The newest folds win
 * instead, which also ages out the keys of machines that are gone.
 */
export const MAX_COLLAPSED_USAGE_KEYS = 100;

/** One provider's block, such as Antigravity or Codex. */
export const usageProviderCollapseKey = (driver: string) => `provider:${driver}`;

/** One machine group inside a provider's account list; `sectionKey` is the grouping's own key. */
export const usageSectionCollapseKey = (driver: string, sectionKey: string) =>
  `section:${driver}:${sectionKey.replaceAll("\0", ",")}`;

function newestCollapsedUsageKeys(collapsed: readonly string[]): string[] {
  return collapsed.slice(-MAX_COLLAPSED_USAGE_KEYS);
}

/** Reads whatever storage held; anything that is not a list of strings is no folds. */
export function sanitizeCollapsedUsageKeys(value: unknown): string[] {
  return Array.isArray(value)
    ? newestCollapsedUsageKeys(value.filter((key): key is string => typeof key === "string"))
    : [];
}

export function toggleCollapsedUsageKey(collapsed: readonly string[], key: string): string[] {
  return collapsed.includes(key)
    ? collapsed.filter((candidate) => candidate !== key)
    : newestCollapsedUsageKeys([...collapsed, key]);
}

export interface UsageSummary {
  /** The least left in any window, whole percent. */
  readonly remaining: number;
  /** Which window that is, as the screens label it. */
  readonly label: string;
}

/** The tightest window a set of readings has, or null when none of them reports a window. */
export function tightestUsage(
  windows: ReadonlyArray<{ readonly label: string; readonly remaining: number }>,
): UsageSummary | null {
  let tightest: UsageSummary | null = null;
  for (const { label, remaining } of windows) {
    if (tightest === null || remaining < tightest.remaining) tightest = { remaining, label };
  }
  return tightest;
}

/** What a folded provider block shows: its pooled windows' tightest share left. */
export function poolUsageSummary(pool: LimitPool): UsageSummary | null {
  return tightestUsage(
    displayLimitWindows(pool).map((window) => ({
      label: usageWindowName(window),
      remaining: window.remainingPercent,
    })),
  );
}

/** What a folded machine group shows: the tightest window among its accounts' own readings. */
export function accountRowsUsageSummary(
  rows: ReadonlyArray<{ readonly cells: ReadonlyArray<LimitPoolMember | null> }>,
): UsageSummary | null {
  return tightestUsage(
    rows.flatMap(({ cells }) =>
      cells.flatMap((cell) =>
        cell === null
          ? []
          : [{ label: usageWindowName(cell.window), remaining: remainingPercent(cell.window) }],
      ),
    ),
  );
}

export type UsageTone = "low" | "warning" | "ok";

/** How worried the summary should look: a tenth or less left is low, a quarter or less is a warning. */
export function usageTone(remaining: number): UsageTone {
  return remaining <= 10 ? "low" : remaining <= 25 ? "warning" : "ok";
}
