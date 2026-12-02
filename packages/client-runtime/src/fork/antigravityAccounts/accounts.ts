import type {
  AntigravityQuotaGroup,
  ServerProvider,
  ServerProviderAccount,
  ServerProviderUsageLimits,
} from "@t3tools/contracts";
import {
  ANTIGRAVITY_QUOTA_GROUPS,
  antigravityWindowQuotaGroup,
} from "@t3tools/shared/fork/antigravityQuotaGroups";
import { remainingPercent } from "@t3tools/shared/usageLimits";

// fork: the saved Google accounts of a separate Antigravity sign-in, as web and mobile list them.

/** Quota of a saved account that is spent, and when it is back, as an ISO time. */
export interface AntigravityExhaustion {
  /** Null for the account as a whole, from a server that does not tell quota groups apart. */
  readonly group: AntigravityQuotaGroup | null;
  readonly until: string;
}

/** What is spent now: a mark whose time has passed is gone, as on the Usage page, until the server says so. */
const exhaustionOf = (
  account: ServerProviderAccount,
  now: number,
): ReadonlyArray<AntigravityExhaustion> => {
  const marks =
    account.exhaustedGroups !== undefined
      ? account.exhaustedGroups
      : account.exhaustedUntil === undefined
        ? []
        : [{ group: null, until: account.exhaustedUntil }];
  return marks.filter((mark) => !(Date.parse(mark.until) <= now));
};

export interface AntigravityAccountRow {
  readonly id: string;
  /** Absent when the saved sign-in carries no email; the caller labels it by position. */
  readonly email: string | null;
  readonly current: boolean;
  /** What of the account's quota is spent; empty while it has all of it. */
  readonly exhausted: ReadonlyArray<AntigravityExhaustion>;
  /** The last quota reading taken while the account was in use. */
  readonly usageLimits: ServerProviderUsageLimits | null;
  /** The subscription tier Google reports for the account; null until it has been read. */
  readonly plan: string | null;
  /** agy said this account's sign-in no longer works; only signing in again helps. */
  readonly signInRequired: boolean;
  readonly position: number;
}

/**
 * The saved accounts in the order they take over in, which the account list shows and lets the user
 * change. The account in use is marked, not moved. Nothing for other providers, nor before an
 * instance has a saved account. Quota marks that have run out by `now` are left out; without it,
 * none is.
 */
export function antigravityAccountRows(
  provider: Pick<ServerProvider, "driver" | "auth">,
  now: number = Number.NEGATIVE_INFINITY,
): ReadonlyArray<AntigravityAccountRow> {
  if (provider.driver !== "antigravity") return [];
  return (provider.auth.accounts ?? []).map((account, index) => ({
    id: account.id,
    email: account.email ?? null,
    current: account.current,
    exhausted: exhaustionOf(account, now),
    usageLimits: account.usageLimits ?? null,
    plan: account.plan ?? null,
    signInRequired: account.usageProbeFailure?.reason === "expired",
    position: index + 1,
  }));
}

/** The ids with `id` moved `steps` places, held inside the list; the same array when nothing moves. */
export function moveAntigravityAccount(
  ids: ReadonlyArray<string>,
  id: string,
  steps: number,
): ReadonlyArray<string> {
  const from = ids.indexOf(id);
  const to = Math.max(0, Math.min(ids.length - 1, from + steps));
  if (from === -1 || from === to) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, id);
  return next;
}

/** An order the user just arranged, and the published order it was made from. */
export interface AntigravityArrangement {
  readonly from: ReadonlyArray<string>;
  readonly ids: ReadonlyArray<string>;
}

/**
 * `arranged` while the server still publishes the order it was made from, else null. The caller
 * must keep the null: an arrangement held on to would come back when that order did.
 */
export function pendingAntigravityArrangement(
  rows: ReadonlyArray<{ readonly id: string }>,
  arranged: AntigravityArrangement | null,
): AntigravityArrangement | null {
  return arranged?.from.join() === rows.map((row) => row.id).join() ? arranged : null;
}

/** `rows` shown as the user just arranged them, until the server publishes a different order. */
export function antigravityRowsInOrder<Row extends { readonly id: string }>(
  rows: ReadonlyArray<Row>,
  arranged: AntigravityArrangement | null,
): ReadonlyArray<Row> {
  if (arranged === null || pendingAntigravityArrangement(rows, arranged) === null) return rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  return arranged.ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * The least left in any window of a remembered reading, and how old the reading is. A window whose
 * reset has passed counts as full again; an account never read has nothing to say. With some quota
 * spent only the groups still free are looked at, and `group` names the one the figure is about.
 */
export function antigravityAccountLowest(
  limits: ServerProviderUsageLimits | null,
  now: number,
  exhausted: ReadonlyArray<AntigravityExhaustion> = [],
): {
  readonly remaining: number;
  readonly readAgoMs: number;
  readonly group?: AntigravityQuotaGroup;
} | null {
  if (limits === null || exhausted.some((entry) => entry.group === null)) return null;
  const free = ANTIGRAVITY_QUOTA_GROUPS.filter(
    (group) => !exhausted.some((entry) => entry.group === group),
  );
  const partly = exhausted.length > 0;
  const windows = partly
    ? limits.windows.filter((window) => {
        const group = antigravityWindowQuotaGroup(window.id);
        return group !== undefined && free.includes(group);
      })
    : limits.windows;
  if (windows.length === 0) return null;
  const remaining = Math.min(
    ...windows.map((window) => {
      const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
      return resetsAt <= now ? 100 : remainingPercent(window);
    }),
  );
  return {
    remaining,
    readAgoMs: Math.max(0, now - Date.parse(limits.checkedAt)),
    ...(partly && free.length === 1 ? { group: free[0]! } : {}),
  };
}

/** A short local date and time for when quota returns, in the language the caller names. */
export function formatAntigravityReset(at: string | number, locale: string | undefined): string {
  const time = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(time)) return String(at);
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(time);
}

/** `someone@example.com` as `s•••@example.com`, for screens that hide an email until it is tapped. */
export function maskAntigravityAccountEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at < 1 ? "•••" : `${email.slice(0, 1)}•••${email.slice(at)}`;
}
