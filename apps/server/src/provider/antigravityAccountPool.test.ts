import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { makeAntigravityAccountPool, type AntigravityAccount } from "./antigravityAccountPool.ts";

const HOUR = 3_600_000;

const token = (email: string, accessToken = `access-${email}`) =>
  JSON.stringify({
    token: {
      access_token: accessToken,
      refresh_token: `refresh-${email}`,
      expiry: "2099-01-01T00:00:00Z",
    },
    auth_method: "consumer",
    id_token_email: email,
  });

const fixture = Effect.fn("AntigravityAccountPoolTest.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profile = yield* fs.makeTempDirectoryScoped();
  const acp = path.join(profile, "antigravity-acp");
  yield* fs.makeDirectory(acp, { recursive: true });
  const currentPath = path.join(acp, "antigravity-oauth-token");
  const pool = yield* makeAntigravityAccountPool(profile);
  return {
    fs,
    path,
    pool,
    acp,
    currentPath,
    /** What agy leaves behind after `--login`, or after refreshing its token. */
    agyWrites: (text: string) => fs.writeFileString(currentPath, text),
    readCurrent: () => fs.readFileString(currentPath),
    currentExists: () => fs.exists(currentPath),
    slotText: (id: string) =>
      fs.readFileString(path.join(acp, "accounts", id, "antigravity-oauth-token")),
    /** The `--login` run of the real flow: it signs in as `email` in a private home, and the pool takes it in. */
    signIn: (email: string, accessToken?: string) => pool.add(token(email, accessToken)),
    /** A sign-in that is then switched to, for tests that need the newest account in use. */
    addAccount: (email: string, accessToken?: string) =>
      pool.add(token(email, accessToken)).pipe(Effect.flatMap((added) => pool.select(added.id))),
  };
});

const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const emails = (accounts: ReadonlyArray<{ email: string | null }>) =>
  accounts.map((account) => account.email);

