import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  AntigravitySettings,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstallState,
  ProviderSetupError,
  RuntimeMode,
  type ServerProvider,
  settingsSecretLiteral,
} from "@t3tools/contracts";
import {
  createProviderVersionAdvisory,
  homebrewOwnershipFromCommandPath,
  isNixStoreCommandPath,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  normalizeCommandPath,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import type { ProviderMaintenanceManagedAction } from "@t3tools/provider-core/server/maintenance";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  NodeRuntimeUnavailableError,
  nodeRuntimeUnavailableMessage,
  resolveNodeExecutable,
  resolveSelfInvocation,
} from "@t3tools/shared/nodeRuntime";
import * as Clock from "effect/Clock";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AcpErrors from "effect-acp/errors";

import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  isAntigravityTextGenerationAvailable,
  makeAntigravityTextGeneration,
} from "../../textGeneration/AntigravityTextGeneration.ts";
import { makeAntigravityAuth, type AntigravityAuth } from "../AntigravityAuth.ts";
import {
  runSharedLoginCheck,
  SHARED_LOGIN_CHECK_TIMEOUT_MS,
  type SharedLoginOutcome,
} from "../antigravitySharedLoginCheck.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import { isLauncherExecutable } from "../localBinaryProbe.ts";
import { brokenRuntimeError } from "../providerCompatibility.ts";
import * as AntigravityUsage from "./AntigravityUsage.ts";
import {
  ANTIGRAVITY_CLI_LOGIN_SIGN_OUT_MESSAGE,
  antigravityAuthConfigIssue,
  antigravityAuthLabel,
  antigravityAuthUsesBrowser,
  antigravityProfileLoginUsed,
  antigravityProfileTokenExists, // fork:
  buildAntigravityAcpSpawnInput,
  isAntigravitySignInRequiredError,
  markAntigravityProfileLogin,
  prepareAntigravityProfile,
  resolveAntigravityInstanceDirectories,
  resolveAntigravityLoginSource,
  type AntigravityAuthConfig,
} from "../antigravityAuthSupport.ts";
import {
  antigravityModelOptions,
  antigravityServesT3Code,
  antigravitySessionMode,
  legacyAntigravityFamily,
  makeAntigravityAcpRuntime,
  OPEN_MODEL_ACCESS_RELEASE,
  type AntigravityAcpRuntimeInput,
} from "../acp/AntigravityAcpSupport.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import {
  removeAntigravitySessionFiles,
  retireAntigravityRuntimeTempDirs,
} from "../acp/AntigravitySessionFiles.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import {
  makeAntigravityAdapterV2,
  type AntigravityAdapterV2RuntimeInput,
} from "../../orchestration-v2/Adapters/AntigravityAdapterV2.ts";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import { ProviderDriverError } from "../Errors.ts";
import {
  AntigravityProbeIncompatibility,
  makeAntigravityProvider,
} from "../AntigravityProvider.ts";
import {
  makeAntigravityCurrentUsage,
  makeAntigravityUsageRunner,
} from "../antigravityUsageRead.ts"; // fork:
import { antigravityPlanOfSessionMeta } from "../antigravityPlan.ts"; // fork:
import { syncAntigravityGlobalMcp } from "../antigravityGlobalMcp.ts"; // fork:
import { makeAntigravityCatalogFile } from "../antigravityRememberedCatalog.ts"; // fork:
import {
  ANTIGRAVITY_TOKEN_FILE,
  makeAntigravityAccountPool,
  type AntigravityAccountPoolError,
} from "../antigravityAccountPool.ts"; // fork:
import { makeAntigravityAccountProber } from "../antigravityAccountRefresh.ts"; // fork:
import { makeAntigravityExternalAgy } from "../antigravityExternalAgy.ts"; // fork:
import { antigravityNotice, withSetupNotice, withSetupNotices } from "../antigravityNotices.ts"; // fork:
import { antigravityServerAccounts } from "../antigravityAccountRotation.ts"; // fork:
import { antigravityModelQuotaGroup } from "@t3tools/shared/fork/antigravityQuotaGroups"; // fork:
import { makeAntigravityUsageLimitRecovery } from "../antigravityAccountRotation.ts"; // fork:
import { antigravitySelectedModel } from "../antigravityAccountRotation.ts"; // fork:
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import {
  mergeProviderInstanceEnvironment,
  withVendorCliInstallPath,
} from "@t3tools/provider-core/server/instanceEnvironment";
import { DeferringFailedCheck } from "@t3tools/provider-core/server/managedProvider";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { readProviderStatusCache, resolveProviderStatusCachePath } from "../providerStatusCache.ts";
import { discoverAntigravitySkills, resolveAntigravityUserHome } from "./AntigravitySkills.ts";

const DRIVER = ProviderDriverKind.make("antigravity");
const decodeSettings = Schema.decodeSync(AntigravitySettings);
const isNodeRuntimeUnavailableError = Schema.is(NodeRuntimeUnavailableError);
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isProviderSetupError = Schema.is(ProviderSetupError);
const isAcpErrorDetails = Schema.is(Schema.Struct({ details: Schema.String }));
const RememberedRuntimeModes = Schema.fromJsonString(
  Schema.Struct({ authMethod: Schema.String, modes: Schema.Array(RuntimeMode) }),
);
const decodeRememberedRuntimeModes = Schema.decodeUnknownOption(RememberedRuntimeModes);
const encodeRememberedRuntimeModes = Schema.encodeSync(RememberedRuntimeModes);
const REFRESH_FAILED =
  "Could not refresh Antigravity models. The previous model list is unchanged.";
const PYTHON_SOCKS_REQUIRED = "python-socks is required to use a SOCKS proxy";
// fork: an agent start per check would be wasteful, so a signed-out CLI is asked again this often.
const SHARED_SIGN_IN_RECHECK_MS = 5 * 60_000;
// An agent that could not answer is tried again sooner, since nothing is known about the account.
const SHARED_SIGN_IN_RETRY_MS = 60_000;

const INSTALLING_PHASES: ReadonlySet<ProviderInstallState["phase"]> = new Set([
  "downloading",
  "extracting",
  "verifying",
]);

const manualAntigravityMaintenance = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER,
  packageName: null,
});

// fork: T3 does not update an agy it did not install (`antigravityExternalAgy.ts` says when a newer
// one exists): an agy upgraded under T3 has left it signed out before. Upstream offers a one-click
// `agy update` for a standalone PATH install; `true` takes that offer.
const OFFER_PATH_AGY_UPDATE: boolean = false;

// The runner extends the host env, so the key must be present as undefined to be removed.
function antigravityPathUpdateEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: undefined };
  for (const key of [...Object.keys(env), ...Object.keys(process.env)]) {
    if (key.toUpperCase() === "AGY_CLI_DISABLE_AUTO_UPDATE") next[key] = undefined;
  }
  return next;
}

function antigravityPathMaintenanceCapabilities(input: {
  readonly executablePath: string;
  readonly latestVersion: string | null;
  readonly lookupLatestVersion: Effect.Effect<string | null>;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
}): ProviderMaintenanceCapabilities {
  return {
    ...makeProviderMaintenanceCapabilities({
      provider: DRIVER,
      packageName: null,
      updateExecutable: input.executablePath,
      updateArgs: ["update"],
      updateLockKey: `${DRIVER}-path:${normalizeCommandPath(input.executablePath)}`,
      updateCommand: "agy update",
      platform: input.platform,
      env: antigravityPathUpdateEnv(input.env),
      latestVersion: input.latestVersion,
      lookupLatestVersion: input.lookupLatestVersion,
    }),
    latestVersionCacheKey: `${DRIVER}-cli-manifest`,
    requireVerifiedLatestVersion: true,
  };
}

