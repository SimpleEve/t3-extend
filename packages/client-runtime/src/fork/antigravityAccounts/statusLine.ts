import { antigravityQuotaGroupLabel, formatReadAgo } from "@t3tools/shared/usageLimitsCopy";
import type { MFunctionType } from "gt-i18n/types";

import type { Translator } from "../../i18n/index.ts";
import {
  antigravityAccountLowest,
  formatAntigravityReset,
  type AntigravityAccountRow,
} from "./accounts.ts";

// fork: the line under a saved Antigravity account on Settings, the same on web and mobile.

/** A live reading younger than this needs no age beside it. */
const STALE_LIVE_READING_MS = 15 * 60_000;

/**
 * What the account's line says: a sign-in that no longer works, which quota is spent and until when,
 * and what is left of the rest. `null` for the account in use while all of it works. A dead sign-in
 * shows no percentage, because the last reading promises nothing about what is left.
 */
export function antigravityAccountStatusLine(
  row: AntigravityAccountRow,
  now: number,
  copy: {
    readonly t: Translator;
    /** Resolves `msg()` strings in the UI language. */
    readonly m: MFunctionType;
    readonly locale: string | undefined;
  },
): string | null {
  const { t, m, locale } = copy;
  const state = [
    ...(row.signInRequired ? [t("Sign-in needed")] : []),
    ...row.exhausted.map(({ group, until }) => {
      const time = formatAntigravityReset(until, locale);
      return group === null
        ? t("Out of quota until {time}", { time })
        : t("{group} out of quota until {time}", {
            group: antigravityQuotaGroupLabel(group, m),
            time,
          });
    }),
  ];
  const found = row.signInRequired
    ? null
    : antigravityAccountLowest(row.usageLimits, now, row.exhausted);
  const remaining =
    found === null
      ? null
      : found.group === undefined
        ? t("{remaining}% left", { remaining: found.remaining })
        : t("{group} {remaining}% left", {
            group: antigravityQuotaGroupLabel(found.group, m),
            remaining: found.remaining,
          });
  // The account in use is read live; only a reading that has stopped refreshing is dated.
  const left =
    found === null || remaining === null
      ? null
      : row.current && found.readAgoMs < STALE_LIVE_READING_MS
        ? remaining
        : `${remaining} · ${formatReadAgo(found.readAgoMs, m)}`;
  const line = [
    state.length > 0 ? state.join(" · ") : row.current ? null : t("Saved"),
    left,
  ].filter(Boolean);
  return line.length > 0 ? line.join(" · ") : null;
}
