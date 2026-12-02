import type {
  OrchestrationV2ProviderFailure,
  ServerProviderAccount,
  ServerProviderUsageLimits,
} from "@t3tools/contracts";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import {
  antigravityModelQuotaGroup,
  antigravityQuotaGroupName,
} from "@t3tools/shared/fork/antigravityQuotaGroups";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { withoutPlan, type AntigravityAccountPool } from "./antigravityAccountPool.ts";
import { PLAN_SHOWN_FOR_MS } from "./antigravityPlan.ts";

// fork: what a thread says when a usage limit moves it to another saved account.

/** `someone@example.com` as `s•••@example.com`: enough to tell accounts apart in a shared thread. */
export function maskAntigravityEmail(email: string | null): string {
  if (email === null) return "another account";
  const at = email.lastIndexOf("@");
  if (at < 1) return "another account";
  return `${email.slice(0, 1)}•••${email.slice(at)}`;
}

function resetLabel(epochMillis: number): string {
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).format(epochMillis);
}

const isoOf = (epochMillis: number) => DateTime.formatIso(DateTime.makeUnsafe(epochMillis));

/**
 * The accounts as a provider snapshot lists them; an instance with none lists nothing. Without
 * `readUsageLimits` no reading, refresh or read failure is listed, even from an earlier time the
 * setting was on: the instance then shows no quota, as one that cannot read it does. The tier stays:
 * a session names it, so listing it asks nothing of anyone.
 */
export const antigravityServerAccounts = Effect.fn("AntigravityAccount.serverAccounts")(function* (
  pool: Pick<AntigravityAccountPool, "list">,
  options: { readonly readUsageLimits: boolean },
) {
  const accounts = yield* pool.list;
  const now = yield* Clock.currentTimeMillis;
  return accounts.map((account): ServerProviderAccount => {
    const reading = options.readUsageLimits ? account.usageLimits : null;
    // The tier is listed on the account alone; a tier nobody has confirmed for days is dropped. A
    // session is what names it now; a reading from before that still counts if it is newer.
    const saved = account.usageLimits;
    const earlier = Date.parse(saved?.planCheckedAt ?? saved?.checkedAt ?? "");
    const fromReading =
      saved?.plan !== undefined && Number.isFinite(earlier)
        ? { plan: saved.plan, checkedAt: earlier }
        : undefined;
    const seen =
      account.plan !== null && account.plan.checkedAt >= (fromReading?.checkedAt ?? -Infinity)
        ? account.plan
        : fromReading;
    const plan =
      seen !== undefined && now - seen.checkedAt <= PLAN_SHOWN_FOR_MS ? seen.plan : undefined;
    return {
      id: account.id,
      ...(account.email === null ? {} : { email: account.email }),
      current: account.current,
      ...(account.exhaustedUntil === null ? {} : { exhaustedUntil: isoOf(account.exhaustedUntil) }),
      ...(account.exhaustedGroups.length === 0
        ? {}
        : {
            exhaustedGroups: account.exhaustedGroups.map(({ group, until }) => ({
              group,
              until: isoOf(until),
            })),
          }),
      ...(plan === undefined ? {} : { plan }),
      // Every account can be read on request: the others with a lent token, the one in use live.
      ...(options.readUsageLimits ? { refreshable: true } : {}),
      ...(reading === null || reading === undefined ? {} : { usageLimits: withoutPlan(reading) }),
      ...(account.probe.failure === null || !options.readUsageLimits
        ? {}
        : {
            usageProbeFailure: {
              at: DateTime.formatIso(DateTime.makeUnsafe(account.probe.failure.at)),
              reason: account.probe.failure.reason,
            },
          }),
    };
  });
});

/**
 * The current account's remembered reading is the live one that `provider.usageLimits` already
 * carries, so while that stands in for it the copy stays off the wire. It stays on when there is no
 * usable live reading, or the live reading names another account: the client then shows it instead.
 */
export const withoutLiveReadingCopy = (
  accounts: ReadonlyArray<ServerProviderAccount>,
  live: ServerProviderUsageLimits | undefined,
): ReadonlyArray<ServerProviderAccount> => {
  if (live === undefined || live.unavailable !== undefined || live.windows.length === 0) {
    return accounts;
  }
  return accounts.map((account) => {
    const remembered = account.usageLimits?.credentialFingerprint;
    const sameAccount =
      remembered === undefined ||
      live.credentialFingerprint === undefined ||
      remembered === live.credentialFingerprint;
    if (!account.current || account.usageLimits === undefined || !sameAccount) return account;
    const { usageLimits: _copy, ...rest } = account;
    return rest;
  });
};

/** The model a turn asked for; the default selection stands for the instance's default model. */
export const antigravitySelectedModel = (
  modelId: string | undefined,
  defaultModel: Effect.Effect<string | undefined>,
) => (modelId === ANTIGRAVITY_DEFAULT_MODEL ? defaultModel : Effect.succeed(modelId));

/**
 * Called when a turn ends on a usage limit. Records the quota the account has spent, then either
 * names the account that takes over (the agent restarts on it and the turn goes on), or says every
 * account has spent it. Which quota: that of the model Google's error names, else of the model the
 * turn asked for; when neither says, the whole account counts as spent.
 */
export const makeAntigravityUsageLimitRecovery =
  (
    pool: Pick<AntigravityAccountPool, "markExhausted" | "list">,
    options?: { readonly defaultModel?: Effect.Effect<string | undefined> },
  ) =>
  (
    failure: OrchestrationV2ProviderFailure,
    turn?: {
      readonly promptSentAt: number | null;
      readonly modelId?: string | undefined;
      readonly quotaModelId?: string | undefined;
    },
  ) =>
    Effect.gen(function* () {
      const parsed = failure.resetAt ? Date.parse(failure.resetAt) : Number.NaN;
      const group =
        antigravityModelQuotaGroup(turn?.quotaModelId) ??
        antigravityModelQuotaGroup(
          yield* antigravitySelectedModel(turn?.modelId, options?.defaultModel ?? Effect.undefined),
        );
      const plan = yield* pool.markExhausted(
        Number.isFinite(parsed) ? parsed : undefined,
        turn?.promptSentAt ?? undefined,
        group,
      );
      const quota = group === undefined ? "" : `${antigravityQuotaGroupName(group)} `;
      if (plan._tag === "Moved") {
        return {
          notice: `This Antigravity instance had already switched to ${maskAntigravityEmail(plan.to.email)} after a usage limit. Continued this turn on it.`,
        };
      }
      if (plan._tag === "Rotate") {
        return {
          notice: `${maskAntigravityEmail(plan.from.email)} used its Antigravity ${quota}quota (resets ${resetLabel(plan.from.resetAt)}). Switched to ${maskAntigravityEmail(plan.to.email)} and continued this turn.`,
        };
      }
      // With one account there is nobody to switch to, so the plain usage-limit failure stands.
      if (plan._tag === "AllExhausted" && (yield* pool.list).length > 1) {
        return {
          failure: makeProviderFailure({
            class: "usage_limit",
            message: `Every saved Antigravity account has used its ${quota}quota. The first one resets ${resetLabel(plan.earliestResetAt)}.`,
            code: failure.code,
            retryable: true,
            resetAt: isoOf(plan.earliestResetAt),
          }),
        };
      }
      return undefined;
    });
