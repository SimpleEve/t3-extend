import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type AntigravitySettings,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient } from "effect/http";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AntigravityInstallation from "../AntigravityInstallation.ts";
import { SHARED_LOGIN_CHECK_TIMEOUT_MS } from "../antigravitySharedLoginCheck.ts";
import {
  ANTIGRAVITY_AUTH_STDOUT_PREFIX,
  resolveAntigravityInstanceDirectories,
} from "../antigravityAuthSupport.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import * as ModelManifest from "../ModelManifest.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver"; // fork:
import { knownProviderFailureMessage } from "@t3tools/provider-core/server/failure";
import { resolveProviderCompatibility } from "../providerCompatibility.ts";
import { makeAntigravityAccountPool } from "../antigravityAccountPool.ts"; // fork:
import {
  hydrateCachedProvider,
  readProviderStatusCache,
  writeProviderStatusCache,
} from "../providerStatusCache.ts"; // fork:
import { mergeProviderSnapshot } from "../ProviderRegistry.ts"; // fork:
import { AntigravityDriver } from "./AntigravityDriver.ts";
import * as ProviderHostLive from "../ProviderHostLive.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";

const hostPlatform = HostProcess.Platform.defaultValue();
const windowsHost = hostPlatform === "win32";
const decodeRequest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      method: Schema.optional(Schema.String),
      params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);
const blockedCredentialKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_GENAI_USE_VERTEXAI",
]);

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

const noManagedRuntime: ProviderInstallState = {
  driver: ProviderDriverKind.make("antigravity"),
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};

const outdatedManagedRuntime: ProviderInstallState = {
  ...noManagedRuntime,
  version: "1.5.18",
  installedVersion: "1.5.17",
  canRemove: true,
};

const makeHarness = Effect.fn("makeAntigravityDriverHarness")(function* (
  options: {
    readonly config?: Partial<AntigravitySettings>;
    readonly enabled?: boolean;
    /** Extra instance variables, such as ones a parent T3 turn already exported. */
    readonly environment?: ReadonlyArray<{ readonly name: string; readonly value: string }>;
    /** The profile's stored sign-in and how the quota host answers it. Defaults to signed in. */
    readonly account?: "signed-in" | "quota-failed" | "signed-out";
    /** Runs as the default instance (`antigravity`), whose profile is wiped before and after. */
    readonly defaultInstance?: boolean;
    /** Leaves the marker a profile sign-in once recorded, with no token. */
    readonly profileLoginMarker?: boolean;
    // fork: saved Google accounts of a separate sign-in, the last one in use; each reads as its own account.
    readonly pooledAccounts?: ReadonlyArray<string>;
    // fork: a `/usage` run is counted at once and prints its answer only when this is done.
    readonly quotaGate?: Deferred.Deferred<void>;
    // fork: the tier the agent names in its `session/new` answer, as `{ id, name }`.
    readonly sessionTier?: { readonly id: string; readonly name?: string };
    /** Provider status saved by an earlier server run. */
    readonly statusCache?: (instanceId: ProviderInstanceId) => ServerProvider;
    readonly pathRuntime?: boolean;
    readonly installState?: ProviderInstallState;
    readonly manifestVersion?: string | null;
    /** The states an install started by `start` passes through, the first one included. */
    readonly installSteps?: ReadonlyArray<ProviderInstallState>;
    /** Replaces the chat default that the bundled manifest names. */
    readonly defaultChatModel?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const nodePath = yield* HostProcess.ExecutablePath;
  const baseEnv = yield* HostProcess.Environment;
  const bundledCatalog = yield* ModelCatalog.ModelCatalog;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-driver-" });
  const instanceId = ProviderInstanceId.make(
    options.defaultInstance ? "antigravity" : path.basename(root),
  );
  const mockAgentPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  const requestLog = path.join(root, "requests.jsonl");
  const directories = yield* resolveAntigravityInstanceDirectories(config.stateDir, instanceId);
  const profileDirectory = directories.profile;
  const account = options.account ?? "signed-in";
  const usageGated = options.quotaGate !== undefined; // fork:
  if (options.defaultInstance) {
    const wipe = fs.remove(profileDirectory, { recursive: true, force: true }).pipe(Effect.ignore);
    yield* wipe;
    yield* Effect.addFinalizer(() => wipe);
  }
  if (options.profileLoginMarker) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "login-source"),
      "profile\n",
    );
  }
  if (account !== "signed-out") {
    // The fixture agent does not write a token, so stand in for the one a real sign-in leaves.
    const acpDirectory = path.join(profileDirectory, "antigravity-acp");
    yield* fs.makeDirectory(acpDirectory, { recursive: true });
    yield* fs.writeFileString(
      path.join(acpDirectory, "antigravity-oauth-token"),
      JSON.stringify({
        token: {
          access_token: "access-token",
          refresh_token: "refresh-token",
          expiry: "2099-01-01T00:00:00Z",
        },
        id_token_email: "account@example.com",
      }),
    );
  }
  if (options.pooledAccounts) {
    const pool = yield* makeAntigravityAccountPool(profileDirectory);
    const currentFile = path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token");
    yield* fs.makeDirectory(path.dirname(currentFile), { recursive: true });
    for (const email of options.pooledAccounts) {
      const added = yield* pool.add(
        JSON.stringify({
          token: {
            access_token: `access-${email}`,
            refresh_token: `refresh-${email}`,
            expiry: "2099-01-01T00:00:00Z",
          },
          id_token_email: email,
        }),
      );
      yield* pool.select(added.id);
    }
  }
  const sessionTier = options.sessionTier; // fork:
  // fork: limits come from `agy -p /usage`; T3 itself sends no HTTP request for them, so any is recorded.
  const httpRequests: Array<string> = [];
  const quotaHost = HttpClient.make((request) => {
    httpRequests.push(request.url);
    return Effect.die("T3 must not send an HTTP request for limits.");
  });
  const usageGateFile = path.join(root, "usage-gate");
  const usageLog = path.join(root, "usage-runs.log");
  if (options.quotaGate) {
    const gate = options.quotaGate;
    yield* Deferred.await(gate).pipe(
      Effect.andThen(fs.writeFileString(usageGateFile, "open")),
      Effect.forkScoped,
    );
  }
  // What `agy --output-format json -p /usage` prints for the account in the private home it is given.
  const usageAnswer = JSON.stringify({
    status: "SUCCESS",
    response: "",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "gemini-5h",
                window: "5h",
                remaining_fraction: 0.9,
                reset_time: "2026-10-09T16:06:01Z",
              },
            ],
          },
        ],
      },
    },
  });
  // Ends with the vendor CLI folder, so the driver appends nothing whatever the host PATH holds.
  const instancePath = `${path.join(root, "instance-bin")}:${baseEnv.PATH ?? ""}:${baseEnv.HOME?.trim() || (yield* HostProcess.HomeDirectory)}/.local/bin`;

  const agentExecutables = new Set<string>();
  const makeExecutable = Effect.fn("AntigravityDriverTest.makeExecutable")(function* (
    name: string,
    options: {
      readonly loginRequired?: boolean;
      /** `data` of the agent's "Internal error" response to `session/new`. */
      readonly newSessionErrorData?: unknown;
      readonly initialMode?: string;
      readonly agentVersion?: string;
      // fork: an agent whose `session/new` answer names no tier.
      readonly withoutTier?: boolean;
      readonly answersVersionCheck?: boolean;
    } = {},
  ) {
    const directory = path.join(root, name);
    const executablePath = path.join(directory, "agy");
    yield* fs.makeDirectory(directory, { recursive: true });
    const authorizationUrl =
      "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=fixture-state";
    yield* fs.writeFileString(
      executablePath,
      [
        "#!/bin/sh",
        `if [ "$1" = "usage" ]; then echo 'Error: unexpected argument "usage".' >&2; exit 1; fi`,
        ...(options.loginRequired
          ? [`printf '%s\\n' ${shellQuote(ANTIGRAVITY_AUTH_STDOUT_PREFIX + authorizationUrl)}`]
          : []),
        ...(options.newSessionErrorData === undefined
          ? []
          : [
              `export T3_ACP_NEW_SESSION_ERROR_DATA=${shellQuote(JSON.stringify(options.newSessionErrorData))}`,
            ]),
        ...(options.initialMode === undefined
          ? []
          : [`export T3_ACP_INITIAL_MODE=${shellQuote(options.initialMode)}`]),
        // fork: an agent that answers the version check, whose environment is an allow list.
        ...(options.answersVersionCheck ? ["export T3_ACP_ANTIGRAVITY=1"] : []),
        // fork: print mode, as the usage read starts it: the answer comes from the private HOME's sign-in.
        'if [ "$1" = "--output-format" ]; then',
        '  [ -f "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" ] || exit 3',
        // The account whose sign-in this run was given, as the file says it.
        `  grep -o '"id_token_email":"[^"]*"' "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" | sed 's/.*:"//; s/"$//' >> ${shellQuote(usageLog)}`,
        ...(usageGated
          ? [
              `  n=0; while [ ! -e ${shellQuote(usageGateFile)} ] && [ $n -lt 600 ]; do sleep 0.05; n=$((n+1)); done`,
            ]
          : []),
        ...(account === "quota-failed"
          ? ["  exit 1"]
          : [`  printf '%s' ${shellQuote(usageAnswer)}`, "  exit 0"]),
        "fi",
        `export T3_ACP_AGENT_VERSION=${shellQuote(options.agentVersion ?? "1.5.12")}`,
        ...(sessionTier === undefined || options.withoutTier
          ? []
          : [`export T3_ACP_ANTIGRAVITY_TIER=${shellQuote(JSON.stringify(sessionTier))}`]), // fork:
        `exec ${shellQuote(nodePath)} ${shellQuote(mockAgentPath)} "$@"`,
        "",
      ].join("\n"),
    );
    yield* fs.chmod(executablePath, 0o755);
    agentExecutables.add(executablePath);
    return {
      executablePath,
      source: "managed",
      // A release number, so a `/usage` read may run; the name keeps one executable apart from another.
      version: `1.5.12+${name}`,
      managedVersionDirectory: directory,
    } satisfies AntigravityInstallation.AntigravityExecutable;
  });

  const first = yield* makeExecutable("runtime 'one");
  const second = yield* makeExecutable("runtime two");
  const signedOut = yield* makeExecutable("runtime signed-out", { loginRequired: true });
  const controls: {
    selected: AntigravityInstallation.AntigravityExecutable;
    failResolution: boolean;
    beforeAcquire: Effect.Effect<void>;
    // fork: run inside a health check, and around a file the instance renames into place.
    beforeResolve: Effect.Effect<void>;
    beforeRename: (target: string) => Effect.Effect<void>;
    afterRename: (target: string) => Effect.Effect<void>;
  } = {
    selected: options.pathRuntime ? { ...first, source: "path", version: null } : first,
    failResolution: false,
    beforeAcquire: Effect.void,
    beforeResolve: Effect.void,
    beforeRename: () => Effect.void,
    afterRename: () => Effect.void,
  };
  const acquisitions: Array<{ binaryPath: string | undefined; path: string | undefined }> = [];
  const releases: Array<string | null> = [];
  // fork: agy started only to read limits, by the `usage` subcommand or print mode's `/usage`.
  const isUsageRun = (launch: { readonly args: ReadonlyArray<string> }) =>
    launch.args[0] === "--output-format" || launch.args[0] === "usage";
  const launches: Array<{
    command: string;
    args: ReadonlyArray<string>;
    cwd: string | undefined;
    extendEnv: boolean | undefined;
    environment: Record<string, string | undefined>;
    profileDirectory: string | undefined;
    forceFileStorage: string | undefined;
    credentialKeys: ReadonlyArray<string>;
    geminiApiKey: string | undefined;
    agent: boolean;
    handle: ChildProcessSpawner.ChildProcessHandle;
  }> = [];

  const installState = yield* SubscriptionRef.make(options.installState ?? noManagedRuntime);
  const manifestVersion = yield* SubscriptionRef.make<string | null>(
    options.manifestVersion !== undefined
      ? options.manifestVersion
      : (options.installState?.version ?? null),
  );
  const updateChecked = yield* Deferred.make<void>();
  let updateCheckInvalidations = 0;
  const installSteps = options.installSteps ?? [];
  const layerInstallation = Layer.mock(AntigravityInstallation.AntigravityInstallation)({
    managedDirectory: root,
    supported: true,
    state: SubscriptionRef.get(installState),
    changes:
      installSteps.length > 0
        ? Stream.fromIterable(installSteps)
        : SubscriptionRef.changes(installState),
    latestVersion: SubscriptionRef.get(manifestVersion),
    latestVersionChanges: SubscriptionRef.changes(manifestVersion),
    start: Effect.succeed(installSteps[0] ?? noManagedRuntime),
    checkForUpdate: Deferred.succeed(updateChecked, undefined).pipe(Effect.asVoid),
    fetchChannelVersion: SubscriptionRef.get(manifestVersion),
    invalidateUpdateCheck: Effect.sync(() => {
      updateCheckInvalidations += 1;
    }),
    compatibility: (version) =>
      Effect.succeed(
        resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          ProviderDriverKind.make("antigravity"),
          version,
        ),
      ),
    resolve: () =>
      Effect.gen(function* () {
        yield* controls.beforeResolve; // fork:
        if (controls.failResolution) {
          return yield* new AntigravityInstallation.AntigravityInstallationError({
            operation: "resolve",
            detail: "Fixture resolution failed.",
          });
        }
        return controls.selected;
      }),
    acquire: (binaryPath, environment) =>
      Effect.gen(function* () {
        acquisitions.push({ binaryPath, path: environment?.PATH });
        yield* controls.beforeAcquire;
        if (controls.failResolution) {
          return yield* new AntigravityInstallation.AntigravityInstallationError({
            operation: "resolve",
            detail: "Fixture resolution failed.",
          });
        }
        const selected = controls.selected;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releases.push(selected.version);
          }),
        );
        return selected;
      }),
  });
  const observedSpawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag !== "StandardCommand")
        return yield* Effect.die("Unexpected process pipeline.");
      const handle = yield* spawner.spawn(command);
      const environment = command.options.env ?? {};
      const env = (name: string) => {
        const value = environment[name];
        return Redacted.isRedacted(value) ? Redacted.value(value) : value;
      };
      launches.push({
        command: command.command,
        args: command.args.map(String),
        cwd: command.options.cwd,
        extendEnv: command.options.extendEnv,
        environment: Object.fromEntries(Object.keys(environment).map((name) => [name, env(name)])),
        profileDirectory: env("GEMINI_HOME"),
        forceFileStorage: env("AGY_ACP_FORCE_FILE_STORAGE"),
        credentialKeys: Object.keys(environment).filter((key) =>
          blockedCredentialKeys.has(key.toUpperCase()),
        ),
        geminiApiKey: env("GEMINI_API_KEY"),
        agent: agentExecutables.has(command.command),
        handle,
      });
      return handle;
    }),
  );
  if (options.statusCache) {
    yield* writeProviderStatusCache({
      filePath: path.join(config.providerStatusCacheDir, `${instanceId}.json`),
      provider: options.statusCache(instanceId),
    });
  }
  // fork: calling it again on the same profile is a server restart.
  const createInstance = (config: Partial<AntigravitySettings> = {}) =>
    AntigravityDriver.create({
      instanceId,
      displayName: "Google test account",
      enabled: options.enabled ?? true,
      config: { ...AntigravityDriver.defaultConfig(), ...options.config, ...config },
      environment: [
        { name: "PATH", value: instancePath },
        { name: "T3_ACP_ANTIGRAVITY", value: "1" },
        { name: "T3_ACP_REQUEST_LOG_PATH", value: requestLog },
        { name: "GEMINI_API_KEY", value: "must-not-be-used" },
        { name: "google_api_key", value: "must-not-be-used" },
        { name: "GOOGLE_APPLICATION_CREDENTIALS", value: "/must-not-be-used.json" },
        { name: "GOOGLE_GENAI_USE_VERTEXAI", value: "true" },
        { name: "GEMINI_HOME", value: "/must-not-be-used" },
        { name: "BROWSER", value: "must-not-run" },
        ...(options.environment ?? []),
      ].map((variable) => ({ ...variable, sensitive: false })),
    }).pipe(
      Effect.provide(layerInstallation),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, observedSpawner),
      Effect.provideService(HttpClient.HttpClient, quotaHost),
      // fork:
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        rename: (from, to) =>
          Effect.suspend(() => controls.beforeRename(to)).pipe(
            Effect.andThen(fs.rename(from, to)),
            Effect.tap(() => controls.afterRename(to)),
          ),
      }),
      Effect.provideService(
        ModelCatalog.ModelCatalog,
        options.defaultChatModel === undefined
          ? bundledCatalog
          : ModelCatalog.ModelCatalog.of({
              ...bundledCatalog,
              current: () =>
                Effect.succeed({ models: [], defaultChatModel: options.defaultChatModel }),
            }),
      ),
    );
  const instance = yield* createInstance();
  const refresh = instance.refreshModels;
  if (!refresh) return yield* Effect.die("Antigravity does not expose model refresh.");
  const readRequests = Effect.gen(function* () {
    if (!(yield* fs.exists(requestLog))) return [];
    const text = yield* fs.readFileString(requestLog);
    return yield* Effect.forEach(text.split(/\r?\n/u).filter(Boolean), (line) =>
      decodeRequest(line),
    );
  });
  const assertClosed = Effect.gen(function* () {
    for (const launch of launches) {
      yield* launch.handle.exitCode.pipe(Effect.ignore);
      expect(yield* launch.handle.isRunning).toBe(false);
      // `agy usage` keeps its home so later reads reuse the copied token.
      if (launch.cwd && launch.args[0] !== "usage")
        expect(yield* fs.exists(launch.cwd)).toBe(false);
    }
  });
  return {
    httpRequests, // fork:
    // fork: whose sign-in each `/usage` run was given, in order.
    usageAccounts: fs.readFileString(usageLog).pipe(
      Effect.map((text) => text.split("\n").filter(Boolean)),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    ),
    // fork: every `agy usage --json` or `agy --output-format json -p /usage` that was started.
    usageRuns: () => launches.filter(isUsageRun),
    // fork: the agent processes of sessions and checks, not the usage reads.
    agentLaunches: () => launches.filter((launch) => launch.agent && !isUsageRun(launch)),
    createInstance, // fork:
    // fork: the Usage page being opened, which is when limits are read.
    viewUsage: (target: ProviderInstance = instance) =>
      target.readUsageLimitsOnDemand?.("view") ??
      Effect.die("Antigravity does not read limits on demand."),
    instance,
    refresh,
    makeExecutable,
    fs,
    path,
    profileDirectory,
    directories,
    instancePath,
    first,
    second,
    signedOut,
    controls,
    installState,
    updateChecked,
    updateCheckInvalidations: () => updateCheckInvalidations,
    acquisitions,
    releases,
    launches,
    readRequests,
    assertClosed,
  };
});

