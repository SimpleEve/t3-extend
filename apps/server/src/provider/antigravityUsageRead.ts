import type {
  AntigravitySettings,
  AntigravityUsageNoticeCode,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { ANTIGRAVITY_USAGE_MIN_VERSION } from "@t3tools/contracts"; // fork:
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import type { AntigravityExecutable } from "./AntigravityInstallation.ts";
import type { AntigravityProbeFailureReason } from "./antigravityAccountPool.ts";
import { prepareAntigravityProfile, type AntigravityAuthConfig } from "./antigravityAuthSupport.ts";
import {
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS,
  buildAntigravityIsolatedSpawnInput,
} from "./antigravityIsolatedEnvironment.ts";
import { ANTIGRAVITY_USAGE_SUBCOMMAND_MIN_VERSION } from "./antigravityUsageLimits.ts";

// fork: Antigravity's limits come from the agy CLI itself. T3 runs `agy --output-format json -p /usage`
// on a private copy of one account's sign-in and reads what agy prints. It sends no request to Google
// of its own: the only requests are the ones the official agy makes.

export { ANTIGRAVITY_USAGE_MIN_VERSION };
const READ_TIMEOUT = Duration.seconds(45);
/**
 * One account is not read twice inside this, whether the read worked or not; only a refresh the user
 * asked for reads the account in use again sooner.
 */
export const ANTIGRAVITY_USAGE_REUSE_MS = 10 * 60_000;
/** More than agy prints for `/usage` many times over; anything past it is not read. */
const MAX_OUTPUT_CHARS = 1024 * 1024;

const SIGN_IN_FILE = "antigravity-oauth-token";
// What an agy that lacks the `usage` subcommand says to it.
const UNKNOWN_USAGE_SUBCOMMAND = /unexpected argument "usage"/;
const WINDOW_MINS = new Map([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);

/** Why there is no reading. Clients translate the code; the English is for those that cannot. */
const NOTICES = {
  antigravityReadFailed: "Could not read Antigravity limits. Refresh to try again.",
  antigravityNoQuota: "Antigravity did not return usable quota information.",
  antigravityNeedsNewerAgy: `Reading limits needs agy ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer.`,
  antigravityVersionUnknown: `Could not confirm which version this agy is, and reading limits needs agy ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer. Refresh to try again.`,
  antigravityCliLoginUnreadable:
    "Limits are not available while Antigravity uses your agy CLI sign-in on this system. Set Login source to Separate sign-in to see them.",
  antigravitySignedOut: "Sign in with Google to see Antigravity limits.",
  antigravitySignInRequired:
    "This Antigravity sign-in no longer works. Sign in to the account again.",
} as const satisfies Record<AntigravityUsageNoticeCode, string>;

// What agy 1.5.21 prints in print mode when its stored sign-in cannot be used: it asks to sign in
// again and waits 60 seconds, so T3 stops it as soon as it says so. Read from the binary's own
// messages; a revoked sign-in has not been reproduced with a real account.
const SIGN_IN_PROMPT =
  /Authentication required\. Please visit|Waiting for authentication \(|You are not logged into Antigravity|Please sign in to view available models|please sign in|__T3_ANTIGRAVITY_AUTH_URL__/i;
const SIGN_IN_PROMPT_GRACE = Duration.millis(500);
// Google's answer to a revoked or expired refresh token: nothing but a new sign-in helps.
const REVOKED_SIGN_IN = /\binvalid_grant\b/;
// A network that is down also leaves agy unable to sign in, which says nothing about the account.
const NETWORK_TROUBLE =
  /dial tcp|no such host|connection refused|connection reset|network is unreachable|i\/o timeout|TLS handshake|proxyconnect|context deadline exceeded/i;

/** Whether what agy printed means this sign-in needs to be made again. */
export const antigravityOutputNeedsSignIn = (output: string): boolean =>
  REVOKED_SIGN_IN.test(output) || (SIGN_IN_PROMPT.test(output) && !NETWORK_TROUBLE.test(output));

/** A reading with what only the server needs; the provider strips it before publishing. */
export type AntigravityUsageReading = ServerProviderUsageLimits & {
  /**
   * The read could not tell whether the sign-in works (agy would not run, or said nothing usable).
   * The health check then neither signs the account in nor out on the strength of it.
   */
  readonly readInconclusive?: true;
  /** agy said this sign-in no longer works. */
  readonly signInRequired?: true;
};
export const isAntigravityInconclusiveReading = (reading: AntigravityUsageReading): boolean =>
  reading.readInconclusive === true;

/** What a run of agy came to. A `Failed` or `Renewed` may say why, for the reading it becomes. */
export type AntigravityUsageRun =
  | {
      readonly _tag: "Read";
      /** The sign-in as agy left it; it may have renewed it. */
      readonly token: string;
      readonly limits: ServerProviderUsageLimits;
    }
  | {
      readonly _tag: "Renewed";
      readonly token: string;
      readonly reason: AntigravityProbeFailureReason;
      readonly notice?: AntigravityUsageNoticeCode;
    }
  | {
      readonly _tag: "Failed";
      readonly reason: AntigravityProbeFailureReason;
      readonly notice?: AntigravityUsageNoticeCode;
    };

export type AntigravityUsageRunner = (
  token: string,
  /** `retryVersion` asks an agy that would not say its version again, as a manual refresh does. */
  options?: { readonly retryVersion?: boolean },
) => Effect.Effect<AntigravityUsageRun>;

// agy 1.1.11 and later print one JSON object; only `command.data.groups[].buckets[]` is read. The
// `response` text beside it is the same numbers rounded to whole percents.
// A field of an unexpected type reads as missing: one odd bucket must not hide the others.
const Bucket = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.optional(Schema.Unknown),
  window: Schema.optional(Schema.Unknown),
  remaining_fraction: Schema.optional(Schema.Unknown),
  reset_time: Schema.optional(Schema.Unknown),
  description: Schema.optional(Schema.Unknown),
});
const UsageOutput = Schema.Struct({
  command: Schema.Struct({
    data: Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.optional(Schema.Unknown),
          buckets: Schema.optional(Schema.Array(Schema.Unknown)),
        }),
      ),
    }),
  }),
});
const decodeBucket = Schema.decodeUnknownOption(Bucket);
const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
const fraction = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const decodeUsageOutput = Schema.decodeUnknownOption(UsageOutput);