describe("Antigravity account pool", () => {
  it.effect(
    "shows the instance's existing sign-in as its first account without changing anything",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, currentPath, fs, path, acp } = yield* fixture();
        expect(yield* pool.list).toEqual([]);
        yield* agyWrites(token("a@example.com"));
        const accounts = yield* pool.list;
        expect(accounts).toHaveLength(1);
        expect(accounts[0]).toMatchObject({
          email: "a@example.com",
          current: true,
          exhaustedUntil: null,
        });
        // Listing never writes: no state or slots appear until the pool is used.
        expect(yield* fs.exists(path.join(acp, "accounts"))).toBe(false);
        expect(yield* fs.readFileString(currentPath)).toBe(token("a@example.com"));
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("adds accounts through a login and keeps the earlier one saved", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount, readCurrent, slotText } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      const accounts = yield* pool.list;
      expect(emails(accounts)).toEqual(["a@example.com", "b@example.com"]);
      expect(accounts.map((account) => account.current)).toEqual([false, true]);
      expect(yield* readCurrent()).toBe(token("b@example.com"));
      expect(yield* slotText(accounts[0]!.id)).toBe(token("a@example.com"));
      expect(yield* slotText(accounts[1]!.id)).toBe(token("b@example.com"));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "updates the slot when the same email signs in again instead of adding a second account",
    () =>
      Effect.gen(function* () {
        const { pool, addAccount, slotText } = yield* fixture();
        yield* addAccount("a@example.com", "old");
        yield* addAccount("b@example.com");
        yield* addAccount("A@Example.com", "new");
        const accounts = yield* pool.list;
        expect(emails(accounts)).toEqual(["a@example.com", "b@example.com"]);
        expect(accounts.find((account) => account.current)?.email).toBe("a@example.com");
        expect(yield* slotText(accounts[0]!.id)).toContain("new");
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("adds an account beside the one in use without switching to it", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, signIn, readCurrent, slotText } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      const added = yield* signIn("b@example.com");
      expect(added).toMatchObject({ email: "b@example.com", switched: false });
      const accounts = yield* pool.list;
      expect(emails(accounts)).toEqual(["a@example.com", "b@example.com"]);
      expect(accounts.map((account) => account.current)).toEqual([true, false]);
      // The file agy reads is untouched; the new account only has its slot.
      expect(yield* readCurrent()).toBe(token("a@example.com"));
      expect(yield* slotText(added.id)).toBe(token("b@example.com"));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("makes the first account the one in use when nothing is signed in", () =>
    Effect.gen(function* () {
      const { pool, signIn, readCurrent } = yield* fixture();
      const first = yield* signIn("a@example.com");
      expect(first).toMatchObject({ email: "a@example.com", switched: true });
      expect(yield* readCurrent()).toBe(token("a@example.com"));
      // The next one is only saved.
      expect(yield* signIn("b@example.com")).toMatchObject({ switched: false });
      expect(yield* readCurrent()).toBe(token("a@example.com"));
      expect((yield* pool.list).map((account) => account.current)).toEqual([true, false]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "signing in again as a saved account refreshes its slot and moves nothing, current or not",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, signIn, readCurrent, slotText } = yield* fixture();
        yield* agyWrites(token("a@example.com", "old-a"));
        const b = yield* signIn("b@example.com", "old-b");
        yield* signIn("c@example.com");
        const before = (yield* pool.list).map((account) => account.id);

        // A saved account that is not in use: only its slot changes, and its place stays.
        expect(yield* signIn("B@Example.com", "new-b")).toMatchObject({
          id: b.id,
          switched: false,
        });
        expect(yield* slotText(b.id)).toContain("new-b");
        expect((yield* pool.list).map((account) => account.id)).toEqual(before);
        expect(yield* readCurrent()).toBe(token("a@example.com", "old-a"));

        // The account in use gets the fresh token in the file agy reads, so it has to be checked.
        expect(yield* signIn("a@example.com", "new-a")).toMatchObject({ switched: true });
        expect(yield* readCurrent()).toBe(token("a@example.com", "new-a"));
        expect((yield* pool.list).find((account) => account.current)?.email).toBe("a@example.com");
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("switches to the new sign-in when asked to make it the one in use", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, readCurrent, slotText } = yield* fixture();
      yield* agyWrites(token("a@example.com", "old-a"));
      const first = yield* pool.add(token("b@example.com"));
      yield* agyWrites(token("a@example.com", "refreshed-a"));

      const added = yield* pool.add(token("c@example.com"), { makeCurrent: true });

      expect(added).toMatchObject({ email: "c@example.com", switched: true });
      expect(yield* readCurrent()).toBe(token("c@example.com"));
      const accounts = yield* pool.list;
      expect(emails(accounts)).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
      expect(accounts.map((account) => account.current)).toEqual([false, false, true]);
      // What agy last wrote for the account it leaves is not lost.
      expect(yield* slotText(accounts[0]!.id)).toBe(token("a@example.com", "refreshed-a"));
      expect(yield* slotText(first.id)).toBe(token("b@example.com"));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("says beforehand whether a sign-in would replace the file agy reads", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, fs, currentPath, readCurrent } = yield* fixture();
      expect(yield* pool.replacesCurrent(token("a@example.com"))).toBe(true);
      yield* agyWrites(token("a@example.com"));
      expect(yield* pool.replacesCurrent(token("A@Example.com", "new-a"))).toBe(true);
      expect(yield* pool.replacesCurrent(token("b@example.com"))).toBe(false);
      expect(yield* pool.replacesCurrent("{}")).toBe(false);
      // Asking writes nothing.
      expect(yield* readCurrent()).toBe(token("a@example.com"));
      yield* fs.remove(currentPath);
      expect(yield* pool.replacesCurrent(token("b@example.com"))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("refuses a sign-in that names no account", () =>
    Effect.gen(function* () {
      const { pool, currentExists } = yield* fixture();
      expect((yield* pool.add("{}").pipe(Effect.flip)).detail).toContain("usable sign-in");
      expect(yield* currentExists()).toBe(false);
      expect(yield* pool.list).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  describe("reorder", () => {
    it.effect("puts the accounts in the new order and keeps the account in use", () =>
      Effect.gen(function* () {
        const { pool, agyWrites, signIn, readCurrent } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* signIn("b@example.com");
        yield* signIn("c@example.com");
        const [a, b, c] = yield* pool.list;
        yield* pool.reorder([c!.id, a!.id, b!.id]);
        const accounts = yield* pool.list;
        expect(emails(accounts)).toEqual(["c@example.com", "a@example.com", "b@example.com"]);
        expect(accounts.map((account) => account.current)).toEqual([false, true, false]);
        expect(yield* readCurrent()).toBe(token("a@example.com"));
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("only accepts every saved account exactly once", () =>
      Effect.gen(function* () {
        const { pool, agyWrites, signIn } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* signIn("b@example.com");
        const [a, b] = yield* pool.list;
        for (const ids of [
          [],
          [a!.id],
          [a!.id, a!.id],
          [a!.id, b!.id, a!.id],
          [a!.id, "0123456789abcdef"],
          [b!.id, "../escape"],
        ]) {
          expect((yield* pool.reorder(ids).pipe(Effect.flip)).detail).toContain("changed");
        }
        expect(emails(yield* pool.list)).toEqual(["a@example.com", "b@example.com"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("loses no account when one is added while the order changes", () =>
      Effect.gen(function* () {
        const { pool, agyWrites, signIn, readCurrent } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* signIn("b@example.com");
        const [a, b] = yield* pool.list;

        // Whichever takes the lock first, the new account ends up in the list exactly once.
        for (const [order, email] of [
          [[b!.id, a!.id], "c@example.com"],
          [[a!.id, b!.id], "d@example.com"],
        ] as const) {
          const known = (yield* pool.list).map((account) => account.id);
          const ids = [...order, ...known.slice(2)];
          const [reordered] = yield* Effect.all(
            [pool.reorder(ids).pipe(Effect.exit), signIn(email)],
            { concurrency: "unbounded" },
          );
          const listed = yield* pool.list;
          expect(listed).toHaveLength(known.length + 1);
          expect(new Set(listed.map((account) => account.id)).size).toBe(listed.length);
          expect(listed.at(-1)?.email).toBe(email);
          if (reordered._tag === "Success") {
            expect(listed.slice(0, -1).map((account) => account.id)).toEqual(ids);
          }
        }

        // An order drawn up before an account was added names too few and is refused as it stands.
        const published = emails(yield* pool.list);
        const refused = yield* pool.reorder([b!.id, a!.id]).pipe(Effect.flip);
        expect(refused.detail).toContain("changed");
        expect(emails(yield* pool.list)).toEqual(published);
        expect(yield* readCurrent()).toBe(token("a@example.com"));
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("makes a spent account hand over to the next one in the new order", () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        const { pool, agyWrites, signIn } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* signIn("b@example.com");
        yield* signIn("c@example.com");
        const [a, b, c] = yield* pool.list;
        yield* pool.reorder([a!.id, c!.id, b!.id]);
        const plan = yield* pool.markExhausted(1_000_000 + HOUR);
        expect(plan).toMatchObject({ _tag: "Rotate", to: { email: "c@example.com" } });
        // Still the same wrap-around search: from c on, the next usable is b, then back past a.
        yield* pool.ensureAvailable({ rotate: true });
        expect((yield* pool.list).find((account) => account.current)?.email).toBe("c@example.com");
        expect(yield* pool.markExhausted(1_000_000 + HOUR)).toMatchObject({
          _tag: "Rotate",
          to: { email: "b@example.com" },
        });
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("hands the removed account's place to the next one in the new order", () =>
      Effect.gen(function* () {
        const { pool, agyWrites, signIn, readCurrent } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* signIn("b@example.com");
        yield* signIn("c@example.com");
        const [a, b, c] = yield* pool.list;
        yield* pool.reorder([a!.id, c!.id, b!.id]);
        yield* pool.remove(a!.id);
        expect(yield* readCurrent()).toBe(token("c@example.com"));
        expect(emails(yield* pool.list)).toEqual(["c@example.com", "b@example.com"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  it.effect("saves the token agy refreshed back into its slot before switching away", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount, slotText, readCurrent } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      const [a, b] = yield* pool.list;
      yield* pool.select(a!.id);
      expect(yield* readCurrent()).toBe(token("a@example.com"));
      // agy refreshes the access token in the file it owns.
      yield* agyWrites(token("a@example.com", "refreshed"));
      yield* pool.select(b!.id);
      expect(yield* slotText(a!.id)).toContain("refreshed");
      expect(yield* readCurrent()).toBe(token("b@example.com"));
      expect((yield* pool.list).find((account) => account.current)?.email).toBe("b@example.com");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("rejects ids that are not saved accounts, including paths", () =>
    Effect.gen(function* () {
      const { pool, agyWrites } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      for (const id of ["../escape", "0123456789abcdef", ""]) {
        expect((yield* pool.select(id).pipe(Effect.flip)).detail).toContain("Unknown");
        expect((yield* pool.remove(id).pipe(Effect.flip)).detail).toContain("Unknown");
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "moves to another account when the current one is removed, and signs out after the last",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, addAccount, readCurrent, currentExists, fs, acp, path } =
          yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* addAccount("b@example.com");
        yield* addAccount("c@example.com");
        const [a, b, c] = yield* pool.list;
        // A saved account that is not in use goes without touching the current one.
        yield* pool.remove(a!.id);
        expect(yield* readCurrent()).toBe(token("c@example.com"));
        expect(yield* fs.exists(path.join(acp, "accounts", a!.id))).toBe(false);
        // The account in use goes: the next one takes its place.
        yield* pool.remove(c!.id);
        expect(yield* readCurrent()).toBe(token("b@example.com"));
        expect(emails(yield* pool.list)).toEqual(["b@example.com"]);
        yield* pool.remove(b!.id);
        expect(yield* currentExists()).toBe(false);
        expect(yield* pool.list).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("leaves nothing behind when signing out", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount, currentExists, fs, path, acp } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      yield* pool.clear;
      expect(yield* currentExists()).toBe(false);
      expect(yield* fs.exists(path.join(acp, "accounts"))).toBe(false);
      expect(yield* pool.list).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect.runIf(HostProcess.Platform.defaultValue() !== "win32")(
    "keeps token files private to the owner",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, addAccount, fs, path, acp } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* addAccount("b@example.com");
        const [a] = yield* pool.list;
        for (const file of [
          path.join(acp, "accounts", "state.json"),
          path.join(acp, "accounts", a!.id, "antigravity-oauth-token"),
        ]) {
          expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
        }
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("treats a damaged state.json as no pool and rebuilds it on the next change", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount, fs, path, acp } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      yield* fs.writeFileString(path.join(acp, "accounts", "state.json"), "{not json");
      expect(emails(yield* pool.list)).toEqual(["b@example.com"]);
      yield* addAccount("c@example.com");
      expect(emails(yield* pool.list)).toEqual(["b@example.com", "c@example.com"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect.runIf(symlinksSupported)(
    "replaces a linked token with a plain copy once it is used",
    () =>
      Effect.gen(function* () {
        const { pool, fs, path, acp, currentPath, readCurrent } = yield* fixture();
        const source = path.join(acp, "source-token");
        yield* fs.writeFileString(source, token("a@example.com"));
        yield* fs.symlink(source, currentPath);
        yield* pool.select((yield* pool.add(token("b@example.com"))).id);
        expect((yield* fs.readLink(currentPath).pipe(Effect.option))._tag).toBe("None");
        expect(yield* readCurrent()).toBe(token("b@example.com"));
        // The file the link pointed at is not edited.
        expect(yield* fs.readFileString(source)).toBe(token("a@example.com"));
        expect(emails(yield* pool.list)).toEqual(["a@example.com", "b@example.com"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("Antigravity account pool rotation", () => {
  it.effect("names the next account, and swaps it in only when agy is about to start", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool, agyWrites, addAccount, readCurrent } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      yield* pool.select((yield* pool.list)[0]!.id);
      const resetAt = 1_000_000 + 2 * HOUR;
      const plan = yield* pool.markExhausted(resetAt);
      expect(plan).toEqual({
        _tag: "Rotate",
        from: { email: "a@example.com", resetAt },
        to: { email: "b@example.com" },
      });
      // The old agy may still be running, so the file is untouched until the next start.
      expect(yield* readCurrent()).toBe(token("a@example.com"));
      const accounts = yield* pool.list;
      expect(accounts[0]).toMatchObject({ current: true, exhaustedUntil: resetAt });
      const spent = accounts[0]!.id;
      expect(yield* pool.ensureAvailable({ rotate: true })).toEqual({ swapped: true, spent });
      expect(yield* readCurrent()).toBe(token("b@example.com"));
      expect((yield* pool.list).find((account) => account.current)?.email).toBe("b@example.com");
      // The account left behind can now be read, which tells which of its windows ran out.
      const lease = yield* pool.beginProbe(spent);
      expect(lease?.id).toBe(spent);
      if (lease) yield* pool.cancelProbe(lease);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps the refreshed token of the account it leaves", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount, slotText } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      const [a] = yield* pool.list;
      yield* pool.select(a!.id);
      yield* pool.markExhausted();
      yield* agyWrites(token("a@example.com", "refreshed-on-exit"));
      yield* pool.ensureAvailable({ rotate: true });
      expect(yield* slotText(a!.id)).toContain("refreshed-on-exit");
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("stops when every account is spent, reporting the earliest reset", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool, agyWrites, addAccount, readCurrent } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      const [a, b] = yield* pool.list;
      yield* pool.select(a!.id);
      yield* pool.markExhausted(1_000_000 + 3 * HOUR);
      yield* pool.ensureAvailable({ rotate: true });
      expect(yield* readCurrent()).toBe(token("b@example.com"));
      const plan = yield* pool.markExhausted(1_000_000 + HOUR);
      expect(plan).toEqual({ _tag: "AllExhausted", earliestResetAt: 1_000_000 + HOUR });
      // Nothing to move to: the current account stays, and starting agy does not swap.
      yield* pool.ensureAvailable({ rotate: true });
      expect(yield* readCurrent()).toBe(token("b@example.com"));
      expect([a!.id, b!.id]).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "uses an account again once its reset time has passed, without any clock of its own",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        const { pool, agyWrites, addAccount, readCurrent } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* addAccount("b@example.com");
        yield* pool.select((yield* pool.list)[0]!.id);
        yield* pool.markExhausted(1_000_000 + HOUR);
        yield* pool.ensureAvailable({ rotate: true });
        yield* pool.markExhausted(1_000_000 + 2 * HOUR);
        expect(yield* readCurrent()).toBe(token("b@example.com"));
        yield* TestClock.adjust(HOUR + 1);
        // a's mark has expired, b's has not: the next start moves back to a.
        yield* pool.ensureAvailable({ rotate: true });
        expect(yield* readCurrent()).toBe(token("a@example.com"));
        expect((yield* pool.list).map((account) => account.exhaustedUntil)).toEqual([
          null,
          1_000_000 + 2 * HOUR,
        ]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("assumes a five-hour window when the failure names no reset time", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000);
      const { pool, agyWrites, addAccount } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      yield* pool.markExhausted();
      yield* pool.markExhausted(1_000_000 - 1);
      expect((yield* pool.list).map((account) => account.exhaustedUntil)).toEqual([
        null,
        1_000_000 + 5 * HOUR,
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("only restores the current account when rotation is off", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount, readCurrent, currentExists, fs, currentPath } =
        yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      yield* pool.markExhausted();
      expect(yield* pool.ensureAvailable({ rotate: false })).toEqual({ swapped: false });
      expect(yield* readCurrent()).toBe(token("b@example.com"));
      // A current file that went missing, as after a crash, comes back from the pool.
      yield* fs.remove(currentPath);
      expect(yield* currentExists()).toBe(false);
      yield* pool.ensureAvailable({ rotate: false });
      expect(yield* readCurrent()).toBe(token("b@example.com"));
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "a thread that failed before another switched accounts does not spend the new one",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1_000_000);
        const { pool, agyWrites, addAccount, readCurrent } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* addAccount("b@example.com");
        yield* pool.select((yield* pool.list)[0]!.id);
        yield* TestClock.adjust(1);
        // Two threads on a send a prompt; both come back over a's limit.
        const sentAt = 1_000_001;
        yield* TestClock.adjust(1);
        const first = yield* pool.markExhausted(1_000_000 + HOUR, sentAt);
        expect(first._tag).toBe("Rotate");
        yield* pool.ensureAvailable({ rotate: true });
        expect(yield* readCurrent()).toBe(token("b@example.com"));
        yield* TestClock.adjust(1);
        const second = yield* pool.markExhausted(1_000_000 + HOUR, sentAt);
        expect(second).toEqual({ _tag: "Moved", to: { email: "b@example.com" } });
        expect((yield* pool.list).map((account) => account.exhaustedUntil)).toEqual([
          1_000_000 + HOUR,
          null,
        ]);
        // A prompt sent on b after the switch does spend b.
        expect((yield* pool.markExhausted(1_000_000 + HOUR, 1_000_004))._tag).toBe("AllExhausted");
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("ignores state entries that are not account ids", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, fs, path, acp } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* pool.markExhausted();
      const outside = path.join(acp, "..", "outside");
      yield* fs.makeDirectory(outside, { recursive: true });
      yield* fs.writeFileString(
        path.join(outside, "antigravity-oauth-token"),
        token("outside@example.com"),
      );
      const statePath = path.join(acp, "accounts", "state.json");
      const state = JSON.parse(yield* fs.readFileString(statePath));
      yield* fs.writeFileString(
        statePath,
        JSON.stringify({ ...state, order: [...state.order, "../../outside"] }),
      );
      expect(emails(yield* pool.list)).toEqual(["a@example.com"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("has no account to rotate for an instance that is signed out", () =>
    Effect.gen(function* () {
      const { pool } = yield* fixture();
      expect(yield* pool.markExhausted(1)).toEqual({ _tag: "NoAccount" });
      yield* pool.ensureAvailable({ rotate: true });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("Antigravity account pool usage snapshots", () => {
  const reading = (usedPercent: number): ServerProviderUsageLimits => ({
    checkedAt: "2026-01-01T00:00:00.000Z",
    windows: [
      {
        id: "gemini-5h",
        kind: "session",
        label: "Gemini · 5-hour",
        usedPercent,
        resetsAt: "2026-01-01T05:00:00.000Z",
        windowDurationMins: 300,
      },
    ],
  });

  it.effect(
    "remembers the reading of the account in use and keeps it once another takes over",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, addAccount } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        expect(yield* pool.observeUsage(Effect.succeed(reading(30)))).toEqual(reading(30));
        yield* addAccount("b@example.com");
        yield* pool.observeUsage(Effect.succeed(reading(70)));
        const accounts = yield* pool.list;
        expect(accounts.map((account) => account.usageLimits?.windows[0]?.usedPercent)).toEqual([
          30, 70,
        ]);
        // A new reading replaces only the current account's snapshot.
        yield* pool.observeUsage(Effect.succeed(reading(80)));
        expect(
          (yield* pool.list).map((account) => account.usageLimits?.windows[0]?.usedPercent),
        ).toEqual([30, 80]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("lists no reading for an account that was never read", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      expect((yield* pool.list).map((account) => account.usageLimits)).toEqual([null, null]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("does not remember an unavailable reading or one that straddles a switch", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      const [a, b] = yield* pool.list;
      yield* pool.observeUsage(
        Effect.succeed({
          checkedAt: "2026-01-01T00:00:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed" as const },
        }),
      );
      // The account in use changes while the read is in flight.
      yield* pool.observeUsage(pool.select(a!.id).pipe(Effect.as(reading(55))));
      const after = yield* pool.list;
      expect(after.find((account) => account.id === b!.id)?.usageLimits).toBeNull();
      expect(after.find((account) => account.id === a!.id)?.usageLimits).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("drops an account's reading with the account, and all of them on sign-out", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount, fs, path, acp } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* pool.observeUsage(Effect.succeed(reading(10)));
      yield* addAccount("b@example.com");
      yield* pool.observeUsage(Effect.succeed(reading(20)));
      const [a] = yield* pool.list;
      yield* pool.remove(a!.id);
      expect(yield* fs.exists(path.join(acp, "accounts", a!.id))).toBe(false);
      expect(
        (yield* pool.list).map((account) => account.usageLimits?.windows[0]?.usedPercent),
      ).toEqual([20]);
      yield* pool.clear;
      expect(yield* fs.exists(path.join(acp, "accounts"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("ignores a damaged snapshot file", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, fs, path, acp } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* pool.observeUsage(Effect.succeed(reading(10)));
      const [a] = yield* pool.list;
      yield* fs.writeFileString(path.join(acp, "accounts", a!.id, "usage.json"), "{not json");
      // A pool that starts later reads the file from disk.
      const later = yield* makeAntigravityAccountPool(path.dirname(acp));
      expect((yield* later.list)[0]?.usageLimits).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps readings in memory once seen, so listing does not read every file again", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, fs, path, acp } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* pool.observeUsage(Effect.succeed(reading(10)));
      const [a] = yield* pool.list;
      const file = path.join(acp, "accounts", a!.id, "usage.json");
      const later = yield* makeAntigravityAccountPool(path.dirname(acp));
      expect((yield* later.list)[0]?.usageLimits?.windows[0]?.usedPercent).toBe(10);
      yield* fs.remove(file);
      expect((yield* later.list)[0]?.usageLimits?.windows[0]?.usedPercent).toBe(10);
      expect((yield* pool.list)[0]?.usageLimits?.windows[0]?.usedPercent).toBe(10);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("does not bring an old reading back when a removed account is added again", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* pool.observeUsage(Effect.succeed(reading(10)));
      yield* addAccount("b@example.com");
      const [a] = yield* pool.list;
      yield* pool.remove(a!.id);
      yield* addAccount("a@example.com");
      expect(
        (yield* pool.list).find((account) => account.email === "a@example.com")?.usageLimits,
      ).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // fork: reading the accounts that are not in use, in the background and on request.
  describe("background reads of saved accounts", () => {
    /** A pool of a (saved) and b (in use); a's slot is what a background read lends. */
    const twoAccounts = Effect.fn("AntigravityAccountPoolTest.twoAccounts")(function* () {
      const base = yield* fixture();
      yield* base.agyWrites(token("a@example.com"));
      yield* base.addAccount("b@example.com");
      const [a, b] = yield* base.pool.list;
      return { ...base, a: a!, b: b! };
    });
    const renewed = (email: string) => token(email, "renewed");

    it.effect("lends only an account that is saved and not in use", () =>
      Effect.gen(function* () {
        const { pool, a, b } = yield* twoAccounts();
        expect(yield* pool.beginProbe(b.id)).toBeUndefined();
        expect(yield* pool.beginProbe("0123456789abcdef")).toBeUndefined();
        expect(yield* pool.beginProbe("../escape")).toBeUndefined();
        const lease = yield* pool.beginProbe(a.id);
        expect(lease).toEqual({ id: a.id, token: token("a@example.com") });
        // One read of an account at a time.
        expect(yield* pool.beginProbe(a.id)).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("lends nothing while nothing is in use", () =>
      Effect.gen(function* () {
        const { pool, a, b, currentPath, fs } = yield* twoAccounts();
        yield* fs.remove(currentPath);
        expect(yield* pool.beginProbe(a.id)).toBeUndefined();
        expect(yield* pool.beginProbe(b.id)).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("saves the renewed token into the slot it came from, and the reading beside it", () =>
      Effect.gen(function* () {
        const { pool, a, b, slotText, readCurrent, fs, path, acp } = yield* twoAccounts();
        const lease = (yield* pool.beginProbe(a.id))!;
        const result = yield* pool.finishProbe(lease, {
          _tag: "Read",
          token: renewed("a@example.com"),
          limits: reading(42),
        });
        expect(result).toBe("saved");
        expect(yield* slotText(a.id)).toBe(renewed("a@example.com"));
        // The account in use and its slot are untouched.
        expect(yield* readCurrent()).toBe(token("b@example.com"));
        expect(yield* slotText(b.id)).toBe(token("b@example.com"));
        const after = yield* pool.list;
        expect(after.find((account) => account.id === a.id)).toMatchObject({
          usageLimits: reading(42),
          probe: { failures: 0, failure: null },
        });
        // Written through a temp file that is gone, so no reader sees half a token.
        expect(
          yield* fs.exists(path.join(acp, "accounts", a.id, "antigravity-oauth-token.t3-tmp")),
        ).toBe(false);
        // It can be lent again.
        expect(yield* pool.beginProbe(a.id)).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("refuses a renewed token that belongs to another account", () =>
      Effect.gen(function* () {
        const { pool, a, slotText } = yield* twoAccounts();
        const lease = (yield* pool.beginProbe(a.id))!;
        const result = yield* pool.finishProbe(lease, {
          _tag: "Read",
          token: renewed("b@example.com"),
          limits: reading(42),
        });
        expect(result).toBe("failed");
        expect(yield* slotText(a.id)).toBe(token("a@example.com"));
        const listed = (yield* pool.list).find((account) => account.id === a.id);
        expect(listed?.usageLimits).toBeNull();
        expect(listed?.probe.failure?.reason).toBe("failed");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("discards the answer when the account became the one in use meanwhile", () =>
      Effect.gen(function* () {
        const { pool, a, slotText, readCurrent, fs, path, acp } = yield* twoAccounts();
        const lease = (yield* pool.beginProbe(a.id))!;
        yield* pool.select(a.id);
        const result = yield* pool.finishProbe(lease, {
          _tag: "Read",
          token: renewed("a@example.com"),
          limits: reading(42),
        });
        expect(result).toBe("discarded");
        expect(yield* readCurrent()).toBe(token("a@example.com"));
        expect(yield* slotText(a.id)).toBe(token("a@example.com"));
        expect(yield* fs.exists(path.join(acp, "accounts", a.id, "usage.json"))).toBe(false);
        expect((yield* pool.list).find((account) => account.id === a.id)?.usageLimits).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("discards the answer when its slot changed, or the account or the pool went", () =>
      Effect.gen(function* () {
        const { pool, a, b, agyWrites, slotText, fs, path, acp } = yield* twoAccounts();
        // The account was in use and left again with a token agy refreshed.
        const first = (yield* pool.beginProbe(a.id))!;
        yield* pool.select(a.id);
        yield* agyWrites(token("a@example.com", "agy-refreshed"));
        yield* pool.select(b.id);
        expect(
          yield* pool.finishProbe(first, {
            _tag: "Read",
            token: renewed("a@example.com"),
            limits: reading(1),
          }),
        ).toBe("discarded");
        expect(yield* slotText(a.id)).toContain("agy-refreshed");
        // The account was removed.
        const second = (yield* pool.beginProbe(a.id))!;
        yield* pool.remove(a.id);
        expect(
          yield* pool.finishProbe(second, {
            _tag: "Read",
            token: renewed("a@example.com"),
            limits: reading(1),
          }),
        ).toBe("discarded");
        expect(yield* fs.exists(path.join(acp, "accounts", a.id))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("discards the answer after sign-out and leaves nothing behind", () =>
      Effect.gen(function* () {
        const { pool, a, fs, path, acp } = yield* twoAccounts();
        const lease = (yield* pool.beginProbe(a.id))!;
        yield* pool.clear;
        expect(
          yield* pool.finishProbe(lease, {
            _tag: "Read",
            token: renewed("a@example.com"),
            limits: reading(1),
          }),
        ).toBe("discarded");
        expect(yield* fs.exists(path.join(acp, "accounts"))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("keeps the old token and reading on a failure, and counts it", () =>
      Effect.gen(function* () {
        const { pool, a, slotText } = yield* twoAccounts();
        const ok = (yield* pool.beginProbe(a.id))!;
        yield* pool.finishProbe(ok, {
          _tag: "Read",
          token: renewed("a@example.com"),
          limits: reading(30),
        });
        yield* TestClock.adjust(5 * 60_000);
        const bad = (yield* pool.beginProbe(a.id))!;
        expect(yield* pool.finishProbe(bad, { _tag: "Failed", reason: "expired" })).toBe("failed");
        expect(yield* slotText(a.id)).toBe(renewed("a@example.com"));
        const listed = (yield* pool.list).find((account) => account.id === a.id)!;
        expect(listed.usageLimits).toEqual(reading(30));
        expect(listed.probe).toEqual({
          lastAttemptAt: 5 * 60_000,
          failures: 1,
          failure: { at: 5 * 60_000, reason: "expired" },
        });
        // A read that works wipes the failure.
        const again = (yield* pool.beginProbe(a.id))!;
        yield* pool.finishProbe(again, {
          _tag: "Read",
          token: renewed("a@example.com"),
          limits: reading(31),
        });
        expect((yield* pool.list).find((account) => account.id === a.id)?.probe.failures).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("does not count a read that never started agy as an attempt", () =>
      Effect.gen(function* () {
        const { pool, a } = yield* twoAccounts();
        const before = (yield* pool.list).find((account) => account.id === a.id)!.probe;
        const lease = (yield* pool.beginProbe(a.id))!;
        expect(yield* pool.finishProbe(lease, { _tag: "Failed", reason: "unavailable" })).toBe(
          "failed",
        );
        expect((yield* pool.list).find((account) => account.id === a.id)?.probe).toEqual(before);
        // Another read may start at once; it is not held back for the reuse window.
        expect(yield* pool.beginProbe(a.id)).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("still saves a token that was renewed when the quota could not be read", () =>
      Effect.gen(function* () {
        const { pool, a, slotText } = yield* twoAccounts();
        const lease = (yield* pool.beginProbe(a.id))!;
        expect(
          yield* pool.finishProbe(lease, {
            _tag: "Renewed",
            token: renewed("a@example.com"),
            reason: "unavailable",
          }),
        ).toBe("failed");
        expect(yield* slotText(a.id)).toBe(renewed("a@example.com"));
        expect(
          (yield* pool.list).find((account) => account.id === a.id)?.probe.failure?.reason,
        ).toBe("unavailable");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    /** a runs out while in use (its last reading `during`), then b is in use again. */
    const spentAccount = Effect.fn("AntigravityAccountPoolTest.spentAccount")(function* (
      during?: ServerProviderUsageLimits,
    ) {
      const base = yield* twoAccounts();
      yield* base.pool.select(base.a.id);
      if (during !== undefined) yield* base.pool.observeUsage(Effect.succeed(during));
      yield* base.pool.markExhausted(10 * HOUR);
      yield* base.pool.select(base.b.id);
      // The failure named no group, so both start out spent.
      const spent = () =>
        base.pool.list.pipe(
          Effect.map((accounts) =>
            accounts
              .find((account) => account.id === base.a.id)
              ?.exhaustedGroups.map((mark) => mark.group),
          ),
        );
      const read = Effect.fn("AntigravityAccountPoolTest.read")(function* (
        limits: ServerProviderUsageLimits,
      ) {
        const lease = (yield* base.pool.beginProbe(base.a.id))!;
        yield* base.pool.finishProbe(lease, { _tag: "Read", token: lease.token, limits });
      });
      return { ...base, spent, read };
    });
    /** A reading with a Gemini window and a Claude & GPT window, `used` percent each. */
    const bothGroups = (gemini: number, claude: number): ServerProviderUsageLimits => ({
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [
        { ...reading(gemini).windows[0]! },
        {
          id: "3p-5h",
          kind: "session",
          label: "Claude & GPT (shared) · 5-hour",
          usedPercent: claude,
          windowDurationMins: 300,
        },
      ],
    });

    it.effect("clears a spent mark when the new reading shows quota back, and only then", () =>
      Effect.gen(function* () {
        const { spent, read } = yield* spentAccount(reading(30));
        expect(yield* spent()).toEqual(["gemini", "3p"]);
        yield* read(reading(100));
        expect(yield* spent()).toEqual(["gemini", "3p"]);
        // The reading has only Gemini windows, so it speaks for Gemini alone.
        yield* read(reading(20));
        expect(yield* spent()).toEqual(["3p"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    // fork: a reading that lacks a window says nothing about it, so it cannot bring its group back.
    it.effect("keeps a spent mark when the new reading is missing a window the old one had", () =>
      Effect.gen(function* () {
        const { spent, read } = yield* spentAccount(bothGroups(40, 100));
        // Only Gemini comes back, at 10%: the Claude & GPT window that ran out is not in it.
        yield* read(reading(10));
        expect(yield* spent()).toEqual(["3p"]);
        // A window that is still spent keeps it, and one that is complete and under 100% clears it.
        yield* read(bothGroups(10, 100));
        expect(yield* spent()).toEqual(["3p"]);
        yield* read(bothGroups(10, 60));
        expect(yield* spent()).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("does not count a window of another kind as the one that ran out", () =>
      Effect.gen(function* () {
        const { spent, read } = yield* spentAccount(bothGroups(40, 100));
        const other = bothGroups(10, 10);
        yield* read({
          ...other,
          windows: [other.windows[0]!, { ...other.windows[1]!, kind: "weekly" }],
        });
        expect(yield* spent()).toEqual(["3p"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("keeps a spent mark when there is no earlier reading to compare with", () =>
      Effect.gen(function* () {
        const { spent, read } = yield* spentAccount();
        yield* read(reading(5));
        expect(yield* spent()).toEqual(["gemini", "3p"]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("gives a cancelled lease back with no verdict, and ignores a stale one", () =>
      Effect.gen(function* () {
        const { pool, a } = yield* twoAccounts();
        const first = (yield* pool.beginProbe(a.id))!;
        yield* pool.cancelProbe(first);
        expect((yield* pool.list).find((account) => account.id === a.id)?.probe).toEqual({
          lastAttemptAt: null,
          failures: 0,
          failure: null,
        });
        const second = (yield* pool.beginProbe(a.id))!;
        // A cancel of the old lease must not free the new one.
        yield* pool.cancelProbe(first);
        expect(yield* pool.beginProbe(a.id)).toBeUndefined();
        yield* pool.cancelProbe(second);
        expect(yield* pool.beginProbe(a.id)).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    // fork: a restart must not start the backoff over, and a sign-in that works again ends it.
    it.effect("remembers how the reads went across a restart, until the account runs again", () =>
      Effect.gen(function* () {
        const { pool, a, b, acp, path } = yield* twoAccounts();
        yield* TestClock.adjust(5 * 60_000);
        const lease = (yield* pool.beginProbe(a.id))!;
        yield* pool.finishProbe(lease, { _tag: "Failed", reason: "timeout" });
        const probeOf = (list: ReadonlyArray<AntigravityAccount>) =>
          list.find((account) => account.id === a.id)?.probe;
        const expected = {
          lastAttemptAt: 5 * 60_000,
          failures: 1,
          failure: { at: 5 * 60_000, reason: "timeout" },
        };
        expect(probeOf(yield* pool.list)).toEqual(expected);
        const restarted = yield* makeAntigravityAccountPool(path.dirname(acp));
        expect(probeOf(yield* restarted.list)).toEqual(expected);
        // While the account is in use it carries no history; once it has been in use, none comes back.
        yield* restarted.select(a.id);
        expect(probeOf(yield* restarted.list)?.failures).toBe(0);
        yield* restarted.select(b.id);
        expect(probeOf(yield* restarted.list)?.failures).toBe(0);
        expect(
          probeOf(yield* (yield* makeAntigravityAccountPool(path.dirname(acp))).list)?.failures,
        ).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  // fork: the tier is what the agent said when a session opened as the account in use.
  it.effect(
    "remembers the tier a session names beside the account in use, and keeps it on a switch",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, addAccount } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* addAccount("b@example.com");
        const [a, b] = yield* pool.list;
        expect((yield* pool.list).map((account) => account.plan)).toEqual([null, null]);

        // The account added last is the one in use.
        yield* TestClock.setTime(Date.parse("2026-01-01T00:00:00.000Z"));
        yield* pool.recordSession(b!.id, "Pro");
        const afterFirst = yield* pool.list;
        expect(afterFirst.find((account) => account.id === b!.id)?.plan).toEqual({
          plan: "Pro",
          checkedAt: Date.parse("2026-01-01T00:00:00.000Z"),
        });
        expect(afterFirst.find((account) => account.id === a!.id)?.plan).toBeNull();

        // Switching to the other account: the first keeps its last tier and time.
        yield* pool.select(a!.id);
        yield* TestClock.setTime(Date.parse("2026-01-02T00:00:00.000Z"));
        yield* pool.recordSession(a!.id, "Ultra");
        const afterSwitch = yield* pool.list;
        expect(afterSwitch.find((account) => account.id === b!.id)?.plan).toEqual({
          plan: "Pro",
          checkedAt: Date.parse("2026-01-01T00:00:00.000Z"),
        });
        expect(afterSwitch.find((account) => account.id === a!.id)?.plan).toEqual({
          plan: "Ultra",
          checkedAt: Date.parse("2026-01-02T00:00:00.000Z"),
        });

        // A session that started as one account reports after the pool moved on: it stays with the
        // account it started as, and one that is gone gets nothing.
        yield* pool.recordSession(b!.id, "Free");
        expect((yield* pool.list).map((account) => [account.id, account.plan?.plan])).toEqual([
          [a!.id, "Ultra"],
          [b!.id, "Free"],
        ]);
        yield* pool.remove(b!.id);
        yield* pool.recordSession(b!.id, "Pro");
        yield* addAccount("b@example.com");
        expect((yield* pool.list).find((account) => account.id === b!.id)?.plan).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // fork: a read of the account in use that finds its sign-in dead says so on its row.
  it.effect(
    "marks the account in use as needing to sign in again, until something shows it works",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, addAccount } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* addAccount("b@example.com");
        const [a, b] = yield* pool.list;
        yield* pool.select(a!.id);
        const failureOf = (id: string) =>
          pool.list.pipe(
            Effect.map((accounts) => accounts.find((account) => account.id === id)?.probe.failure),
          );
        const dead = {
          checkedAt: "2026-01-01T00:00:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported" as const },
          signInRequired: true as const,
        };
        const expired = { at: Date.parse(dead.checkedAt), reason: "expired" };
        yield* pool.observeUsage(Effect.succeed(dead));
        expect(yield* failureOf(a!.id)).toEqual(expired);

        // Switching away keeps the mark while agy never renewed the sign-in.
        yield* pool.select(b!.id);
        expect(yield* failureOf(a!.id)).toEqual(expired);
        expect(yield* failureOf(b!.id)).toBeNull();
        // It can be chosen again, and still says so.
        yield* pool.select(a!.id);
        expect(yield* failureOf(a!.id)).toEqual(expired);

        // A session that opened as it, a reading that worked, or a new sign-in each clear it.
        yield* pool.recordSession(a!.id, undefined);
        expect(yield* failureOf(a!.id)).toBeNull();
        yield* pool.observeUsage(Effect.succeed(dead));
        yield* pool.observeUsage(Effect.succeed(reading(10)));
        expect(yield* failureOf(a!.id)).toBeNull();
        yield* pool.observeUsage(Effect.succeed(dead));
        yield* addAccount("a@example.com");
        expect(yield* failureOf(a!.id)).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "keeps the remembered tier through a new quota reading and drops it with the account",
    () =>
      Effect.gen(function* () {
        const { pool, agyWrites, addAccount } = yield* fixture();
        yield* agyWrites(token("a@example.com"));
        yield* addAccount("b@example.com");
        const [a, b] = yield* pool.list;
        yield* pool.select(b!.id);
        yield* pool.recordSession(b!.id, "Pro");
        // A quota reading of the account that is not in use does not touch its tier.
        yield* pool.select(a!.id);
        const lease = (yield* pool.beginProbe(b!.id))!;
        expect("knownPlan" in lease).toBe(false);
        yield* pool.finishProbe(lease, { _tag: "Read", token: lease.token, limits: reading(20) });
        const kept = (yield* pool.list).find((account) => account.id === b!.id);
        expect(kept?.plan?.plan).toBe("Pro");
        expect(kept?.usageLimits?.plan).toBeUndefined();
        yield* pool.remove(b!.id);
        yield* addAccount("b@example.com");
        expect((yield* pool.list).find((account) => account.id === b!.id)?.plan).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("reads a tier left in an older quota reading", () =>
    Effect.gen(function* () {
      const { pool, agyWrites, addAccount } = yield* fixture();
      yield* agyWrites(token("a@example.com"));
      yield* addAccount("b@example.com");
      const [a] = yield* pool.list;
      const lease = (yield* pool.beginProbe(a!.id))!;
      yield* pool.finishProbe(lease, {
        _tag: "Read",
        token: lease.token,
        limits: { ...reading(10), plan: "Pro", planCheckedAt: "2026-01-01T01:00:00.000Z" },
      });
      const next = (yield* pool.beginProbe(a!.id))!;
      yield* pool.finishProbe(next, { _tag: "Read", token: next.token, limits: reading(20) });
      const kept = (yield* pool.list).find((account) => account.id === a!.id)?.usageLimits;
      expect(kept).toMatchObject({ plan: "Pro", planCheckedAt: "2026-01-01T01:00:00.000Z" });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // fork: Gemini and Claude & GPT are metered apart, so one can be spent while the other works.
  describe("quota groups", () => {
    /** Saved accounts in this order, the first one in use, at TestClock 1_000_000. */
    const accountsInUseFirst = Effect.fn("AntigravityAccountPoolTest.accountsInUseFirst")(
      function* (...names: ReadonlyArray<string>) {
        yield* TestClock.setTime(1_000_000);
        const base = yield* fixture();
        for (const name of names) yield* base.addAccount(`${name}@example.com`);
        const ids = (yield* base.pool.list).map((account) => account.id);
        yield* base.pool.select(ids[0]!);
        const inUse = base.pool.list.pipe(
          Effect.map(
            (accounts) => accounts.find((account) => account.current)?.email?.split("@")[0],
          ),
        );
        const spentGroups = base.pool.list.pipe(
          Effect.map((accounts) =>
            accounts.map((account) => account.exhaustedGroups.map((mark) => mark.group)),
          ),
        );
        return { ...base, ids, inUse, spentGroups };
      },
    );

    it.effect("stays on an account whose Claude & GPT quota is spent for a Gemini turn", () =>
      Effect.gen(function* () {
        const { pool, ids, inUse } = yield* accountsInUseFirst("a", "b");
        yield* pool.markExhausted(1_000_000 + 100 * HOUR, undefined, "3p");
        yield* pool.select(ids[0]!);
        expect(yield* pool.ensureAvailable({ rotate: true, group: "gemini" })).toEqual({
          swapped: false,
        });
        expect(yield* inUse).toBe("a");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    // c is in use; a spent every group and b spent `group`. The user then picks a.
    const spentThenPicked = Effect.fn("AntigravityAccountPoolTest.spentThenPicked")(function* (
      group: "gemini" | "3p",
    ) {
      const base = yield* accountsInUseFirst("a", "b", "c");
      const { pool, ids } = base;
      yield* pool.select(ids[0]!);
      yield* pool.markExhausted(1_000_000 + 100 * HOUR);
      yield* pool.select(ids[1]!);
      yield* pool.markExhausted(1_000_000 + 100 * HOUR, undefined, group);
      yield* pool.select(ids[2]!);
      yield* pool.select(ids[0]!);
      return base;
    });

    it.effect("does not move off the account the user picked, whatever it had spent", () =>
      Effect.gen(function* () {
        const { pool, inUse, spentGroups, currentPath, fs } = yield* spentThenPicked("3p");
        expect(yield* spentGroups).toEqual([[], ["3p"], []]);
        expect(yield* pool.ensureAvailable({ rotate: true, group: "3p" })).toEqual({
          swapped: false,
        });
        expect(yield* pool.ensureAvailable({ rotate: true, group: "gemini" })).toEqual({
          swapped: false,
        });
        expect(yield* pool.ensureAvailable({ rotate: true })).toEqual({ swapped: false });
        expect(yield* inUse).toBe("a");
        expect(yield* fs.readFileString(currentPath)).toContain("a@example.com");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("leaves the marks of the accounts the user did not pick", () =>
      Effect.gen(function* () {
        const { pool, spentGroups } = yield* spentThenPicked("gemini");
        expect(yield* spentGroups).toEqual([[], ["gemini"], []]);
        expect((yield* pool.list).map((account) => account.exhaustedUntil)).toEqual([
          null,
          null,
          null,
        ]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("marks a picked account again and moves on when it really is out of quota", () =>
      Effect.gen(function* () {
        const { pool, inUse, spentGroups } = yield* spentThenPicked("3p");
        yield* pool.ensureAvailable({ rotate: true, group: "3p" });
        // The turn that follows fails: the limit is real, so the usual path takes over.
        const plan = yield* pool.markExhausted(1_000_000 + 2 * HOUR, undefined, "3p");
        expect(plan).toMatchObject({
          _tag: "Rotate",
          from: { email: "a@example.com" },
          to: { email: "c@example.com" },
        });
        expect(yield* spentGroups).toEqual([["3p"], ["3p"], []]);
        expect((yield* pool.ensureAvailable({ rotate: true, group: "3p" })).swapped).toBe(true);
        expect(yield* inUse).toBe("c");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("moves an account only for the group the next turn uses", () =>
      Effect.gen(function* () {
        const { pool, inUse, path, acp } = yield* accountsInUseFirst("a", "b");
        yield* pool.markExhausted(1_000_000 + 100 * HOUR, undefined, "3p");
        // A later spawn after a restart, long after the failed turn: only the model decides.
        const later = yield* makeAntigravityAccountPool(path.dirname(acp));
        // A turn whose model is not known only leaves an account with nothing left.
        expect((yield* later.ensureAvailable({ rotate: true })).swapped).toBe(false);
        expect((yield* later.ensureAvailable({ rotate: true, group: "3p" })).swapped).toBe(true);
        expect(yield* inUse).toBe("b");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect(
      "hands a spent Gemini quota to the next account even when the others spent Claude & GPT",
      () =>
        Effect.gen(function* () {
          const { pool, ids, inUse } = yield* accountsInUseFirst("a", "b", "c");
          // a and c ran out of Claude & GPT for a week.
          for (const id of [ids[0]!, ids[2]!]) {
            yield* pool.select(id);
            yield* pool.markExhausted(1_000_000 + 100 * HOUR, undefined, "3p");
          }
          yield* pool.select(ids[1]!);
          const plan = yield* pool.markExhausted(1_000_000 + HOUR, undefined, "gemini");
          expect(plan).toMatchObject({ _tag: "Rotate", to: { email: "c@example.com" } });
          yield* pool.ensureAvailable({ rotate: true, group: "gemini" });
          expect(yield* inUse).toBe("c");
        }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("makes the promised switch when the spent group is not the turn model's", () =>
      Effect.gen(function* () {
        const { pool, inUse } = yield* accountsInUseFirst("a", "b");
        // A Claude turn whose Gemini helper ran out.
        yield* pool.markExhausted(1_000_000 + HOUR, undefined, "gemini");
        expect((yield* pool.ensureAvailable({ rotate: true, group: "3p" })).swapped).toBe(true);
        expect(yield* inUse).toBe("b");
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("names the group and its earliest reset once every account has spent it", () =>
      Effect.gen(function* () {
        const { pool, spentGroups } = yield* accountsInUseFirst("a", "b");
        yield* pool.markExhausted(1_000_000 + 5 * HOUR, undefined, "3p");
        yield* pool.ensureAvailable({ rotate: true, group: "3p" });
        expect(yield* pool.markExhausted(1_000_000 + 7 * HOUR, undefined, "3p")).toEqual({
          _tag: "AllExhausted",
          group: "3p",
          earliestResetAt: 1_000_000 + 5 * HOUR,
        });
        expect(yield* spentGroups).toEqual([["3p"], ["3p"]]);
        // Gemini is untouched, so no account counts as spent as a whole.
        expect((yield* pool.list).map((account) => account.exhaustedUntil)).toEqual([null, null]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("marks the whole account when the group cannot be told", () =>
      Effect.gen(function* () {
        const { pool, spentGroups } = yield* accountsInUseFirst("a", "b");
        yield* pool.markExhausted(1_000_000 + HOUR);
        expect(yield* spentGroups).toEqual([["gemini", "3p"], []]);
        expect((yield* pool.list)[0]?.exhaustedUntil).toBe(1_000_000 + HOUR);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("reads the older per-account marks as both groups spent", () =>
      Effect.gen(function* () {
        const { pool, ids, fs, path, acp, spentGroups } = yield* accountsInUseFirst("a", "b");
        const file = path.join(acp, "accounts", "state.json");
        yield* fs.writeFileString(
          file,
          JSON.stringify({
            version: 1,
            order: ids,
            currentId: ids[0],
            exhaustedUntil: { [ids[1]!]: 1_000_000 + HOUR },
          }),
        );
        expect(yield* spentGroups).toEqual([[], ["gemini", "3p"]]);
        expect((yield* pool.list)[1]?.exhaustedUntil).toBe(1_000_000 + HOUR);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("writes marks by group, and only wholly spent accounts for older builds", () =>
      Effect.gen(function* () {
        const { pool, ids, fs, path, acp } = yield* accountsInUseFirst("a", "b");
        yield* pool.markExhausted(1_000_000 + 5 * HOUR, undefined, "3p");
        yield* pool.select(ids[1]!);
        yield* pool.markExhausted(1_000_000 + HOUR);
        const saved = JSON.parse(
          yield* fs.readFileString(path.join(acp, "accounts", "state.json")),
        );
        // An older build reads `version` 1 and `exhaustedUntil`, and ignores the rest.
        expect(saved).toMatchObject({ version: 1, order: ids });
        expect(saved.exhaustedUntil).toEqual({ [ids[1]!]: 1_000_000 + HOUR });
        expect(saved.quotaExhaustedUntil).toEqual({
          [ids[0]!]: { "3p": 1_000_000 + 5 * HOUR },
          [ids[1]!]: { gemini: 1_000_000 + HOUR, "3p": 1_000_000 + HOUR },
        });
        const reopened = yield* makeAntigravityAccountPool(path.dirname(acp));
        expect(
          (yield* reopened.list).map((account) => account.exhaustedGroups.map((m) => m.group)),
        ).toEqual([["3p"], ["gemini", "3p"]]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    const window = (id: string, used: number): ServerProviderUsageLimits["windows"][number] => ({
      id,
      label: id,
      kind: id.endsWith("weekly") ? "weekly" : "session",
      usedPercent: used,
    });
    /** What `/usage` reports: both windows of both groups. */
    const usage = (gemini: number, thirdParty: number, checkedAt = "2026-01-01T00:00:00.000Z") => ({
      checkedAt,
      windows: [
        window("gemini-5h", gemini),
        window("gemini-weekly", gemini),
        window("3p-5h", thirdParty),
        window("3p-weekly", thirdParty),
      ],
    });

    it.effect("clears only the group a saved account's new reading shows to be back", () =>
      Effect.gen(function* () {
        const { pool, ids, spentGroups } = yield* accountsInUseFirst("a", "b");
        yield* pool.markExhausted(1_000_000 + HOUR);
        yield* pool.select(ids[1]!);
        // No earlier reading: a complete one of a group is enough to speak for that group.
        const lease = (yield* pool.beginProbe(ids[0]!))!;
        yield* pool.finishProbe(lease, {
          _tag: "Read",
          token: lease.token,
          limits: usage(20, 100),
        });
        expect(yield* spentGroups).toEqual([["3p"], []]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.effect("clears a group of the account in use only on a reading taken after the mark", () =>
      Effect.gen(function* () {
        const { pool, spentGroups } = yield* accountsInUseFirst("a");
        const before = usage(20, 100, "1970-01-01T00:10:00.000Z");
        yield* TestClock.setTime(600_000);
        yield* pool.observeUsage(Effect.succeed(before));
        yield* TestClock.setTime(1_000_000);
        yield* pool.markExhausted(1_000_000 + HOUR, undefined, "gemini");
        // The reuse window hands the earlier reading back: it says nothing about the failure.
        yield* pool.observeUsage(Effect.succeed(before));
        expect(yield* spentGroups).toEqual([["gemini"]]);
        yield* TestClock.setTime(2_000_000);
        yield* pool.observeUsage(Effect.succeed(usage(20, 100, "1970-01-01T00:33:20.000Z")));
        expect(yield* spentGroups).toEqual([[]]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });
});
