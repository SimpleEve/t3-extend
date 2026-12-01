import type {
  AntigravitySettings,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Semaphore from "effect/Semaphore";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import type { AntigravityProbeFailureReason } from "./antigravityAccountPool.ts";
import {
  buildAntigravityPrintSpawnInput,
  prepareAntigravityProfile,
  type AntigravityAuthConfig,
} from "./antigravityAuthSupport.ts";

// fork: Antigravity's limits come from the agy CLI itself. T3 runs `agy --output-format json -p /usage`
// on a private copy of one account's sign-in and reads what agy prints. It sends no request to Google
// of its own: the only requests are the ones the official agy makes.

/** Older agy builds take `/usage` for a prompt and bill it. */
export const ANTIGRAVITY_USAGE_MIN_VERSION = "1.1.11";
const READ_TIMEOUT = Duration.seconds(30);
/** One account is not read twice inside this, whoever asks; only the account in use can be forced. */
export const ANTIGRAVITY_USAGE_REUSE_MS = 10 * 60_000;
/** A read that went wrong after agy started is not repeated by an automatic one this soon. */
const FAILED_READ_REUSE_MS = 5 * 60_000;

const SIGN_IN_FILE = "antigravity-oauth-token";
const WINDOW_MINS = new Map([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);

const COULD_NOT_READ = "Could not read Antigravity limits. Refresh provider status to retry.";
const NO_QUOTA = "Antigravity did not return usable quota information.";
const NEEDS_NEWER_AGY = `Reading limits needs agy ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer.`;
const VERSION_UNKNOWN = `Reading limits needs agy ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer, and this agy has not reported its version yet. Start an Antigravity session, then refresh.`;
const CLI_UNREADABLE =
  "Limits are not available while Antigravity uses your agy CLI sign-in on this system. Set Login source to Separate sign-in to see them.";
const SIGNED_OUT = "Sign in with Google to see Antigravity limits.";

/** A reading with what only the server needs; the provider strips it before publishing. */
export type AntigravityUsageReading = ServerProviderUsageLimits & {
  /**
   * The read could not tell whether the sign-in works (agy would not run, or said nothing usable).
   * The health check then neither signs the account in nor out on the strength of it.
   */
  readonly readInconclusive?: true;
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
      readonly message?: string;
    }
  | {
      readonly _tag: "Failed";
      readonly reason: AntigravityProbeFailureReason;
      readonly message?: string;
    };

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
 * with the environment T3 gives every agy, so it can neither see the profile nor change it.
 */
export const makeAntigravityUsageRunner = Effect.fn("makeAntigravityUsageRunner")(
  function* (input: {
    /** The executable, held (leased) until the read's scope closes. */
    readonly acquireExecutable: Effect.Effect<
      { readonly executablePath: string; readonly version?: string | null },
      { readonly detail: string },
      Scope.Scope
    >;
    /** The version the instance learned from a session, for an agy that does not say its own. */
    readonly knownVersion?: Effect.Effect<string | null | undefined>;
    readonly baseEnv: NodeJS.ProcessEnv;
    readonly auth: AntigravityAuthConfig;
    readonly userHome: string;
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

    const removeQuietly = (directory: string) =>
      fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore);
    const failed = (
      reason: AntigravityProbeFailureReason,
      message?: string,
    ): Extract<AntigravityUsageRun, { _tag: "Failed" }> => ({
      _tag: "Failed",
      reason,
      ...(message === undefined ? {} : { message }),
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

    const run = Effect.fn("AntigravityUsageRunner.run")(function* (token: string) {
      const executable = yield* input.acquireExecutable.pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.orElseSucceed(() => ({ ok: false as const })),
      );
      if (!executable.ok) return failed("unavailable");
      // Checked before the token is copied anywhere: an agy that would bill `/usage` never sees it.
      const version =
        executable.value.version ?? (yield* input.knownVersion ?? Effect.succeed(null));
      if (!antigravityUsageVersionSupported(version)) {
        return failed("unavailable", version ? NEEDS_NEWER_AGY : VERSION_UNKNOWN);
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
        yield* fs.writeFileString(signInPath, token, { mode: 0o600 });
        yield* fs.chmod(signInPath, 0o600).pipe(Effect.ignore);
        const profile = yield* prepareAntigravityProfile({
          profileDirectory: geminiHome,
          baseEnv: input.baseEnv,
          auth: input.auth,
          userHome: input.userHome,
          tempDirectory: path.join(home, "tmp"),
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        const runtimeTemp = yield* fs.makeTempDirectory({
          directory: profile.tempDirectory,
          prefix: "run-",
        });
        const spawn = buildAntigravityPrintSpawnInput({
          executablePath: executable.value.executablePath,
          home,
          profile,
          baseEnv: input.baseEnv,
          auth: input.auth,
          runtimeTempDirectory: runtimeTemp,
        });
        const requestedAt = yield* Clock.currentTimeMillis;
        // Leaving this scope stops agy, whether it answered or the read was cut short.
        const output = yield* Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make(spawn.command, [...spawn.args], {
              cwd: spawn.cwd,
              env: spawn.env,
              extendEnv: false,
              stdin: "ignore",
              stderr: "ignore",
              killSignal: "SIGKILL",
            }),
          );
          const stdout = yield* child.stdout.pipe(
            Stream.decodeText(),
            Stream.take(512),
            Stream.mkString,
          );
          return { stdout, exitCode: yield* child.exitCode };
        }).pipe(Effect.scoped, Effect.timeoutOption(readTimeout));
        if (Option.isNone(output)) return failed("timeout", COULD_NOT_READ);
        const renewed = yield* fs
          .readFileString(signInPath)
          .pipe(Effect.orElseSucceed(() => token));
        const windows =
          output.value.exitCode === 0
            ? parseAntigravityUsage(output.value.stdout, requestedAt)
            : undefined;
        if (windows === undefined || windows.length === 0) {
          const message = windows === undefined ? COULD_NOT_READ : NO_QUOTA;
          return renewed === token
            ? failed("failed", message)
            : ({ _tag: "Renewed", token: renewed, reason: "failed", message } as const);
        }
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
      }).pipe(Effect.scoped);
      return yield* attempt;
    });

    return (token: string): Effect.Effect<AntigravityUsageRun> =>
      run(token).pipe(
        Effect.scoped,
        Effect.orElseSucceed((): AntigravityUsageRun => failed("failed", COULD_NOT_READ)),
        Effect.catchDefect((): Effect.Effect<AntigravityUsageRun> =>
          Effect.succeed(failed("failed", COULD_NOT_READ)),
        ),
        Effect.provide(context),
      );
  },
);

export interface AntigravityCurrentUsage {
  /** The account in use. `force` skips the reuse window, as a manual refresh does. */
  readonly probe: (input: { readonly force: boolean }) => Effect.Effect<AntigravityUsageReading>;
  /** Forgets what was read: a different account is in use, or none. */
  readonly clear: Effect.Effect<void>;
}

/**
 * Reads the account in use: the sign-in file agy itself runs on. A good reading is reused for ten
 * minutes, a failed one for five, so health checks and session starts do not each start agy.
 */
export const makeAntigravityCurrentUsage = Effect.fn("makeAntigravityCurrentUsage")(
  function* (input: {
    readonly profileDirectory: string;
    readonly authMethod: AntigravitySettings["authMethod"];
    /** The sign-in is the agy CLI's own, in a keyring T3 does not open. */
    readonly sharedLogin: boolean;
    readonly run: (token: string) => Effect.Effect<AntigravityUsageRun>;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const signInPath = path.join(input.profileDirectory, "antigravity-acp", SIGN_IN_FILE);
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const writeLock = yield* Semaphore.make(1);
    let remembered:
      | { readonly account: string; readonly at: number; readonly reading: AntigravityUsageReading }
      | undefined;
    let generation = 0;

    const unavailable = (
      checkedAt: string,
      reason: "unsupported" | "probeFailed",
      message?: string,
      inconclusive = false,
    ): AntigravityUsageReading => ({
      ...makeUnavailableUsageLimits({
        checkedAt,
        reason,
        ...(message === undefined ? {} : { message }),
      }),
      ...(inconclusive ? { readInconclusive: true as const } : {}),
    });

    const read = Effect.fn("AntigravityCurrentUsage.read")(function* (force: boolean) {
      const startedGeneration = generation;
      const now = yield* Clock.currentTimeMillis;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
        return unavailable(checkedAt, "unsupported");
      }
      if (input.sharedLogin) {
        remembered = undefined;
        return unavailable(checkedAt, "unsupported", CLI_UNREADABLE);
      }
      const token = yield* fs.readFileString(signInPath).pipe(Effect.option);
      if (Option.isNone(token)) {
        remembered = undefined;
        return unavailable(checkedAt, "unsupported", SIGNED_OUT);
      }
      const account = antigravityTokenAccount(token.value);
      if (
        !force &&
        remembered !== undefined &&
        remembered.account === account &&
        now >= remembered.at &&
        now - remembered.at <
          (remembered.reading.unavailable === undefined
            ? ANTIGRAVITY_USAGE_REUSE_MS
            : FAILED_READ_REUSE_MS)
      ) {
        return remembered.reading;
      }
      const result = yield* input.run(token.value);
      const reading: AntigravityUsageReading =
        result._tag === "Read"
          ? result.limits
          : unavailable(checkedAt, "probeFailed", result.message ?? COULD_NOT_READ, true);
      // agy may have renewed the sign-in on its copy. It is kept only while the file still holds
      // what was copied: a running agy that renewed it meanwhile has the newer one.
      if (result._tag !== "Failed" && result.token !== token.value) {
        yield* writeLock
          .withPermits(1)(
            Effect.gen(function* () {
              const current = yield* fs.readFileString(signInPath).pipe(Effect.option);
              if (Option.isSome(current) && current.value === token.value) {
                yield* writeFileStringAtomically({ filePath: signInPath, contents: result.token });
              }
            }),
          )
          .pipe(Effect.provide(context), Effect.ignore);
      }
      // A read that failed before agy ran says nothing worth keeping.
      const cacheable =
        reading.unavailable === undefined ||
        result._tag !== "Failed" ||
        result.reason !== "unavailable";
      if (generation === startedGeneration) {
        remembered =
          account !== undefined && cacheable
            ? { account, at: yield* Clock.currentTimeMillis, reading }
            : undefined;
      }
      return reading;
    });

    return {
      probe: ({ force }) => read(force),
      clear: Effect.sync(() => {
        remembered = undefined;
        generation++;
      }),
    } satisfies AntigravityCurrentUsage;
  },
);
