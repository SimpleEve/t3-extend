import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { ANTIGRAVITY_DEFAULT_MODEL, type ServerProviderAccount } from "@t3tools/contracts";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";

import { makeAntigravityAccountPool } from "./antigravityAccountPool.ts";
import {
  makeAntigravityUsageLimitRecovery,
  antigravityServerAccounts,
  maskAntigravityEmail,
  withoutLiveReadingCopy,
} from "./antigravityAccountRotation.ts";

const token = (email: string) =>
  JSON.stringify({
    token: { access_token: `access-${email}`, refresh_token: `refresh-${email}` },
    id_token_email: email,
  });
const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const HOUR = 3_600_000;

const fixture = Effect.fn("AntigravityAccountRotationTest.fixture")(function* (
  emails: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profile = yield* fs.makeTempDirectoryScoped();
  yield* fs.makeDirectory(path.join(profile, "antigravity-acp"), { recursive: true });
  const pool = yield* makeAntigravityAccountPool(profile);
  for (const email of emails) {
    yield* pool.select((yield* pool.add(token(email))).id);
  }
  // The first account is the one in use.
  yield* pool.select((yield* pool.list)[0]!.id);
  return { pool, recover: makeAntigravityUsageLimitRecovery(pool) };
});

const quota = (resetAt: number | null) =>
  makeProviderFailure({
    class: "usage_limit",
    message: "You have reached your Antigravity quota for this period.",
    code: "QUOTA_EXHAUSTED",
    retryable: true,
    resetAt: resetAt === null ? null : DateTime.formatIso(DateTime.makeUnsafe(resetAt)),
  });

