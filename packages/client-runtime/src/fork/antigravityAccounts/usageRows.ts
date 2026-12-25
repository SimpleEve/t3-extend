import type { AntigravityQuotaGroup } from "@t3tools/contracts";
import { antigravityWindowQuotaGroup } from "@t3tools/shared/fork/antigravityQuotaGroups";
import {
  displayLimitWindows,
  usageWindowName,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";

// fork: one row per account, with its reported windows in the same order as the pooled summary.

export function usageEmailInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

export function mobileUsageAccountName(account: LimitAccount): string | undefined {
  return account.displayName || (account.email && usageEmailInitials(account.email)) || undefined;
}

export function usageAccountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function usageBarColor(remaining: number, accent: string) {
  return remaining < 5 ? "#ef4444" : remaining < 20 ? "#f59e0b" : accent;
}

export interface AccountUsageColumn {
  readonly id: string;
  readonly kind: LimitPoolMember["window"]["kind"];
  readonly label: string;
}

export interface AccountUsageRow {
  readonly account: LimitAccount;
  /** 1-based place in the list, for naming an account that has no e-mail. */
  readonly position: number;
  readonly current: boolean;
  /** Milliseconds since the reading was taken; null while it is live or when there is none. */
  readonly readAgoMs: number | null;
  /** The account has not been in use since it was saved, so there is nothing to show. */
  readonly unread: boolean;
  /** Epoch milliseconds until which the account as a whole is spent; null while any of it works. */
  readonly exhaustedUntil: number | null;
  /** What is spent now, by quota group; one entry with no group where the server tells none apart. */
  readonly exhausted: ReadonlyArray<{
    readonly group: AntigravityQuotaGroup | null;
    readonly until: number;
  }>;
  /** Whether pace marks may be drawn for this row; false for an old remembered reading. */
  readonly paceMeaningful: boolean;
  /** One per column, in column order; null where the account reports no such window. */
  readonly cells: ReadonlyArray<LimitPoolMember | null>;
}

/**
 * How old a remembered reading may be and still say anything about pace. Pace compares what was
 * used with how much of the window has passed, so a reading that stopped refreshing misleads.
 */
const PACE_STALE_AFTER_MS = 30 * 60_000;

/** A live reading, or a remembered one young enough that the pace it implies still holds. */
export function paceIsMeaningful(account: LimitAccount, now: number): boolean {
  if (!account.snapshot) return true;
  const checkedAt = Date.parse(account.limits.checkedAt);
  return Number.isFinite(checkedAt) && now - checkedAt <= PACE_STALE_AFTER_MS;
}

/** The web account list has extra controls for a saved Antigravity pool. */
export function listsAccountUsage(pool: LimitPool): boolean {
  return pool.driver === "antigravity" && pool.accounts.length > 1;
}

const spentOf = (account: LimitAccount): AccountUsageRow["exhausted"] => {
  if (account.exhaustedGroups !== undefined) return account.exhaustedGroups;
  return account.exhaustedUntil === undefined
    ? []
    : [{ group: null, until: account.exhaustedUntil }];
};

/** The account in use first, then the rest by whose quota comes back soonest. */
export function accountUsageRows(
  pool: LimitPool,
  now: number,
): {
  readonly columns: ReadonlyArray<AccountUsageColumn>;
  /** The pool's own windows, in column order: the pooled share left, its pace and next refill. */
  readonly windows: ReadonlyArray<LimitPoolWindow>;
  readonly rows: ReadonlyArray<AccountUsageRow>;
  /** The same rows, split by machine when the pool spans several; see `accountUsageSections`. */
  readonly sections: ReadonlyArray<AccountUsageSection>;
} {
  const windows = displayLimitWindows(pool);
  const columns = windows.map((window) => ({
    id: window.id,
    kind: window.kind,
    label: usageWindowName(window),
  }));
  const unordered = pool.accounts.map((account, position): AccountUsageRow => {
    const unread = account.limits.windows.length === 0;
    return {
      account,
      position: 0,
      current: account.current === true,
      readAgoMs:
        account.snapshot && !unread
          ? Math.max(0, now - Date.parse(account.limits.checkedAt))
          : null,
      unread,
      exhaustedUntil:
        account.exhaustedUntil !== undefined && account.exhaustedUntil > now
          ? account.exhaustedUntil
          : null,
      exhausted: spentOf(account).filter((mark) => mark.until > now),
      paceMeaningful: paceIsMeaningful(account, now),
      // Pool columns follow pool.accounts even when an account doesn't report a window.
      cells: windows.map((window) => {
        const member = window.columns[position];
        return member?.window ? member : null;
      }),
    };
  });
  const rows = [
    ...unordered.filter((row) => row.current),
    ...unordered.filter((row) => !row.current),
  ].map((row, index): AccountUsageRow => ({ ...row, position: index + 1 }));
  return { columns, windows, rows, sections: accountUsageSections(rows) };
}

export interface AccountUsageSection {
  readonly key: string;
  /**
   * The machine or machines the accounts are saved on; null when the pool sits on one machine, which
   * needs no heading, and for accounts that name no machine at all.
   */
  readonly label: string | null;
  /** The accounts are saved on more than one machine. */
  readonly shared: boolean;
  /** Machines named by `label`. */
  readonly machineCount: number;
  readonly rows: ReadonlyArray<AccountUsageRow>;
}

/**
 * One section per set of machines an account is saved on. An account kept on several machines is one
 * row, as in the pooled total, so it sits in its own section named after all of them rather than
 * once per machine. Sections are ordered by name, those that span machines last; rows keep their
 * order. A pool on a single machine (or with no machine to name) is one unlabelled section.
 */
function accountUsageSections(
  rows: ReadonlyArray<AccountUsageRow>,
): ReadonlyArray<AccountUsageSection> {
  const machines = new Set(
    rows.flatMap((row) => row.account.environments.map((environment) => environment.environmentId)),
  );
  if (machines.size < 2) {
    return rows.length === 0
      ? []
      : [{ key: "", label: null, shared: false, machineCount: machines.size, rows }];
  }
  const sections = new Map<
    string,
    { label: string | null; machineCount: number; rows: AccountUsageRow[] }
  >();
  for (const row of rows) {
    const { environments, sourceLabel } = row.account;
    const ids = environments.map((environment) => environment.environmentId).sort();
    const key = ids.join("\0");
    const section = sections.get(key) ?? {
      label:
        environments.length > 0
          ? environments
              .map((environment) => environment.label)
              .sort((left, right) => left.localeCompare(right))
              .join(", ")
          : sourceLabel,
      machineCount: environments.length,
      rows: [],
    };
    section.rows.push(row);
    sections.set(key, section);
  }
  // No `toSorted`: Hermes, which runs the mobile app, does not have it.
  return [...sections]
    .map(([key, section]) => ({ key, shared: section.machineCount > 1, ...section }))
    .sort(
      (left, right) =>
        Number(left.shared) - Number(right.shared) ||
        (left.label ?? "").localeCompare(right.label ?? ""),
    );
}

export interface AccountUsageGroup {
  /** The model family a window belongs to ("Gemini"); null for a label that names none. */
  readonly family: string | null;
  readonly windows: ReadonlyArray<{
    /** Position in `columns`, and so in a row's `cells`. */
    readonly index: number;
    /** What is left of the label once the family is taken off ("5-hour"). */
    readonly name: string;
  }>;
}

/** Windows are labelled "Family · Window"; the list shows each family once, over its windows. */
export function accountUsageGroups(
  columns: ReadonlyArray<AccountUsageColumn>,
): ReadonlyArray<AccountUsageGroup> {
  const groups = new Map<string | null, AccountUsageGroup["windows"][number][]>();
  columns.forEach((column, index) => {
    const separator = column.label.lastIndexOf(" · ");
    const family = separator > 0 ? column.label.slice(0, separator) : null;
    const name = separator > 0 ? column.label.slice(separator + 3) : column.label;
    groups.set(family, [...(groups.get(family) ?? []), { index, name }]);
  });
  return [...groups].map(([family, windows]) => ({ family, windows }));
}

/** Whether a family of a row's columns draws on a quota group the account has spent. */
export function accountUsageFamilySpent(
  row: Pick<AccountUsageRow, "exhausted">,
  columns: ReadonlyArray<AccountUsageColumn>,
  family: AccountUsageGroup,
): boolean {
  return family.windows.some(({ index }) => {
    const group = antigravityWindowQuotaGroup(columns[index]?.id ?? "");
    return row.exhausted.some((entry) => entry.group === group);
  });
}