const parseJson = (text: string): unknown => {
  const attempt = (candidate: string): unknown => {
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  };
  const trimmed = text.trim();
  const whole = attempt(trimmed);
  if (whole !== undefined) return whole;
  // A warning line ahead of the object must not hide it.
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  return start >= 0 && end > start ? attempt(trimmed.slice(start, end + 1)) : undefined;
};

const iso = (value: string | undefined): string | undefined => {
  const parsed = value ? DateTime.make(value) : Option.none();
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
};

/** A window nobody has used reports the epoch, or a full window from now; neither is a reset time. */
function resetTimeOf(
  resetTime: string | undefined,
  remainingFraction: number | undefined,
  hasDescription: boolean,
  windowDurationMins: number | undefined,
  requestedAt: number,
): string | undefined {
  const resetsAt = iso(resetTime);
  if (resetsAt === undefined || Date.parse(resetsAt) <= 0) return undefined;
  const untouched =
    remainingFraction === 1 &&
    !hasDescription &&
    windowDurationMins !== undefined &&
    Math.abs(Date.parse(resetsAt) - requestedAt - windowDurationMins * 60_000) <= 60_000;
  return untouched ? undefined : resetsAt;
}

/** The windows of one `/usage` answer, or `undefined` when it is not one. */
export function parseAntigravityUsage(
  stdout: string,
  requestedAt: number,
): ReadonlyArray<ServerProviderUsageWindow> | undefined {
  const decoded = decodeUsageOutput(parseJson(stdout));
  if (Option.isNone(decoded)) return undefined;
  const windows = new Map<string, ServerProviderUsageWindow>();
  for (const group of decoded.value.command.data.groups) {
    const groupName = text(group.name)?.trim();
    for (const candidate of group.buckets ?? []) {
      const decodedBucket = decodeBucket(candidate);
      if (Option.isNone(decodedBucket)) continue;
      const bucket = decodedBucket.value;
      // Argon and Carbon are metered apart from the default Gemini buckets.
      const family = bucket.id.startsWith("gemini-argon-")
        ? groupName || "Gemini Argon"
        : bucket.id.startsWith("gemini-carbon-")
          ? groupName || "Gemini Carbon"
          : bucket.id.startsWith("gemini-")
            ? "Gemini"
            : bucket.id.startsWith("3p-")
              ? "Claude & GPT (shared)"
              : groupName || bucket.id;
      const window = text(bucket.window);
      const weekly = window === "weekly";
      const session = window === "5h";
      const windowDurationMins = WINDOW_MINS.get(window ?? "");
      const remaining = fraction(bucket.remaining_fraction);
      const resetsAt = resetTimeOf(
        text(bucket.reset_time),
        remaining,
        text(bucket.description) !== undefined,
        windowDurationMins,
        requestedAt,
      );
      // The Go side leaves out a zero, so a window that names its reset but no remaining share is
      // spent. Dropping it would let a partial reading look like quota is back.
      if (remaining === undefined && resetsAt === undefined) continue;
      windows.set(bucket.id, {
        id: bucket.id,
        label: `${family} · ${weekly ? "Weekly" : session ? "5-hour" : text(bucket.name)?.trim() || "Quota"}`,
        kind: weekly ? "weekly" : session ? "session" : "other",
        usedPercent:
          remaining === undefined ? 100 : (1 - Math.max(0, Math.min(1, remaining))) * 100,
        ...(resetsAt ? { resetsAt } : {}),
        ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
      });
    }
  }
  return [...windows.values()];
}

