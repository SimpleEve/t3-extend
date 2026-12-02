import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { AntigravityExecutable, AntigravityInstallation } from "./AntigravityInstallation.ts";
import { makeAntigravityAcpRuntime } from "./acp/AntigravityAcpSupport.ts";
import { prepareAntigravityProfile, type AntigravityAuthConfig } from "./antigravityAuthSupport.ts";
import { buildAntigravityIsolatedSpawnInput } from "./antigravityIsolatedEnvironment.ts";

// fork: what T3 knows about an agy it did not install (a custom path or PATH). Its version is what
// it reports in the ACP `initialize` handshake. A session already reads that and records it here;
// only reading its limits may start it just to ask. T3 never updates it, it only says when a newer
// release exists. This lives outside AntigravityInstallation.ts, which stays as upstream wrote it.

const HANDSHAKE_TIMEOUT = "60 seconds";
/** A handshake that failed is not tried again sooner, except by a refresh the user asked for. */
const FAILED_HANDSHAKE_REUSE_MS = 60 * 60_000;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/u;

export interface AntigravityExternalUpdate {
  readonly executablePath: string;
  readonly source: "override" | "path";
  /** Null while nobody has asked this executable, or when it would not say. */
  readonly version: string | null;
  /** Null when Google's manifest could not be read. */
  readonly latestVersion: string | null;
}

export type AntigravityInstallationReader = Pick<
  AntigravityInstallation["Service"],
  "resolve" | "checkForUpdate" | "state"
>;

interface KnownVersion {
  readonly version: string | null;
  readonly at: number;
  /** Which handshake or session said so, counted up. */
  readonly answer: number;
}

interface SharedAgyState {
  readonly versions: Map<string, KnownVersion>;
  answers: number;
  readonly handshakeGate: Semaphore.Semaphore;
  // The installation marks a manifest check done before it has the answer, so a second caller
  // waits here for the first one's answer instead of seeing none.
  readonly releaseGate: Semaphore.Semaphore;
  readonly turn: Semaphore.Semaphore;
}

// Shared by every Antigravity instance of one server: they hold the same installation service.
const sharedByInstallation = new WeakMap<object, SharedAgyState>();
const sharedState = (installation: object): SharedAgyState => {
  const known = sharedByInstallation.get(installation);
  if (known !== undefined) return known;
  const created: SharedAgyState = {
    versions: new Map(),
    answers: 0,
    handshakeGate: Semaphore.makeUnsafe(1),
    releaseGate: Semaphore.makeUnsafe(1),
    turn: Semaphore.makeUnsafe(1),
  };
  sharedByInstallation.set(installation, created);
  return created;
};

const readableVersion = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed !== undefined && VERSION.test(trimmed) ? trimmed : null;
};

export interface AntigravityExternalAgy {
  /** Records what an executable said when a session started, so no handshake is needed. */
  readonly rememberVersion: (
    executable: AntigravityExecutable,
    version: string,
  ) => Effect.Effect<void>;
  /**
   * The executable's version: its own when T3 installed it, else what was last reported. With
   * `launch`, an executable nobody has asked is started once for the handshake, which opens no
   * session and signs nothing in; `retry` also asks again one that would not answer. Concurrent
   * callers wait for the same handshake. Update checks have no say here.
   */
  readonly version: (
    executable: AntigravityExecutable,
    options: { readonly launch: boolean; readonly retry?: boolean },
  ) => Effect.Effect<string | null>;
  /**
   * Whether a newer release exists than an agy T3 did not install. `null` when update checks are
   * off, the runtime is T3's own, or no agy resolves. Never starts agy.
   */
  readonly externalUpdate: Effect.Effect<AntigravityExternalUpdate | null>;
  /** Runs one agy at a time across every instance: reading limits starts a whole agy each time. */
  readonly oneAtATime: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
}