describe("Antigravity usage-limit recovery", () => {
  it("masks an email without hiding the domain", () => {
    expect(maskAntigravityEmail("someone@example.com")).toBe("s•••@example.com");
    expect(maskAntigravityEmail(null)).toBe("another account");
    expect(maskAntigravityEmail("no-at-sign")).toBe("another account");
  });

  it.effect("names the account that takes over, in a notice that hides the local part", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { recover } = yield* fixture(["alice@example.com", "bob@example.com"]);
      const recovery = yield* recover(quota(1_000_000 + 2 * HOUR));
      expect(recovery).toBeDefined();
      const notice = recovery && "notice" in recovery ? recovery.notice : "";
      expect(notice).toContain("a•••@example.com used its Antigravity quota");
      expect(notice).toContain("Switched to b•••@example.com and continued this turn.");
      expect(notice).not.toContain("alice");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("fails with the earliest reset once every saved account is spent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool, recover } = yield* fixture(["alice@example.com", "bob@example.com"]);
      yield* recover(quota(1_000_000 + 3 * HOUR));
      yield* pool.ensureAvailable({ rotate: true });
      const recovery = yield* recover(quota(1_000_000 + HOUR));
      const failure = recovery && "failure" in recovery ? recovery.failure : undefined;
      expect(failure?.class).toBe("usage_limit");
      expect(failure?.message).toContain("Every saved Antigravity account");
      expect(failure?.resetAt).toBe(DateTime.formatIso(DateTime.makeUnsafe(1_000_000 + HOUR)));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "moves to the next saved account by the failure alone, with no quota reading ever taken",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        const { pool, recover } = yield* fixture([
          "alice@example.com",
          "bob@example.com",
          "carol@example.com",
        ]);
        // Quota reading is off: nothing observed a reading, so the pool holds none.
        expect((yield* pool.list).map((account) => account.usageLimits)).toEqual([
          null,
          null,
          null,
        ]);
        const first = yield* recover(quota(1_000_000 + 2 * HOUR));
        expect(first && "notice" in first ? first.notice : "").toContain(
          "Switched to b•••@example.com",
        );
        yield* pool.ensureAvailable({ rotate: true });
        const second = yield* recover(quota(1_000_000 + 3 * HOUR));
        expect(second && "notice" in second ? second.notice : "").toContain(
          "b•••@example.com used its Antigravity quota",
        );
        expect(second && "notice" in second ? second.notice : "").toContain(
          "Switched to c•••@example.com",
        );
        expect((yield* pool.list).map((account) => account.usageLimits)).toEqual([
          null,
          null,
          null,
        ]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  const turn = (modelId: string, quotaModelId?: string) => ({
    promptSentAt: null,
    modelId,
    ...(quotaModelId === undefined ? {} : { quotaModelId }),
  });
  const groupsOf = (pool: Parameters<typeof antigravityServerAccounts>[0]) =>
    pool.list.pipe(
      Effect.map((accounts) =>
        accounts.map((account) => account.exhaustedGroups.map((mark) => mark.group)),
      ),
    );

  it.effect.each([
    // The model Google's error names decides, whatever the turn asked for.
    { turnModel: "claude-opus-5-5", errorModel: "gemini-4-neon-high", spent: ["gemini"] },
    // No model in the error, or one that names no family: the turn's model.
    { turnModel: "claude-opus-5-5", errorModel: undefined, spent: ["3p"] },
    { turnModel: "gpt-oss-120b-medium", errorModel: "chat_20706", spent: ["3p"] },
    { turnModel: "gemini-4-carbon", errorModel: undefined, spent: ["gemini"] },
    // The default selection is the instance's default model.
    { turnModel: ANTIGRAVITY_DEFAULT_MODEL, errorModel: undefined, spent: ["gemini"] },
    // Neither says: the whole account, as before.
    { turnModel: "mystery-model", errorModel: undefined, spent: ["gemini", "3p"] },
  ])(
    "marks $spent spent for a $turnModel turn whose error names $errorModel",
    ({ turnModel, errorModel, spent }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        const { pool } = yield* fixture(["alice@example.com", "bob@example.com"]);
        const recover = makeAntigravityUsageLimitRecovery(pool, {
          defaultModel: Effect.succeed("gemini-3.8-flash"),
        });
        yield* recover(quota(1_000_000 + HOUR), turn(turnModel, errorModel));
        expect(yield* groupsOf(pool)).toEqual([spent, []]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("says which quota every saved account has used up", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool, recover } = yield* fixture(["alice@example.com", "bob@example.com"]);
      const first = yield* recover(quota(1_000_000 + 3 * HOUR), turn("claude-opus-5-5"));
      expect(first && "notice" in first ? first.notice : "").toContain(
        "a•••@example.com used its Antigravity Claude & GPT quota",
      );
      yield* pool.ensureAvailable({ rotate: true, group: "3p" });
      const second = yield* recover(quota(1_000_000 + HOUR), turn("claude-opus-5-5"));
      const failure = second && "failure" in second ? second.failure : undefined;
      expect(failure?.message).toContain(
        "Every saved Antigravity account has used its Claude & GPT quota.",
      );
      expect(failure?.resetAt).toBe(DateTime.formatIso(DateTime.makeUnsafe(1_000_000 + HOUR)));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "sends a code and params beside the English, so a client can say it in its language",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        const { pool, recover } = yield* fixture(["alice@example.com", "bob@example.com"]);
        const first = yield* recover(quota(1_000_000 + 3 * HOUR), turn("claude-opus-5-5"));
        expect(first && "i18n" in first ? first.i18n : undefined).toEqual({
          code: "accountSwitched",
          params: {
            from: "a•••@example.com",
            to: "b•••@example.com",
            group: "3p",
            resetAt: DateTime.formatIso(DateTime.makeUnsafe(1_000_000 + 3 * HOUR)),
          },
        });
        yield* pool.ensureAvailable({ rotate: true, group: "3p" });
        const second = yield* recover(quota(1_000_000 + HOUR), turn("claude-opus-5-5"));
        const failure = second && "failure" in second ? second.failure : undefined;
        expect(failure?.i18n).toEqual({
          code: "allAccountsExhausted",
          params: {
            group: "3p",
            resetAt: DateTime.formatIso(DateTime.makeUnsafe(1_000_000 + HOUR)),
          },
        });
        expect(failure?.message).toContain("Every saved Antigravity account has used its");
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("leaves the group out when no model says which quota was spent", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { recover } = yield* fixture(["alice@example.com", "bob@example.com"]);
      const recovery = yield* recover(quota(1_000_000 + 2 * HOUR), turn("mystery-model"));
      const i18n = recovery && "i18n" in recovery ? recovery.i18n : undefined;
      expect(i18n?.code).toBe("accountSwitched");
      expect(i18n?.params).not.toHaveProperty("group");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("lists a group's mark on its own, and the account as spent only when both are", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool } = yield* fixture(["alice@example.com", "bob@example.com"]);
      yield* pool.markExhausted(1_000_000 + 2 * HOUR, undefined, "3p");
      const iso = (at: number) => DateTime.formatIso(DateTime.makeUnsafe(at));
      const listed = () => antigravityServerAccounts(pool, { readUsageLimits: false });
      const partial = (yield* listed())[0]!;
      expect(partial.exhaustedGroups).toEqual([{ group: "3p", until: iso(1_000_000 + 2 * HOUR) }]);
      // An older client reads this alone and takes it to mean the whole account.
      expect(partial.exhaustedUntil).toBeUndefined();
      yield* pool.markExhausted(1_000_000 + HOUR, undefined, "gemini");
      expect((yield* listed())[0]?.exhaustedUntil).toBe(iso(1_000_000 + HOUR));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("leaves the plain failure alone when there is only one account", () =>
    Effect.gen(function* () {
      const { recover } = yield* fixture(["alice@example.com"]);
      expect(yield* recover(quota(null))).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("Antigravity provider account list", () => {
  const reading = (credentialFingerprint: string) => ({
    checkedAt: "2026-01-01T00:00:00.000Z",
    credentialFingerprint,
    windows: [{ id: "gemini-5h", kind: "session" as const, label: "Gemini", usedPercent: 40 }],
  });
  const saved = [
    { id: "a", email: "a@example.com", current: true, usageLimits: reading("fp-a") },
    { id: "b", email: "b@example.com", current: false, usageLimits: reading("fp-b") },
  ];
  const kept = (accounts: ReadonlyArray<{ readonly usageLimits?: unknown }>) =>
    accounts.map((account) => account.usageLimits !== undefined);

  it("leaves the current account's reading off while the live reading stands in for it", () => {
    expect(kept(withoutLiveReadingCopy(saved, reading("fp-a")))).toEqual([false, true]);
    // A reading taken before the instance had an identity still counts as the same account's.
    expect(
      kept(withoutLiveReadingCopy(saved, { ...reading("fp-a"), credentialFingerprint: undefined })),
    ).toEqual([false, true]);
  });

  it("sends it when there is no usable live reading, or the live reading is another account's", () => {
    const unreadable = {
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [],
      unavailable: { reason: "probeFailed" as const },
    };
    expect(kept(withoutLiveReadingCopy(saved, undefined))).toEqual([true, true]);
    expect(kept(withoutLiveReadingCopy(saved, unreadable))).toEqual([true, true]);
    expect(kept(withoutLiveReadingCopy(saved, reading("fp-other")))).toEqual([true, true]);
  });
});

describe("the accounts a snapshot lists", () => {
  it.effect("carries why the last background read of an account failed, until one works", () =>
    Effect.gen(function* () {
      const { pool } = yield* fixture(["a@example.com", "b@example.com"]);
      const [a] = yield* pool.list;
      yield* TestClock.adjust(HOUR);
      const lease = (yield* pool.beginProbe(
        (yield* pool.list).find((entry) => !entry.current)!.id,
      ))!;
      yield* pool.finishProbe(lease, { _tag: "Failed", reason: "expired" });
      const listed = yield* antigravityServerAccounts(pool, { readUsageLimits: true });
      expect(listed.find((account) => account.id === lease.id)?.usageProbeFailure).toEqual({
        at: DateTime.formatIso(DateTime.makeUnsafe(HOUR)),
        reason: "expired",
      });
      expect(listed.find((account) => account.id === a!.id)?.usageProbeFailure).toBeUndefined();
      // Every account can be read on request, the one in use too (live); the client shows a button on each.
      expect(listed.find((account) => account.id === lease.id)?.refreshable).toBe(true);
      expect(listed.find((account) => account.current)?.refreshable).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("lists no reading, refresh or read failure when quota reading is off", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool, recover } = yield* fixture(["a@example.com", "b@example.com"]);
      const [current, other] = yield* pool.list;
      // Earlier, while reading was on: a remembered reading and a failed background read.
      yield* pool.observeUsage(
        Effect.succeed({
          checkedAt: "2026-01-01T00:00:00.000Z",
          windows: [
            { id: "gemini-5h", kind: "session" as const, label: "Gemini", usedPercent: 40 },
          ],
        }),
      );
      const lease = (yield* pool.beginProbe(other!.id))!;
      yield* pool.finishProbe(lease, { _tag: "Failed", reason: "expired" });
      yield* recover(quota(1_000_000 + 2 * HOUR));
      const on = yield* antigravityServerAccounts(pool, { readUsageLimits: true });
      expect(on.find((account) => account.id === current!.id)?.usageLimits).toBeDefined();
      expect(on.find((account) => account.id === other!.id)?.usageProbeFailure).toBeDefined();
      const off = yield* antigravityServerAccounts(pool, { readUsageLimits: false });
      for (const account of off) {
        expect(account.usageLimits).toBeUndefined();
        expect(account.usageProbeFailure).toBeUndefined();
        expect(account.refreshable).toBeUndefined();
      }
      // The account list itself, and which one ran out, stay: switching does not need a reading.
      expect(off.map((account) => account.id)).toEqual(on.map((account) => account.id));
      expect(off.find((account) => account.id === current!.id)?.exhaustedUntil).toBeDefined();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // fork: the tier Google names is remembered with the account, so it shows while the account is not in use.
  it.effect("lists the tier of each account, and keeps it when a later reading could not ask", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool } = yield* fixture(["a@example.com", "b@example.com"]);
      const [current, other] = yield* pool.list;
      const windows = [
        { id: "gemini-5h", kind: "session" as const, label: "Gemini", usedPercent: 40 },
      ];
      yield* pool.observeUsage(
        Effect.succeed({ checkedAt: "2026-01-01T00:00:00.000Z", windows, plan: "Pro" }),
      );
      const lease = (yield* pool.beginProbe(other!.id))!;
      yield* pool.finishProbe(lease, {
        _tag: "Read",
        token: lease.token,
        limits: { checkedAt: "2026-01-01T00:00:00.000Z", windows, plan: "Ultra" },
      });
      const planOf = (
        listed: ReadonlyArray<{ id: string; plan?: string | undefined }>,
        id: string,
      ) => listed.find((account) => account.id === id)?.plan;
      const listed = yield* antigravityServerAccounts(pool, { readUsageLimits: true });
      expect(planOf(listed, current!.id)).toBe("Pro");
      expect(planOf(listed, other!.id)).toBe("Ultra");

      // A reading that could not ask for the tier leaves the earlier answer standing.
      yield* pool.observeUsage(Effect.succeed({ checkedAt: "2026-01-02T00:00:00.000Z", windows }));
      const again = (yield* pool.beginProbe(other!.id))!;
      yield* pool.finishProbe(again, {
        _tag: "Read",
        token: again.token,
        limits: { checkedAt: "2026-01-02T00:00:00.000Z", windows },
      });
      const later = yield* antigravityServerAccounts(pool, { readUsageLimits: true });
      expect(planOf(later, current!.id)).toBe("Pro");
      expect(planOf(later, other!.id)).toBe("Ultra");

      // With quota reading off no reading is listed, and the tiers still are.
      const off = yield* antigravityServerAccounts(pool, { readUsageLimits: false });
      expect(off.every((account) => account.usageLimits === undefined)).toBe(true);
      expect(planOf(off, current!.id)).toBe("Pro");
      expect(planOf(off, other!.id)).toBe("Ultra");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "stops showing a tier nobody has confirmed for a week, and lists it only on the account",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-28T12:00:00Z"));
        const { pool } = yield* fixture(["a@example.com", "b@example.com"]);
        const [current, other] = yield* pool.list;
        const windows = [
          { id: "gemini-5h", kind: "session" as const, label: "Gemini", usedPercent: 40 },
        ];
        yield* pool.observeUsage(
          Effect.succeed({
            checkedAt: "2026-11-28T11:00:00.000Z",
            windows,
            plan: "Pro",
            planCheckedAt: "2026-11-28T11:00:00.000Z",
          }),
        );
        const lease = (yield* pool.beginProbe(other!.id))!;
        yield* pool.finishProbe(lease, {
          _tag: "Read",
          token: lease.token,
          limits: {
            checkedAt: "2026-11-28T11:00:00.000Z",
            windows,
            plan: "Ultra",
            planCheckedAt: "2026-11-20T11:00:00.000Z",
          },
        });
        const listed = yield* antigravityServerAccounts(pool, { readUsageLimits: true });
        const of = (id: string) => listed.find((account) => account.id === id);
        expect(of(current!.id)?.plan).toBe("Pro");
        // Confirmed more than seven days ago: not shown.
        expect(of(other!.id)?.plan).toBeUndefined();
        // The readings carry no tier of their own on the wire.
        expect(of(current!.id)?.usageLimits?.plan).toBeUndefined();
        expect(of(current!.id)?.usageLimits?.planCheckedAt).toBeUndefined();
        expect(of(other!.id)?.usageLimits?.windows).toHaveLength(1);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // fork: a session names the tier now; a quota reading from before that is only a fallback.
  it.effect("lists the tier a session named, which wins over an older reading and ages out", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-28T12:00:00Z"));
      const { pool } = yield* fixture(["a@example.com", "b@example.com"]);
      const [current, other] = yield* pool.list;
      const windows = [
        { id: "gemini-5h", kind: "session" as const, label: "Gemini", usedPercent: 40 },
      ];
      yield* pool.observeUsage(
        Effect.succeed({
          checkedAt: "2026-11-28T10:00:00.000Z",
          windows,
          plan: "Pro",
          planCheckedAt: "2026-11-28T10:00:00.000Z",
        }),
      );
      yield* pool.recordSession(current!.id, "Ultra");
      const planOf = (listed: ReadonlyArray<ServerProviderAccount>, id: string) =>
        listed.find((account) => account.id === id)?.plan;
      const now = yield* antigravityServerAccounts(pool, { readUsageLimits: true });
      expect(planOf(now, current!.id)).toBe("Ultra");
      expect(planOf(now, other!.id)).toBeUndefined();
      // A session asks nothing of anyone for it, so quota reading off lists it too.
      const off = yield* antigravityServerAccounts(pool, { readUsageLimits: false });
      expect(planOf(off, current!.id)).toBe("Ultra");
      yield* TestClock.adjust(8 * 24 * 60 * 60_000);
      const later = yield* antigravityServerAccounts(pool, { readUsageLimits: false });
      expect(planOf(later, current!.id)).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