function isAntigravityOfficialStandalonePath(input: {
  readonly realCommandPath: string;
  readonly platform: NodeJS.Platform;
  readonly userHome: string;
  readonly realUserHome: string;
  readonly localAppData: string | null;
  readonly realLocalAppData: string | null;
  readonly path: Pick<Path.Path, "join">;
}): boolean {
  if (input.platform === "win32") {
    const normalizedReal = normalizeCommandPath(input.realCommandPath);
    const roots = [
      input.localAppData,
      input.realLocalAppData,
      ...(input.localAppData === null
        ? [
            input.path.join(input.userHome, "AppData", "Local"),
            input.path.join(input.realUserHome, "AppData", "Local"),
          ]
        : []),
    ].filter((root): root is string => root !== null);
    return roots.some(
      (root) =>
        normalizedReal === normalizeCommandPath(input.path.join(root, "agy", "bin", "agy.exe")),
    );
  }
  return [
    input.path.join(input.userHome, ".local", "bin", "agy"),
    input.path.join(input.realUserHome, ".local", "bin", "agy"),
  ].some((candidate) => input.realCommandPath === candidate);
}

// Prove standalone ownership before offering `agy update`; leave package-managed, wrapped,
// read-only, or non-standard PATH installs manual-only.
const resolveAntigravityPathMaintenance = Effect.fn(
  "AntigravityDriver.resolveAntigravityPathMaintenance",
)(function* (input: {
  readonly executablePath: string;
  readonly latestVersion: string | null;
  readonly lookupLatestVersion: Effect.Effect<string | null>;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly userHome: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}): Effect.fn.Return<ProviderMaintenanceCapabilities> {
  const manual = (installPath?: string) =>
    makeManualOnlyProviderMaintenanceCapabilities({
      provider: DRIVER,
      packageName: null,
      ...(installPath ? { installPath } : {}),
    });
  if (!OFFER_PATH_AGY_UPDATE) return manual(input.executablePath); // fork:
  const realCommandPath = yield* input.fileSystem
    .realPath(input.executablePath)
    .pipe(Effect.orElseSucceed(() => null));
  if (realCommandPath === null) {
    return manual(input.executablePath);
  }
  const commandPaths = [input.executablePath, realCommandPath];
  if (
    commandPaths.some(isNixStoreCommandPath) ||
    homebrewOwnershipFromCommandPath(realCommandPath) !== null
  ) {
    return manual(realCommandPath);
  }
  const launcher = yield* isLauncherExecutable({
    realExecutablePath: realCommandPath,
    platform: input.platform,
    fs: input.fileSystem,
    path: input.path,
  });
  if (launcher) {
    return manual(realCommandPath);
  }
  const realUserHome = yield* input.fileSystem
    .realPath(input.userHome)
    .pipe(Effect.orElseSucceed(() => input.userHome));
  const localAppData =
    input.platform === "win32"
      ? Object.entries(input.env)
          .findLast(([key]) => key.toUpperCase() === "LOCALAPPDATA")?.[1]
          ?.trim() || null
      : null;
  const realLocalAppData =
    localAppData === null
      ? null
      : yield* input.fileSystem
          .realPath(localAppData)
          .pipe(Effect.orElseSucceed(() => localAppData));
  if (
    !isAntigravityOfficialStandalonePath({
      realCommandPath,
      platform: input.platform,
      userHome: input.userHome,
      realUserHome,
      localAppData,
      realLocalAppData,
      path: input.path,
    })
  ) {
    return manual(realCommandPath);
  }
  const writable = yield* input.fileSystem.access(realCommandPath, { writable: true }).pipe(
    Effect.andThen(
      input.fileSystem.access(input.path.dirname(realCommandPath), { writable: true }),
    ),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!writable) {
    return manual(realCommandPath);
  }
  return antigravityPathMaintenanceCapabilities({
    executablePath: realCommandPath,
    latestVersion: input.latestVersion,
    lookupLatestVersion: input.lookupLatestVersion,
    env: input.env,
    platform: input.platform,
  });
});

interface AntigravityActiveObservation {
  readonly executable: AntigravityInstallation.AntigravityExecutable;
  readonly pathCompatible: boolean;
  readonly pathMaintenance: ProviderMaintenanceCapabilities | undefined;
}

/**
 * The managed runtime can only move to the release the installation offers, so any other
 * version is behind it, the same rule as the setup section's update button.
 */
function antigravityManagedMaintenanceCapabilities(
  state: ProviderInstallState | undefined,
  run: ProviderMaintenanceManagedAction["run"],
): ProviderMaintenanceCapabilities {
  if (state?.installedVersion == null) return manualAntigravityMaintenance;
  return {
    ...manualAntigravityMaintenance,
    latestVersion: state.version,
    compareVersions: (current, latest) => (current === latest ? 0 : -1),
    managedUpdate: { lockKey: `${DRIVER}-managed`, run },
  };
}

// Route advisories by whichever runtime T3 resolves: standalone PATH `agy` updates via
// `agy update`, other PATH installs stay manual-only, and managed installs use the installer.
function withVersionAdvisory(input: {
  readonly snapshot: ServerProvider;
  readonly state: ProviderInstallState | undefined;
  readonly manifestLatestVersion: string | null;
  readonly activeObservation: AntigravityActiveObservation | undefined;
  readonly runManagedUpdate: ProviderMaintenanceManagedAction["run"];
}): ServerProvider {
  const { snapshot, state, manifestLatestVersion, activeObservation } = input;
  if (state === undefined) return snapshot;
  if (activeObservation?.executable.source === "path") {
    // fork: the provider's own notice (`externalUpdate`) is already on the draft.
    if (!OFFER_PATH_AGY_UPDATE) return snapshot;
    const currentVersion = activeObservation.executable.version ?? snapshot.version;
    if (!currentVersion || manifestLatestVersion === null) return snapshot;
    return {
      ...snapshot,
      versionAdvisory: createProviderVersionAdvisory({
        driver: DRIVER,
        currentVersion,
        latestVersion: manifestLatestVersion,
        checkedAt: snapshot.checkedAt,
        maintenanceCapabilities: activeObservation.pathMaintenance ?? manualAntigravityMaintenance,
      }),
    };
  }
  if (state.installedVersion == null || state.version === null) return snapshot;
  return {
    ...snapshot,
    versionAdvisory: createProviderVersionAdvisory({
      driver: DRIVER,
      currentVersion: state.installedVersion,
      latestVersion: state.version,
      checkedAt: snapshot.checkedAt,
      maintenanceCapabilities: antigravityManagedMaintenanceCapabilities(
        state,
        input.runManagedUpdate,
      ),
    }),
  };
}

// Keep upstream diagnostics in cause; only recognized, fixed text reaches clients.
function refreshFailureDetail(cause: unknown) {
  return isAcpRequestError(cause) &&
    cause.operation === "receive-response" &&
    isAcpErrorDetails(cause.data) &&
    cause.data.details.includes(PYTHON_SOCKS_REQUIRED)
    ? `${REFRESH_FAILED} Antigravity reported: ${PYTHON_SOCKS_REQUIRED}`
    : REFRESH_FAILED;
}