const layerDeps = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-antigravity-driver-config-",
}).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("Unexpected quota request")),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
);
const layerTest = ProviderHostLive.layer.pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(layerDeps),
);

it.layer(layerTest)("AntigravityDriver", (it) => {
  it.effect.skipIf(windowsHost)(
    "refreshes the selected executable and limits form capabilities to chat",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.status).toBe("ready");
        expect(snapshot.auth.status).toBe("authenticated");
        expect(snapshot.models.map((model) => model.slug)).toEqual([
          "gemini-test-low",
          "gemini-test-high",
        ]);
        expect(snapshot.models[0]?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        expect(snapshot.models.every((model) => model.isLegacy !== true)).toBe(true);
        expect(snapshot.slashCommands.map((command) => command.name)).toEqual(["plan", "logout"]);
        expect(snapshot.supportsTextGeneration).toBe(true);
        h.controls.selected = h.second;
        yield* h.refresh();

        expect(h.acquisitions).toEqual([
          { binaryPath: "", path: h.instancePath },
          { binaryPath: "", path: h.instancePath },
        ]);
        const agentLaunches = h.launches.filter((launch) => launch.agent);
        expect(agentLaunches.map((launch) => launch.command)).toEqual([
          h.first.executablePath,
          h.second.executablePath,
        ]);
        for (const launch of agentLaunches) {
          expect(launch.args).toEqual([
            "acp",
            "--gemini-dir",
            h.profileDirectory,
            "--app-data-dir",
            "antigravity-acp",
          ]);
          expect(launch.profileDirectory).toBe(h.profileDirectory);
          expect(launch.forceFileStorage).toBe("1");
          expect(launch.extendEnv).toBe(false);
        }
        for (const launch of h.launches) expect(launch.credentialKeys).toEqual([]);
        expect(h.releases).toEqual([h.first.version, h.second.version]);
        const requests = yield* h.readRequests;
        const refreshMethods = [
          "initialize",
          "auth/login",
          "session/new",
          "session/set_config_option",
          "session/set_config_option",
        ];
        expect(requests.map((request) => request.method)).toEqual([
          ...refreshMethods,
          ...refreshMethods,
        ]);
        // Each refresh reads the other model's levels, then restores the model it started on.
        expect(
          requests
            .filter((request) => request.method === "session/set_config_option")
            .map((request) => [request.params?.configId, request.params?.value]),
        ).toEqual([
          ["model", "gemini-test-high"],
          ["model", "gemini-test-low"],
          ["model", "gemini-test-high"],
          ["model", "gemini-test-low"],
        ]);
        expect(
          requests
            .filter((request) => request.method === "auth/login")
            .map((request) => request.params?.methodId),
        ).toEqual(["oauth-personal", "oauth-personal"]);
        expect(
          requests
            .filter((request) => request.method === "session/new")
            .map((request) => request.params?.mcpServers),
        ).toEqual([[], []]);
        yield* h.assertClosed;
        yield* h.instance.textGeneration
          .generateThreadTitle({
            cwd: h.profileDirectory,
            message: "Name this thread",
            modelSelection: { instanceId: h.instance.instanceId, model: "gemini-test-low" },
          })
          .pipe(Effect.ignore);
        const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-chat-" });
        const threadId = ThreadId.make("thread-antigravity-capabilities");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "approval-required",
          interactionMode: "default",
          cwd: workspace,
        });
        const modelSelection = { instanceId: h.instance.instanceId, model: "gemini-test-low" };
        const session = yield* h.instance.orchestrationAdapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-antigravity-capabilities"),
          modelSelection,
          runtimePolicy,
        });
        yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });

        const helper = {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          session: { notices: {}, compaction: {} },
        };
        expect(
          (yield* h.readRequests)
            .filter((request) => request.method === "initialize")
            .map((request) => request.params?.clientCapabilities),
        ).toEqual([
          // Two model refreshes, then thread title generation.
          helper,
          helper,
          helper,
          {
            fs: { readTextFile: true, writeTextFile: false },
            terminal: false,
            session: { notices: {}, compaction: {} },
            elicitation: { form: {} },
          },
        ]);

        // The agy CLI rejects `yolo` and `auto_edit`; it stays in `default` and T3 answers its requests.
        h.controls.selected = yield* h.makeExecutable("runtime cli", { initialMode: "auto_edit" });
        for (const runtimeMode of ["full-access", "auto-accept-edits"] as const) {
          const requestsBefore = (yield* h.readRequests).length;
          const cliThreadId = ThreadId.make(`thread-antigravity-cli-${runtimeMode}`);
          const cliPolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode,
            interactionMode: "default",
            cwd: workspace,
          });
          const cliSession = yield* h.instance.orchestrationAdapter.openSession({
            threadId: cliThreadId,
            providerSessionId: ProviderSessionId.make(`provider-session-cli-${runtimeMode}`),
            modelSelection,
            runtimePolicy: cliPolicy,
          });
          yield* cliSession.ensureThread({
            threadId: cliThreadId,
            modelSelection,
            runtimePolicy: cliPolicy,
          });
          expect(h.launches.at(-1)?.args).toEqual([
            "acp",
            "--gemini-dir",
            h.profileDirectory,
            "--app-data-dir",
            "antigravity-acp",
          ]);
          expect(
            (yield* h.readRequests)
              .slice(requestsBefore)
              .filter(
                (request) =>
                  request.method === "session/set_config_option" &&
                  request.params?.configId === "mode",
              )
              .map((request) => request.params?.value),
          ).toEqual(["default"]);
        }
      }),
  );

  it.effect.skipIf(windowsHost)(
    "gives a thread session its own T3 thread and MCP fallback environment",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          environment: [
            { name: "T3CODE_THREAD_ID", value: "thread-antigravity-ambient" },
            { name: "T3_ACP_MCP_ENDPOINT", value: "http://127.0.0.1:9/ambient" },
            { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer ambient-token" },
            { name: "T3_ACP_MCP_NODE", value: "/ambient/node" },
            { name: "T3_ACP_MCP_ENTRYPOINT", value: "/ambient/entrypoint.mjs" },
          ],
        });
        yield* h.refresh();
        const endpoint = "http://127.0.0.1:43126/mcp";
        const threadId = ThreadId.make("thread-antigravity-process-environment");
        yield* (yield* McpProviderSessions.McpProviderSessions).set({
          environmentId: EnvironmentId.make("environment-antigravity-process-environment"),
          threadId,
          providerSessionId: "mcp-session-antigravity-process-environment",
          providerInstanceId: h.instance.instanceId,
          endpoint,
          authorizationHeader: "Bearer antigravity-thread-token",
          browserToolsAvailable: false,
        });
        // Running from source, the fallback entrypoint is this process's script.
        const entrypoint = h.path.resolve(process.argv[1]!);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-environment-" });
            const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "approval-required",
              interactionMode: "default",
              cwd: workspace,
            });
            const modelSelection = { instanceId: h.instance.instanceId, model: "gemini-test-low" };
            const session = yield* h.instance.orchestrationAdapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(
                "provider-session-antigravity-process-environment",
              ),
              modelSelection,
              runtimePolicy,
            });
            yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
          }),
        );

        // Gemini Enterprise can strip the native MCP servers, and the documented `acp-mcp-call`
        // fallback reads these from the shell.
        const agentLaunches = h.launches.filter(
          (launch) => launch.command === h.first.executablePath,
        );
        expect(agentLaunches).toHaveLength(2);
        expect(agentLaunches[1]?.environment).toMatchObject({
          T3CODE_THREAD_ID: threadId,
          T3_ACP_MCP_ENDPOINT: endpoint,
          T3_ACP_MCP_AUTHORIZATION: "Bearer antigravity-thread-token",
          T3_ACP_MCP_NODE: process.execPath,
          T3_ACP_MCP_ENTRYPOINT: entrypoint,
        });
        // Model refresh and sign-in launches are not part of a thread.
        expect(agentLaunches[0]?.environment).toMatchObject({
          T3CODE_THREAD_ID: "thread-antigravity-ambient",
          T3_ACP_MCP_ENDPOINT: "http://127.0.0.1:9/ambient",
          T3_ACP_MCP_AUTHORIZATION: "Bearer ambient-token",
          T3_ACP_MCP_NODE: "/ambient/node",
          T3_ACP_MCP_ENTRYPOINT: "/ambient/entrypoint.mjs",
        });
        yield* h.assertClosed;
      }),
  );

  // 1.5.0 offers Claude and GPT only to allowlisted editors such as Zed, so the manifest rates it broken.
  for (const agentVersion of ["1.4.5", "1.5.0"] as const) {
    it.effect.skipIf(windowsHost)(
      `refuses to open a session on a PATH executable at ${agentVersion}`,
      () =>
        Effect.gen(function* () {
          const h = yield* makeHarness();
          const old = yield* h.makeExecutable("runtime old", { agentVersion });
          h.controls.selected = { ...old, source: "path", version: null };
          const threadId = ThreadId.make("thread-antigravity-old-runtime");
          const modelSelection = { instanceId: h.instance.instanceId, model: "gemini-test-low" };
          const error = yield* Effect.scoped(
            Effect.gen(function* () {
              const workspace = yield* h.fs.makeTempDirectoryScoped({
                prefix: "t3-ag-old-runtime-",
              });
              const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                runtimeMode: "approval-required",
                interactionMode: "default",
                cwd: workspace,
              });
              const session = yield* h.instance.orchestrationAdapter.openSession({
                threadId,
                providerSessionId: ProviderSessionId.make(
                  "provider-session-antigravity-old-runtime",
                ),
                modelSelection,
                runtimePolicy,
              });
              yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
            }),
          ).pipe(Effect.flip);
          const message = `Antigravity ${agentVersion} does not work with this T3 Code release. Update the Antigravity executable at ${old.executablePath} to >=1.5.22 <2, then retry.`;
          expect(knownProviderFailureMessage(error)).toBe(message);
          expect((yield* h.refresh().pipe(Effect.flip)).detail).toBe(message);
          const methods = (yield* h.readRequests).map((request) => request.method);
          expect(methods).toContain("initialize");
          expect(methods).not.toContain("session/new");
          yield* h.assertClosed;
        }),
    );
  }

  it.effect.skipIf(windowsHost)(
    "closes refresh processes and clears account metadata when Google sign-in is required",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        h.controls.selected = h.signedOut;
        const error = yield* h.refresh().pipe(Effect.flip);
        expect(error.detail).toContain("Sign in to Antigravity");
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth.status).toBe("unauthenticated");
        expect(snapshot.models).toEqual([]);
        expect(snapshot.slashCommands).toEqual([]);
        expect(snapshot.supportsTextGeneration).toBe(false);
        expect(h.acquisitions).toHaveLength(2);
        expect(h.releases).toEqual([h.first.version, h.signedOut.version]);
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)("reports a profile without a stored sign-in as signed out", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ account: "signed-out" });
      expect(yield* h.fs.exists(h.path.join(h.profileDirectory, "antigravity-acp"))).toBe(false);
      yield* h.instance.snapshot.refresh;
      expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
        installed: true,
        status: "warning",
        auth: { status: "unauthenticated" },
      });
    }),
  );

  // fork: the default instance signs in from the agy CLI's own login instead of asking again.
  it.effect.skipIf(windowsHost)(
    "uses the agy CLI login without a token in the profile, once, and leaves its sign-out alone",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", config: { loginSource: "cli" } });
        yield* h.instance.snapshot.refresh;
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          installed: true,
          status: "ready",
          auth: { status: "authenticated" },
        });
        const agentLaunches = () => h.agentLaunches();
        expect(agentLaunches()).toHaveLength(1);
        expect(agentLaunches()[0]?.profileDirectory).toBe(h.profileDirectory);
        for (const launch of h.launches) expect(launch.forceFileStorage).toBeUndefined();
        expect(
          yield* h.fs.exists(
            h.path.join(h.profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
          ),
        ).toBe(false);
        // Only the login is checked: no session, so no MCP servers, hooks or browser can start.
        expect((yield* h.readRequests).map((request) => request.method)).toEqual([
          "initialize",
          "auth/login",
        ]);
        yield* h.assertClosed;

        const logout = h.instance.auth?.logout;
        if (!logout) return yield* Effect.die("Antigravity does not expose sign-out.");
        const error = yield* logout(Effect.void).pipe(Effect.flip);
        expect(error.detail).toContain("agy CLI");
        expect(agentLaunches()).toHaveLength(1);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "asks to sign in when the agy CLI is signed out, and does not start the agent on every check",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", config: { loginSource: "cli" } });
        h.controls.selected = h.signedOut;
        yield* h.instance.snapshot.refresh;
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          status: "warning",
          auth: { status: "unauthenticated" },
        });
        yield* h.instance.snapshot.refresh;
        expect(h.agentLaunches()).toHaveLength(1);
        yield* h.assertClosed;
      }),
  );

  // fork: the default instance with no setting changed, as a user who never opened Login source.
  it.effect.skipIf(windowsHost)(
    "the default instance on automatic signs in from the agy CLI without any setting",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", defaultInstance: true });
        expect(h.instance.instanceId).toBe("antigravity");
        yield* h.instance.snapshot.refresh;
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          status: "ready",
          auth: { status: "authenticated" },
        });
        expect(h.launches.length).toBeGreaterThan(0);
        for (const launch of h.launches) expect(launch.forceFileStorage).toBeUndefined();
        expect(
          yield* h.fs.exists(h.path.join(h.profileDirectory, "antigravity-acp", "login-source")),
        ).toBe(false);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "the default instance keeps its own sign-in after the token is gone, so a restart never swaps accounts",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          defaultInstance: true,
          profileLoginMarker: true,
        });
        yield* h.instance.snapshot.refresh;
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          auth: { status: "unauthenticated" },
        });
        // Signed out of its own account: the agent is never asked about the CLI's.
        expect(h.launches).toEqual([]);
        yield* h.refresh().pipe(Effect.ignore);
        for (const launch of h.launches) expect(launch.forceFileStorage).toBe("1");
      }),
  );

  it.effect.skipIf(windowsHost)(
    "records a profile sign-in the first time its token is seen, and keeps it when the token goes",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-in" });
        const acpDirectory = h.path.join(h.profileDirectory, "antigravity-acp");
        expect(yield* h.fs.exists(h.path.join(acpDirectory, "login-source"))).toBe(true);
        yield* h.fs.remove(h.path.join(acpDirectory, "antigravity-oauth-token"));
        expect(yield* h.fs.exists(h.path.join(acpDirectory, "login-source"))).toBe(true);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "ignores a token left in the profile when the sign-in is the agy CLI's",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-in",
          config: { loginSource: "cli", readUsageLimits: true },
        });
        yield* h.viewUsage();
        expect(
          (yield* h.instance.snapshot.getSnapshot).usageLimits?.unavailable?.message,
        ).toContain("agy CLI");
      }),
  );

  it.effect.skipIf(windowsHost)(
    "stops waiting for a hung agent once its budget is spent, and leaves the account unchecked",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", config: { loginSource: "cli" } });
        const inside = yield* Deferred.make<void>();
        h.controls.beforeAcquire = Deferred.succeed(inside, undefined).pipe(
          Effect.andThen(Effect.never),
        );
        const refresh = yield* Effect.forkChild(h.instance.snapshot.refresh);
        yield* Deferred.await(inside);
        yield* TestClock.adjust(SHARED_LOGIN_CHECK_TIMEOUT_MS);
        yield* Fiber.join(refresh);
        // A timeout is not "signed out": the account stays unchecked.
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          auth: { status: "unknown" },
        });
        expect(h.releases).toEqual([]);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "replaces a stale signed-out state with unchecked when the agent cannot answer, and retries soon",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", config: { loginSource: "cli" } });
        h.controls.selected = h.signedOut;
        yield* h.instance.snapshot.refresh;
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          auth: { status: "unauthenticated" },
        });

        // Past the signed-out recheck the agent hangs: the answer is "unknown", not "still signed out".
        yield* TestClock.adjust("301 seconds");
        h.controls.selected = h.first;
        const inside = yield* Deferred.make<void>();
        h.controls.beforeAcquire = Deferred.succeed(inside, undefined).pipe(
          Effect.andThen(Effect.never),
        );
        const hung = yield* Effect.forkChild(h.instance.snapshot.refresh);
        yield* Deferred.await(inside);
        yield* TestClock.adjust(SHARED_LOGIN_CHECK_TIMEOUT_MS);
        yield* Fiber.join(hung);
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          status: "warning",
          auth: { status: "unknown" },
        });

        // A doubt is not the five-minute signed-out wait: it waits a minute, then asks again.
        const asked = h.acquisitions.length;
        h.controls.beforeAcquire = Effect.void;
        yield* h.instance.snapshot.refresh;
        expect(h.acquisitions.length).toBe(asked);
        yield* TestClock.adjust("60 seconds");
        yield* h.instance.snapshot.refresh;
        expect(h.acquisitions.length).toBe(asked + 1);
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          status: "ready",
          auth: { status: "authenticated" },
        });
      }),
  );

  it.effect.skipIf(windowsHost)(
    "keeps an instance that already holds its own sign-in on file storage",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-in", config: { loginSource: "auto" } });
        yield* h.refresh();
        expect(h.launches.length).toBeGreaterThan(0);
        for (const launch of h.launches) expect(launch.forceFileStorage).toBe("1");
      }),
  );

  it.effect.skipIf(windowsHost)(
    "reports a stored sign-in whose quota read succeeds as signed in without starting an agent session",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-in",
          config: { readUsageLimits: true },
        });
        yield* h.viewUsage();
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          status: "ready",
          installed: true,
          auth: { status: "authenticated" },
        });
        // Only the limits were asked for, by agy's own /usage, and over no HTTP of T3's.
        expect(h.agentLaunches()).toEqual([]);
        expect(h.usageRuns()).toHaveLength(1);
        expect(h.usageRuns()[0]?.args).toEqual(["--output-format", "json", "-p", "/usage"]);
        expect(h.httpRequests).toEqual([]);
      }),
  );

  // fork: Google says reading quota can get an account flagged, so it is off unless the instance asks.
  it.effect.skipIf(windowsHost)(
    "sends no quota request and publishes no limits unless the instance turns quota reading on",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-in" });
        yield* h.instance.snapshot.refresh;
        // Nothing verified the stored token with Google, so the account stays unchecked, as upstream's does.
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          installed: true,
          status: "warning",
          auth: { status: "unknown" },
        });
        expect((yield* h.instance.snapshot.getSnapshot).usageLimits).toBeUndefined();
        // Nor is there anything the Usage page could ask for.
        expect(h.instance.readUsageLimitsOnDemand).toBeUndefined();
        expect(h.usageRuns()).toEqual([]);
        expect(h.httpRequests).toEqual([]);
        expect(h.launches).toEqual([]);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "keeps a stored sign-in whose quota read fails unchecked rather than signed out",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "quota-failed",
          config: { readUsageLimits: true },
        });
        yield* h.viewUsage();
        expect((yield* h.instance.snapshot.getSnapshot).usageLimits?.unavailable?.reason).toBe(
          "probeFailed",
        );
        expect(yield* h.instance.snapshot.getSnapshot).toMatchObject({
          installed: true,
          status: "warning",
          auth: { status: "unknown" },
        });
      }),
  );

  it.effect.skipIf(windowsHost)(
    "reports an outdated managed runtime as a provider update (#43402)",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ installState: outdatedManagedRuntime });
        h.controls.selected = yield* h.makeExecutable("1.5.17", { agentVersion: "1.5.17" });
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.versionAdvisory?.status).toBe("behind_latest");
        expect(snapshot.versionAdvisory?.latestVersion).toBe("1.5.18");
        expect(snapshot.versionAdvisory?.canUpdate).toBe(true);
        // An install replaces the runtime before the next probe reads its version.
        yield* SubscriptionRef.set(h.installState, {
          ...outdatedManagedRuntime,
          installedVersion: "1.5.18",
        });
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory?.status).toBe("current");
        yield* h.instance.invalidateCaches ?? Effect.void;
        expect(h.updateCheckInvalidations()).toBe(1);
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "routes outdated standalone PATH agy updates through agy update even when an older managed runtime exists",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fakeHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-home-" });
        const standalonePath = path.join(fakeHome, ".local", "bin", "agy");
        yield* fs.makeDirectory(path.dirname(standalonePath), { recursive: true });
        yield* fs.writeFileString(standalonePath, "\x7fELF-fake-agy", { mode: 0o755 });
        const realStandalonePath = yield* fs.realPath(standalonePath);

        const h = yield* makeHarness({
          environment: [{ name: "HOME", value: fakeHome }],
          installState: {
            ...outdatedManagedRuntime,
            installedVersion: "1.5.10",
            version: "1.5.18",
          },
        });
        h.controls.selected = {
          executablePath: standalonePath,
          source: "path",
          version: "1.5.11",
          managedVersionDirectory: null,
        };
        yield* h.instance.snapshot.refresh;
        yield* Deferred.await(h.updateChecked);
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.version).toBe("1.5.11");
        expect(snapshot.setup?.canInstall).toBe(false);
        expect(snapshot.versionAdvisory).toMatchObject({
          status: "behind_latest",
          currentVersion: "1.5.11",
          latestVersion: "1.5.18",
          canUpdate: true,
          updateCommand: "agy update",
        });
        const maintenance = yield* h.instance.snapshot.resolveMaintenance();
        expect(maintenance.managedUpdate).toBeUndefined();
        expect(maintenance.latestVersion).toBeNull();
        expect(maintenance.requireVerifiedLatestVersion).toBe(true);
        expect(yield* maintenance.lookupLatestVersion ?? Effect.succeed(null)).toBe("1.5.18");
        expect(maintenance.update).toMatchObject({
          executable: realStandalonePath,
          args: ["update"],
          command: "agy update",
        });
        // Present as undefined so the runner's extendEnv spawn removes a host value.
        expect(Object.hasOwn(maintenance.update?.env ?? {}, "AGY_CLI_DISABLE_AUTO_UPDATE")).toBe(
          true,
        );
        expect(maintenance.update?.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBeUndefined();

        // A PATH agy at the manifest version stays current even if a newer managed build pins
        // installer state.version above the manifest.
        yield* SubscriptionRef.set(h.installState, {
          ...outdatedManagedRuntime,
          installedVersion: "1.5.20",
          version: "1.5.20",
        });
        h.controls.selected = {
          executablePath: standalonePath,
          source: "path",
          version: "1.5.18",
          managedVersionDirectory: null,
        };
        yield* h.instance.snapshot.refresh;
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory).toMatchObject({
          status: "current",
          latestVersion: "1.5.18",
        });
      }),
  );

  it.effect.skipIf(windowsHost)(
    "keeps package-managed, wrapped, read-only, and non-standard PATH agy installs manual-only",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fakeHome = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-manual-home-" });
        const localBin = path.join(fakeHome, ".local", "bin");
        yield* fs.makeDirectory(localBin, { recursive: true });

        // 1. A wrapper script at ~/.local/bin/agy must stay manual-only.
        const wrapperPath = path.join(localBin, "agy");
        yield* fs.writeFileString(wrapperPath, '#!/bin/sh\nexec /opt/agy "$@"\n', { mode: 0o755 });
        const realWrapperPath = yield* fs.realPath(wrapperPath);

        // 2. A Homebrew Cellar binary symlinked from PATH must stay manual-only.
        const brewTarget = path.join(
          fakeHome,
          "opt",
          "homebrew",
          "Cellar",
          "agy",
          "1.5.11",
          "bin",
          "agy",
        );
        yield* fs.makeDirectory(path.dirname(brewTarget), { recursive: true });
        yield* fs.writeFileString(brewTarget, "\x7fELF-brew-agy", { mode: 0o755 });
        const brewLink = path.join(fakeHome, "brew-bin", "agy");
        yield* fs.makeDirectory(path.dirname(brewLink), { recursive: true });
        yield* fs.symlink(brewTarget, brewLink);
        const realBrewTarget = yield* fs.realPath(brewTarget);

        // 3. A native binary outside ~/.local/bin must stay manual-only.
        const customDirBinary = path.join(fakeHome, "custom-bin", "agy");
        yield* fs.makeDirectory(path.dirname(customDirBinary), { recursive: true });
        yield* fs.writeFileString(customDirBinary, "\x7fELF-custom-agy", { mode: 0o755 });
        const realCustomBinary = yield* fs.realPath(customDirBinary);

        const h = yield* makeHarness({
          environment: [{ name: "HOME", value: fakeHome }],
          installState: {
            ...noManagedRuntime,
            version: "1.5.18",
          },
        });

        for (const [candidate, expectedInstallPath] of [
          [wrapperPath, realWrapperPath],
          [brewLink, realBrewTarget],
          [customDirBinary, realCustomBinary],
        ] as const) {
          h.controls.selected = {
            executablePath: candidate,
            source: "path",
            version: "1.5.11",
            managedVersionDirectory: null,
          };
          yield* h.instance.snapshot.refresh;
          const snapshot = yield* h.instance.snapshot.getSnapshot;
          expect(snapshot.setup?.canInstall).toBe(false);
          expect(snapshot.versionAdvisory).toMatchObject({
            status: "behind_latest",
            currentVersion: "1.5.11",
            latestVersion: "1.5.18",
            canUpdate: false,
            updateCommand: null,
          });
          expect(snapshot.versionAdvisory?.message).toContain(expectedInstallPath);
          const maintenance = yield* h.instance.snapshot.resolveMaintenance();
          expect(maintenance.update).toBeNull();
          expect(maintenance.managedUpdate).toBeUndefined();
          expect(maintenance.installPath).toBe(expectedInstallPath);
        }

        // 4. A read-only ~/.local/bin/agy native binary must stay manual-only.
        yield* fs.writeFileString(wrapperPath, "\x7fELF-readonly-agy", { mode: 0o555 });
        yield* fs.chmod(wrapperPath, 0o555);
        h.controls.selected = {
          executablePath: wrapperPath,
          source: "path",
          version: "1.5.11",
          managedVersionDirectory: null,
        };
        yield* h.instance.snapshot.refresh;
        expect((yield* h.instance.snapshot.getSnapshot).versionAdvisory).toMatchObject({
          status: "behind_latest",
          canUpdate: false,
          updateCommand: null,
        });
        expect((yield* h.instance.snapshot.resolveMaintenance()).update).toBeNull();
        yield* fs.chmod(wrapperPath, 0o755);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "disables managed install and automatic updates when a custom binaryPath is configured",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          config: { binaryPath: "/custom/agy" },
          installState: outdatedManagedRuntime,
        });
        yield* h.instance.snapshot.refresh;
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.setup?.canInstall).toBe(false);
        expect(snapshot.versionAdvisory).toBeUndefined();
        const maintenance = yield* h.instance.snapshot.resolveMaintenance();
        expect(maintenance.update).toBeNull();
        expect(maintenance.managedUpdate).toBeUndefined();
      }),
  );

  for (const finished of [
    { phase: "succeeded", message: null },
    { phase: "failed", message: "The download failed its checksum check." },
  ] as const) {
    it.effect.skipIf(windowsHost)(
      `updates the managed runtime through its installer and reports each phase: ${finished.phase}`,
      () =>
        Effect.gen(function* () {
          const step = (
            phase: ProviderInstallState["phase"],
            message: string | null,
            downloadedBytes = 0,
          ) => ({
            ...outdatedManagedRuntime,
            operationId: "install-1",
            phase,
            message,
            downloadedBytes,
          });
          const h = yield* makeHarness({
            installState: outdatedManagedRuntime,
            installSteps: [
              step("downloading", "Downloading.", 1),
              step("downloading", "Downloading.", 2),
              step("verifying", "Checking."),
              step(finished.phase, finished.message),
            ],
          });
          const update = (yield* h.instance.snapshot.resolveMaintenance()).managedUpdate;
          if (!update) return yield* Effect.die("The managed runtime has no update action.");
          const progress: Array<string> = [];
          const exit = yield* update
            .run((message) => Effect.sync(() => void progress.push(message)))
            .pipe(Effect.exit);
          expect(progress).toEqual(["Downloading.", "Checking."]);
          expect(Exit.isSuccess(exit)).toBe(finished.phase === "succeeded");
          if (Exit.isFailure(exit)) {
            expect(Cause.squash(exit.cause)).toMatchObject({ message: finished.message });
          }
        }),
    );
  }

  it.effect.skipIf(windowsHost)("keeps the previous catalog when executable resolution fails", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      yield* h.refresh();
      const before = yield* h.instance.snapshot.getSnapshot;
      h.controls.failResolution = true;
      const error = yield* h.refresh().pipe(Effect.flip);
      expect(error.detail).toBe("Fixture resolution failed.");
      const after = yield* h.instance.snapshot.getSnapshot;
      expect(after.models).toEqual(before.models);
      expect(after.auth).toEqual(before.auth);
      expect(h.acquisitions).toHaveLength(2);
      expect(h.releases).toEqual([h.first.version]);
      yield* h.assertClosed;
    }),
  );

  it.effect.skipIf(windowsHost)(
    "shows a missing Node.js runtime on the provider instead of asking for the API key",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          config: { authMethod: "gemini-api-key", apiKey: "test-key" },
          environment: [{ name: "PATH", value: "/nonexistent-t3-node-free-bin" }],
        });
        yield* h.instance.snapshot.refresh;
        const error = yield* h
          .refresh()
          .pipe(Effect.provideService(HostProcess.IsExecutable, true), Effect.flip);
        expect(error.detail).toContain("requires Node.js");
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.message).toContain("requires Node.js");
        expect(snapshot.status).toBe("error");
      }),
  );

  it.effect.skipIf(windowsHost)(
    "never copies unrecognized agent error details into the refresh error",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        yield* h.refresh();
        const before = yield* h.instance.snapshot.getSnapshot;
        const generic =
          "Could not refresh Antigravity models. The previous model list is unchanged.";
        const secret = "https://accounts.example.test/o/oauth2?code=sk-secret-123";
        h.controls.selected = yield* h.makeExecutable("runtime socks with extra", {
          newSessionErrorData: {
            details: `Traceback (most recent call last):\n  proxy ${secret}\npython-socks is required to use a SOCKS proxy`,
          },
        });
        const known = yield* h.refresh().pipe(Effect.flip);
        expect(known.detail).toBe(
          `${generic} Antigravity reported: python-socks is required to use a SOCKS proxy`,
        );

        for (const [name, data] of [
          ["runtime unknown details", { details: `Token refresh failed for ${secret}` }],
          ["runtime object details", { details: { stack: "secret frame", env: { HOME: "/" } } }],
          ["runtime no details", ["python-socks is required to use a SOCKS proxy"]],
        ] as const) {
          h.controls.selected = yield* h.makeExecutable(name, { newSessionErrorData: data });
          const error = yield* h.refresh().pipe(Effect.flip);
          expect(error.detail).toBe(generic);
        }
        const after = yield* h.instance.snapshot.getSnapshot;
        expect(after.models).toEqual(before.models);
        expect(after.auth).toEqual(before.auth);
        expect(JSON.stringify(after)).not.toContain("sk-secret-123");
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "removes runtime temp directories left by a previous server on create",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const instanceId = ProviderInstanceId.make("antigravity-orphan-sweep");
        const directories = yield* resolveAntigravityInstanceDirectories(
          config.stateDir,
          instanceId,
        );
        const legacyRoot = path.join(directories.profile, "antigravity-acp", "tmp");
        for (const root of [directories.runtimeTemp, legacyRoot]) {
          const orphan = path.join(root, "run-orphan", "_MEI123", "google3");
          yield* fs.makeDirectory(orphan, { recursive: true });
          yield* fs.writeFileString(path.join(orphan, "payload.bin"), "stale");
        }
        yield* AntigravityDriver.create({
          instanceId,
          displayName: "Sweep",
          enabled: false,
          config: AntigravityDriver.defaultConfig(),
          environment: [],
        }).pipe(
          Effect.provide(
            Layer.mock(AntigravityInstallation.AntigravityInstallation)({
              managedDirectory: config.stateDir,
              supported: true,
              state: Effect.succeed(noManagedRuntime),
              changes: Stream.make(noManagedRuntime),
              latestVersion: Effect.succeed(null),
              latestVersionChanges: Stream.make(null),
              fetchChannelVersion: Effect.succeed(null),
              invalidateUpdateCheck: Effect.void,
              resolve: () => Effect.die("unused"),
              acquire: () => Effect.die("unused"),
            }),
          ),
        );
        expect(yield* fs.exists(directories.runtimeTemp)).toBe(false);
        expect(yield* fs.exists(legacyRoot)).toBe(false);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "discovers thinking levels when the default model has no effort selector",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          environment: [
            { name: "T3_ACP_ANTIGRAVITY_THOUGHT_LEVEL", value: "1" },
            { name: "T3_ACP_ANTIGRAVITY_DEFAULT_WITHOUT_THOUGHT_LEVEL", value: "1" },
          ],
        });
        yield* h.refresh();

        const { models } = yield* h.instance.snapshot.getSnapshot;
        expect(models.find((model) => model.slug === "gemini-test-low")).toMatchObject({
          isDefault: true,
          aliases: [ANTIGRAVITY_DEFAULT_MODEL],
          capabilities: { optionDescriptors: [] },
        });
        expect(models.find((model) => model.slug === "gemini-test-high")).toMatchObject({
          capabilities: {
            optionDescriptors: [
              {
                id: "thought_level",
                currentValue: "medium",
                options: [{ id: "low" }, { id: "medium" }, { id: "high" }],
              },
            ],
          },
        });
        expect(
          (yield* h.readRequests)
            .filter((request) => request.method === "session/set_config_option")
            .map((request) => [request.params?.configId, request.params?.value]),
        ).toEqual([
          ["model", "gemini-test-high"],
          ["model", "gemini-test-low"],
        ]);
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "shows and requests the listed family of a runtime 1.3 manifest default for the default alias",
    () =>
      Effect.gen(function* () {
        // The mock agent starts on `gemini-test-low` and also lists `gemini-test-high`.
        const h = yield* makeHarness({ defaultChatModel: "gemini-test-high-high" });
        yield* h.refresh();
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(
          snapshot.models
            .filter((model) => model.isDefault || model.aliases !== undefined)
            .map((model) => [model.slug, model.aliases]),
        ).toEqual([["gemini-test-high", [ANTIGRAVITY_DEFAULT_MODEL]]]);

        const threadId = ThreadId.make("thread-antigravity-default-alias");
        const modelSelection = {
          instanceId: h.instance.instanceId,
          model: ANTIGRAVITY_DEFAULT_MODEL,
        };
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "approval-required",
          interactionMode: "default",
          cwd: yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-default-" }),
        });
        const refreshRequestCount = (yield* h.readRequests).length;
        const session = yield* h.instance.orchestrationAdapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-default-alias"),
          modelSelection,
          runtimePolicy,
        });
        yield* session.ensureThread({ threadId, modelSelection, runtimePolicy });
        const requests = yield* h.readRequests;
        const modelRequests = (from: number, to?: number) =>
          requests
            .slice(from, to)
            .filter(
              (request) =>
                request.method === "session/set_config_option" &&
                request.params?.configId === "model",
            )
            .map((request) => request.params?.value);
        // The refresh probe returns to the model the agent started on.
        expect(modelRequests(0, refreshRequestCount)).toEqual([
          "gemini-test-high",
          "gemini-test-low",
        ]);
        expect(modelRequests(refreshRequestCount)).toEqual(["gemini-test-high"]);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "keeps catalog default thinking levels when a chat session selects another level",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          environment: [
            { name: "T3_ACP_ANTIGRAVITY_THOUGHT_LEVEL", value: "1" },
            { name: "T3_ACP_RESUME_THOUGHT_LEVEL", value: "xhigh" },
          ],
        });
        yield* h.refresh();
        const levelOf = (snapshot: ServerProvider, slug: string) => {
          const option = snapshot.models
            .find((model) => model.slug === slug)
            ?.capabilities?.optionDescriptors?.find(
              (descriptor) => descriptor.id === "thought_level",
            );
          return option?.type === "select" ? option.currentValue : undefined;
        };

        const refreshed = yield* h.instance.snapshot.getSnapshot;
        expect(levelOf(refreshed, "gemini-test-low")).toBe("high");
        expect(levelOf(refreshed, "gemini-test-high")).toBe("medium");

        const threadId = ThreadId.make("thread-antigravity-thought-level");
        const xhighSelection = {
          instanceId: h.instance.instanceId,
          model: "gemini-test-low",
          options: [{ id: "thought_level", value: "xhigh" }],
        };
        const nativeSessionId = yield* Effect.scoped(
          Effect.gen(function* () {
            const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-thought-" });
            const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "approval-required",
              interactionMode: "default",
              cwd: workspace,
            });
            const session = yield* h.instance.orchestrationAdapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(
                "provider-session-antigravity-thought-level",
              ),
              modelSelection: xhighSelection,
              runtimePolicy,
            });
            const providerThread = yield* session.ensureThread({
              threadId,
              modelSelection: xhighSelection,
              runtimePolicy,
            });
            const now = yield* DateTime.now;
            yield* session.startTurn({
              appThread: {
                createdBy: "user",
                creationSource: "web",
                id: threadId,
                projectId: ProjectId.make("project-antigravity-thought-level"),
                title: "Antigravity thought level",
                providerInstanceId: h.instance.instanceId,
                modelSelection: xhighSelection,
                runtimeMode: "approval-required",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                activeProviderThreadId: providerThread.id,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
                forkedFrom: null,
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
                deletedAt: null,
              },
              threadId,
              runId: RunId.make("run-antigravity-thought-level"),
              runOrdinal: 1,
              providerTurnOrdinal: 1,
              attemptId: RunAttemptId.make("attempt-antigravity-thought-level"),
              rootNodeId: NodeId.make("node-antigravity-thought-level"),
              providerThread,
              message: {
                createdBy: "user",
                creationSource: "web",
                messageId: MessageId.make("message-antigravity-thought-level"),
                text: "Say ok.",
                attachments: [],
              },
              modelSelection: xhighSelection,
              runtimePolicy,
            });
            yield* session.events.pipe(
              Stream.takeUntil((event) => event.type === "turn.terminal"),
              Stream.runDrain,
            );
            const nativeId = providerThread.nativeThreadRef?.nativeId;
            if (!nativeId) {
              return yield* Effect.die("Expected Antigravity session to have a native thread id");
            }
            return nativeId;
          }),
        );

        const afterLiveSession = yield* h.instance.snapshot.getSnapshot;
        expect(levelOf(afterLiveSession, "gemini-test-low")).toBe("high");
        expect(levelOf(afterLiveSession, "gemini-test-high")).toBe("medium");
        expect(
          afterLiveSession.models.find((model) => model.slug === "gemini-test-low")?.isDefault,
        ).toBe(true);
        expect(
          (yield* h.readRequests)
            .filter(
              (request) =>
                request.method === "session/set_config_option" &&
                request.params?.configId === "thought_level",
            )
            .map((request) => request.params?.value),
        ).toEqual(["xhigh"]);

        // Resuming a session whose saved level is xhigh must also keep the catalog default.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const workspace = yield* h.fs.makeTempDirectoryScoped({
              prefix: "t3-ag-thought-resume-",
            });
            const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
              runtimeMode: "approval-required",
              interactionMode: "default",
              cwd: workspace,
            });
            const resumed = yield* h.instance.orchestrationAdapter.openSession({
              threadId,
              providerSessionId: ProviderSessionId.make(
                "provider-session-antigravity-thought-level-resumed",
              ),
              modelSelection: xhighSelection,
              runtimePolicy,
              initialNativeThreadId: nativeSessionId,
            });
            yield* resumed.ensureThread({
              threadId,
              modelSelection: xhighSelection,
              runtimePolicy,
            });
          }),
        );
        expect(levelOf(yield* h.instance.snapshot.getSnapshot, "gemini-test-low")).toBe("high");
        yield* h.assertClosed;
      }),
  );

  // fork: only a session reports the models, so a restart has to bring back the last session's answer.
  const catalogPath = (h: { readonly path: Path.Path; readonly profileDirectory: string }) =>
    h.path.join(h.profileDirectory, "t3-catalog.json");
  const currentTokenPath = (h: { readonly path: Path.Path; readonly profileDirectory: string }) =>
    h.path.join(h.profileDirectory, "antigravity-acp", "antigravity-oauth-token");
  const pooledToken = (email: string, expiry: string) =>
    JSON.stringify({
      token: { access_token: `access-${email}`, refresh_token: `refresh-${email}`, expiry },
      id_token_email: email,
    });
  /** The test clock starts at the epoch, so this is already past. */
  const EXPIRED = "1970-01-01T00:00:00Z";
  /**
   * Subscribes at once. Every later publish carries the latest limits, so a refresh after this call
   * delivers a reading even when it finished first.
   */

  for (const readUsageLimits of [false, true]) {
    it.effect.skipIf(windowsHost)(
      `starts with the last models and stays signed in on a stale token, with quota reading ${readUsageLimits ? "on" : "off"}`,
      () =>
        Effect.gen(function* () {
          const h = yield* makeHarness({
            account: "signed-out",
            pooledAccounts: ["a@example.com"],
            config: { readUsageLimits },
            environment: [{ name: "T3_ACP_ANTIGRAVITY_THOUGHT_LEVEL", value: "1" }],
          });
          yield* h.refresh();
          if (readUsageLimits) yield* h.viewUsage();
          const before = yield* h.instance.snapshot.getSnapshot;
          expect(before.models.length).toBeGreaterThan(0);
          expect(before.slashCommands.length).toBeGreaterThan(0);
          expect(before.models.some((model) => model.capabilities?.optionDescriptors?.length)).toBe(
            true,
          );

          // The access token goes stale while the server is down; agy renews it itself when it runs.
          yield* h.fs.writeFileString(currentTokenPath(h), pooledToken("a@example.com", EXPIRED));
          const launches = h.agentLaunches().length;
          const usageRuns = h.usageRuns().length;
          const restarted = yield* h.createInstance();
          const first = yield* restarted.snapshot.getSnapshot;
          expect(first.models).toEqual(before.models);
          expect(first.slashCommands).toEqual(before.slashCommands);
          expect(first.auth.status).toBe("authenticated");

          // A health check after the restart reads nothing.
          yield* restarted.snapshot.refresh;
          expect(h.usageRuns().length).toBe(usageRuns);
          if (readUsageLimits) {
            // agy's own /usage renews the stale sign-in, so the read lands rather than failing.
            yield* h.viewUsage(restarted);
            const read = yield* restarted.snapshot.getSnapshot;
            expect(read.usageLimits?.windows.length).toBeGreaterThan(0);
            expect(read.usageLimits?.unavailable).toBeUndefined();
          }
          const checked = yield* restarted.snapshot.refresh;
          expect(checked).toMatchObject({ status: "ready", auth: { status: "authenticated" } });
          expect(checked.message).toBeUndefined();
          expect(checked.models).toEqual(before.models);
          // No session is started for this, and the limits cost the one run the Usage page asked for.
          expect(h.agentLaunches().length).toBe(launches);
          expect(h.usageRuns().length).toBe(usageRuns + (readUsageLimits ? 1 : 0));
        }),
    );
  }

  it.effect.skipIf(windowsHost)(
    "keeps a restored sign-in when the quota read fails, because a failed /usage says nothing about it",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "quota-failed",
          config: { readUsageLimits: true },
        });
        yield* h.refresh();
        const restarted = yield* h.createInstance();
        expect((yield* restarted.snapshot.getSnapshot).auth.status).toBe("authenticated");
        yield* h.viewUsage(restarted);
        const checked = yield* restarted.snapshot.refresh;
        // A session confirmed this sign-in; agy failing to print limits does not take it back.
        expect(checked).toMatchObject({ status: "ready", auth: { status: "authenticated" } });
        expect(checked.usageLimits?.unavailable?.reason).toBe("probeFailed");
        expect(checked.models.length).toBeGreaterThan(0);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(true);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "forgets the saved models on sign-out and when agy asks for a new sign-in",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com"],
          // The sign-out capability comes from a non-empty list of sign-in methods.
          environment: [{ name: "T3_ACP_AUTH_METHOD_ID", value: "oauth-personal" }],
        });
        yield* h.refresh();
        const restarted = yield* h.createInstance();
        expect((yield* restarted.snapshot.getSnapshot).models.length).toBeGreaterThan(0);

        // The token is still there, so only the deleted file keeps the old answer from returning.
        h.controls.selected = h.signedOut;
        yield* restarted.refreshModels!().pipe(Effect.flip);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);
        const afterRefusal = yield* h.createInstance();
        expect(yield* afterRefusal.snapshot.getSnapshot).toMatchObject({
          models: [],
          auth: { status: "unknown" },
        });

        h.controls.selected = h.first;
        yield* afterRefusal.refreshModels!();
        expect(yield* h.fs.exists(catalogPath(h))).toBe(true);
        // The agent removes its sign-in when it signs out; the republish that follows checks again.
        yield* h.fs.remove(currentTokenPath(h), { force: true });
        yield* afterRefusal.auth!.logout!(Effect.void);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);
        expect(yield* afterRefusal.snapshot.getSnapshot).toMatchObject({
          models: [],
          slashCommands: [],
          auth: { status: "unauthenticated" },
        });
        const afterSignOut = yield* h.createInstance();
        expect(yield* afterSignOut.snapshot.getSnapshot).toMatchObject({
          models: [],
          slashCommands: [],
        });
        expect(yield* afterSignOut.snapshot.refresh).toMatchObject({
          models: [],
          auth: { status: "unauthenticated" },
        });
      }),
  );

  // fork: a token that is missing for a while is put back from the pool.
  it.effect.skipIf(windowsHost)(
    "keeps the saved models while a saved account's token is missing and the pool puts it back",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", pooledAccounts: ["a@example.com"] });
        yield* h.refresh();
        const before = yield* h.instance.snapshot.getSnapshot;
        const pool = yield* makeAntigravityAccountPool(h.profileDirectory);

        yield* h.fs.remove(currentTokenPath(h));
        const gone = yield* h.instance.snapshot.refresh;
        expect(gone).toMatchObject({ status: "warning", auth: { status: "unauthenticated" } });
        expect(yield* h.fs.exists(catalogPath(h))).toBe(true);

        yield* pool.ensureAvailable({ rotate: false });
        const back = yield* h.instance.snapshot.refresh;
        expect(back).toMatchObject({ status: "ready", auth: { status: "authenticated" } });
        expect(back.models).toEqual(before.models);
        // The registry took the signed-out answer, so only the provider can bring the sign-in back.
        const registry = [gone, back].reduce(mergeProviderSnapshot, before);
        expect(registry).toMatchObject({ status: "ready", auth: { status: "authenticated" } });
        expect(registry.models).toEqual(before.models);

        const restarted = yield* h.createInstance();
        expect(yield* restarted.snapshot.getSnapshot).toMatchObject({
          models: before.models,
          auth: { status: "authenticated" },
        });
      }),
  );

  type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

  /**
   * An agy whose `--login` does what `agy acp --gemini-dir <home> --login` does: print the link,
   * read the code, store the sign-in. Any other launch is the mock agent, which checks it.
   */
  const useLoginAgy = Effect.fn("useLoginAgy")(function* (
    h: Harness,
    outcome: { readonly token: string } | "fails" | "leaves-nothing",
  ) {
    const directory = h.path.join(h.profileDirectory, "..", "fake-login-agy");
    yield* h.fs.makeDirectory(directory, { recursive: true });
    const executablePath = h.path.join(directory, "agy");
    const homeFile = h.path.join(directory, "login-home.txt");
    yield* h.fs.writeFileString(
      executablePath,
      [
        "#!/bin/sh",
        `case " $* " in *" --login "*) ;; *) exec ${shellQuote(h.first.executablePath)} "$@" ;; esac`,
        'dir=""; prev=""',
        'for a in "$@"; do [ "$prev" = "--gemini-dir" ] && dir="$a"; prev="$a"; done',
        `printf '%s' "$dir" > ${shellQuote(homeFile)}`,
        "echo 'https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=login-state'",
        "read code",
        ...(outcome === "fails" ? ["exit 1"] : []),
        ...(typeof outcome === "string"
          ? []
          : [
              'mkdir -p "$dir/antigravity-acp"',
              `printf '%s' ${shellQuote(outcome.token)} > "$dir/antigravity-acp/antigravity-oauth-token"`,
            ]),
        "",
      ].join("\n"),
    );
    yield* h.fs.chmod(executablePath, 0o755);
    h.controls.selected = {
      executablePath,
      source: "managed",
      version: "fake-login",
      managedVersionDirectory: directory,
    };
    return { home: h.fs.readFileString(homeFile) };
  });

  const authPhase = (h: Harness, phase: "waiting" | "succeeded" | "failed") =>
    h.instance.auth!.subscribe("owner").pipe(
      Stream.filter((state) => state.phase === phase),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );

  /** Starts a sign-in and waits for its link. `atStop` has what agy's file held when sessions stopped. */
  const startLogin = Effect.fn("startLogin")(function* (h: Harness) {
    const atStop: Array<string> = [];
    const started = yield* h.instance.auth!.start(
      "owner",
      h.fs.readFileString(currentTokenPath(h)).pipe(
        Effect.orElseSucceed(() => "missing"),
        Effect.map((text) => {
          atStop.push(text);
        }),
      ),
    );
    yield* authPhase(h, "waiting");
    return { flowId: started.flowId!, atStop };
  });

  const sendCode = (h: Harness, flowId: string) =>
    h.instance.auth!.respond!("owner", {
      instanceId: h.instance.instanceId,
      flowId,
      interactionId: flowId,
      response: { type: "credentials", values: { code: "4/0Ab-code" } },
    });

  const savedAccounts = (h: Harness) =>
    h.instance.snapshot.getSnapshot.pipe(
      Effect.map((snapshot) =>
        (snapshot.auth.accounts ?? []).map((account) => [account.email, account.current]),
      ),
    );

  const signedInAs = (email: string) =>
    makeHarness({ account: "signed-out", pooledAccounts: [email] }).pipe(
      Effect.tap((h) => h.refresh()),
    );

  // fork: the sign-in of a new account runs in a private home, beside the one in use.
  it.effect.skipIf(windowsHost)(
    "adds an account through `agy --login` in a private home without touching the one in use",
    () =>
      Effect.gen(function* () {
        const h = yield* signedInAs("a@example.com");
        const newToken = pooledToken("b@example.com", "2099-01-01T00:00:00Z");
        const agy = yield* useLoginAgy(h, { token: newToken });
        const before = yield* h.fs.readFileString(currentTokenPath(h));

        const login = yield* startLogin(h);
        yield* sendCode(h, login.flowId);
        expect((yield* authPhase(h, "succeeded")).message).toBe("Account added.");

        // Running sessions were left alone and the file agy reads still holds the account in use.
        expect(login.atStop).toEqual([]);
        expect(yield* h.fs.readFileString(currentTokenPath(h))).toBe(before);
        expect(yield* savedAccounts(h)).toEqual([
          ["a@example.com", true],
          ["b@example.com", false],
        ]);
        // The sign-in happened in a home of its own, which is gone again.
        const home = yield* agy.home;
        expect(home).not.toBe(h.profileDirectory);
        expect(yield* h.fs.exists(home)).toBe(false);
      }),
  );

  // fork: whether a sign-in is added or takes over depends on whether the account in use works.
  for (const { name, revoked, email, accounts } of [
    {
      name: "signs the account in use in again after agy refused it",
      revoked: true,
      email: "a@example.com",
      accounts: [["a@example.com", true]],
    },
    {
      name: "switches to another account signed in after agy refused the one in use",
      revoked: true,
      email: "b@example.com",
      accounts: [
        ["a@example.com", false],
        ["b@example.com", true],
      ],
    },
    {
      name: "stops sessions to check a working account in use that signs in again",
      revoked: false,
      email: "a@example.com",
      accounts: [["a@example.com", true]],
    },
  ]) {
    it.effect.skipIf(windowsHost)(name, () =>
      Effect.gen(function* () {
        const h = yield* signedInAs("a@example.com");
        const before = yield* h.fs.readFileString(currentTokenPath(h));
        if (revoked) {
          h.controls.selected = h.signedOut;
          yield* h.instance.refreshModels!().pipe(Effect.flip);
          // The next health check only knows the sign-in is unchecked; the token is still there.
          expect((yield* h.instance.snapshot.refresh).auth.status).not.toBe("authenticated");
          expect((yield* h.instance.snapshot.getSnapshot).models).toEqual([]);
        }
        const newToken = pooledToken(email, "2099-06-01T00:00:00Z");
        yield* useLoginAgy(h, { token: newToken });

        const login = yield* startLogin(h);
        yield* sendCode(h, login.flowId);
        expect((yield* authPhase(h, "succeeded")).message).toBe("Signed in with Google.");

        // Sessions stopped while agy's file still held the old sign-in, so none could write over the new one.
        expect(login.atStop).toEqual([before]);
        expect(yield* h.fs.readFileString(currentTokenPath(h))).toBe(newToken);
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.auth.status).toBe("authenticated");
        expect(snapshot.models.length).toBeGreaterThan(0);
        expect(yield* savedAccounts(h)).toEqual(accounts);
      }),
    );
  }

  // fork: an older sign-in flow moved the token aside, and could be cut short before putting it back.
  it.effect.skipIf(windowsHost)(
    "puts back the account an interrupted sign-in left missing before adding beside it",
    () =>
      Effect.gen(function* () {
        const h = yield* signedInAs("a@example.com");
        const before = yield* h.fs.readFileString(currentTokenPath(h));
        yield* h.fs.remove(currentTokenPath(h));
        expect((yield* h.instance.snapshot.refresh).auth.status).toBe("unauthenticated");
        yield* useLoginAgy(h, { token: pooledToken("b@example.com", "2099-01-01T00:00:00Z") });

        const login = yield* startLogin(h);
        expect(yield* h.fs.readFileString(currentTokenPath(h))).toBe(before);
        yield* sendCode(h, login.flowId);
        yield* authPhase(h, "succeeded");

        expect(login.atStop).toEqual([]);
        expect(yield* h.fs.readFileString(currentTokenPath(h))).toBe(before);
        expect(yield* savedAccounts(h)).toEqual([
          ["a@example.com", true],
          ["b@example.com", false],
        ]);
      }),
  );

  // fork: however a sign-in ends, its private home and whatever agy left in it go.
  for (const ending of ["fails", "leaves-nothing", "cancel", "timeout"] as const) {
    it.effect.skipIf(windowsHost)(
      `removes the private sign-in home and saves nothing when sign-in ends in "${ending}"`,
      () =>
        Effect.gen(function* () {
          const h = yield* signedInAs("a@example.com");
          const agy = yield* useLoginAgy(
            h,
            ending === "fails" || ending === "leaves-nothing"
              ? ending
              : { token: pooledToken("b@example.com", "2099-01-01T00:00:00Z") },
          );
          const before = yield* h.fs.readFileString(currentTokenPath(h));
          const login = yield* startLogin(h);
          const home = yield* agy.home;
          expect(yield* h.fs.exists(home)).toBe(true);

          if (ending === "cancel") {
            yield* h.instance.auth!.cancel("owner", login.flowId);
          } else if (ending === "timeout") {
            yield* TestClock.adjust("5 minutes");
            expect((yield* authPhase(h, "failed")).message).toContain("expired");
          } else {
            yield* sendCode(h, login.flowId);
            expect((yield* authPhase(h, "failed")).message).toContain(
              ending === "fails" ? "could not finish" : "did not leave a sign-in",
            );
          }

          expect(yield* h.fs.exists(home)).toBe(false);
          expect(
            (yield* h.fs.readDirectory(h.directories.runtimeTemp)).filter((entry) =>
              entry.startsWith("login-"),
            ),
          ).toEqual([]);
          expect(login.atStop).toEqual([]);
          expect(yield* h.fs.readFileString(currentTokenPath(h))).toBe(before);
          expect(yield* savedAccounts(h)).toEqual([["a@example.com", true]]);
        }),
    );
  }

  // fork: the order may change while an account is being added; the new one still joins at the end.
  it.effect.skipIf(windowsHost)("adds at the end of an order changed during the sign-in", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        account: "signed-out",
        pooledAccounts: ["a@example.com", "b@example.com"],
      });
      yield* h.refresh();
      yield* useLoginAgy(h, { token: pooledToken("c@example.com", "2099-01-01T00:00:00Z") });
      const login = yield* startLogin(h);
      const ids = (yield* h.instance.snapshot.getSnapshot).auth.accounts!.map(
        (account) => account.id,
      );

      yield* h.instance.auth!.reorderMethods!(ids.toReversed());
      yield* sendCode(h, login.flowId);
      yield* authPhase(h, "succeeded");

      expect(yield* savedAccounts(h)).toEqual([
        ["b@example.com", true],
        ["a@example.com", false],
        ["c@example.com", false],
      ]);
      // The list from before the account was added is no longer the whole list.
      const stale = yield* h.instance.auth!.reorderMethods!(ids).pipe(Effect.flip);
      expect(stale.detail).toContain("changed");
    }),
  );

  it.effect.skipIf(windowsHost)("restores nothing for a profile whose token is gone", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ account: "signed-out", pooledAccounts: ["a@example.com"] });
      yield* h.refresh();
      expect(yield* h.fs.exists(catalogPath(h))).toBe(true);

      yield* h.fs.remove(currentTokenPath(h));
      h.controls.beforeAcquire = Effect.die("A restart without a token must not start agy.");
      const signedOut = yield* h.createInstance();
      expect(yield* signedOut.snapshot.getSnapshot).toMatchObject({ models: [] });
      expect(yield* signedOut.snapshot.refresh).toMatchObject({
        models: [],
        auth: { status: "unauthenticated" },
      });
      expect(yield* h.fs.exists(catalogPath(h))).toBe(false);
    }),
  );

  // fork: not being able to tell which account is in use says nothing about a change of account.
  it.effect.skipIf(windowsHost)(
    "keeps the saved models when the account in use cannot be read at startup",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", pooledAccounts: ["a@example.com"] });
        yield* h.refresh();
        const models = (yield* h.instance.snapshot.getSnapshot).models;
        yield* h.fs.chmod(currentTokenPath(h), 0o000);
        const restarted = yield* h.createInstance();
        expect((yield* restarted.snapshot.getSnapshot).models).toEqual(models);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(true);
        yield* h.fs.chmod(currentTokenPath(h), 0o600);
      }),
  );

  // fork: the registry keeps its own copy, and takes a ready, signed-in report as the whole truth.
  it.effect.skipIf(windowsHost)(
    "keeps the registry's cached models when the first quota read after a restart succeeds",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com"],
          config: { readUsageLimits: true },
        });
        yield* h.refresh();
        yield* h.viewUsage();
        const cachePath = h.path.join(h.profileDirectory, "registry-cache.json");
        yield* writeProviderStatusCache({
          filePath: cachePath,
          provider: yield* h.instance.snapshot.getSnapshot,
        });
        const cached = yield* readProviderStatusCache(cachePath);
        if (!cached) return yield* Effect.die("The registry cache was not written.");
        expect(cached.models.length).toBeGreaterThan(0);

        const restarted = yield* h.createInstance();
        const boot = yield* restarted.snapshot.getSnapshot;
        const checked = yield* restarted.snapshot.refresh;
        yield* h.viewUsage(restarted);
        const afterRead = yield* restarted.snapshot.getSnapshot;
        expect(afterRead.usageLimits?.windows.length).toBeGreaterThan(0);
        expect(afterRead).toMatchObject({ status: "ready", auth: { status: "authenticated" } });

        const registry = [boot, checked, afterRead].reduce(
          mergeProviderSnapshot,
          hydrateCachedProvider({ cachedProvider: cached, fallbackProvider: boot }),
        );
        expect(registry.models).toEqual(cached.models);
        expect(registry).toMatchObject({ status: "ready", auth: { status: "authenticated" } });
      }),
  );

  // fork: reading limits starts a whole agy, so only the Usage page and a refresh may ask for it.
  it.effect.skipIf(windowsHost)(
    "never runs agy for limits from health checks or sessions, only for the Usage page and a refresh",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com"],
          config: { readUsageLimits: true },
        });
        for (let check = 0; check < 3; check++) {
          yield* h.instance.snapshot.refresh;
          yield* TestClock.adjust("30 minutes");
        }
        // A session, as a model refresh opens one, and a check after it.
        yield* h.refresh();
        yield* h.instance.snapshot.refresh;
        yield* TestClock.adjust("48 hours");
        expect(h.usageRuns()).toEqual([]);

        yield* h.viewUsage();
        expect(yield* h.usageAccounts).toEqual(["b@example.com"]);
        // Opening the page again within ten minutes answers from that read; a refresh reads again.
        yield* h.viewUsage();
        yield* h.instance.snapshot.refresh;
        expect(h.usageRuns()).toHaveLength(1);
        yield* h.instance.readUsageLimitsOnDemand!("refresh");
        expect(h.usageRuns()).toHaveLength(2);
        yield* TestClock.adjust("10 minutes");
        yield* h.viewUsage();
        expect(h.usageRuns()).toHaveLength(3);
        expect(h.httpRequests).toEqual([]);
        yield* h.assertClosed;
      }),
  );

  // fork: an agy without a version of its own is asked before the first read, whatever update
  // checks say, so the first visit of the Usage page after a start does not report it unknown.
  it.effect.skipIf(windowsHost)(
    "reads limits on the first visit with an agy that has not said its version, update checks off",
    () =>
      Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({ enableProviderUpdateChecks: false });
        yield* Effect.addFinalizer(() =>
          settings.updateSettings({ enableProviderUpdateChecks: true }).pipe(Effect.orDie),
        );
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com"],
          config: { readUsageLimits: true },
        });
        const executable = yield* h.makeExecutable("custom agy", { answersVersionCheck: true });
        h.controls.selected = {
          ...executable,
          source: "override",
          version: null,
          managedVersionDirectory: null,
        };
        // A health check running beside the first visit must not leave the read without a version.
        yield* Effect.all([h.instance.snapshot.refresh, h.viewUsage()], {
          concurrency: "unbounded",
        });
        const snapshot = yield* h.instance.snapshot.getSnapshot;
        expect(snapshot.usageLimits?.unavailable).toBeUndefined();
        expect(snapshot.usageLimits?.windows.length).toBeGreaterThan(0);
        // One handshake, in a throwaway home with the allow-listed environment, then the read.
        const handshake = h.launches.find(
          (launch) => launch.command === executable.executablePath && launch.args[0] === "acp",
        )!;
        expect(handshake.environment.HOME).toBe(handshake.environment.GEMINI_HOME);
        expect(handshake.environment.T3_ACP_REQUEST_LOG_PATH).toBeUndefined();
        expect(h.usageRuns()).toHaveLength(1);
        yield* h.viewUsage();
        yield* h.instance.readUsageLimitsOnDemand!("refresh");
        expect(
          h.launches.filter(
            (launch) => launch.command === executable.executablePath && launch.args[0] === "acp",
          ),
        ).toHaveLength(1);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "never takes one saved account's models and sign-in for another's",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com"],
        });
        yield* h.refresh();
        const restarted = yield* h.createInstance();
        const first = yield* restarted.snapshot.getSnapshot;
        expect(first.models.length).toBeGreaterThan(0);

        // The token can change hands without a switch, as when an added account's session fails.
        yield* h.fs.writeFileString(currentTokenPath(h), pooledToken("a@example.com", EXPIRED));
        const swapped = yield* h.createInstance();
        expect(yield* swapped.snapshot.getSnapshot).toMatchObject({
          models: [],
          auth: { status: "unknown" },
        });
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);

        // A switch in the app deletes the file at once; the next session speaks for the new account.
        yield* swapped.refreshModels!();
        const other = (yield* swapped.snapshot.getSnapshot).auth.accounts?.find(
          (account) => !account.current,
        );
        yield* swapped.auth!.selectMethod!(other!.id, Effect.void);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);
        const switched = yield* h.createInstance();
        expect(yield* switched.snapshot.getSnapshot).toMatchObject({
          models: [],
          auth: { status: "unknown" },
        });
        yield* switched.refreshModels!();
        const confirmed = yield* h.createInstance();
        expect(yield* confirmed.snapshot.getSnapshot).toMatchObject({
          models: first.models,
          auth: { status: "authenticated" },
        });
      }),
  );

  it.effect.skipIf(windowsHost)(
    "ignores a saved catalog of another sign-in method, and survives a damaged one",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-in" });
        yield* h.refresh();
        const models = (yield* h.instance.snapshot.getSnapshot).models;
        const restartedModels = (config?: Partial<AntigravitySettings>) =>
          h.createInstance(config).pipe(
            Effect.flatMap((instance) => instance.snapshot.getSnapshot),
            Effect.map((snapshot) => snapshot.models),
          );
        expect(yield* restartedModels()).toEqual(models);

        expect(
          yield* restartedModels({
            authMethod: "oauth-business",
            gcpProject: "project-id",
            gcpLocation: "global",
          }),
        ).toEqual([]);
        // Switching back does not bring the old answer back to life.
        expect(yield* restartedModels()).toEqual([]);

        yield* h.fs.writeFileString(catalogPath(h), '{"version":1,"models":');
        const damaged = yield* h.createInstance();
        expect(yield* damaged.snapshot.getSnapshot).toMatchObject({
          models: [],
          auth: { status: "unknown" },
        });
        yield* damaged.refreshModels!();
        expect(yield* restartedModels()).toEqual(models);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "shows a shared CLI login's last models while still asking the agent whether it is signed in",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-out", config: { loginSource: "cli" } });
        yield* h.refresh();
        const models = (yield* h.instance.snapshot.getSnapshot).models;
        // Its own executable, so no other instance's recent answer is reused.
        h.controls.selected = h.signedOut;
        const restarted = yield* h.createInstance();
        const first = yield* restarted.snapshot.getSnapshot;
        expect(first.models).toEqual(models);
        expect(first.auth.status).toBe("unknown");
        expect(yield* restarted.snapshot.refresh).toMatchObject({
          models: [],
          auth: { status: "unauthenticated" },
        });
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "deletes a shared CLI login's saved models in an instance that keeps its own sign-in",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ account: "signed-in", config: { loginSource: "cli" } });
        yield* h.refresh();
        expect((yield* h.instance.snapshot.getSnapshot).models.length).toBeGreaterThan(0);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(true);

        // The file says it belongs to the CLI login; this instance signs in on its own.
        const own = yield* h.createInstance({ loginSource: "profile" });
        expect((yield* own.snapshot.getSnapshot).models).toEqual([]);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);

        // Switching the setting back does not revive the deleted answer.
        const sharedAgain = yield* h.createInstance();
        expect((yield* sharedAgain.snapshot.getSnapshot).models).toEqual([]);
      }),
  );

  it.effect.skipIf(windowsHost)(
    "keeps the saved models unless the account in use is removed or replaced",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com", "c@example.com"],
        });
        yield* h.refresh();
        const before = yield* h.instance.snapshot.getSnapshot;
        const idOf = (email: string) =>
          before.auth.accounts?.find((account) => account.email === email)?.id ?? "";
        const savedAccount = () =>
          h.fs
            .readFileString(catalogPath(h))
            .pipe(Effect.map((text) => JSON.parse(text).account as unknown));
        expect(before.models.length).toBeGreaterThan(0);
        expect(yield* savedAccount()).toBe(idOf("c@example.com"));

        // Neither of these changes the account in use.
        yield* h.instance.auth!.removeMethod!(idOf("a@example.com"));
        yield* h.instance.auth!.selectMethod!(idOf("c@example.com"), Effect.void);
        expect(yield* savedAccount()).toBe(idOf("c@example.com"));
        const restarted = yield* h.createInstance();
        expect(yield* restarted.snapshot.getSnapshot).toMatchObject({
          models: before.models,
          auth: { status: "authenticated" },
        });

        // Removing the account in use: its successor's session saves the file again.
        yield* h.instance.auth!.removeMethod!(idOf("c@example.com"));
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);
        yield* h.refresh();
        expect(yield* savedAccount()).toBe(idOf("b@example.com"));
      }),
  );

  it.effect.skipIf(windowsHost)(
    "deletes the saved models when automatic rotation changes the account",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com"],
          config: { accountRotation: true },
        });
        yield* h.refresh();
        const before = yield* h.instance.snapshot.getSnapshot;
        const idOf = (email: string) =>
          before.auth.accounts?.find((account) => account.email === email)?.id ?? "";
        expect(before.models.length).toBeGreaterThan(0);
        expect(yield* h.fs.exists(catalogPath(h))).toBe(true);

        // The account in use runs out; the next agy start swaps the other one in first.
        const pool = yield* makeAntigravityAccountPool(h.profileDirectory);
        yield* pool.markExhausted();
        const broken = yield* h.makeExecutable("runtime broken", {
          newSessionErrorData: { details: "python-socks is required to use a SOCKS proxy" },
        });
        h.controls.selected = broken;
        yield* h.refresh().pipe(Effect.flip);
        // The swap deleted the file before agy started, so the failed start cannot leave b's models.
        expect(yield* h.fs.exists(catalogPath(h))).toBe(false);

        h.controls.selected = h.first;
        yield* h.refresh();
        expect((yield* h.instance.snapshot.getSnapshot).models.length).toBeGreaterThan(0);
        const saved = JSON.parse(yield* h.fs.readFileString(catalogPath(h))) as {
          readonly account: string | null;
        };
        expect(saved.account).toBe(idOf("a@example.com"));
      }),
  );

  // fork: the account is chosen by the quota the session's model draws on.
  it.effect.skipIf(windowsHost)(
    "changes account for a new session only when the quota of its model is spent",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com"],
          config: { accountRotation: true },
        });
        yield* h.refresh();
        const pool = yield* makeAntigravityAccountPool(h.profileDirectory);
        const [a, b] = yield* pool.list;
        yield* pool.markExhausted(undefined, undefined, "3p");
        const startFor = Effect.fn("AntigravityDriverTest.startFor")(function* (model: string) {
          const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-chat-" });
          // agy is started before the model is set, so a model the fixture lacks still gets that far.
          yield* h.instance.orchestrationAdapter
            .openSession({
              threadId: ThreadId.make(`thread-antigravity-quota-${model}`),
              providerSessionId: ProviderSessionId.make(`provider-session-quota-${model}`),
              modelSelection: { instanceId: h.instance.instanceId, model },
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                runtimeMode: "approval-required",
                interactionMode: "default",
                cwd: workspace,
              }),
            })
            .pipe(Effect.scoped, Effect.ignore);
          return yield* pool.currentId;
        });
        expect(yield* startFor("gemini-test-low")).toBe(b!.id);
        expect(yield* startFor("claude-opus-test")).toBe(a!.id);
      }),
  );

  // fork: picking an account is the user's decision, so a mark from before does not undo it.
  it.effect.skipIf(windowsHost)(
    "keeps the account the user picked when agy starts again, though it had spent the model's quota",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com", "c@example.com"],
          config: { accountRotation: true },
        });
        yield* h.refresh();
        const before = yield* h.instance.snapshot.getSnapshot;
        const idOf = (email: string) =>
          before.auth.accounts?.find((account) => account.email === email)?.id ?? "";
        const pool = yield* makeAntigravityAccountPool(h.profileDirectory);
        let started = 0;
        const startClaude = Effect.fn("AntigravityDriverTest.startClaude")(function* () {
          const workspace = yield* h.fs.makeTempDirectoryScoped({ prefix: "t3-ag-chat-" });
          const turn = (started += 1);
          yield* h.instance.orchestrationAdapter
            .openSession({
              threadId: ThreadId.make(`thread-antigravity-picked-${turn}`),
              providerSessionId: ProviderSessionId.make(`provider-session-picked-${turn}`),
              modelSelection: { instanceId: h.instance.instanceId, model: "claude-opus-test" },
              runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                runtimeMode: "approval-required",
                interactionMode: "default",
                cwd: workspace,
              }),
            })
            .pipe(Effect.scoped, Effect.ignore);
          return yield* pool.currentId;
        });
        // c is in use and spends the Claude quota, then so does a: agy ends up on b.
        yield* pool.markExhausted(undefined, undefined, "3p");
        expect(yield* startClaude()).toBe(idOf("a@example.com"));
        yield* pool.markExhausted(undefined, undefined, "3p");
        expect(yield* startClaude()).toBe(idOf("b@example.com"));

        yield* h.instance.auth!.selectMethod!(idOf("c@example.com"), Effect.void);
        expect(yield* startClaude()).toBe(idOf("c@example.com"));
        const picked = (yield* h.instance.snapshot.getSnapshot).auth.accounts?.find(
          (account) => account.email === "c@example.com",
        );
        expect(picked).toMatchObject({ current: true });
        expect(picked?.exhaustedGroups ?? []).toEqual([]);

        // It really is out of quota: the next failure marks it again and the next start moves on.
        yield* pool.markExhausted(undefined, undefined, "3p");
        expect(yield* startClaude()).toBe(idOf("b@example.com"));
      }),
  );

  // fork: a session that names no tier says nothing, so the account keeps the one it was last seen with.
  it.effect.skipIf(windowsHost)(
    "keeps the tier of the account in use when a later session names none, and sends no request of its own",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com"],
          config: { readUsageLimits: true },
          sessionTier: { id: "g1-pro-tier", name: "Google AI Pro" },
        });
        const planOfCurrent = Effect.gen(function* () {
          yield* h.instance.snapshot.refresh;
          const snapshot = yield* h.instance.snapshot.getSnapshot;
          return snapshot.auth.accounts?.find((account) => account.current)?.plan;
        });
        expect(yield* planOfCurrent).toBeUndefined();
        yield* h.refresh();
        expect(yield* planOfCurrent).toBe("Pro");
        h.controls.selected = yield* h.makeExecutable("runtime no tier", { withoutTier: true });
        yield* h.refresh();
        expect(yield* planOfCurrent).toBe("Pro");
        expect(h.httpRequests).toEqual([]);
      }),
  );

  // fork: the account in use is read when limits are looked at; the others only when asked to be.
  it.effect.skipIf(windowsHost)(
    "reads other saved accounts only when a refresh is asked for, at most every ten minutes, one at a time",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com", "c@example.com"],
          config: { readUsageLimits: true },
        });
        const refreshAccounts = h.instance.auth?.refreshAccounts;
        if (!refreshAccounts) return yield* Effect.die("Antigravity does not refresh accounts.");
        yield* h.viewUsage();
        // c is in use: opening the Usage page read it, and nobody else.
        expect(yield* h.usageAccounts).toEqual(["c@example.com"]);

        // Nothing reads the others on a timer, however long the server runs.
        yield* TestClock.adjust("48 hours");
        expect(yield* h.usageAccounts).toEqual(["c@example.com"]);

        // Refresh all: the one in use again, whatever it read, then the others one after another.
        yield* refreshAccounts();
        expect(yield* h.usageAccounts).toEqual([
          "c@example.com",
          "c@example.com",
          "a@example.com",
          "b@example.com",
        ]);
        const accounts = (yield* h.instance.snapshot.getSnapshot).auth.accounts ?? [];
        expect(
          accounts.map((account) => account.usageLimits !== undefined || account.current),
        ).toEqual([true, true, true]);

        // Pressing it again at once leaves the saved accounts alone; the one in use is read again.
        yield* refreshAccounts();
        yield* TestClock.adjust("9 minutes");
        yield* refreshAccounts();
        expect((yield* h.usageAccounts).filter((email) => email === "a@example.com")).toHaveLength(
          1,
        );
        expect((yield* h.usageAccounts).filter((email) => email === "b@example.com")).toHaveLength(
          1,
        );
        yield* TestClock.adjust("1 minute");
        yield* refreshAccounts();
        expect((yield* h.usageAccounts).filter((email) => email === "a@example.com")).toHaveLength(
          2,
        );
        expect((yield* h.usageAccounts).filter((email) => email === "b@example.com")).toHaveLength(
          2,
        );

        // Each run had a home of its own, not the profile and not the user's, and left none behind.
        for (const run of h.usageRuns()) {
          expect(run.environment.HOME).toBeDefined();
          expect(run.environment.HOME).not.toBe(h.profileDirectory);
          expect(run.args).toEqual(["--output-format", "json", "-p", "/usage"]);
          expect(yield* h.fs.exists(run.cwd ?? "")).toBe(false);
        }
        // Not one request of T3's own went to Google.
        expect(h.httpRequests).toEqual([]);
        yield* h.assertClosed;
      }),
  );

  it.effect.skipIf(windowsHost)(
    "removing a saved account leaves nothing of it in the snapshot, and the tier follows each account",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          account: "signed-out",
          pooledAccounts: ["a@example.com", "b@example.com", "c@example.com"],
          config: { readUsageLimits: true },
          sessionTier: { id: "g1-ultra-tier", name: "Google AI Ultra" },
        });
        // Opening a session is what names the tier.
        yield* h.refresh();
        yield* h.viewUsage();
        const before = yield* h.instance.snapshot.getSnapshot;
        const idOf = (snapshot: ServerProvider, email: string) =>
          snapshot.auth.accounts?.find((account) => account.email === email)?.id ?? "";
        // The account in use carries the tier its session reported; the others have none until one of them is in use.
        // The tier travels once, on the account, not again inside any reading, and Google is never asked for it.
        expect(before.usageLimits?.plan).toBeUndefined();
        expect(before.auth.accounts?.find((account) => account.current)?.plan).toBe("Ultra");
        expect(
          before.auth.accounts
            ?.filter((account) => !account.current)
            .map((account) => account.plan),
        ).toEqual([undefined, undefined]);
        expect(h.httpRequests).toEqual([]);
        expect(
          before.auth.accounts?.every((account) => account.usageLimits?.plan === undefined),
        ).toBe(true);

        // A saved account that is not in use.
        yield* h.instance.auth!.removeMethod!(idOf(before, "a@example.com"));
        const afterSaved = yield* h.instance.snapshot.getSnapshot;
        expect(afterSaved.auth.accounts?.map((account) => account.email)).toEqual([
          "b@example.com",
          "c@example.com",
        ]);
        expect(JSON.stringify(afterSaved)).not.toContain("a@example.com");

        // The account in use: the next one takes over and is read for itself.
        yield* h.instance.auth!.removeMethod!(idOf(afterSaved, "c@example.com"));
        yield* h.viewUsage();
        const afterCurrent = yield* h.instance.snapshot.getSnapshot;
        expect(afterCurrent.auth.accounts?.map((account) => account.email)).toEqual([
          "b@example.com",
        ]);
        expect(afterCurrent.usageLimits?.credentialFingerprint).not.toBe(
          before.usageLimits?.credentialFingerprint,
        );
        expect(JSON.stringify(afterCurrent)).not.toMatch(/a@example\.com|c@example\.com/);
      }),
  );
});
