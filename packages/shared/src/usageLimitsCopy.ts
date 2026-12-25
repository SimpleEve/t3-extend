import {
  ANTIGRAVITY_USAGE_MIN_VERSION,
  type AntigravityQuotaGroup,
  type ForkUsageNoticeCode, // fork:
  type ProviderConsumeResetCreditInput,
  type ServerProviderResetCredits,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { mSource, msg, plural, part, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  collectExternalUsageLinks as collectExternalUsageLinksWith,
  cursorUsageWindowDetails as cursorUsageWindowDetailsBase,
  type LimitPool,
  usageWindowName, // fork:
  type LimitPresentations,
  providersWithLimits,
  type ResetCreditChoice,
  resetCountdown,
  unshownFailedHubAccounts,
} from "./usageLimits.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const CURSOR_USAGE_WINDOW_COPY: Readonly<
  Record<string, { readonly label: string | Msg; readonly description: string }>
> = {
  totalPercentUsed: {
    label: msg({ context: "usage limit covering the whole plan" })`Overall`,
    description: msg("All usage on your plan this billing cycle."),
  },
  autoPercentUsed: {
    label: msg("Cursor Models"),
    description: msg("Grok, Composer, and Auto use this allowance."),
  },
  apiPercentUsed: {
    label: msg("Other Models"),
    description: msg("Usage allowance for third-party models such as Claude, GPT, and Gemini."),
  },
};

/** @public */
export function cursorUsageWindowDetails(id: string, pool: LimitPool, resolve: M = mSource) {
  const details = cursorUsageWindowDetailsBase(id, pool);
  const copy = CURSOR_USAGE_WINDOW_COPY[id];
  if (!details || !copy) return details;
  return {
    ...details,
    label: details.label === null ? null : resolve(copy.label),
    description: details.description === undefined ? undefined : resolve(copy.description),
  };
}

/** @public */
export function collectExternalUsageLinks(presentations: LimitPresentations, resolve: M = mSource) {
  return collectExternalUsageLinksWith(presentations, (provider, environment) =>
    resolve(msg`${{ provider }} on ${{ environment }}`),
  );
}

// fork: the server builds window labels in English; clients show the parts it knows in the UI
// language. Names it does not know (a model family, a provider's own wording) stay as sent.
const USAGE_WINDOW_COPY: ReadonlyMap<string, string | Msg> = new Map([
  ["5-hour", msg({ context: "usage limit window" })`5-hour`],
  ["Session", msg({ context: "usage limit window" })`Session`],
  ["Weekly", msg({ context: "usage limit window" })`Weekly`],
  ["Monthly", msg({ context: "usage limit window" })`Monthly`],
  ["Monthly credit limit", msg("Monthly credit limit")],
  ["Monthly spend", msg("Monthly spend")],
  ["Subscription", msg({ context: "usage limit window" })`Subscription`],
  ["Quota", msg({ context: "usage limit window" })`Quota`],
  ["Claude & GPT (shared)", msg("Claude & GPT (shared)")],
]);

/**
 * fork: a window label, or a "Family · Window" part of one, in the UI language.
 * @public
 */
export function usageWindowLabel(
  window: string | Parameters<typeof usageWindowName>[0],
  resolve: M = mSource,
): string {
  const label = typeof window === "string" ? window : usageWindowName(window);
  return label
    .split(" · ")
    .map((part) => {
      const copy = USAGE_WINDOW_COPY.get(part);
      return copy === undefined ? part : resolve(copy);
    })
    .join(" · ");
}

/**
 * fork: an Antigravity quota group's name in the UI language; the server's English name is
 * `antigravityQuotaGroupName`, which lives where the server can import it.
 * @public
 */
export function antigravityQuotaGroupLabel(
  group: AntigravityQuotaGroup,
  resolve: M = mSource,
): string {
  return group === "gemini" ? "Gemini" : resolve(msg("Claude & GPT"));
}

// fork: why Antigravity or Codex has no reading, by the `unavailable.code` the server sends with its English.
const FORK_USAGE_NOTICE_COPY: Readonly<Record<ForkUsageNoticeCode, () => string | Msg>> = {
  antigravityReadFailed: () => msg("Could not read Antigravity limits. Refresh to try again."),
  antigravityNoQuota: () => msg("Antigravity did not return usable quota information."),
  antigravityNeedsNewerAgy: () =>
    msg`Reading limits needs agy ${{ version: ANTIGRAVITY_USAGE_MIN_VERSION }} or newer.`,
  antigravityVersionUnknown: () =>
    msg`Could not confirm which version this agy is, and reading limits needs agy ${{ version: ANTIGRAVITY_USAGE_MIN_VERSION }} or newer. Refresh to try again.`,
  antigravityCliLoginUnreadable: () =>
    msg(
      "Limits are not available while Antigravity uses your agy CLI sign-in on this system. Set Login source to Separate sign-in to see them.",
    ),
  antigravitySignedOut: () => msg("Sign in with Google to see Antigravity limits."),
  antigravitySignInRequired: () =>
    msg("This Antigravity sign-in no longer works. Sign in to the account again."),
  codexCustomEndpointLimitsDisabled: () =>
    msg(
      'Codex is using a custom endpoint. Enable "Read subscription limits through a custom endpoint" in Codex settings to show your signed-in ChatGPT account\'s limits.',
    ),
};

const unavailableMessage = (limits: ServerProviderUsageLimits, resolve: M) => {
  const code = limits.unavailable?.code;
  return code !== undefined && Object.hasOwn(FORK_USAGE_NOTICE_COPY, code)
    ? resolve(FORK_USAGE_NOTICE_COPY[code as ForkUsageNoticeCode]())
    : limits.unavailable?.message;
};

/** @public */
export function limitsNotice(
  limits: ServerProviderUsageLimits,
  resolve: M = mSource,
): string | null {
  if (limits.needsUsageAccess) {
    return resolve(msg("Allow usage access to show this agent's limits."));
  }
  if (limits.unavailable?.reason === "unsupported") {
    return (
      unavailableMessage(limits, resolve) ??
      resolve(msg("This account has no subscription limits."))
    );
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return unavailableMessage(limits, resolve) ?? resolve(msg("Could not read limits."));
  }
  return limits.windows.length === 0 ? resolve(msg("No limits reported.")) : null;
}

/** @public */
export function collectLimitNotices(
  presentations: LimitPresentations,
  resolve: M = mSource,
): readonly string[] {
  const label = (environmentLabel: string, subject: string) =>
    presentations.size > 1 ? `${environmentLabel} · ${subject}` : subject;
  const notices = new Set<string>();
  // A failed hub read needs no notice when another report already shows the account's row.
  const failedAccounts = unshownFailedHubAccounts(presentations);
  for (const presentation of presentations.values()) {
    const environmentLabel = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      // A bare unsupported means the account has no limits; an external usage link or Codex custom
      // endpoint card shows its own message.
      if (
        limits?.unavailable?.reason === "unsupported" &&
        (!limits.unavailable.message ||
          limits.externalUsage ||
          limits.unavailable.code === "codexCustomEndpointLimitsDisabled")
      ) {
        continue;
      }
      const notice = limits ? limitsNotice(limits, resolve) : null;
      const name = provider.displayName?.trim() || String(provider.driver);
      if (notice) notices.add(`${label(environmentLabel, name)}: ${notice}`);
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.error) {
        notices.add(`${label(environmentLabel, source.label)}: ${source.error}`);
      } else if (source.accounts.length === 0 && source.unreadProviders?.length) {
        notices.add(
          resolve(
            msg`${{ source: label(environmentLabel, source.label) }}: No Codex, Claude, or Grok accounts. Skipped ${{ providers: source.unreadProviders.join(", ") }}.`,
          ),
        );
      } else if (
        (source.kind === "http" ? (source.quotaAccounts?.length ?? 0) : source.accounts.length) ===
        0
      ) {
        notices.add(
          resolve(msg`${{ source: label(environmentLabel, source.label) }}: No accounts reported.`),
        );
      }
      for (const account of source.accounts) {
        const name = failedAccounts.get(account);
        if (name === undefined) continue;
        const notice = limitsNotice(account.usageLimits, resolve);
        notices.add(`${label(environmentLabel, source.label)} · ${name}: ${notice}`);
      }
    }
  }
  return [...notices];
}