/** Whether this agy has the `usage` subcommand; `/usage` in print mode is the way for older ones. */
function antigravityUsageSubcommandSupported(version: string | null | undefined): boolean {
  if (!version || parseSemver(version) === null) return false;
  return compareSemverVersions(version, ANTIGRAVITY_USAGE_SUBCOMMAND_MIN_VERSION) >= 0;
}

/** Whether this agy answers `/usage` without starting a turn. `null` is an agy that has not said. */
export function antigravityUsageVersionSupported(version: string | null | undefined): boolean {
  if (!version || parseSemver(version) === null) return false;
  return compareSemverVersions(version, ANTIGRAVITY_USAGE_MIN_VERSION) >= 0;
}

const TokenIdentity = Schema.Struct({
  id_token_email: Schema.optional(Schema.String),
  token: Schema.optional(Schema.Struct({ refresh_token: Schema.optional(Schema.String) })),
});
const decodeTokenIdentity = Schema.decodeUnknownOption(Schema.fromJsonString(TokenIdentity));

/** Who a sign-in belongs to: its e-mail, else its refresh token. Never changes when agy renews it. */
export const antigravityTokenAccount = (text: string): string | undefined => {
  const decoded = decodeTokenIdentity(text);
  if (Option.isNone(decoded)) return undefined;
  const email = decoded.value.id_token_email?.trim().toLowerCase();
  if (email) return `email\0${email}`;
  const refresh = decoded.value.token?.refresh_token;
  return refresh ? `token\0${refresh}` : undefined;
};

type RunnerServices =
  | FileSystem.FileSystem
  | Path.Path
  | Digest.Digest
  | ChildProcessSpawner.ChildProcessSpawner;

/**
 * Runs `agy --output-format json -p /usage` for one sign-in. The sign-in is copied into a private
 * HOME that is deleted however the run ends (answer, failure, timeout, interruption); agy runs there
 * with an allow-listed environment (see antigravityIsolatedEnvironment.ts), so it can neither see
 * the user's files nor change them.
 */
