import { ServerProviderUsageLimits, type ServerProviderAccount } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

// fork: several Google accounts inside one Antigravity instance's own profile. agy only ever reads
// and writes `antigravity-oauth-token`; the pool keeps one copy per account beside it and swaps the
// copy in. Accounts join only through agy's own `--login`, nothing is imported from elsewhere.

const TOKEN_FILE = "antigravity-oauth-token";
/** The file agy reads and writes its sign-in in, under `<profile>/antigravity-acp/`. */
export const ANTIGRAVITY_TOKEN_FILE = TOKEN_FILE;
const STATE_FILE = "state.json";
// The last quota reading taken while the account was in use, beside its token in the slot.
const USAGE_FILE = "usage.json";
// How the background reads of the account went, so a restart does not start them over.
const PROBE_FILE = "probe.json";
// The tier agy named in the last session opened as this account.
const PLAN_FILE = "plan.json";
const ACCOUNT_ID = /^[0-9a-f]{16}$/;
// A usage limit that names no reset time is treated as the length of agy's short window.
const DEFAULT_EXHAUSTED_MS = 5 * 60 * 60_000;

const TokenIdentity = Schema.Struct({
  id_token_email: Schema.optional(Schema.String),
  token: Schema.optional(
    Schema.Struct({
      refresh_token: Schema.optional(Schema.String),
    }),
  ),
});
const decodeTokenIdentity = Schema.decodeUnknownOption(Schema.fromJsonString(TokenIdentity));

// Holds order and exhaustion only; never a credential.
const PoolState = Schema.Struct({
  version: Schema.Literal(1),
  order: Schema.Array(Schema.String),
  currentId: Schema.NullOr(Schema.String),
  exhaustedUntil: Schema.Record(Schema.String, Schema.Finite),
  /** When the current account last changed, so a failure from before then is not blamed on it. */
  currentSince: Schema.optional(Schema.Finite),
});
type PoolState = typeof PoolState.Type;
const decodePoolState = Schema.decodeUnknownOption(Schema.fromJsonString(PoolState));
const encodePoolState = Schema.encodeSync(Schema.fromJsonString(PoolState));

const ProbeFile = Schema.Struct({
  lastAttemptAt: Schema.NullOr(Schema.Finite),
  failures: Schema.Finite,
  failure: Schema.NullOr(
    Schema.Struct({
      at: Schema.Finite,
      reason: Schema.Literals(["expired", "timeout", "unavailable", "failed"]),
    }),
  ),
});
const decodeProbeFile = Schema.decodeUnknownOption(Schema.fromJsonString(ProbeFile));
const encodeProbeFile = Schema.encodeSync(Schema.fromJsonString(ProbeFile));

const PlanFile = Schema.Struct({ plan: Schema.NonEmptyString, checkedAt: Schema.Finite });
const decodePlanFile = Schema.decodeUnknownOption(Schema.fromJsonString(PlanFile));
const encodePlanFile = Schema.encodeSync(Schema.fromJsonString(PlanFile));

const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(ServerProviderUsageLimits));
const encodeUsage = Schema.encodeSync(Schema.fromJsonString(ServerProviderUsageLimits));

const emptyState = (): PoolState => ({
  version: 1,
  order: [],
  currentId: null,
  exhaustedUntil: {},
});

