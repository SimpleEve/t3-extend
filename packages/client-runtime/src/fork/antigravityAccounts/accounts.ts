import type { ServerProvider, ServerProviderUsageLimits } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";

// fork: the saved Google accounts of a separate Antigravity sign-in, as web and mobile list them.

export interface AntigravityAccountRow {
  readonly id: string;
  /** Absent when the saved sign-in carries no email; the caller labels it by position. */
  readonly email: string | null;
  readonly current: boolean;
  /** When the account's quota is back, as an ISO time; null while it has quota. */
  readonly exhaustedUntil: string | null;
  /** The last quota reading taken while the account was in use. */
  readonly usageLimits: ServerProviderUsageLimits | null;
  /** The subscription tier Google reports for the account; null until it has been read. */
  readonly plan: string | null;
  readonly position: number;
}

/** The account in use first. Nothing for other providers, nor before an instance has a saved account. */
export function antigravityAccountRows(
  provider: Pick<ServerProvider, "driver" | "auth" | "usageLimits">,
): ReadonlyArray<AntigravityAccountRow> {
  if (provider.driver !== "antigravity") return [];
  const rows = (provider.auth.accounts ?? []).map((account, index) => ({
    id: account.id,
    email: account.email ?? null,
    current: account.current,
    exhaustedUntil: account.exhaustedUntil ?? null,
    usageLimits: account.usageLimits ?? null,
    // The account in use may have only its live reading to name the tier.
    plan: account.plan ?? (account.current ? provider.usageLimits?.plan : undefined) ?? null,
    position: index + 1,
  }));
  // The account in use comes first; `position` keeps the order the accounts take over in.
  return [...rows.filter((row) => row.current), ...rows.filter((row) => !row.current)];
}

/**
 * The least left in any window of a remembered reading, and how old the reading is. A window whose
 * reset has passed counts as full again; an account never read has nothing to say.
 */
export function antigravityAccountLowest(
  limits: ServerProviderUsageLimits | null,
  now: number,
): { readonly remaining: number; readonly readAgoMs: number } | null {
  if (limits === null || limits.windows.length === 0) return null;
  const remaining = Math.min(
    ...limits.windows.map((window) => {
      const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
      return resetsAt <= now ? 100 : remainingPercent(window);
    }),
  );
  return { remaining, readAgoMs: Math.max(0, now - Date.parse(limits.checkedAt)) };
}

/** A short local date and time for when quota returns, in the language the caller names. */
export function formatAntigravityReset(iso: string, locale: string | undefined): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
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