export type AntigravityDriverEnv =
  | AntigravityInstallation.AntigravityInstallation
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers;

export const AntigravityDriver: ProviderDriver<
  AntigravitySettings,
  AntigravityDriverEnv,
  AntigravityUsage.AntigravityUsage
> = {
  driverKind: DRIVER,
  metadata: { displayName: "Antigravity", supportsMultipleInstances: true },
  configSchema: AntigravitySettings,
  defaultConfig: () => decodeSettings({}),
  usage: AntigravityUsage.antigravityUsageReader,
  create: Effect.fn("AntigravityDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const digest = yield* Digest.Digest;
    const random = yield* SecureRandom.SecureRandom;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const host = yield* ProviderHost.ProviderHost;
    const selfInvocation = yield* resolveSelfInvocation();
    const driverScope = yield* Effect.scope;
    const installation = yield* AntigravityInstallation.AntigravityInstallation;
    const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const currentCatalog = modelCatalog.current(DRIVER);
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
    const settings = { ...config, enabled } satisfies AntigravitySettings;
    const auth: AntigravityAuthConfig = {
      authMethod: settings.authMethod,
      // The instance registry has already read a referenced key from its secret provider.
      apiKey: settingsSecretLiteral(settings.apiKey),
      gcpProject: settings.gcpProject,
      gcpLocation: settings.gcpLocation,
      networkProxy: settings.networkProxy, // fork:
    };
    const authConfigIssue = antigravityAuthConfigIssue(auth);
    const processEnvironment = yield* withVendorCliInstallPath(
      yield* mergeProviderInstanceEnvironment(environment),
    );
    const hostPlatform = yield* HostProcess.Platform;
    // fork: an agy T3 did not install, and the turn every agy that reads limits takes.
    const externalAgy = yield* makeAntigravityExternalAgy({
      installation,
      binaryPath: settings.binaryPath,
      environment: processEnvironment,
      networkProxy: settings.networkProxy,
      updateChecksEnabled: host.settings.get.pipe(
        Effect.map((value) => value.enableProviderUpdateChecks),
        Effect.orElseSucceed(() => false),
      ),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const userHome = resolveAntigravityUserHome(
      hostPlatform,
      processEnvironment,
      yield* HostProcess.HomeDirectory,
    );
    const directories = yield* resolveAntigravityInstanceDirectories(
      host.paths.stateDir,
      instanceId,
    ).pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: antigravityNotice("driverProfileDirectory").message,
            cause,
          }),
      ),
    );
    const profileDirectory = directories.profile;
    // fork: switching the setting off removes its config copy and links now, not at the next agy launch.
    yield* syncAntigravityGlobalMcp({
      profileDirectory,
      userHome,
      platform: yield* HostProcess.Platform,
      enabled: settings.useGlobalMcp,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    // fork: the default instance signs in from the agy CLI's own login instead of asking again.
    const sharedLogin =
      resolveAntigravityLoginSource({
        authMethod: auth.authMethod,
        loginSource: settings.loginSource,
        defaultInstance: instanceId === defaultInstanceIdForDriver(DRIVER),
        profileLoginUsed: yield* antigravityProfileLoginUsed(profileDirectory).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      }) === "cli";
    // fork: remember that this profile signed in on its own, so `auto` never switches it to the CLI.
    const rememberProfileLogin = markAntigravityProfileLogin(profileDirectory).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    if (
      !sharedLogin &&
      antigravityAuthUsesBrowser(auth.authMethod) &&
      (yield* antigravityProfileTokenExists(profileDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ))
    ) {
      yield* rememberProfileLogin;
    }
    // fork: several saved Google accounts, only for an instance that signs in on its own.
    const accountPool =
      !sharedLogin && auth.authMethod === "oauth-personal"
        ? yield* makeAntigravityAccountPool(profileDirectory).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.provideService(Digest.Digest, digest),
          )
        : undefined;
    // Only a session reports whether agy offers Auto, so keep the last answer across restarts.
    const runtimeModesPath = path.join(profileDirectory, "t3-runtime-modes.json");
    const rememberedRuntimeModes = yield* fileSystem.readFileString(runtimeModesPath).pipe(
      Effect.map((contents) =>
        decodeRememberedRuntimeModes(contents).pipe(
          Option.filter((saved) => saved.authMethod === auth.authMethod),
          Option.map((saved) => saved.modes),
          Option.getOrUndefined,
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );
    // fork: the models, commands and sign-in agy last reported, for the first snapshot after a restart.
    const catalogFile = yield* makeAntigravityCatalogFile({
      profileDirectory,
      authMethod: auth.authMethod,
      sharedLogin,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const rememberedCatalog = yield* catalogFile.load;
    // The health check does not run a PATH agy, so start from the version and commands last saved.
    const cachedStatus = yield* resolveProviderStatusCachePath({
      cacheDir: host.paths.providerStatusCacheDir,
      instanceId,
    }).pipe(
      Effect.flatMap(readProviderStatusCache),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );
    const rememberedMetadata =
      cachedStatus?.instanceId === instanceId &&
      cachedStatus.driver === DRIVER &&
      cachedStatus.auth.type === auth.authMethod
        ? { version: cachedStatus.version, slashCommands: cachedStatus.slashCommands }
        : undefined;
    for (const directory of [
      directories.runtimeTemp,
      path.join(profileDirectory, "antigravity-acp", "tmp"),
    ]) {
      const removeRetired = yield* retireAntigravityRuntimeTempDirs(directory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      yield* Effect.forkScoped(removeRetired);
    }
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    // A custom executable path takes precedence over the managed runtime.
    const managedRuntimeState = installation.state.pipe(
      Effect.map((state) => (settings.binaryPath.trim() === "" ? state : undefined)),
    );
    const updateChecksEnabled = host.settings.get.pipe(
      Effect.map((current) => current.enableProviderUpdateChecks),
      Effect.orElseSucceed(() => true),
    );
    const updateManagedRuntime: ProviderMaintenanceManagedAction["run"] = Effect.fn(
      "AntigravityDriver.updateManagedRuntime",
    )(function* (onProgress) {
      const started = yield* installation.start;
      // Download progress repeats one state many times, so each phase reports once.
      const finished = yield* installation.changes.pipe(
        Stream.takeUntil(
          (state) =>
            state.operationId !== started.operationId || !INSTALLING_PHASES.has(state.phase),
        ),
        Stream.changesWith(
          (previous, next) => previous.phase === next.phase && previous.message === next.message,
        ),
        Stream.tap((state) =>
          state.message !== null && INSTALLING_PHASES.has(state.phase)
            ? onProgress(state.message)
            : Effect.void,
        ),
        Stream.runLast,
        Effect.map(Option.getOrElse(() => started)),
      );
      if (finished.phase !== "succeeded") {
        return yield* new AntigravityInstallation.AntigravityInstallationError({
          operation: "update",
          detail: finished.message ?? "Could not update the Antigravity runtime.",
        });
      }
    });
    let activeObservation: AntigravityActiveObservation | undefined;
    const resolveMaintenance = Effect.gen(function* () {
      const state = yield* managedRuntimeState;
      if (state === undefined) return manualAntigravityMaintenance;
      // Resolving can spawn PATH probes; a disabled instance must not launch `agy`.
      if (!settings.enabled) {
        return antigravityManagedMaintenanceCapabilities(state, updateManagedRuntime);
      }
      const resolved = yield* installation
        .resolve(settings.binaryPath, processEnvironment)
        .pipe(Effect.option);
      if (Option.isSome(resolved)) {
        if (resolved.value.source === "path") {
          return yield* resolveAntigravityPathMaintenance({
            executablePath: resolved.value.executablePath,
            // Defer to the live channel lookup so a withdrawn or unreachable manifest cannot
            // fall back to a stale cached version during one-click `agy update`.
            latestVersion: null,
            lookupLatestVersion: installation.fetchChannelVersion,
            env: processEnvironment,
            platform: hostPlatform,
            userHome,
            fileSystem,
            path,
          });
        }
        if (resolved.value.source === "managed") {
          return antigravityManagedMaintenanceCapabilities(state, updateManagedRuntime);
        }
        return manualAntigravityMaintenance;
      }
      return antigravityManagedMaintenanceCapabilities(state, updateManagedRuntime);
    });
    const classifyModels = (draft: ServerProviderDraft) =>
      Effect.all([
        currentCatalog,
        managedRuntimeState,
        installation.latestVersion,
        updateChecksEnabled,
      ]).pipe(
        Effect.map(([catalog, state, manifestLatestVersion, checksEnabled]) => {
          const listed = draft.models.map((model) => model.slug);
          const snapshot = stampIdentity(
            // The manifest default can be a runtime 1.3 ID; it marks the listed model it belongs to.
            ModelCatalog.applyModelCatalog(draft, catalog, {
              family: (slug) =>
                listed.includes(slug) ? slug : (legacyAntigravityFamily(listed, slug) ?? slug),
            }),
          );
          // A discarded failed check keeps the ready draft, so keep the observation that produced
          // it; an accepted missing-runtime result marks the draft not installed.
          const observation = draft.installed ? activeObservation : undefined;
          const canInstall =
            installation.supported &&
            settings.binaryPath.trim() === "" &&
            !(observation?.pathCompatible ?? false);
          return withVersionAdvisory({
            snapshot: {
              ...snapshot,
              setup: {
                ...snapshot.setup,
                canAuthenticate: snapshot.setup?.canAuthenticate ?? true,
                canInstall,
              },
            },
            state: checksEnabled ? state : undefined,
            manifestLatestVersion: checksEnabled ? manifestLatestVersion : null,
            activeObservation: observation,
            runManagedUpdate: updateManagedRuntime,
          });
        }),
      );

    // The alias requests the model the picker shows as the default. The manifest default covers a
    // snapshot that has no default yet.
    // fork: declared here because prepareSpawn reads it for the account's quota group. Only a turn
    // asks for the alias, long after `provider` below exists.
    const defaultModel = Effect.suspend(() =>
      Effect.all([provider.snapshot.getSnapshot, currentCatalog]),
    ).pipe(
      Effect.map(
        ([snapshot, catalog]) =>
          snapshot.models.find((model) => model.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL))
            ?.slug ?? catalog?.defaultChatModel,
      ),
    );
    const prepareSpawn = Effect.fn("AntigravityDriver.prepareSpawn")(function* (
      cwd: string,
      baseEnv: NodeJS.ProcessEnv,
      // fork: a private home for an agy that must not touch the profile's own sign-in.
      privateHome?: string,
      // fork: the model of the turn agy is started for; its quota decides whether to change account.
      modelId?: string,
    ): Effect.fn.Return<
      {
        readonly executable: AntigravityInstallation.AntigravityExecutable;
        readonly spawn: AcpSessionRuntime.AcpSpawnInput;
        // fork: the saved account this process signs in as; null without one.
        readonly accountId: string | null;
      },
      AcpErrors.AcpError | ProviderSetupError,
      Scope.Scope
    > {
      if (authConfigIssue !== null) {
        return yield* new ProviderSetupError({
          instanceId,
          operation: "configure",
          detail: authConfigIssue,
        });
      }
      // Thread variables affect the child environment, while health and startup select the same provider executable.
      const executable = yield* installation.acquire(settings.binaryPath, processEnvironment).pipe(
        Effect.mapError(
          (cause) =>
            new ProviderSetupError({
              instanceId,
              operation: "resolve",
              detail: cause.detail,
              cause,
            }),
        ),
      );
      // fork: with the old agy gone, the account that takes over is put in place before the new one starts.
      if (accountPool && privateHome === undefined) {
        const group = antigravityModelQuotaGroup(
          yield* antigravitySelectedModel(modelId, defaultModel),
        );
        const { swapped } = yield* accountPool
          .ensureAvailable({ rotate: settings.accountRotation, group })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not prepare the Antigravity account.", { cause }).pipe(
                Effect.as({ swapped: false }),
              ),
            ),
          );
        // The quota on screen belonged to the account that was just replaced.
        if (swapped) yield* Effect.suspend(() => provider.onSignedIn);
      }
      const profile = yield* prepareAntigravityProfile({
        profileDirectory: privateHome ?? profileDirectory, // fork:
        baseEnv: processEnvironment,
        auth,
        userHome,
        // fork: a private home shares nothing of the profile, not even its login or MCP servers.
        ...(privateHome === undefined
          ? {
              sharedLogin, // fork:
              globalMcp: settings.useGlobalMcp, // fork:
            }
          : {}),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.mapError((cause) =>
          isNodeRuntimeUnavailableError(cause.cause)
            ? new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
                cause,
              })
            : cause,
        ),
      );
      // fork: read last, right before the process starts; a switch while it opens its session must
      // not move what the session reports onto another account.
      const accountId =
        accountPool && privateHome === undefined
          ? yield* accountPool.currentId.pipe(Effect.orElseSucceed(() => null))
          : null;
      return {
        executable,
        spawn: buildAntigravityAcpSpawnInput({
          installation: executable,
          profile,
          cwd,
          baseEnv,
          auth,
        }),
        accountId,
      };
    });

    const runtimeIncompatibility = Effect.fn("AntigravityDriver.runtimeIncompatibility")(function* (
      executable: AntigravityInstallation.AntigravityExecutable,
      version: string | null | undefined,
    ) {
      if (!version) return;
      const advisory = yield* installation.compatibility(version);
      const action =
        executable.source === "managed"
          ? "Update it in Antigravity setup"
          : `Update the Antigravity executable at ${executable.executablePath}`;
      const refused = brokenRuntimeError({
        instanceId,
        name: "Antigravity",
        version,
        advisory,
        action,
      });
      if (refused) return refused;
      if (!antigravityServesT3Code(version)) {
        return new ProviderSetupError({
          instanceId,
          operation: "runtime",
          // fork: coded so clients can show it in their language.
          detail:
            executable.source === "managed"
              ? antigravityNotice("runtimeEditorsOnlyManaged", {
                  version,
                  release: OPEN_MODEL_ACCESS_RELEASE.join("."),
                }).message
              : antigravityNotice("runtimeEditorsOnlyCustom", {
                  version,
                  path: executable.executablePath,
                  release: OPEN_MODEL_ACCESS_RELEASE.join("."),
                }).message,
        });
      }
    });

    const externalExecutableIdentity = Effect.fn("AntigravityDriver.externalExecutableIdentity")(
      function* (executablePath: string) {
        const target = yield* fileSystem.realPath(executablePath);
        const info = yield* fileSystem.stat(target);
        return {
          executablePath,
          target,
          device: info.dev,
          inode: info.ino.valueOrUndefined,
          size: info.size,
          modifiedAt: info.mtime.valueOrUndefined?.getTime(),
        };
      },
      Effect.orElseSucceed(() => undefined),
    );
    let nextExternalAttempt = 0;
    let completedExternalAttempt = 0;
    type ExternalExecutableIdentity = NonNullable<
      Effect.Success<ReturnType<typeof externalExecutableIdentity>>
    >;
    let rejectedExternalRuntime:
      | { readonly identity: ExternalExecutableIdentity; readonly version: string }
      | undefined;

    const makeRuntime = Effect.fn("AntigravityDriver.makeRuntime")(function* (
      input: AntigravityAdapterV2RuntimeInput,
    ): Effect.fn.Return<
      AcpSessionRuntime.AcpSessionRuntime["Service"],
      AcpErrors.AcpError | ProviderSetupError,
      Scope.Scope
    > {
      // `buildAntigravityAcpSpawnInput` sets `extendEnv: false`, so thread variables only reach the
      // agent's shell through `baseEnv`.
      const { processEnvironment: threadEnvironment, modelId, ...runtimeInput } = input; // fork:
      const { executable, spawn, accountId } = yield* prepareSpawn(
        // fork:
        runtimeInput.cwd,
        threadEnvironment === undefined
          ? processEnvironment
          : { ...processEnvironment, ...threadEnvironment },
        undefined, // fork:
        modelId, // fork:
      );
      const runtime = yield* makeAntigravityAcpRuntime({
        ...runtimeInput,
        authMethod: auth.authMethod,
        childProcessSpawner: spawner,
        spawn,
      }).pipe(Effect.provideService(SecureRandom.SecureRandom, random));
      const startCompatible = Effect.fn("AntigravityDriver.startCompatible")(function* () {
        // A launcher can select a different runtime based on the thread's environment.
        const observeVersion = executable.version === null && threadEnvironment === undefined;
        const attempt = observeVersion ? ++nextExternalAttempt : 0;
        const identity = observeVersion
          ? yield* externalExecutableIdentity(executable.executablePath)
          : undefined;
        const version = (yield* runtime.initialize()).agentInfo?.version;
        if (version) yield* externalAgy.rememberVersion(executable, version); // fork:
        const refused = yield* runtimeIncompatibility(executable, version);
        // An unversioned or late handshake cannot supersede a known version.
        if (version && identity && attempt > completedExternalAttempt) {
          completedExternalAttempt = attempt;
          rejectedExternalRuntime = refused ? { identity, version } : undefined;
        }
        if (refused) {
          return yield* new AcpErrors.AcpTransportError({ detail: refused.detail, cause: refused });
        }
        const started = yield* runtime.start();
        // fork: a session that opened shows the account's sign-in works, and names its tier; a
        // session that names none leaves the tier be.
        if (accountId !== null && accountPool) {
          const plan = antigravityPlanOfSessionMeta(started.sessionSetupResult._meta);
          yield* accountPool.recordSession(accountId, plan);
        }
        return started;
      });
      return {
        ...runtime,
        setMode: (modeId: string) =>
          runtime.getModeState.pipe(
            Effect.flatMap((modeState) =>
              runtime.setMode(antigravitySessionMode(modeId, modeState)),
            ),
          ),
        start: () =>
          startCompatible().pipe(
            Effect.tapError((cause): Effect.Effect<void> =>
              runtimeInput.onAuthorizationUrl === undefined &&
              isAntigravitySignInRequiredError(cause)
                ? provider.onAuthRequired
                : Effect.void,
            ),
          ),
      };
    });

    const makeDisposableRuntime = Effect.fn("AntigravityDriver.makeDisposableRuntime")(function* (
      input: Pick<AntigravityAcpRuntimeInput, "onAuthorizationUrl">,
    ) {
      const cwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-antigravity-setup-" })
        .pipe(
          Effect.mapError(
            () =>
              new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: antigravityNotice("driverSetupWorkspace").message,
              }),
          ),
        );
      let sessionId: string | undefined;
      yield* Effect.addFinalizer(() =>
        removeAntigravitySessionFiles({
          profileDirectory,
          sessionId,
          cwd,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      const runtime = yield* makeRuntime({
        cwd,
        mcpServers: [],
        ...(input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {}),
      });
      return {
        ...runtime,
        start: () =>
          runtime.start().pipe(
            Effect.tap((started) =>
              Effect.sync(() => {
                sessionId = started.sessionId;
              }),
            ),
          ),
      };
    });

    // The agy CLI ignores T3's browser helper during ACP `authenticate`, so Google sign-in runs its
    // remote-friendly `--login`, which stores the sign-in where the ACP process reads it.
    const codeLogin = Effect.fn("AntigravityDriver.codeLogin")(function* (input: {
      readonly onAuthorizationUrl: (url: string) => Effect.Effect<void, AcpErrors.AcpError>;
      readonly besideAccountInUse: boolean; // fork:
      readonly releaseAccountInUse: Effect.Effect<void, ProviderSetupError>; // fork:
    }) {
      if (auth.authMethod !== "oauth-personal") return undefined;
      const cwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-antigravity-login-" })
        .pipe(
          Effect.mapError(
            () =>
              new ProviderSetupError({
                instanceId,
                operation: "start",
                detail: antigravityNotice("driverSetupWorkspace").message,
              }),
          ),
        );
      // fork: with saved accounts, `--login` runs in a private home. Its sign-in lands there, so the
      // account in use and the agy sessions reading it are never touched; the result is saved as an
      // account afterwards. The home goes with the scope, whether the sign-in finished or not.
      const privateHome = accountPool
        ? yield* Effect.acquireRelease(
            fileSystem
              .makeDirectory(directories.runtimeTemp, { recursive: true, mode: 0o700 })
              .pipe(
                Effect.andThen(
                  fileSystem.makeTempDirectory({
                    directory: directories.runtimeTemp,
                    prefix: "login-",
                  }),
                ),
                Effect.mapError(
                  (cause) =>
                    new ProviderSetupError({
                      instanceId,
                      operation: "start",
                      detail: antigravityNotice("authPrepareFailed").message, // fork:
                      i18n: antigravityNotice("authPrepareFailed").i18n, // fork:
                      cause,
                    }),
                ),
              ),
            (directory) =>
              fileSystem.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
          )
        : undefined;
      const { spawn } = yield* prepareSpawn(cwd, processEnvironment, privateHome); // fork:
      const failed = (detail: string, cause?: unknown) =>
        new ProviderSetupError({ instanceId, operation: "start", detail, cause });
      // Without a display it prints the link only, instead of opening a browser on this machine.
      const { DISPLAY: _display, WAYLAND_DISPLAY: _wayland, ...env } = spawn.env ?? {};
      const resolvedLogin = yield* resolveSpawnCommand(spawn.command, [...spawn.args, "--login"], {
        env,
      }).pipe(Effect.provideService(HostProcess.Platform, hostPlatform));
      const child = yield* spawner
        .spawn(
          ChildProcess.make(resolvedLogin.command, resolvedLogin.args, {
            cwd,
            env,
            extendEnv: false,
            shell: resolvedLogin.shell,
          }),
        )
        .pipe(
          Effect.mapError((cause) => {
            const notice = antigravityNotice("authStartFailed"); // fork:
            return new ProviderSetupError({
              instanceId,
              operation: "start",
              detail: notice.message,
              i18n: notice.i18n,
              cause,
            }); // fork:
          }),
        );
      const code = yield* Deferred.make<string>();
      yield* Stream.fromEffect(Deferred.await(code)).pipe(
        Stream.map((response) => `${response}\n`),
        Stream.encodeText,
        Stream.run(child.stdin),
        Effect.ignore,
        Effect.forkScoped,
      );
      const output = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map((line) => line.trim()),
        Stream.runForEach((line) =>
          line.startsWith("https://accounts.google.com/")
            ? input.onAuthorizationUrl(line)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);
      return {
        submit: (response: string) => Deferred.succeed(code, response).pipe(Effect.asVoid),
        completed: Effect.gen(function* () {
          // Stdout closes when the process exits, or this fails first on an unusable link.
          yield* Fiber.join(output).pipe(
            Effect.mapError((cause) =>
              failed("Antigravity returned an invalid Google sign-in link.", cause),
            ),
          );
          const exitCode = yield* child.exitCode.pipe(
            Effect.mapError((cause) => failed("Antigravity sign-in stopped unexpectedly.", cause)),
          );
          if (Number(exitCode) !== 0) {
            return yield* failed(
              "Antigravity could not finish Google sign-in. Start sign-in again.",
            );
          }
          // fork: the sign-in agy left in the private home becomes a saved account.
          if (!accountPool || privateHome === undefined) return;
          const token = yield* fileSystem
            .readFileString(path.join(privateHome, "antigravity-acp", ANTIGRAVITY_TOKEN_FILE))
            .pipe(
              Effect.mapError((cause) =>
                failed("Antigravity did not leave a sign-in. Start sign-in again.", cause),
              ),
            );
          // Agy stops before the file it reads is replaced, or it could write the old sign-in back.
          if (input.besideAccountInUse && (yield* accountPool.replacesCurrent(token))) {
            yield* input.releaseAccountInUse;
          }
          const added = yield* accountPool
            .add(token, { makeCurrent: !input.besideAccountInUse })
            .pipe(Effect.mapError((cause) => failed(cause.detail, cause)));
          return { switched: added.switched };
        }),
      };
    });

    const publishCatalog = Effect.fn("AntigravityDriver.publishCatalog")(function* (
      started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
      runtime: Pick<
        AcpSessionRuntime.AcpSessionRuntime["Service"],
        "getEvents" | "drainEvents" | "setModel"
      >,
    ) {
      yield* provider.onSessionStarted(started);
      yield* authFlow.onSignedInElsewhere;
      yield* Stream.runForEach(runtime.getEvents(), (event) => {
        if (event._tag === "EventStreamBarrier") {
          return Deferred.succeed(event.acknowledge, undefined).pipe(Effect.asVoid);
        }
        if (event._tag === "ConfigOptionsUpdated") {
          return provider.onConfigOptionsUpdated(event.configOptions, { fromCatalogProbe: true });
        }
        return event._tag === "AvailableCommandsUpdated"
          ? provider.onAvailableCommands(event.availableCommands)
          : Effect.void;
      }).pipe(Effect.forkScoped);
      // Thinking levels differ per model and are reported only for the selected one.
      const configOptions = started.sessionSetupResult.configOptions ?? [];
      const current = configOptions.find((option) => option.id === "model")?.currentValue;
      const otherModels = antigravityModelOptions(configOptions).filter(
        (model) => model.value !== current,
      );
      if (typeof current === "string" && otherModels.length > 0) {
        for (const model of otherModels) {
          yield* runtime.setModel(model.value).pipe(Effect.ignore);
        }
        yield* runtime.setModel(current).pipe(Effect.ignore);
      }
      yield* runtime.drainEvents;
    }, Effect.scoped);

    // fork: a change of account replaces the quota on screen and the list of accounts.
    const accountChange = (
      operation: string,
      change: Effect.Effect<void, AntigravityAccountPoolError>,
    ) =>
      change.pipe(
        Effect.mapError(
          (cause) => new ProviderSetupError({ instanceId, operation, detail: cause.detail, cause }),
        ),
        Effect.andThen(Effect.suspend(() => provider.onSignedIn)),
      );
    const authFlow: AntigravityAuth = yield* makeAntigravityAuth({
      instanceId,
      makeRuntime: makeDisposableRuntime,
      // A new sign-in may be another account; drop any in-flight quota read first.
      onAuthenticated: (started, runtime) =>
        Effect.suspend(() => provider.onSignedIn).pipe(
          Effect.andThen(sharedLogin ? Effect.void : rememberProfileLogin), // fork:
          Effect.andThen(publishCatalog(started, runtime)),
        ),
      // fork: signing out leaves no saved account behind. The accounts go first: the check that
      // follows the state reset would otherwise put a saved account's token back.
      onSignedOut: (
        accountPool?.clear.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not remove the saved Antigravity accounts.", { cause }),
          ),
        ) ?? Effect.void
      ).pipe(Effect.andThen(Effect.suspend(() => provider.onSignedOut))),
      ...(accountPool
        ? {
            selectMethod: (methodId: string) =>
              accountChange("selectMethod", accountPool.select(methodId)),
            removeMethod: (methodId: string) =>
              accountChange("removeMethod", accountPool.remove(methodId)),
            // The order moves nothing agy reads, so only the list on screen changes.
            reorderMethods: (methodIds: ReadonlyArray<string>) =>
              accountPool.reorder(methodIds).pipe(
                Effect.mapError(
                  (cause) =>
                    new ProviderSetupError({
                      instanceId,
                      operation: "reorderMethods",
                      detail: cause.detail,
                      cause,
                    }),
                ),
                Effect.andThen(Effect.suspend(() => provider.onAccountsChanged)),
              ),
            // A sign-in is added beside the account in use only while that one works; otherwise it
            // takes over. One whose file an interrupted sign-in left missing is put back and kept.
            signInKeepsSessions: Effect.gen(function* () {
              const { swapped: restored } = yield* accountPool.ensureAvailable({ rotate: false });
              if (restored) return true;
              if ((yield* accountPool.currentId) === null) return false;
              const snapshot = yield* Effect.suspend(() => provider.snapshot.getSnapshot);
              return snapshot.auth.status === "authenticated";
            }).pipe(Effect.orElseSucceed(() => false)),
            onAccountAdded: Effect.suspend(() => provider.onAccountsChanged),
          }
        : {}),
      // fork: reading another account never touches the one agy runs on, so nothing stops; the one
      // in use is read live alongside. Only with quota reading on; the prober exists only then.
      ...(accountPool && settings.readUsageLimits
        ? {
            refreshAccounts: (methodId?: string) =>
              Effect.suspend(() => accountProber!.refresh(methodId)),
          }
        : {}),
      usesBrowser: antigravityAuthUsesBrowser(auth.authMethod),
      // fork: a shared CLI login signs in through ACP, so the keyring entry stays the CLI's.
      ...(sharedLogin
        ? { logoutBlockedMessage: ANTIGRAVITY_CLI_LOGIN_SIGN_OUT_MESSAGE }
        : { codeLogin }),
    });

    // Health checks must not open an ACP session; PATH agy only runs a cached --version / acp --help probe.
    const probe = Effect.gen(function* () {
      yield* modelCatalog.refreshInBackground;
      if (authConfigIssue !== null) {
        return yield* new ProviderSetupError({
          instanceId,
          operation: "configure",
          detail: authConfigIssue,
        });
      }
      // Rate-limited and gated on the update-checks setting inside the installation. Runs before
      // resolution, so a managed runtime this release refuses is still offered its update.
      const managedState = yield* managedRuntimeState;
      const checkedBeforeResolve = managedState?.installedVersion != null;
      if (checkedBeforeResolve) {
        yield* Effect.forkIn(installation.checkForUpdate, driverScope);
      }
      // A deferred periodic failure may be discarded with the ready draft kept, so it keeps the
      // observation that produced that draft. Accepted failures replace it.
      const deferringFailure = yield* DeferringFailedCheck;
      const executable = yield* installation.resolve(settings.binaryPath, processEnvironment).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            if (!deferringFailure) activeObservation = undefined;
          }),
        ),
        Effect.mapError((cause) =>
          withSetupNotice(
            // fork: attaches i18n code for the install resolution error
            new ProviderSetupError({
              instanceId,
              operation: "resolve",
              detail: cause.detail,
              cause,
            }),
          ),
        ),
      );
      const pathMaintenance =
        executable.source === "path"
          ? yield* resolveAntigravityPathMaintenance({
              executablePath: executable.executablePath,
              latestVersion: null,
              lookupLatestVersion: installation.fetchChannelVersion,
              env: processEnvironment,
              platform: hostPlatform,
              userHome,
              fileSystem,
              path,
            })
          : undefined;
      if (managedState !== undefined && executable.source === "path" && !checkedBeforeResolve) {
        yield* Effect.forkIn(installation.checkForUpdate, driverScope);
      }
      const previousRejection = rejectedExternalRuntime;
      const identity =
        executable.version === null && previousRejection
          ? yield* externalExecutableIdentity(executable.executablePath)
          : undefined;
      const rememberedVersion =
        rejectedExternalRuntime && Equal.equals(rejectedExternalRuntime.identity, identity)
          ? rejectedExternalRuntime.version
          : undefined;
      const invalidatedVersion =
        previousRejection &&
        previousRejection === rejectedExternalRuntime &&
        identity &&
        rememberedVersion === undefined
          ? previousRejection.version
          : undefined;
      if (invalidatedVersion !== undefined || executable.version !== null) {
        rejectedExternalRuntime = undefined;
      }
      const version = executable.version ?? rememberedVersion;
      if (version) {
        const refused = yield* runtimeIncompatibility(executable, version);
        if (refused) {
          if (!deferringFailure) {
            activeObservation = { executable, pathCompatible: false, pathMaintenance };
          }
          return yield* new AntigravityProbeIncompatibility({ version, detail: refused.detail });
        }
      }
      activeObservation = {
        executable,
        pathCompatible: executable.source === "path" && executable.version !== null,
        pathMaintenance,
      };
      // Every session's profile needs Node.js for its browser helper; see prepareAntigravityProfile.
      yield* resolveNodeExecutable("Antigravity sign-in", processEnvironment).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new ProviderSetupError({
              instanceId,
              operation: "start",
              detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
              cause,
            }),
        ),
      );
      return {
        protocolVersion: 1,
        ...(invalidatedVersion === undefined ? {} : { invalidatedVersion }),
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
          sessionCapabilities: { list: {}, resume: {} },
        },
        authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
        agentInfo: {
          name: "antigravity-acp",
          title: "Google Antigravity",
          version: version ?? "unknown",
        },
      };
    });

    // fork: quota is whatever the agy CLI prints for `/usage`, run on a private copy of one account's
    // sign-in. T3 sends no request to Google for it, and starts agy for it only when the Usage page
    // is opened or a refresh is asked for. Account rotation does not need it: it works from the
    // errors a turn reports.
    const readUsageLimits = settings.readUsageLimits;
    const usageRunner = readUsageLimits
      ? yield* makeAntigravityUsageRunner({
          // The lease a real session holds, so a reinstall cannot remove the binary in use.
          acquireExecutable: installation.acquire(settings.binaryPath, processEnvironment),
          versionOf: externalAgy.version,
          baseEnv: processEnvironment,
          auth,
          tempRoot: directories.runtimeTemp,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(Digest.Digest, digest),
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        )
      : undefined;
    const usage = usageRunner
      ? yield* makeAntigravityCurrentUsage({
          profileDirectory,
          authMethod: auth.authMethod,
          sharedLogin,
          run: usageRunner,
          oneAtATime: externalAgy.oneAtATime,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        )
      : undefined;
    // fork: saved accounts that are not in use are read only when the user presses Refresh.
    const accountProber =
      accountPool && usageRunner
        ? yield* makeAntigravityAccountProber({
            instanceId,
            pool: accountPool,
            read: (token) => usageRunner(token, { retryVersion: true }),
            oneAtATime: externalAgy.oneAtATime,
            // The provider is made below; the account list is republished once per finished read.
            onProbed: Effect.suspend(() => provider.onAccountsChanged),
            // The account in use is read live, and not from the reuse window.
            readCurrent: Effect.suspend(() => provider.readUsageNow),
            // A manual refresh stops with the instance, so it never outlives its pool.
            lifetime: yield* Effect.scope,
          })
        : undefined;
    const provider = yield* makeAntigravityProvider(settings, {
      environment: processEnvironment,
      stampIdentity: classifyModels,
      resolveMaintenance,
      canInstall: installation.supported && settings.binaryPath.trim() === "",
      snapshotInputChanges: Stream.merge(
        Stream.merge(
          installation.changes.pipe(
            Stream.changesWith(
              (previous, next) =>
                previous.version === next.version &&
                previous.installedVersion === next.installedVersion,
            ),
          ),
          installation.latestVersionChanges.pipe(Stream.changes),
        ),
        host.settings.changes.pipe(
          Stream.map((current) => current.enableProviderUpdateChecks),
          Stream.changes,
          Stream.tap((checksEnabled) =>
            checksEnabled
              ? managedRuntimeState.pipe(
                  Effect.flatMap((state) =>
                    state !== undefined &&
                    (state.installedVersion != null ||
                      activeObservation?.executable.source === "path")
                      ? Effect.forkIn(installation.checkForUpdate, driverScope)
                      : Effect.void,
                  ),
                )
              : Effect.void,
          ),
        ),
      ),
      probe,
      externalUpdate: externalAgy.externalUpdate, // fork:
      ...(usage
        ? {
            probeUsage: (request) =>
              accountPool ? accountPool.observeUsage(usage.probe(request)) : usage.probe(request), // fork:
            clearUsage: usage.clear,
          }
        : {}),
      // fork: the health check never spawns the agent, so the stored token is its only sign-in signal.
      // A shared CLI login has no token here, so the agent is asked now and then instead.
      ...(sharedLogin
        ? { silentSignIn: Effect.suspend(() => silentSignIn) }
        : antigravityAuthUsesBrowser(auth.authMethod)
          ? {
              storedSignIn: antigravityProfileTokenExists(profileDirectory, true).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
              ),
            }
          : {}),
      auth: { type: auth.authMethod, label: antigravityAuthLabel(auth.authMethod) },
      // fork: the saved Google accounts of a separate sign-in.
      ...(accountPool
        ? { accounts: antigravityServerAccounts(accountPool, { readUsageLimits }) }
        : {}),
      ...(rememberedRuntimeModes ? { rememberedRuntimeModes } : {}),
      rememberRuntimeModes: (modes) =>
        writeFileStringAtomically({
          filePath: runtimeModesPath,
          contents: encodeRememberedRuntimeModes({ authMethod: auth.authMethod, modes }),
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.catch(() => Effect.logWarning("Could not save Antigravity permission modes.")),
        ),
      // fork:
      ...(rememberedCatalog ? { rememberedCatalog } : {}),
      rememberCatalog: catalogFile.save,
      ...(accountPool
        ? {
            currentAccount: accountPool.currentId.pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not read the Antigravity account in use.", { cause }).pipe(
                  Effect.as(undefined),
                ),
              ),
            ),
          }
        : {}),
      ...(rememberedMetadata ? { rememberedMetadata } : {}),
      supportsTextGeneration: isAntigravityTextGenerationAvailable(profileDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.orElseSucceed(() => false),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: antigravityNotice("driverProviderStatus").message,
            cause,
          }),
      ),
    );
    const orchestrationAdapter = yield* makeAntigravityAdapterV2({
      instanceId,
      selfInvocation,
      makeRuntime,
      withProcess: authFlow.withProcess,
      defaultModel,
      supportsNativeGoals: provider.snapshot.getSnapshot.pipe(
        Effect.map(
          (snapshot) => snapshot.slashCommands?.some((command) => command.name === "goal") === true,
        ),
      ),
      profileDirectory,
      // fork: only with the setting on, and only for an instance that has several accounts to use.
      ...(accountPool && settings.accountRotation
        ? {
            recoverFromUsageLimit: makeAntigravityUsageLimitRecovery(accountPool, { defaultModel }),
          }
        : {}),
      onSessionStarted: (started, cwd, session) =>
        provider
          .onSessionStarted(started, cwd, session)
          .pipe(Effect.andThen(authFlow.onSignedInElsewhere)),
      onSessionEvent: (event, cwd) => {
        if (event._tag === "ConfigOptionsUpdated") {
          return provider.onConfigOptionsUpdated(event.configOptions);
        }
        return event._tag === "AvailableCommandsUpdated"
          ? provider.onAvailableCommands(event.availableCommands, cwd)
          : Effect.void;
      },
      continuationRequests,
      nativeLogging: (threadId) =>
        makeNativeLogger({
          nativeEventLogger: loggers.native,
          provider: DRIVER,
          threadId,
        }),
    });
    const textGeneration = yield* makeAntigravityTextGeneration({
      profileDirectory,
      defaultModel,
      withProcess: authFlow.withProcess,
      makeRuntime: (cwd, modelId) =>
        makeRuntime({
          cwd,
          mcpServers: [],
          modelId, // fork:
        }),
    });

    const refreshModels = Effect.fn("AntigravityDriver.refreshModels")(
      function* () {
        const processScope = yield* Scope.make();
        yield* Effect.addFinalizer((exit) => Scope.close(processScope, exit));
        yield* authFlow
          .withProcess(
            Scope.close(processScope, Exit.void),
            Effect.gen(function* () {
              const runtime = yield* makeDisposableRuntime({});
              const started = yield* runtime.start();
              yield* publishCatalog(started, runtime);
            }),
          )
          .pipe(Effect.provideService(Scope.Scope, processScope));
      },
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: "90 seconds",
        orElse: () =>
          Effect.fail(
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: antigravityNotice("driverModelRefreshTimedOut").message,
            }),
          ),
      }),
      Effect.tapError((cause) =>
        isAntigravitySignInRequiredError(cause)
          ? provider.onAuthRequired
          : // The health check reports setup failures too, so re-run it to put this one on the card.
            cause._tag === "ProviderSetupError"
            ? provider.snapshot.refresh
            : Effect.void,
      ),
      Effect.mapError((cause) =>
        cause._tag === "ProviderDriverError"
          ? cause
          : new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: isAntigravitySignInRequiredError(cause)
                ? "Sign in to Antigravity in provider settings before refreshing models."
                : cause._tag === "ProviderSetupError" &&
                    (cause.operation === "configure" ||
                      cause.operation === "resolve" ||
                      cause.operation === "start")
                  ? cause.detail
                  : cause._tag === "AcpTransportError" &&
                      isProviderSetupError(cause.cause) &&
                      cause.cause.operation === "runtime"
                    ? cause.cause.detail
                    : refreshFailureDetail(cause),
              cause,
            }),
      ),
    );

    // fork: asks the agent whether the CLI login works. It authenticates without a session and
    // without a browser, so a signed-out CLI only reports that sign-in is needed. Leaving the scope,
    // on the timeout too, stops the agent.
    let lastSharedSignInCheck:
      | { readonly at: number; readonly outcome: SharedLoginOutcome }
      | undefined;
    const checkSharedLogin: () => Effect.Effect<SharedLoginOutcome> = Effect.fn(
      "AntigravityDriver.checkSharedLogin",
    )(
      function* () {
        const processScope = yield* Scope.make();
        yield* Effect.addFinalizer((exit) => Scope.close(processScope, exit));
        yield* authFlow
          .withProcess(
            Scope.close(processScope, Exit.void),
            Effect.gen(function* () {
              const runtime = yield* makeDisposableRuntime({});
              yield* runtime.authenticate?.(auth.authMethod) ?? Effect.void;
            }),
          )
          .pipe(Effect.provideService(Scope.Scope, processScope));
        return "signed-in" as const;
      },
      Effect.scoped,
      Effect.timeoutOption(SHARED_LOGIN_CHECK_TIMEOUT_MS),
      Effect.map((outcome): SharedLoginOutcome =>
        outcome._tag === "Some" ? outcome.value : "unknown",
      ),
      Effect.catch((cause) =>
        Effect.succeed<SharedLoginOutcome>(
          isAntigravitySignInRequiredError(cause) ? "sign-in-required" : "unknown",
        ),
      ),
    );
    const silentSignIn: Effect.Effect<void> = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const last = lastSharedSignInCheck;
      if (
        last !== undefined &&
        now - last.at <
          (last.outcome === "unknown" ? SHARED_SIGN_IN_RETRY_MS : SHARED_SIGN_IN_RECHECK_MS)
      ) {
        return;
      }
      // Instances that share the CLI login share the answer; the executable names the keyring's owner.
      const executable = yield* installation
        .resolve(settings.binaryPath, processEnvironment)
        .pipe(Effect.option);
      if (executable._tag === "None") return;
      const outcome = yield* runSharedLoginCheck(
        executable.value.executablePath,
        checkSharedLogin(),
      );
      lastSharedSignInCheck = { at: yield* Clock.currentTimeMillis, outcome };
      if (outcome === "signed-in") yield* provider.onAuthConfirmed;
      else if (outcome === "sign-in-required") yield* provider.onAuthRequired;
      else yield* provider.onAuthUnknown;
    });

    return {
      instanceId,
      driverKind: DRIVER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: provider.snapshot,
      snapshotForCwd: (cwd) =>
        !enabled
          ? provider.snapshot.getSnapshot
          : discoverAntigravitySkills({ cwd, userHome, profileDirectory }).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.flatMap((skills) => provider.snapshotForCwd(cwd, skills)),
              Effect.mapError(
                (cause) =>
                  new ProviderDriverError({
                    driver: DRIVER,
                    instanceId,
                    detail: "Could not read Antigravity workspace skills.",
                    cause,
                  }),
              ),
            ),
      orchestrationAdapter,
      textGeneration,
      auth: withSetupNotices(authFlow.controller), // fork:
      invalidateCaches: installation.invalidateUpdateCheck,
      refreshModels,
      // fork: the Usage page and its refresh button are the only things that read limits.
      ...(usage
        ? {
            readUsageLimitsOnDemand: (request: "view" | "refresh") =>
              request === "refresh" ? provider.readUsageNow : provider.readUsageForView,
          }
        : {}),
    } satisfies ProviderInstance;
  }),
};
