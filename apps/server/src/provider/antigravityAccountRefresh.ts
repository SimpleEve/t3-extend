import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";

import type {
  AntigravityAccount,
  AntigravityAccountPool,
  AntigravityProbeLease,
  AntigravityProbeOutcome,
} from "./antigravityAccountPool.ts";
import { ANTIGRAVITY_USAGE_REUSE_MS } from "./antigravityUsageRead.ts";
import { antigravityNotice } from "./antigravityNotices.ts"; // fork:

// fork: the other saved accounts of an Antigravity instance are not read live. They are read when the
// user presses Refresh, one at a time, each on a private copy of its sign-in (see antigravityUsageRead.ts).
// Nothing reads them on a timer.

/** One run of agy for one account, at most this long. */
const ANTIGRAVITY_ACCOUNT_READ_TIMEOUT = Duration.seconds(60);

/**
 * When an account was last asked about, successfully or not: the later of the pool's attempt and the
 * reading it saved. `null` when never.
 */
export function lastAntigravityReadAt(account: AntigravityAccount): number | null {
  const checkedAt = Date.parse(account.usageLimits?.checkedAt ?? "");
  const times = [account.probe.lastAttemptAt, Number.isFinite(checkedAt) ? checkedAt : null].filter(
    (time): time is number => time !== null,
  );
  return times.length === 0 ? null : Math.max(...times);
}

export interface AntigravityAccountProber {
  /**
   * The manual refresh: one account when named, else every account. The one in use is read live,
   * first and waited for; then those not in use are read one by one with a lent token, unless read
   * or tried within the last ten minutes. Never two agy at once.
   */
  readonly refresh: (id?: string) => Effect.Effect<void, ProviderSetupError>;
}

export const makeAntigravityAccountProber = Effect.fn("makeAntigravityAccountProber")(
  function* (input: {
    readonly instanceId: ProviderInstanceId;
    readonly pool: Pick<
      AntigravityAccountPool,
      "list" | "beginProbe" | "cancelProbe" | "finishProbe"
    >;
    /** Reads a lent token with agy. Never fails; a failure is an outcome. */
    readonly read: (token: string) => Effect.Effect<AntigravityProbeOutcome>;
    /** Runs once after each read that changed what the account list shows. */
    readonly onProbed: Effect.Effect<void>;
    /**
     * Reads the account in use, skipping the reuse window, publishes it, and returns when that has
     * happened. A read already under way is waited for. Never fails. It takes its own turn in
     * `oneAtATime`, so it is not called from inside one.
     */
    readonly readCurrent: Effect.Effect<void>;
    /** Holds a read behind any other agy that is reading limits; one at a time by default. */
    readonly oneAtATime?: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /** The instance's lifetime: leaving it stops a manual refresh that is still running. */
    readonly lifetime: Scope.Scope;
    readonly timeout?: Duration.Duration;
    /** How long an account is left alone after it was read or tried. */
    readonly reuseMs?: number;
  }) {
    // One agy at a time, however the read was asked for.
    const turn = yield* Semaphore.make(1);
    const oneAtATime =
      input.oneAtATime ??
      (<A, E, R>(effect: Effect.Effect<A, E, R>) => turn.withPermits(1)(effect));
    const timeout = input.timeout ?? ANTIGRAVITY_ACCOUNT_READ_TIMEOUT;
    const reuseMs = input.reuseMs ?? ANTIGRAVITY_USAGE_REUSE_MS;

    const readAndFinish = Effect.fnUntraced(function* (lease: AntigravityProbeLease) {
      const outcome = yield* input.read(lease.token).pipe(
        Effect.timeoutOption(timeout),
        Effect.map((result): AntigravityProbeOutcome =>
          result._tag === "Some" ? result.value : { _tag: "Failed", reason: "timeout" },
        ),
      );
      const result = yield* input.pool.finishProbe(lease, outcome);
      if (result !== "discarded") yield* input.onProbed;
      return result;
    });

    // The lease is taken and its release registered in one uninterruptible step, so an interruption
    // at any point gives the token back. An interrupted read is not a failed one: nothing is recorded.
    const leasedRead = (id: string) =>
      Effect.acquireUseRelease(
        input.pool.beginProbe(id),
        (lease) =>
          lease === undefined ? Effect.succeed("skipped" as const) : readAndFinish(lease),
        (lease) => (lease === undefined ? Effect.void : input.pool.cancelProbe(lease)),
      );

    // Judged when the account's turn comes, so two requests at once do not both read it.
    const probeIfStale = Effect.fnUntraced(function* (id: string) {
      return yield* oneAtATime(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const account = (yield* input.pool.list).find((candidate) => candidate.id === id);
          const lastReadAt = account === undefined ? null : lastAntigravityReadAt(account);
          if (lastReadAt !== null && now >= lastReadAt && now - lastReadAt < reuseMs) {
            return "skipped" as const;
          }
          return yield* leasedRead(id);
        }),
      );
    });

    const refresh: AntigravityAccountProber["refresh"] = Effect.fn(
      "AntigravityAccountProber.refresh",
    )(function* (id) {
      const accounts = yield* input.pool.list;
      if (id !== undefined && !accounts.some((account) => account.id === id)) {
        return yield* new ProviderSetupError({
          instanceId: input.instanceId,
          operation: "refreshAccounts",
          detail: antigravityNotice("accountUnknown").message,
        });
      }
      const sweep = Effect.forEach(
        accounts.filter((account) => !account.current && (id === undefined || account.id === id)),
        (account) => probeIfStale(account.id),
        { discard: true },
      );
      // The account in use is read live, not by lease. Asking for every account, or for it by name,
      // reads it; with none in use there is nothing to read.
      const readsCurrent = accounts.some(
        (account) => account.current && (id === undefined || account.id === id),
      );
      if (readsCurrent) yield* input.readCurrent;
      // The sweep belongs to the instance, not to the request: a request that goes away stops it, and
      // so does an instance that is disabled or rebuilt, so it never runs on an old proxy or pool.
      const fiber = yield* Effect.forkIn(sweep, input.lifetime);
      const exit = yield* Fiber.await(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
      if (exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)) return;
      yield* exit;
    });

    return { refresh } satisfies AntigravityAccountProber;
  },
);
