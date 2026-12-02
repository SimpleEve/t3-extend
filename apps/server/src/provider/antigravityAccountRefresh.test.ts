import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId, type ServerProviderUsageLimits } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";

import {
  makeAntigravityAccountPool,
  type AntigravityAccount,
  type AntigravityProbeOutcome,
} from "./antigravityAccountPool.ts";
import {
  lastAntigravityReadAt,
  makeAntigravityAccountProber,
} from "./antigravityAccountRefresh.ts";

const MINUTE = 60_000;
const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const instanceId = ProviderInstanceId.make("antigravity-test");

const token = (email: string, accessToken = `access-${email}`) =>
  JSON.stringify({
    token: {
      access_token: accessToken,
      refresh_token: `refresh-${email}`,
      expiry: "2099-01-01T00:00:00Z",
    },
    id_token_email: email,
  });
const emailOf = (text: string): string => JSON.parse(text).id_token_email;

const reading = (usedPercent = 10): ServerProviderUsageLimits => ({
  checkedAt: "1969-01-01T00:00:00.000Z",
  windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent }],
});

const account = (
  id: string,
  overrides: Partial<AntigravityAccount> & { readonly probe?: AntigravityAccount["probe"] } = {},
): AntigravityAccount => ({
  id,
  email: `${id}@example.com`,
  current: false,
  exhaustedUntil: null,
  exhaustedGroups: [],
  usageLimits: null,
  probe: { lastAttemptAt: null, failures: 0, failure: null },
  plan: null,
  ...overrides,
});

/** Three saved accounts, `b` in use; the reader is a fake that records what it was asked to read. */
const harness = Effect.fn("AntigravityAccountRefreshTest.harness")(function* (
  options: {
    readonly outcome?: (email: string, reads: number) => AntigravityProbeOutcome | "hang";
    /** Runs between the live read's start and finish. */
    readonly currentRead?: Effect.Effect<void>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const profile = yield* fs.makeTempDirectoryScoped();
  const pool = yield* makeAntigravityAccountPool(profile);
  yield* fs.makeDirectory(`${profile}/antigravity-acp`, { recursive: true });
  for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
    // The newest sign-in is the one in use, as it was before an added account stopped switching.
    yield* pool.select((yield* pool.add(token(email))).id);
  }
  const [a, b, c] = yield* pool.list;
  yield* pool.select(b!.id);
  const reads: Array<string> = [];
  let probed = 0;
  const read = (text: string): Effect.Effect<AntigravityProbeOutcome> => {
    const email = emailOf(text);
    reads.push(email);
    const outcome = options.outcome?.(email, reads.filter((entry) => entry === email).length);
    return outcome === "hang"
      ? Effect.never
      : Effect.succeed(outcome ?? { _tag: "Read", token: text, limits: reading() });
  };
  // What the live read of the account in use reports: when it began, and when it finished.
  const currentReads: Array<"started" | "finished"> = [];
  const prober = yield* makeAntigravityAccountProber({
    instanceId,
    pool,
    read,
    onProbed: Effect.sync(() => {
      probed++;
    }),
    readCurrent: Effect.sync(() => {
      currentReads.push("started");
    }).pipe(
      Effect.andThen(options.currentRead ?? Effect.void),
      Effect.andThen(
        Effect.sync(() => {
          currentReads.push("finished");
        }),
      ),
    ),
    lifetime: yield* Effect.scope,
  });
  return { pool, prober, reads, currentReads, probed: () => probed, a: a!, b: b!, c: c! };
});

describe("when an account was last read", () => {
  it("is never for an account nobody asked about, else the later of the attempt and the reading", () => {
    expect(lastAntigravityReadAt(account("a"))).toBeNull();
    expect(
      lastAntigravityReadAt(
        account("a", { probe: { lastAttemptAt: 10 * MINUTE, failures: 1, failure: null } }),
      ),
    ).toBe(10 * MINUTE);
    // A reading taken while the account was in use counts as a read too.
    expect(
      lastAntigravityReadAt(
        account("a", {
          usageLimits: {
            ...reading(),
            checkedAt: DateTime.formatIso(DateTime.makeUnsafe(20 * MINUTE)),
          },
          probe: { lastAttemptAt: 10 * MINUTE, failures: 0, failure: null },
        }),
      ),
    ).toBe(20 * MINUTE);
  });
});