export const makeAntigravityUsageRunner = Effect.fn("makeAntigravityUsageRunner")(
  function* (input: {
    /** The executable, held (leased) until the read's scope closes. */
    readonly acquireExecutable: Effect.Effect<
      AntigravityExecutable,
      { readonly detail: string },
      Scope.Scope
    >;
    /** What this executable says its version is, starting it once to ask when nobody has. */
    readonly versionOf: (
      executable: AntigravityExecutable,
      options: { readonly launch: boolean; readonly retry?: boolean },
    ) => Effect.Effect<string | null>;
    readonly baseEnv: NodeJS.ProcessEnv;
    readonly auth: AntigravityAuthConfig;
    /** Where the private homes go; the driver clears it at start, so a crash leaves nothing. */
    readonly tempRoot: string;
    /** How long agy may run. Preparing the private home is not counted. */
    readonly timeout?: Duration.Duration;
  }) {
    const readTimeout = input.timeout ?? READ_TIMEOUT;
    const context = yield* Effect.context<RunnerServices>();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const digest = yield* Digest.Digest;
    const platform = yield* HostProcess.Platform;

    // Windows briefly keeps handles on files of a process that was just stopped.
    const removeQuietly = (target: string) =>
      fs.remove(target, { recursive: true, force: true }).pipe(
        Effect.retry({
          times: platform === "win32" ? 40 : 0,
          schedule: Schedule.spaced("250 millis"),
        }),
        Effect.ignore,
      );
    const failed = (
      reason: AntigravityProbeFailureReason,
      notice?: AntigravityUsageNoticeCode,
    ): Extract<AntigravityUsageRun, { _tag: "Failed" }> => ({
      _tag: "Failed",
      reason,
      ...(notice === undefined ? {} : { notice }),
    });

    const fingerprintOf = (token: string) => {
      const account = antigravityTokenAccount(token);
      return account === undefined
        ? Effect.undefined
        : digest
            .digest(Digest.sha256, new TextEncoder().encode(`antigravity-account\0${account}`))
            .pipe(
              Effect.map((bytes) =>
                Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""),
              ),
              Effect.orElseSucceed(() => undefined),
            );
    };

    const run = Effect.fn("AntigravityUsageRunner.run")(function* (
      token: string,
      retryVersion: boolean,
    ) {
      const executable = yield* input.acquireExecutable.pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.orElseSucceed(() => ({ ok: false as const })),
      );
      if (!executable.ok) return failed("unavailable");
      // Checked before the token is copied anywhere: an agy that would bill `/usage` never sees it.
      const version = yield* input.versionOf(executable.value, {
        launch: true,
        retry: retryVersion,
      });
      if (!antigravityUsageVersionSupported(version)) {
        return failed(
          "unavailable",
          version ? "antigravityNeedsNewerAgy" : "antigravityVersionUnknown",
        );
      }
      const attempt = Effect.gen(function* () {
        yield* fs.makeDirectory(input.tempRoot, { recursive: true, mode: 0o700 });
        const home = yield* Effect.acquireRelease(
          fs.makeTempDirectory({ directory: input.tempRoot, prefix: "usage-" }),
          removeQuietly,
        );
        const geminiHome = path.join(home, ".gemini");
        const signInPath = path.join(geminiHome, "antigravity-cli", SIGN_IN_FILE);
        yield* fs.makeDirectory(path.dirname(signInPath), { recursive: true, mode: 0o700 });
        // Removed on its own, before the directory: a file agy still holds open elsewhere in the
        // home must not keep the sign-in on disk.
        yield* Effect.addFinalizer(() => removeQuietly(signInPath));
        yield* fs.writeFileString(signInPath, token, { mode: 0o600 });
        yield* fs.chmod(signInPath, 0o600).pipe(Effect.ignore);
        const profile = yield* prepareAntigravityProfile({
          profileDirectory: geminiHome,
          baseEnv: input.baseEnv,
          auth: input.auth,
          // Nothing of the user's own `~/.gemini` is linked in.
          userHome: home,
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        const spawn = buildAntigravityIsolatedSpawnInput({
          executablePath: executable.value.executablePath,
          home,
          profile,
          baseEnv: input.baseEnv,
          auth: input.auth,
        });
        const requestedAt = yield* Clock.currentTimeMillis;
        // What agy printed, kept in memory only and never logged: it can name the account.
        const printed = { stdout: "", stderr: "" };
        // Leaving this scope stops agy, whether it answered or the read was cut short.
        const runAgy = Effect.fn("AntigravityUsageRunner.runAgy")(
          function* (args: ReadonlyArray<string>) {
            printed.stdout = "";
            printed.stderr = "";
            const scope = yield* Effect.scope;
            const child = yield* spawner.spawn(
              ChildProcess.make(spawn.command, [...args], {
                cwd: spawn.cwd,
                env: spawn.env,
                extendEnv: false,
                stdin: "ignore",
                killSignal: "SIGKILL",
              }),
            );
            // Stop the whole tree while the launcher still names it; Windows cannot find the
            // language server agy started once the launcher has exited.
            if (platform === "win32") {
              yield* Scope.addFinalizer(
                scope,
                child.kill({ forceKillAfter: "1 second" }).pipe(Effect.ignore),
              );
            }
            const asked = yield* Deferred.make<void>();
            let promptSeen = false;
            const collect = (stream: typeof child.stdout, kind: keyof typeof printed) =>
              stream.pipe(
                Stream.decodeText(),
                Stream.runForEach((chunk) => {
                  if (printed[kind].length < MAX_OUTPUT_CHARS) {
                    printed[kind] = (printed[kind] + chunk).slice(0, MAX_OUTPUT_CHARS);
                  }
                  const seen = `${printed.stdout}\n${printed.stderr}`;
                  if (
                    promptSeen ||
                    !SIGN_IN_PROMPT.test(seen) ||
                    !antigravityOutputNeedsSignIn(seen)
                  ) {
                    return Effect.void;
                  }
                  promptSeen = true;
                  // The network error that explains the prompt may still be on its way on the other
                  // stream; the verdict below judges both once it has had a moment to arrive.
                  return Effect.sleep(SIGN_IN_PROMPT_GRACE).pipe(
                    Effect.andThen(Deferred.succeed(asked, undefined)),
                    Effect.forkIn(scope),
                    Effect.asVoid,
                  );
                }),
              );
            const finished = Effect.all(
              [collect(child.stdout, "stdout"), collect(child.stderr, "stderr")],
              { concurrency: 2, discard: true },
            ).pipe(Effect.andThen(child.exitCode));
            // A prompt to sign in ends the read at once instead of after agy's own minute of waiting.
            return yield* Effect.raceFirst(
              finished.pipe(Effect.map((exitCode) => Option.some(Number(exitCode)))),
              Deferred.await(asked).pipe(Effect.as(Option.none<number>())),
            );
          },
          Effect.scoped,
          Effect.timeoutOption(readTimeout),
        );
        // agy 1.5.22 answers `agy usage --json`; older ones only `/usage` in print mode. An
        // executable whose version was not known to be new enough says so by rejecting the word.
        const subcommand = antigravityUsageSubcommandSupported(version);
        let output = yield* runAgy(
          subcommand ? ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS : ANTIGRAVITY_USAGE_ARGS,
        );
        if (subcommand && UNKNOWN_USAGE_SUBCOMMAND.test(printed.stderr)) {
          output = yield* runAgy(ANTIGRAVITY_USAGE_ARGS);
        }
        const exitCode = Option.flatten(output);
        const renewed = yield* fs
          .readFileString(signInPath)
          .pipe(Effect.orElseSucceed(() => token));
        const windows =
          Option.getOrUndefined(exitCode) === 0
            ? parseAntigravityUsage(printed.stdout, requestedAt)
            : undefined;
        if (windows !== undefined && windows.length > 0) {
          const credentialFingerprint = yield* fingerprintOf(renewed);
          const checkedAt = DateTime.formatIso(yield* DateTime.now);
          return {
            _tag: "Read",
            token: renewed,
            limits: {
              ...makeUsageLimits({ checkedAt, windows }),
              ...(credentialFingerprint ? { credentialFingerprint } : {}),
            },
          } as const;
        }
        if (antigravityOutputNeedsSignIn(`${printed.stdout}\n${printed.stderr}`)) {
          return failed("expired", "antigravitySignInRequired");
        }
        if (Option.isNone(output)) return failed("timeout", "antigravityReadFailed");
        const notice =
          windows === undefined ? "antigravityReadFailed" : ("antigravityNoQuota" as const);
        return renewed === token
          ? failed("failed", notice)
          : ({ _tag: "Renewed", token: renewed, reason: "failed", notice } as const);
      }).pipe(Effect.scoped);
      return yield* attempt;
    });

    const runner: AntigravityUsageRunner = (token, options) =>
      run(token, options?.retryVersion === true).pipe(
        Effect.scoped,
        Effect.orElseSucceed((): AntigravityUsageRun => failed("failed", "antigravityReadFailed")),
        Effect.catchDefect((): Effect.Effect<AntigravityUsageRun> =>
          Effect.succeed(failed("failed", "antigravityReadFailed")),
        ),
        Effect.provide(context),
      );
    return runner;
  },
);