/** @public */
export function formatDuration(ms: number, resolve: M = mSource): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return resolve(msg`${{ days }}d ${{ hours }}h`);
  if (hours > 0) return resolve(msg`${{ hours }}h ${{ minutes }}m`);
  // Time still left under a minute counts as a minute, so a countdown never reads "0m" early.
  return resolve(msg`${{ minutes: remaining > 0 ? Math.max(1, minutes) : 0 }}m`);
}

/** @public */
export function resetCreditChoices(
  credits: ServerProviderResetCredits,
  input: ProviderConsumeResetCreditInput,
  now: number,
  compact = false,
  resolve: M = mSource,
): ReadonlyArray<ResetCreditChoice> {
  const expiresIn = (at: string | undefined) =>
    at ? formatDuration(Date.parse(at) - now, resolve) : null;
  if (credits.options && "instanceId" in input) {
    return credits.options.map((option) => {
      const expires = expiresIn(option.expiresAt);
      const values = { label: option.label, count: option.availableCount };
      return {
        key: option.creditId,
        summary: expires
          ? resolve(
              msg`${{ label: values.label }} · ${{ count: values.count }} left · expires in ${{ expires }}`,
            )
          : resolve(msg`${{ label: values.label }} · ${{ count: values.count }} left`),
        actionLabel: resolve(msg({ context: "button that redeems a reset credit" })`Use`),
        confirmDescription: resolve(
          msg`${{ label: option.label }}: ${{ description: option.description }} This cannot be undone.`,
        ),
        availableCount: option.availableCount,
        input: { ...input, creditId: option.creditId },
      };
    });
  }
  const count = credits.availableCount;
  const expires = expiresIn(credits.nextExpiresAt);
  return [
    {
      key: "next",
      summary:
        count === 0
          ? resolve(msg("No reset credits banked"))
          : compact
            ? expires
              ? resolve(msg`${{ count }} banked · expires in ${{ expires }}`)
              : resolve(msg`${{ count }} banked`)
            : expires
              ? resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked · next expires in ${{ expires }}`,
                      other: part`${{ count }} reset credits banked · next expires in ${{ expires }}`,
                    },
                  )}`,
                )
              : resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked`,
                      other: part`${{ count }} reset credits banked`,
                    },
                  )}`,
                ),
      actionLabel: resolve(msg("Use reset")),
      confirmDescription: resolve(
        msg(
          "This redeems one credit on your account and clears the current rate-limit windows. It cannot be undone.",
        ),
      ),
      availableCount: count,
      input,
    },
  ];
}

/**
 * fork: how old a remembered reading is, as "read 3h 5m ago".
 * @public
 */
export function formatReadAgo(ms: number, resolve: M = mSource): string {
  if (ms < MINUTE) return resolve(msg("read just now"));
  return resolve(
    msg({
      context: "how long ago a remembered usage reading was taken",
    })`read ${{ duration: formatDuration(ms, resolve) }} ago`,
  );
}

/**
 * `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m".
 * @public
 */
export function formatResetsIn(
  window: ServerProviderUsageWindow,
  now: number,
  resolve: M = mSource,
  style: "full" | "in" | "refill" = "full",
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return resolve(msg("resets now"));
  if (countdown.kind === "momentarily") return resolve(msg("Resets momentarily"));
  const duration = formatDuration(countdown.ms, resolve);
  if (style === "in") {
    return resolve(msg({ context: "time until a usage window resets" })`in ${{ duration }}`);
  }
  if (style === "refill") return resolve(msg`↻ ${{ duration }}`);
  return resolve(msg`resets in ${{ duration }}`);
}