describe("manual refresh", () => {
  it.effect("reads a named account, then leaves it alone for ten minutes", () =>
    Effect.gen(function* () {
      const { prober, reads, probed, a } = yield* harness();
      yield* prober.refresh(a.id);
      yield* prober.refresh(a.id);
      yield* TestClock.adjust(10 * MINUTE - 1);
      yield* prober.refresh(a.id);
      expect(reads).toEqual(["a@example.com"]);
      expect(probed()).toBe(1);
      yield* TestClock.adjust(1);
      yield* prober.refresh(a.id);
      expect(reads).toEqual(["a@example.com", "a@example.com"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("counts a failed read too, so a broken account is not retried within ten minutes", () =>
    Effect.gen(function* () {
      const { prober, reads, a } = yield* harness({
        outcome: () => ({ _tag: "Failed", reason: "failed" }),
      });
      yield* prober.refresh(a.id);
      yield* prober.refresh();
      // The other account is read once by the sweep; the failed one is left alone.
      expect(reads).toEqual(["a@example.com", "c@example.com"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("never runs two reads at once, the account in use among them", () =>
    Effect.gen(function* () {
      const base = yield* harness();
      const turn = yield* Semaphore.make(1);
      let active = 0;
      let overlapped = 0;
      const order: Array<string> = [];
      const tracked = <A>(name: string, result: A) =>
        Effect.gen(function* () {
          active++;
          overlapped = Math.max(overlapped, active);
          order.push(name);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          active--;
          return result;
        });
      const prober = yield* makeAntigravityAccountProber({
        instanceId,
        pool: base.pool,
        read: (text) =>
          tracked(emailOf(text), { _tag: "Read", token: text, limits: reading(5) } as const),
        oneAtATime: (effect) => turn.withPermits(1)(effect),
        onProbed: Effect.void,
        // The live read takes the same turn as every other, as the driver wires it.
        readCurrent: turn.withPermits(1)(tracked("current", undefined)),
        lifetime: yield* Effect.scope,
      });
      yield* prober.refresh();
      expect(order).toEqual(["current", "a@example.com", "c@example.com"]);
      // Two requests at once still take turns.
      yield* TestClock.adjust(10 * MINUTE);
      yield* Effect.all([prober.refresh(), prober.refresh(base.a.id), prober.refresh(base.c.id)], {
        concurrency: "unbounded",
      });
      expect(overlapped).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("never reads on a timer: there is no schedule to start", () =>
    Effect.gen(function* () {
      const { prober, reads, currentReads } = yield* harness();
      yield* TestClock.adjust(48 * 60 * MINUTE);
      expect(reads).toEqual([]);
      expect(currentReads).toEqual([]);
      expect("schedule" in prober).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "reads every account that is not in use with a lent token, and the one in use live",
    () =>
      Effect.gen(function* () {
        const { prober, reads, currentReads, probed } = yield* harness();
        yield* prober.refresh();
        // The one in use never has its token lent out; it is read by `readCurrent`, once.
        expect(reads).toEqual(["a@example.com", "c@example.com"]);
        expect(currentReads).toEqual(["started", "finished"]);
        expect(probed()).toBe(2);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("reads the account in use live when it is named, and no other account", () =>
    Effect.gen(function* () {
      const { prober, reads, currentReads, b } = yield* harness();
      yield* prober.refresh(b.id);
      expect(reads).toEqual([]);
      expect(currentReads).toEqual(["started", "finished"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("does not read the account in use when another account is named", () =>
    Effect.gen(function* () {
      const { prober, currentReads, a } = yield* harness();
      yield* prober.refresh(a.id);
      expect(currentReads).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("does not read the account in use when nothing is in use", () =>
    Effect.gen(function* () {
      const base = yield* harness();
      const currentReads: Array<"started" | "finished"> = [];
      const prober = yield* makeAntigravityAccountProber({
        instanceId,
        // No account in use, as after a sign-in that added one without selecting it.
        pool: {
          ...base.pool,
          list: base.pool.list.pipe(
            Effect.map((accounts) => accounts.map((account) => ({ ...account, current: false }))),
          ),
        },
        read: (text) => Effect.succeed({ _tag: "Read", token: text, limits: reading(5) } as const),
        onProbed: Effect.void,
        readCurrent: Effect.sync(() => {
          currentReads.push("started");
        }),
        lifetime: yield* Effect.scope,
      });
      yield* prober.refresh();
      expect(currentReads).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("passes a failed sweep out, after the account in use has been read", () =>
    Effect.gen(function* () {
      const base = yield* harness();
      const currentReads: Array<"finished"> = [];
      const prober = yield* makeAntigravityAccountProber({
        instanceId,
        pool: { ...base.pool, finishProbe: () => Effect.die("the pool broke") },
        read: (text) => Effect.succeed({ _tag: "Read", token: text, limits: reading(5) } as const),
        onProbed: Effect.void,
        readCurrent: Effect.sync(() => {
          currentReads.push("finished");
        }),
        lifetime: yield* Effect.scope,
      });
      const exit = yield* prober.refresh().pipe(Effect.exit);
      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(currentReads).toEqual(["finished"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("reads no other account until the one in use has answered", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const { prober, reads, currentReads } = yield* harness({
        currentRead: Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(gate)),
        ),
      });
      const request = yield* Effect.forkChild(prober.refresh());
      yield* Deferred.await(started);
      expect(reads).toEqual([]);
      expect(request.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(request);
      expect(currentReads).toEqual(["started", "finished"]);
      expect(reads).toEqual(["a@example.com", "c@example.com"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect.each(["the account in use", "another account"] as const)(
    "stops where it is when the request goes away while %s is read",
    (during) =>
      Effect.gen(function* () {
        const base = yield* harness();
        const reached = yield* Deferred.make<void>();
        const reads: Array<string> = [];
        const currentReads: Array<"interrupted" | "finished"> = [];
        const stuck = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never));
        const prober = yield* makeAntigravityAccountProber({
          instanceId,
          pool: base.pool,
          read: (text) => {
            reads.push(emailOf(text));
            return stuck;
          },
          onProbed: Effect.void,
          readCurrent:
            during === "the account in use"
              ? stuck.pipe(
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      currentReads.push("interrupted");
                    }),
                  ),
                )
              : Effect.sync(() => {
                  currentReads.push("finished");
                }),
          lifetime: yield* Effect.scope,
        });
        const request = yield* Effect.forkChild(prober.refresh());
        yield* Deferred.await(reached);
        yield* Fiber.interrupt(request);
        expect(currentReads).toEqual([
          during === "the account in use" ? "interrupted" : "finished",
        ]);
        expect(reads).toEqual(during === "the account in use" ? [] : ["a@example.com"]);
        expect(yield* base.pool.beginProbe(base.a.id)).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("rejects an account it does not know, without reading any", () =>
    Effect.gen(function* () {
      const { prober, reads, currentReads } = yield* harness();
      const error = yield* prober.refresh("0123456789abcdef").pipe(Effect.flip);
      expect(error._tag).toBe("ProviderSetupError");
      expect(reads).toEqual([]);
      expect(currentReads).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("discards a read when the account becomes the one in use meanwhile", () =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const { pool, a } = yield* harness();
      let published = 0;
      const watched = yield* makeAntigravityAccountProber({
        instanceId,
        pool,
        read: (text) =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.as({ _tag: "Read", token: text, limits: reading(5) } as const),
          ),
        onProbed: Effect.sync(() => {
          published++;
        }),
        readCurrent: Effect.void,
        lifetime: yield* Effect.scope,
      });
      const fiber = yield* Effect.forkChild(watched.refresh(a.id));
      yield* Deferred.await(started);
      yield* pool.select(a.id);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(fiber);
      expect(published).toBe(0);
      expect((yield* pool.list).find((entry) => entry.id === a.id)?.usageLimits).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("an interrupted read", () => {
  /** A prober over the harness's real pool whose reader says it has started, then never answers. */
  const stuck = Effect.fn("AntigravityAccountRefreshTest.stuck")(function* (lifetime: Scope.Scope) {
    const base = yield* harness();
    const started = yield* Deferred.make<void>();
    const reads: Array<string> = [];
    const prober = yield* makeAntigravityAccountProber({
      instanceId,
      pool: base.pool,
      read: (text) => {
        reads.push(emailOf(text));
        return Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
      },
      onProbed: Effect.void,
      readCurrent: Effect.void,
      lifetime,
    });
    const untouched = (id: string) =>
      base.pool.list.pipe(
        Effect.map((accounts) => accounts.find((account) => account.id === id)!),
        Effect.map((account) => ({
          probe: account.probe,
          usageLimits: account.usageLimits,
        })),
      );
    return { ...base, prober, started, reads, untouched };
  });
  const NEVER = { lastAttemptAt: null, failures: 0, failure: null };

  it.effect("is not a failure: the token comes back and the schedule stays as it was", () =>
    Effect.gen(function* () {
      const { pool, prober, started, a, untouched } = yield* stuck(yield* Effect.scope);
      const fiber = yield* Effect.forkChild(prober.refresh(a.id));
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
      expect(yield* untouched(a.id)).toEqual({ probe: NEVER, usageLimits: null });
      expect(yield* pool.beginProbe(a.id)).toBeDefined();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("gives the token back when it is cut short while the verdict is being saved", () =>
    Effect.gen(function* () {
      const { pool, a } = yield* harness();
      const finishing = yield* Deferred.make<void>();
      const prober = yield* makeAntigravityAccountProber({
        instanceId,
        // The gap the review found: the read is over, the lease still held, the pool busy.
        pool: {
          ...pool,
          finishProbe: () =>
            Deferred.succeed(finishing, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.as("saved" as const),
            ),
        },
        read: (text) => Effect.succeed({ _tag: "Read", token: text, limits: reading(5) }),
        onProbed: Effect.void,
        readCurrent: Effect.void,
        lifetime: yield* Effect.scope,
      });
      const fiber = yield* Effect.forkChild(prober.refresh(a.id));
      yield* Deferred.await(finishing);
      yield* Fiber.interrupt(fiber);
      const listed = (yield* pool.list).find((account) => account.id === a.id)!;
      expect(listed.probe).toEqual(NEVER);
      expect(listed.usageLimits).toBeNull();
      expect(yield* pool.beginProbe(a.id)).toBeDefined();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("stops a refresh of every account when the instance goes away, and no one failed", () =>
    Effect.gen(function* () {
      const lifetime = yield* Scope.make();
      const { pool, prober, started, reads, a, c, untouched } = yield* stuck(lifetime);
      const refreshing = yield* Effect.forkChild(prober.refresh());
      yield* Deferred.await(started);
      yield* Scope.close(lifetime, Exit.void);
      // The request ends quietly, the second account is never read, and nothing is recorded.
      yield* Fiber.join(refreshing);
      expect(reads).toEqual(["a@example.com"]);
      expect(yield* untouched(a.id)).toEqual({ probe: NEVER, usageLimits: null });
      expect((yield* untouched(c.id)).probe).toEqual(NEVER);
      expect(yield* pool.beginProbe(a.id)).toBeDefined();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("stops a refresh when the request that asked for it goes away", () =>
    Effect.gen(function* () {
      const { pool, prober, started, reads, a, untouched } = yield* stuck(yield* Effect.scope);
      const refreshing = yield* Effect.forkChild(prober.refresh());
      yield* Deferred.await(started);
      yield* Fiber.interrupt(refreshing);
      expect(reads).toEqual(["a@example.com"]);
      expect(yield* untouched(a.id)).toEqual({ probe: NEVER, usageLimits: null });
      expect(yield* pool.beginProbe(a.id)).toBeDefined();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