export const makeAntigravityExternalAgy = Effect.fn("makeAntigravityExternalAgy")(
  function* (input: {
    readonly installation: AntigravityInstallationReader;
    readonly binaryPath: string | undefined;
    /** The instance's process environment; the handshake takes only an allow list from it. */
    readonly environment: NodeJS.ProcessEnv;
    readonly networkProxy?: string | undefined;
    readonly updateChecksEnabled: Effect.Effect<boolean>;
    /** Replaces the handshake in tests. Never fails; `null` means the executable would not say. */
    readonly readVersion?: (executable: AntigravityExecutable) => Effect.Effect<string | null>;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const random = yield* SecureRandom.SecureRandom;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const platform = yield* HostProcess.Platform;
    const shared = sharedState(input.installation);

    const auth: AntigravityAuthConfig = {
      authMethod: "oauth-personal",
      apiKey: "",
      gcpProject: "",
      gcpLocation: "",
      ...(input.networkProxy === undefined ? {} : { networkProxy: input.networkProxy }),
    };

    // The handshake a session opens with. It starts no login, MCP server, or hook, and runs in a
    // throwaway profile that is also its HOME, with AGY_CLI_DISABLE_AUTO_UPDATE as any agy.
    const handshake = Effect.fn("AntigravityExternalAgy.handshake")(
      function* (executable: AntigravityExecutable) {
        const handshakeScope = yield* Effect.scope;
        const profileDirectory = yield* Effect.acquireRelease(
          fs.makeTempDirectory({ prefix: "t3-antigravity-version-" }),
          (directory) =>
            fs.remove(directory, { recursive: true, force: true }).pipe(
              // Windows briefly keeps handles on files of a process that was just stopped.
              Effect.retry({
                times: platform === "win32" ? 40 : 0,
                schedule: Schedule.spaced("250 millis"),
              }),
              Effect.ignore,
            ),
        );
        const profile = yield* prepareAntigravityProfile({
          profileDirectory,
          platform,
          baseEnv: input.environment,
          auth,
          userHome: profileDirectory,
          // A shallow scoped profile cleans up unpacked files within Windows' path limit.
          tempDirectory: profileDirectory,
        });
        const runtime = yield* makeAntigravityAcpRuntime({
          spawn: buildAntigravityIsolatedSpawnInput({
            executablePath: executable.executablePath,
            home: profileDirectory,
            profile,
            baseEnv: input.environment,
            auth,
          }),
          cwd: profileDirectory,
          childProcessSpawner:
            platform === "win32"
              ? ChildProcessSpawner.make(
                  Effect.fnUntraced(function* (command) {
                    const child = yield* spawner.spawn(command);
                    // Stop the whole tree before ACP closes its pipes.
                    yield* Scope.addFinalizer(
                      handshakeScope,
                      child.kill({ forceKillAfter: "1 second" }).pipe(Effect.ignore),
                    );
                    return child;
                  }),
                )
              : spawner,
        });
        const initialized = yield* runtime.initialize();
        return initialized.agentInfo?.version ?? null;
      },
      Effect.scoped,
      Effect.timeout(HANDSHAKE_TIMEOUT),
      Effect.orElseSucceed((): string | null => null),
      Effect.catchDefect(() => Effect.succeed<string | null>(null)),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const readVersion = input.readVersion ?? handshake;
    const learn = Effect.fnUntraced(function* (key: string, version: string | null) {
      shared.answers += 1;
      shared.versions.set(key, {
        version,
        at: yield* Clock.currentTimeMillis,
        answer: shared.answers,
      });
    });

    // An upgrade in place changes the path's target, size or modification time, so it asks again.
    const keyOf = Effect.fnUntraced(function* (executablePath: string) {
      const resolved = yield* fs.realPath(executablePath);
      const info = yield* fs.stat(resolved);
      return [resolved, Option.map(info.mtime, (value) => value.getTime()), Number(info.size)].join(
        "\0",
      );
    }, Effect.option);

    const rememberVersion: AntigravityExternalAgy["rememberVersion"] = Effect.fn(
      "AntigravityExternalAgy.rememberVersion",
    )(function* (executable, version) {
      const readable = readableVersion(version);
      if (executable.source === "managed" || readable === null) return;
      const key = yield* keyOf(executable.executablePath);
      if (Option.isSome(key)) yield* learn(key.value, readable);
    });

    const version: AntigravityExternalAgy["version"] = Effect.fn("AntigravityExternalAgy.version")(
      function* (executable, options) {
        if (executable.version !== null) return executable.version;
        const key = yield* keyOf(executable.executablePath);
        if (Option.isNone(key)) return null;
        const known = (now: number) => {
          const entry = shared.versions.get(key.value);
          if (entry === undefined) return undefined;
          if (entry.version !== null) return entry;
          return !options.retry && now - entry.at < FAILED_HANDSHAKE_REUSE_MS ? entry : undefined;
        };
        const cached = known(yield* Clock.currentTimeMillis);
        if (cached !== undefined) return cached.version;
        if (!options.launch) return null;
        const answeredBefore = shared.answers;
        return yield* shared.handshakeGate.withPermit(
          Effect.gen(function* () {
            // Whoever was ahead in the line may have just asked this very file; that answer is
            // as new as the one this would get, even for a retry.
            const entry = shared.versions.get(key.value);
            if (entry !== undefined && entry.answer > answeredBefore) return entry.version;
            const again = known(yield* Clock.currentTimeMillis);
            if (again !== undefined) return again.version;
            const read = readableVersion(yield* readVersion(executable));
            yield* learn(key.value, read);
            return read;
          }),
        );
      },
    );

    const latestRelease = shared.releaseGate.withPermit(
      input.installation.checkForUpdate.pipe(
        Effect.andThen(input.installation.state),
        Effect.map((state) => state.version),
      ),
    );

    const externalUpdate: AntigravityExternalAgy["externalUpdate"] = Effect.gen(function* () {
      if (!(yield* input.updateChecksEnabled)) return null;
      const executable = yield* input.installation.resolve(input.binaryPath, input.environment);
      if (executable.source === "managed") return null;
      return {
        executablePath: executable.executablePath,
        source: executable.source,
        version: yield* version(executable, { launch: false }),
        latestVersion: yield* latestRelease,
      } satisfies AntigravityExternalUpdate;
    }).pipe(Effect.orElseSucceed((): AntigravityExternalUpdate | null => null));

    return {
      rememberVersion,
      version,
      externalUpdate,
      oneAtATime: (effect) => shared.turn.withPermit(effect),
    } satisfies AntigravityExternalAgy;
  },
);