export interface AntigravityCurrentUsage {
  /** The account in use. `force` skips the reuse window, as a manual refresh does. */
  readonly probe: (input: { readonly force: boolean }) => Effect.Effect<AntigravityUsageReading>;
  /** Forgets what was read: a different account is in use, or none. */
  readonly clear: Effect.Effect<void>;
}

/**
 * Reads the account in use: the sign-in file agy itself runs on. Only the Usage page and a manual
 * refresh ask. A reading is reused for ten minutes, one that failed too; a refresh reads again.
 */
export const makeAntigravityCurrentUsage = Effect.fn("makeAntigravityCurrentUsage")(
  function* (input: {
    readonly profileDirectory: string;
    readonly authMethod: AntigravitySettings["authMethod"];
    /** The sign-in is the agy CLI's own, in a keyring T3 does not open. */
    readonly sharedLogin: boolean;
    readonly run: AntigravityUsageRunner;
    /** Holds every read behind any other agy that is reading limits. */
    readonly oneAtATime?: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const signInPath = path.join(input.profileDirectory, "antigravity-acp", SIGN_IN_FILE);
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const writeLock = yield* Semaphore.make(1);
    const oneAtATime = input.oneAtATime ?? (<A, E, R>(effect: Effect.Effect<A, E, R>) => effect);
    let remembered:
      | { readonly account: string; readonly at: number; readonly reading: AntigravityUsageReading }
      | undefined;
    let generation = 0;

    const unavailable = (
      checkedAt: string,
      reason: "unsupported" | "probeFailed",
      code?: AntigravityUsageNoticeCode,
    ): AntigravityUsageReading => ({
      ...makeUnavailableUsageLimits({ checkedAt, reason }),
      unavailable: code === undefined ? { reason } : { reason, message: NOTICES[code], code },
    });

    /** What the cache has for this sign-in, still young enough to answer with. */
    const reusable = (account: string | undefined, now: number) =>
      remembered !== undefined &&
      remembered.account === account &&
      now >= remembered.at &&
      now - remembered.at < ANTIGRAVITY_USAGE_REUSE_MS
        ? remembered.reading
        : undefined;

    /** Either an answer that needs no agy, or the sign-in to read with one. */
    const prepare = Effect.fnUntraced(function* (force: boolean) {
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
        return { answer: unavailable(checkedAt, "unsupported") };
      }
      if (input.sharedLogin) {
        remembered = undefined;
        return {
          answer: unavailable(checkedAt, "unsupported", "antigravityCliLoginUnreadable"),
        };
      }
      const token = yield* fs.readFileString(signInPath).pipe(Effect.option);
      if (Option.isNone(token)) {
        remembered = undefined;
        return { answer: unavailable(checkedAt, "unsupported", "antigravitySignedOut") };
      }
      const account = antigravityTokenAccount(token.value);
      const cached = force ? undefined : reusable(account, yield* Clock.currentTimeMillis);
      return cached === undefined ? { token: token.value, account } : { answer: cached };
    });

    const readLive = Effect.fn("AntigravityCurrentUsage.read")(function* (force: boolean) {
      // Judged again once it is this read's turn: whoever was ahead may have read this account.
      const prepared = yield* prepare(force);
      if (prepared.answer !== undefined) return prepared.answer;
      const { token, account } = prepared;
      const startedGeneration = generation;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const result = yield* input.run(token, { retryVersion: force });
      const reading: AntigravityUsageReading =
        result._tag === "Read"
          ? result.limits
          : result.reason === "expired"
            ? {
                // "unsupported" clears the bars: numbers from before would hide that it is dead.
                ...unavailable(checkedAt, "unsupported", "antigravitySignInRequired"),
                signInRequired: true,
              }
            : {
                ...unavailable(checkedAt, "probeFailed", result.notice ?? "antigravityReadFailed"),
                readInconclusive: true,
              };
      // agy may have renewed the sign-in on its copy. It is kept only while the file still holds
      // what was copied (a running agy that renewed it meanwhile has the newer one), and only when
      // it is still this account's, so nothing else can ever replace the sign-in agy runs on.
      if (
        result._tag !== "Failed" &&
        result.token !== token &&
        account !== undefined &&
        antigravityTokenAccount(result.token) === account
      ) {
        yield* writeLock
          .withPermits(1)(
            Effect.gen(function* () {
              const current = yield* fs.readFileString(signInPath).pipe(Effect.option);
              if (Option.isSome(current) && current.value === token) {
                yield* writeFileStringAtomically({ filePath: signInPath, contents: result.token });
              }
            }),
          )
          .pipe(Effect.provide(context), Effect.ignore);
      }
      // A read that never started agy says nothing worth keeping.
      const cacheable = result._tag !== "Failed" || result.reason !== "unavailable";
      if (generation === startedGeneration) {
        remembered =
          account !== undefined && cacheable
            ? { account, at: yield* Clock.currentTimeMillis, reading }
            : undefined;
      }
      return reading;
    });

    return {
      probe: ({ force }) =>
        prepare(force).pipe(
          Effect.flatMap((prepared) =>
            prepared.answer !== undefined
              ? Effect.succeed(prepared.answer)
              : oneAtATime(readLive(force)),
          ),
        ),
      clear: Effect.sync(() => {
        remembered = undefined;
        generation++;
      }),
    } satisfies AntigravityCurrentUsage;
  },
);