export class AntigravityAccountPoolError extends Schema.TaggedError<AntigravityAccountPoolError>()(
  "AntigravityAccountPoolError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

/** Why a background read of a saved account failed; what the account list shows. */
export type AntigravityProbeFailureReason = NonNullable<
  ServerProviderAccount["usageProbeFailure"]
>["reason"];

/** What the pool remembers, in memory only, of its attempts to read an account that is not in use. */
export interface AntigravityProbeStatus {
  /** Epoch milliseconds of the last attempt, successful or not; null before the first. */
  readonly lastAttemptAt: number | null;
  /** Failed attempts in a row. */
  readonly failures: number;
  readonly failure: { readonly at: number; readonly reason: AntigravityProbeFailureReason } | null;
}

const NEVER_PROBED: AntigravityProbeStatus = { lastAttemptAt: null, failures: 0, failure: null };

/** The saved token of an account that is not in use, lent for one background read. */
export interface AntigravityProbeLease {
  readonly id: string;
  /** The slot's token as it was lent; a write-back only happens while the slot still holds it. */
  readonly token: string;
}

export type AntigravityProbeOutcome =
  | {
      readonly _tag: "Read";
      /** The token agy renewed in the private copy. */
      readonly token: string;
      readonly limits: ServerProviderUsageLimits;
    }
  | {
      /** The token was renewed but the quota could not be read. */
      readonly _tag: "Renewed";
      readonly token: string;
      readonly reason: AntigravityProbeFailureReason;
    }
  | { readonly _tag: "Failed"; readonly reason: AntigravityProbeFailureReason };

export type AntigravityProbeResult = "saved" | "discarded" | "failed";

/**
 * A reading that could not ask for the tier keeps the one an earlier reading of the account named,
 * with the time it was named: the plan is only shown while somebody has confirmed it recently.
 */
const keepingKnownPlan = (
  next: ServerProviderUsageLimits,
  known: ServerProviderUsageLimits | null,
): ServerProviderUsageLimits =>
  next.plan !== undefined || known?.plan === undefined
    ? next
    : { ...next, plan: known.plan, planCheckedAt: known.planCheckedAt ?? known.checkedAt };

/** The live reading as the instance publishes it: the tier travels on the account, not twice. */
export const withoutPlan = ({
  plan: _plan,
  planCheckedAt: _planCheckedAt,
  ...rest
}: ServerProviderUsageLimits): ServerProviderUsageLimits => rest;

/** `next`, plus the windows of `known` that it lacks. */
const withKnownWindows = (
  next: ServerProviderUsageLimits,
  known: ServerProviderUsageLimits,
): ServerProviderUsageLimits => ({
  ...next,
  windows: [
    ...next.windows,
    ...known.windows.filter(
      (window) => !next.windows.some((seen) => seen.id === window.id && seen.kind === window.kind),
    ),
  ],
});

/**
 * True when `next` shows every window `previous` had, of the same kind, and none of them spent. A
 * reading that lacks a window says nothing about it, so it never counts as quota being back, and with
 * no earlier reading there is nothing to compare: the mark then runs out on its own.
 */
const antigravityQuotaIsBack = (
  previous: ServerProviderUsageLimits | null,
  next: ServerProviderUsageLimits,
): boolean =>
  previous !== null &&
  previous.windows.length > 0 &&
  next.unavailable === undefined &&
  previous.windows.every((known) =>
    next.windows.some(
      (window) => window.id === known.id && window.kind === known.kind && window.usedPercent < 100,
    ),
  );

export interface AntigravityAccount {
  readonly id: string;
  /** Absent only when the saved sign-in carries no email. */
  readonly email: string | null;
  readonly current: boolean;
  /** Epoch milliseconds until which the account's quota is spent; null when it is usable. */
  readonly exhaustedUntil: number | null;
  /** The last quota reading taken while this account was in use; null before it ever was. */
  readonly usageLimits: ServerProviderUsageLimits | null;
  /**
   * How the background reads of this account went; see `AntigravityProbeStatus`. The account in use
   * is read live, so it only says that its sign-in needs to be made again.
   */
  readonly probe: AntigravityProbeStatus;
  /** The tier agy named when a session last opened as this account; null before it ever did. */
  readonly plan: AntigravityRememberedPlan | null;
}

/** A tier and the epoch milliseconds at which a session last reported it. */
export interface AntigravityRememberedPlan {
  readonly plan: string;
  readonly checkedAt: number;
}

export type AntigravityRotationPlan =
  | {
      readonly _tag: "Rotate";
      readonly from: { readonly email: string | null; readonly resetAt: number };
      readonly to: { readonly email: string | null };
    }
  /** Another turn already moved the instance on; the failed account was the one before. */
  | { readonly _tag: "Moved"; readonly to: { readonly email: string | null } }
  | { readonly _tag: "AllExhausted"; readonly earliestResetAt: number }
  | { readonly _tag: "NoAccount" };

export interface AntigravityAccountPool {
  readonly list: Effect.Effect<ReadonlyArray<AntigravityAccount>>;
  /**
   * The id of the account in use, or null with no sign-in file. Unlike `list`, which then reports
   * no account at all, this fails when the file is there and cannot be read or understood.
   */
  readonly currentId: Effect.Effect<string | null, AntigravityAccountPoolError>;
  /**
   * Saves a sign-in that `agy --login` made in a private home, leaving the account in use alone;
   * signing in again as another saved account only refreshes its token. The file agy reads is
   * replaced when the sign-in is for the account in use, when nothing is signed in, or with
   * `makeCurrent`. `switched` says it was, so agy must be stopped first and the sign-in checked.
   */
  readonly add: (
    token: string,
    options?: { readonly makeCurrent?: boolean },
  ) => Effect.Effect<
    { readonly id: string; readonly email: string | null; readonly switched: boolean },
    AntigravityAccountPoolError
  >;
  /** Whether `add` of this sign-in would replace the file agy reads without `makeCurrent`. */
  readonly replacesCurrent: (token: string) => Effect.Effect<boolean>;
  /**
   * Puts the saved accounts in this order, which is the order a spent account hands over in. `ids`
   * must be every saved account once. Never changes the account in use.
   */
  readonly reorder: (
    ids: ReadonlyArray<string>,
  ) => Effect.Effect<void, AntigravityAccountPoolError>;
  readonly select: (id: string) => Effect.Effect<void, AntigravityAccountPoolError>;
  readonly remove: (id: string) => Effect.Effect<void, AntigravityAccountPoolError>;
  /** Records the current account's spent quota and names the account that takes over. */
  readonly markExhausted: (
    resetAt?: number,
    /** When the failed prompt was sent; a change of account after it means another turn moved on. */
    promptSentAt?: number,
  ) => Effect.Effect<AntigravityRotationPlan>;
  /**
   * Runs a quota read for the account in use and remembers a usable result beside that account,
   * so its reading outlives the moment it stops being current. Nothing is read or refreshed for
   * any other account: its token is only renewed while agy runs on it.
   */
  readonly observeUsage: <E, R>(
    read: Effect.Effect<ServerProviderUsageLimits, E, R>,
  ) => Effect.Effect<ServerProviderUsageLimits, E, R>;
  /**
   * Remembers what a session that opened as this account showed: its sign-in works, and the tier it
   * named, if it named one (a session without a tier keeps the account's last one). The account is
   * the one the session was started as, which may no longer be in use; one that is no longer saved
   * is left alone.
   */
  readonly recordSession: (accountId: string, plan: string | undefined) => Effect.Effect<void>;
  /**
   * Lends the saved token of an account that is not in use, for a background read of its quota.
   * Undefined when it may not be read now: it is the current account, nothing is current, it is
   * unknown, or it is already lent.
   */
  readonly beginProbe: (id: string) => Effect.Effect<AntigravityProbeLease | undefined>;
  /**
   * Gives a lent token back without a verdict: the read was interrupted, so the account's schedule
   * and last reading stay as they were. Does nothing for a lease that has already been finished.
   */
  readonly cancelProbe: (lease: AntigravityProbeLease) => Effect.Effect<void>;
  /**
   * Takes the outcome of a lent read. The renewed token goes back into the slot it came from, and the
   * reading beside it, only while the account is still saved, still not in use and its slot unchanged;
   * otherwise nothing is written. A reading showing quota back clears the account's exhaustion mark.
   */
  readonly finishProbe: (
    lease: AntigravityProbeLease,
    outcome: AntigravityProbeOutcome,
  ) => Effect.Effect<AntigravityProbeResult>;
  /** Signing out leaves no saved account behind. */
  readonly clear: Effect.Effect<void, AntigravityAccountPoolError>;
  /**
   * Run before agy starts. Always restores the current account if its file is gone; with
   * `rotate`, also moves to the first usable account when the current one is spent. `swapped` when
   * the file agy reads now holds a different account than before; `spent` names the one rotated away from.
   */
  readonly ensureAvailable: (options: {
    readonly rotate: boolean;
  }) => Effect.Effect<
    { readonly swapped: boolean; readonly spent?: string },
    AntigravityAccountPoolError
  >;
}

interface Identity {
  readonly id: string;
  readonly email: string | null;
}

export const makeAntigravityAccountPool = Effect.fn("makeAntigravityAccountPool")(function* (
  profileDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const lock = yield* Semaphore.make(1);

  const acpDirectory = path.join(profileDirectory, "antigravity-acp");
  const currentPath = path.join(acpDirectory, TOKEN_FILE);
  const accountsDirectory = path.join(acpDirectory, "accounts");
  const statePath = path.join(accountsDirectory, STATE_FILE);
  const slotDirectory = (id: string) => path.join(accountsDirectory, id);
  const slotPath = (id: string) => path.join(slotDirectory(id), TOKEN_FILE);
  const usagePath = (id: string) => path.join(slotDirectory(id), USAGE_FILE);
  const probePath = (id: string) => path.join(slotDirectory(id), PROBE_FILE);
  const planPath = (id: string) => path.join(slotDirectory(id), PLAN_FILE);
  // Readings by account, null for one never read. Only this pool writes them, so once an account is
  // here listing it never touches the disk again. Read and changed under the lock.
  const readings = new Map<string, ServerProviderUsageLimits | null>();
  // The tier each account's last session reported, null for one never seen. Changed under the lock.
  const plans = new Map<string, AntigravityRememberedPlan | null>();
  // Which accounts a background read has lent the token of, and how their reads went. Both are
  // changed under the lock and forgotten when the account goes.
  const lent = new Map<string, AntigravityProbeLease>();
  const probeStatus = new Map<string, AntigravityProbeStatus>();

  const poolError = (detail: string, cause?: unknown) =>
    new AntigravityAccountPoolError({ detail, ...(cause === undefined ? {} : { cause }) });

  const identify = Effect.fn("AntigravityAccountPool.identify")(function* (text: string) {
    const parsed = decodeTokenIdentity(text);
    if (Option.isNone(parsed)) return undefined;
    const email = parsed.value.id_token_email?.trim().toLowerCase() || null;
    const key = email ?? parsed.value.token?.refresh_token;
    if (!key) return undefined;
    const bytes = yield* digest.digest(
      Digest.sha256,
      new TextEncoder().encode(email === null ? `token\0${key}` : `email\0${key}`),
    );
    const id = Array.from(bytes.slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return { id, email } satisfies Identity;
  });

  const readText = (file: string) =>
    fs.readFileString(file).pipe(Effect.orElseSucceed((): string | undefined => undefined));

  /** Temp file and rename, so agy never reads a half-written token. */
  const writeAtomic = Effect.fn("AntigravityAccountPool.writeAtomic")(
    function* (file: string, text: string) {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.t3-tmp`;
      yield* fs.writeFileString(temporary, text, { mode: 0o600 });
      yield* fs.chmod(temporary, 0o600).pipe(Effect.ignore);
      yield* fs
        .rename(temporary, file)
        .pipe(Effect.tapError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)));
    },
    Effect.mapError((cause) => poolError("Could not save the Antigravity account.", cause)),
  );

  const readState = Effect.gen(function* () {
    const text = yield* readText(statePath);
    if (text === undefined) return emptyState();
    // A damaged file counts as no pool; the next change writes a fresh one. Ids name directories.
    const state = Option.getOrElse(decodePoolState(text), emptyState);
    return {
      ...state,
      order: state.order.filter((id) => ACCOUNT_ID.test(id)),
      currentId:
        state.currentId !== null && ACCOUNT_ID.test(state.currentId) ? state.currentId : null,
    };
  });
  const writeState = (state: PoolState) => writeAtomic(statePath, `${encodePoolState(state)}\n`);

  const currentIdentity = Effect.gen(function* () {
    const text = yield* readText(currentPath);
    if (text === undefined) return undefined;
    const identity = yield* identify(text);
    return identity === undefined ? undefined : { ...identity, text };
  });

  const slotIdentity = Effect.fn("AntigravityAccountPool.slotIdentity")(function* (id: string) {
    const text = yield* readText(slotPath(id));
    if (text === undefined) return undefined;
    return yield* identify(text);
  });

  const usageOf = Effect.fnUntraced(function* (id: string) {
    const known = readings.get(id);
    if (known !== undefined) return known;
    const text = yield* readText(usagePath(id));
    const loaded = text === undefined ? null : Option.getOrNull(decodeUsage(text));
    readings.set(id, loaded);
    return loaded;
  });

  const planOf = Effect.fnUntraced(function* (id: string) {
    const known = plans.get(id);
    if (known !== undefined) return known;
    const text = yield* readText(planPath(id));
    const loaded = text === undefined ? null : Option.getOrNull(decodePlanFile(text));
    plans.set(id, loaded);
    return loaded;
  });

  const probeStatusOf = Effect.fnUntraced(function* (id: string) {
    const known = probeStatus.get(id);
    if (known !== undefined) return known;
    const text = yield* readText(probePath(id));
    const stored = text === undefined ? undefined : Option.getOrUndefined(decodeProbeFile(text));
    const loaded = stored ?? NEVER_PROBED;
    probeStatus.set(id, loaded);
    return loaded;
  });

  const rememberProbe = Effect.fnUntraced(function* (id: string, status: AntigravityProbeStatus) {
    probeStatus.set(id, status);
    // Best effort: losing this file only means the account is read sooner after a restart.
    yield* writeAtomic(probePath(id), `${encodeProbeFile(status)}\n`).pipe(Effect.ignore);
  });

  /** A sign-in that is known to work again makes what went wrong before moot. */
  const forgetProbe = Effect.fnUntraced(function* (id: string) {
    probeStatus.set(id, NEVER_PROBED);
    yield* fs.remove(probePath(id), { force: true }).pipe(Effect.ignore);
  });

  const withCurrent = Effect.fnUntraced(function* (state: PoolState, id: string | null) {
    if (state.currentId === id) return state;
    return { ...state, currentId: id, currentSince: yield* Clock.currentTimeMillis };
  });

  /** Brings the file agy last wrote into its slot, so a refreshed token is never lost. */
  const captureCurrent = Effect.fn("AntigravityAccountPool.captureCurrent")(function* (
    state: PoolState,
  ) {
    const current = yield* currentIdentity;
    if (current === undefined) return { state, current: undefined };
    // Only agy renewing the sign-in shows it works; one Google refused stays refused until then.
    const refused =
      (yield* probeStatusOf(current.id)).failure?.reason === "expired" &&
      (yield* readText(slotPath(current.id))) === current.text;
    yield* writeAtomic(slotPath(current.id), current.text);
    if (!refused) yield* forgetProbe(current.id);
    return {
      state: {
        ...(yield* withCurrent(state, current.id)),
        order: state.order.includes(current.id) ? state.order : [...state.order, current.id],
      },
      current,
    };
  });

  const install = Effect.fn("AntigravityAccountPool.install")(function* (id: string) {
    const text = yield* readText(slotPath(id));
    if (text === undefined || (yield* identify(text)) === undefined) {
      return yield* poolError("That Antigravity account is no longer saved. Add it again.");
    }
    yield* writeAtomic(currentPath, text);
  });

  const exhaustedAt = (state: PoolState, id: string, now: number) => {
    const until = state.exhaustedUntil[id];
    return until !== undefined && until > now ? until : null;
  };

  /** The accounts after `currentId`, in order and wrapping, that still have quota. */
  const nextUsable = (state: PoolState, currentId: string, now: number) => {
    const start = state.order.indexOf(currentId);
    const count = state.order.length;
    for (let step = 1; step < count; step++) {
      const id = state.order[(start + step) % count]!;
      if (exhaustedAt(state, id, now) === null) return id;
    }
    return undefined;
  };

  // Expired marks carry no information.
  const pruned = (state: PoolState, now: number): PoolState => ({
    ...state,
    exhaustedUntil: Object.fromEntries(
      Object.entries(state.exhaustedUntil).filter(
        ([id, until]) => until > now && state.order.includes(id),
      ),
    ),
  });

  const synchronized = <A, E>(effect: Effect.Effect<A, E>) => lock.withPermits(1)(effect);

  const list: AntigravityAccountPool["list"] = synchronized(
    Effect.gen(function* () {
      const state = yield* readState;
      const now = yield* Clock.currentTimeMillis;
      const current = yield* currentIdentity;
      const ids =
        current === undefined || state.order.includes(current.id)
          ? state.order
          : [...state.order, current.id];
      const accounts: Array<AntigravityAccount> = [];
      for (const id of ids) {
        const email = id === current?.id ? current.email : (yield* slotIdentity(id))?.email;
        const usageLimits = yield* usageOf(id);
        const probed = yield* probeStatusOf(id);
        accounts.push({
          id,
          email: email ?? null,
          current: id === current?.id,
          exhaustedUntil: exhaustedAt(state, id, now),
          usageLimits,
          // The account in use is read live and is never probed; all its history can say is that
          // its sign-in needs to be made again.
          probe: id === current?.id && probed.failure?.reason !== "expired" ? NEVER_PROBED : probed,
          plan: yield* planOf(id),
        });
      }
      return accounts;
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<AntigravityAccount> => [])),
  );

  const currentId: AntigravityAccountPool["currentId"] = synchronized(
    Effect.gen(function* () {
      const text = yield* fs.readFileString(currentPath).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.undefined,
        ),
      );
      if (text === undefined) return null;
      const identity = yield* identify(text);
      if (identity === undefined) {
        return yield* poolError("Could not tell which Antigravity account is in use.");
      }
      return identity.id;
    }).pipe(
      Effect.mapError((cause) =>
        cause._tag === "AntigravityAccountPoolError"
          ? cause
          : poolError("Could not tell which Antigravity account is in use.", cause),
      ),
    ),
  );

  const replacesCurrent: AntigravityAccountPool["replacesCurrent"] = (token) =>
    synchronized(
      Effect.gen(function* () {
        const added = yield* identify(token);
        if (added === undefined) return false;
        const current = yield* currentIdentity;
        return current === undefined || current.id === added.id;
      }).pipe(Effect.orElseSucceed(() => true)),
    );

  const add: AntigravityAccountPool["add"] = (token, options) =>
    synchronized(
      Effect.gen(function* () {
        const added = yield* identify(token);
        if (added === undefined) {
          return yield* poolError(
            "Antigravity did not leave a usable sign-in. Start sign-in again.",
          );
        }
        const captured = yield* captureCurrent(yield* readState);
        const order = captured.state.order.includes(added.id)
          ? captured.state.order
          : [...captured.state.order, added.id];
        yield* writeAtomic(slotPath(added.id), token);
        // The account signed in again, so whatever failed reading it before is moot.
        yield* forgetProbe(added.id);
        if (
          options?.makeCurrent === true ||
          captured.current === undefined ||
          captured.current.id === added.id
        ) {
          yield* install(added.id);
          yield* writeState(yield* withCurrent({ ...captured.state, order }, added.id));
          return { id: added.id, email: added.email, switched: true };
        }
        yield* writeState({ ...captured.state, order });
        return { id: added.id, email: added.email, switched: false };
      }),
    );

  const reorder: AntigravityAccountPool["reorder"] = (ids) =>
    synchronized(
      Effect.gen(function* () {
        const captured = yield* captureCurrent(yield* readState);
        const saved = captured.state.order;
        if (
          ids.length !== saved.length ||
          new Set(ids).size !== ids.length ||
          !ids.every((id) => saved.includes(id))
        ) {
          return yield* poolError(
            "The saved Antigravity accounts changed. Reload the list and try again.",
          );
        }
        yield* writeState({ ...captured.state, order: [...ids] });
      }),
    );

  const select: AntigravityAccountPool["select"] = (id) =>
    synchronized(
      Effect.gen(function* () {
        if (!ACCOUNT_ID.test(id)) return yield* poolError("Unknown Antigravity account.");
        const captured = yield* captureCurrent(yield* readState);
        if (!captured.state.order.includes(id)) {
          return yield* poolError("Unknown Antigravity account.");
        }
        yield* install(id);
        yield* writeState(yield* withCurrent(captured.state, id));
      }),
    );

  const remove: AntigravityAccountPool["remove"] = (id) =>
    synchronized(
      Effect.gen(function* () {
        if (!ACCOUNT_ID.test(id)) return yield* poolError("Unknown Antigravity account.");
        const now = yield* Clock.currentTimeMillis;
        const captured = yield* captureCurrent(yield* readState);
        const state = captured.state;
        if (!state.order.includes(id)) return yield* poolError("Unknown Antigravity account.");
        const remaining = state.order.filter((entry) => entry !== id);
        const base = pruned({ ...state, order: remaining }, now);
        if (captured.current?.id === id) {
          // The account in use goes: an account with quota takes over, then any other, else signed out.
          const next =
            nextUsable(state, id, now) ?? remaining[state.order.indexOf(id) % remaining.length];
          if (next === undefined) {
            yield* fs
              .remove(currentPath, { force: true })
              .pipe(Effect.mapError((cause) => poolError("Could not remove the account.", cause)));
            yield* writeState(yield* withCurrent(base, null));
          } else {
            yield* install(next);
            yield* writeState(yield* withCurrent(base, next));
          }
        } else {
          yield* writeState(base);
        }
        readings.delete(id);
        plans.delete(id);
        probeStatus.delete(id);
        yield* fs
          .remove(slotDirectory(id), { recursive: true, force: true })
          .pipe(Effect.mapError((cause) => poolError("Could not remove the account.", cause)));
      }),
    );

  const markExhausted: AntigravityAccountPool["markExhausted"] = (resetAt, promptSentAt) =>
    synchronized(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const captured = yield* captureCurrent(yield* readState);
        const current = captured.current;
        if (current === undefined) return { _tag: "NoAccount" } as const;
        const until = resetAt !== undefined && resetAt > now ? resetAt : now + DEFAULT_EXHAUSTED_MS;
        // Several threads share the instance: one that failed on the old account must not mark
        // the account another thread has just switched to.
        const movedOn =
          promptSentAt !== undefined &&
          captured.state.currentSince !== undefined &&
          captured.state.currentSince > promptSentAt;
        const state = pruned(
          movedOn
            ? captured.state
            : {
                ...captured.state,
                exhaustedUntil: { ...captured.state.exhaustedUntil, [current.id]: until },
              },
          now,
        );
        yield* writeState(state);
        if (movedOn && exhaustedAt(state, current.id, now) === null) {
          return { _tag: "Moved", to: { email: current.email } } as const;
        }
        const next = nextUsable(state, current.id, now);
        if (next === undefined) {
          const earliest = Math.min(
            ...state.order.map((id) => exhaustedAt(state, id, now) ?? Number.POSITIVE_INFINITY),
          );
          return {
            _tag: "AllExhausted",
            earliestResetAt: Number.isFinite(earliest) ? earliest : until,
          } as const;
        }
        return {
          _tag: "Rotate",
          from: { email: current.email, resetAt: exhaustedAt(state, current.id, now) ?? until },
          to: { email: (yield* slotIdentity(next))?.email ?? null },
        } as const;
      }).pipe(Effect.orElseSucceed((): AntigravityRotationPlan => ({ _tag: "NoAccount" }))),
    );

  /** Records that the account in use has to sign in again, as its live read said. */
  const recordSignInRequired = Effect.fnUntraced(function* (id: string, at: number) {
    const previous = yield* probeStatusOf(id);
    // A reused reading is the same answer, not another failure.
    if (previous.failure?.reason === "expired" && previous.failure.at === at) return;
    yield* rememberProbe(id, {
      lastAttemptAt: at,
      failures: previous.failures + 1,
      failure: { at, reason: "expired" },
    });
  });

  const observeUsage = Effect.fn("AntigravityAccountPool.observeUsage")(function* <
    L extends ServerProviderUsageLimits & { readonly signInRequired?: true },
    E,
    R,
  >(read: Effect.Effect<L, E, R>) {
    const before = yield* currentIdentity.pipe(Effect.orElseSucceed(() => undefined));
    const limits = yield* read;
    if (before !== undefined && limits.signInRequired === true) {
      yield* synchronized(
        Effect.gen(function* () {
          if ((yield* currentIdentity)?.id !== before.id) return;
          const readAt = Date.parse(limits.checkedAt);
          yield* recordSignInRequired(before.id, readAt);
        }),
      ).pipe(Effect.ignore);
    }
    if (before === undefined || limits.unavailable !== undefined || limits.windows.length === 0) {
      return withoutPlan(limits) as L;
    }
    // The read takes seconds; a switch in between means it may describe the account left behind.
    yield* synchronized(
      Effect.gen(function* () {
        const now = yield* currentIdentity;
        if (now?.id !== before.id) return;
        const remembered = keepingKnownPlan(limits, yield* usageOf(before.id));
        yield* writeAtomic(usagePath(before.id), `${encodeUsage(remembered)}\n`);
        readings.set(before.id, remembered);
        if ((yield* probeStatusOf(before.id)).failure !== null) yield* forgetProbe(before.id);
      }),
    ).pipe(Effect.ignore);
    return withoutPlan(limits) as L;
  });

  /** Whether `id` may be read in the background right now. Call under the lock. */
  const probeEligible = Effect.fnUntraced(function* (id: string) {
    if (!ACCOUNT_ID.test(id)) return false;
    const state = yield* readState;
    const current = yield* currentIdentity;
    return current !== undefined && current.id !== id && state.order.includes(id);
  });

  const recordSession: AntigravityAccountPool["recordSession"] = (accountId, plan) =>
    synchronized(
      Effect.gen(function* () {
        if (!ACCOUNT_ID.test(accountId)) return;
        const current = yield* currentIdentity;
        if (
          current?.id !== accountId &&
          (!(yield* readState).order.includes(accountId) ||
            (yield* slotIdentity(accountId))?.id !== accountId)
        ) {
          return;
        }
        if ((yield* probeStatusOf(accountId)).failure?.reason === "expired") {
          yield* forgetProbe(accountId);
        }
        if (plan === undefined) return;
        const seen = { plan, checkedAt: yield* Clock.currentTimeMillis };
        yield* writeAtomic(planPath(accountId), `${encodePlanFile(seen)}\n`);
        plans.set(accountId, seen);
      }).pipe(Effect.ignore),
    );

  const beginProbe: AntigravityAccountPool["beginProbe"] = (id) =>
    synchronized(
      Effect.gen(function* () {
        if (lent.has(id) || !(yield* probeEligible(id))) return undefined;
        const token = yield* readText(slotPath(id));
        if (token === undefined || (yield* identify(token))?.id !== id) return undefined;
        const lease = { id, token } satisfies AntigravityProbeLease;
        lent.set(id, lease);
        return lease;
      }).pipe(Effect.orElseSucceed((): AntigravityProbeLease | undefined => undefined)),
    );

  /** Gives the lease back, unless it is no longer the one lent for that account. */
  const release = (lease: AntigravityProbeLease) =>
    Effect.sync(() => {
      if (lent.get(lease.id) === lease) lent.delete(lease.id);
    });

  const cancelProbe: AntigravityAccountPool["cancelProbe"] = release;

  const finishProbe: AntigravityAccountPool["finishProbe"] = (lease, outcome) =>
    synchronized(
      Effect.gen(function* () {
        const { id } = lease;
        yield* release(lease);
        const now = yield* Clock.currentTimeMillis;
        const previous = yield* probeStatusOf(id);
        const failed = Effect.fnUntraced(function* (reason: AntigravityProbeFailureReason) {
          yield* rememberProbe(id, {
            lastAttemptAt: now,
            failures: previous.failures + 1,
            failure: { at: now, reason },
          });
          return "failed" as const;
        });
        // A switch, removal or sign-out meanwhile means the answer may belong to an account that is
        // no longer where it was: nothing is written.
        const stillThere =
          (yield* probeEligible(id)) && (yield* readText(slotPath(id))) === lease.token;
        if (!stillThere) return "discarded" as const;
        if (outcome._tag === "Failed") return yield* failed(outcome.reason);
        // The renewed token must still be this account's, or it would land in the wrong slot.
        if ((yield* identify(outcome.token))?.id !== id) return yield* failed("failed");
        if (outcome.token !== lease.token) yield* writeAtomic(slotPath(id), outcome.token);
        if (outcome._tag === "Renewed") return yield* failed(outcome.reason);
        const earlier = yield* usageOf(id);
        const state = yield* readState;
        const mark = state.exhaustedUntil[id];
        const marked = mark !== undefined && mark > now;
        const back = antigravityQuotaIsBack(earlier, outcome.limits);
        // While the account is marked spent, a window the new reading lacks keeps its last value, so a
        // later partial reading is still compared with everything the account had.
        const limits = keepingKnownPlan(
          marked && !back && earlier !== null
            ? withKnownWindows(outcome.limits, earlier)
            : outcome.limits,
          earlier,
        );
        yield* writeAtomic(usagePath(id), `${encodeUsage(limits)}\n`);
        readings.set(id, limits);
        yield* rememberProbe(id, { lastAttemptAt: now, failures: 0, failure: null });
        if (marked && back) {
          const { [id]: _spent, ...rest } = state.exhaustedUntil;
          yield* writeState({ ...state, exhaustedUntil: rest });
        }
        return "saved" as const;
      }).pipe(Effect.catch(() => release(lease).pipe(Effect.as("failed" as const)))),
    ).pipe(
      // A half-finished write-back is worse than one that finishes after the caller gave up.
      Effect.uninterruptible,
    );

  const clear: AntigravityAccountPool["clear"] = synchronized(
    Effect.gen(function* () {
      readings.clear();
      plans.clear();
      probeStatus.clear();
      yield* fs.remove(accountsDirectory, { recursive: true, force: true });
      yield* fs.remove(currentPath, { force: true });
    }).pipe(Effect.mapError((cause) => poolError("Could not remove the saved accounts.", cause))),
  );

  const ensureAvailable: AntigravityAccountPool["ensureAvailable"] = ({ rotate }) =>
    synchronized(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const state = yield* readState;
        const current = yield* currentIdentity;
        if (current === undefined) {
          // A sign-in that never finished left no current file: bring the last account back.
          if (state.currentId !== null && state.order.includes(state.currentId)) {
            return yield* install(state.currentId).pipe(
              Effect.as({ swapped: true }),
              Effect.orElseSucceed(() => ({ swapped: false })),
            );
          }
          return { swapped: false };
        }
        if (!rotate || exhaustedAt(state, current.id, now) === null) return { swapped: false };
        const captured = yield* captureCurrent(state);
        const next = nextUsable(captured.state, current.id, now);
        if (next === undefined) return { swapped: false };
        yield* install(next);
        yield* writeState(pruned(yield* withCurrent(captured.state, next), now));
        return { swapped: true, spent: current.id };
      }),
    );

  return {
    list,
    currentId,
    add,
    replacesCurrent,
    reorder,
    select,
    remove,
    markExhausted,
    observeUsage,
    recordSession,
    beginProbe,
    cancelProbe,
    finishProbe,
    clear,
    ensureAvailable,
  } satisfies AntigravityAccountPool;
});
