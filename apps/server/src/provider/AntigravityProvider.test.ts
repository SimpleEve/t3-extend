import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  AntigravitySettings,
  isProviderWorkspaceSnapshotPending,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  type ServerProviderAccount,
  type ServerProviderUsageLimits,
  type RuntimeMode,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { ServerProvider } from "@t3tools/contracts";
import {
  buildAntigravityModelsFromSession,
  makeAntigravityProvider,
  SHARED_SIGN_IN_TTL_MS,
} from "./AntigravityProvider.ts";
import type { AntigravityExternalUpdate } from "./antigravityExternalAgy.ts"; // fork:
import type { AntigravityRememberedCatalog } from "./antigravityRememberedCatalog.ts"; // fork:
import { mergeProviderSnapshot } from "./ProviderRegistry.ts";

const decodeSettings = Schema.decodeSync(AntigravitySettings);
const instanceId = ProviderInstanceId.make("antigravity-test");
const driver = ProviderDriverKind.make("antigravity");

const initializeResult = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, audio: true, embeddedContext: true },
    sessionCapabilities: { list: {}, resume: {} },
  },
  authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
  agentInfo: {
    name: "antigravity-acp",
    title: "Google Antigravity",
    version: "1.5.12",
  },
} satisfies EffectAcpSchema.InitializeResponse;

const modelOptions = [
  { value: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
  { value: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
  { value: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
  { value: "gemini-3.7-flash-high", name: "Gemini 3.7 Flash (High)" },
  { value: "gemini-3.7-flash-medium", name: "Gemini 3.7 Flash (Medium)" },
  { value: "gemini-3.7-flash-low", name: "Gemini 3.7 Flash (Low)" },
  { value: "gemini-3.6-flash-high", name: "Gemini 3.6 Flash (High)" },
  { value: "gemini-3.6-flash-medium", name: "Gemini 3.6 Flash (Medium)" },
  { value: "gemini-3.6-flash-low", name: "Gemini 3.6 Flash (Low)" },
  { value: "gemini-pro-agent", name: "Gemini 3.1 Pro (High)" },
  { value: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" },
];

const modelConfig = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "gemini-3.7-flash-high",
  options: modelOptions,
} satisfies EffectAcpSchema.SessionConfigOption;

const sessionSetupResult = {
  sessionId: "session-1",
  models: {
    currentModelId: "gemini-3.7-flash-high",
    availableModels: modelOptions.map((option) => ({ modelId: option.value, name: option.name })),
  },
  configOptions: [
    modelConfig,
    {
      id: "mode",
      name: "Session Mode",
      category: "mode",
      type: "select",
      currentValue: "default",
      options: [
        { value: "default", name: "Default" },
        { value: "yolo", name: "YOLO" },
      ],
    },
  ],
} satisfies EffectAcpSchema.NewSessionResponse;

const started = {
  sessionId: "session-1",
  initializeResult,
  sessionSetupResult,
  modelConfigId: "model",
} satisfies AcpSessionRuntime.AcpSessionRuntimeStartResult;

const commands = [
  { name: "plan", description: "Create a plan", input: { type: "text", hint: "What to plan" } },
  { name: "logout", description: "Sign out of Google" },
] satisfies ReadonlyArray<EffectAcpSchema.AvailableCommand>;

const expectedCommands = [
  { name: "plan", description: "Create a plan", input: { hint: "What to plan" } },
  { name: "logout", description: "Sign out of Google" },
];

const makeLayerTest = (runBackgroundWork: boolean) =>
  ProviderHostLive.layer.pipe(
    Layer.provideMerge(
      Layer.mock(BackgroundPolicy.BackgroundPolicy)({
        shouldRunScopeWork: () => Effect.succeed(runBackgroundWork),
      }),
    ),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-antigravity-provider-test-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
const layerTest = makeLayerTest(false);

type ProbeError = EffectAcpErrors.AcpError | ProviderSetupError;

const makeHarness = Effect.fn("makeAntigravityProviderHarness")(function* (
  options: {
    readonly auth?: { readonly type: string; readonly label: string };
    readonly enabled?: boolean;
    readonly safe?: boolean;
    readonly probeUsage?: Effect.Effect<ServerProviderUsageLimits>;
    readonly storedSignIn?: Effect.Effect<boolean>;
    /** A shared CLI login: the health check asks this instead of reading a token. */
    readonly silentSignIn?: boolean;
    // fork: the saved Google accounts of a separate sign-in, read whenever a snapshot is built.
    readonly accounts?: Effect.Effect<ReadonlyArray<ServerProviderAccount>>;
    readonly rememberedRuntimeModes?: ReadonlyArray<RuntimeMode>;
    /** fork: what the provider forgets when the account changes. */
    readonly clearUsage?: Effect.Effect<void>;
    // fork: what the last run saved.
    readonly rememberedCatalog?: AntigravityRememberedCatalog;
    // fork: what an agy T3 did not install reports, for the update notice.
    readonly externalUpdate?: Effect.Effect<AntigravityExternalUpdate | null>;
    // fork: replaces the save, so a test can hold one in flight.
    readonly rememberCatalog?: (
      catalog: AntigravityRememberedCatalog | undefined,
    ) => Effect.Effect<void>;
  } = {},
) {
  const savedCatalog = yield* Ref.make<AntigravityRememberedCatalog | undefined>(undefined); // fork:
  const silentCalls = yield* Ref.make(0);
  const silentBehavior = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const savedRuntimeModes = yield* Ref.make<ReadonlyArray<ReadonlyArray<RuntimeMode>>>([]);
  const initialProbe = yield* Deferred.make<EffectAcpSchema.InitializeResponse, ProbeError>();
  const probeCalls = yield* Ref.make(0);
  // fork: whether each quota read reused the last reading or forced a new one.
  const usageForces = yield* Ref.make<ReadonlyArray<boolean>>([]);
  const safetyCalls = yield* Ref.make(0);
  const probe = yield* Ref.make<Effect.Effect<EffectAcpSchema.InitializeResponse, ProbeError>>(
    Deferred.await(initialProbe),
  );
  const safety = yield* Ref.make<Effect.Effect<boolean>>(Effect.succeed(options.safe ?? true));
  const provider = yield* makeAntigravityProvider(
    decodeSettings({ enabled: options.enabled ?? true, customModels: ["do-not-seed-me"] }),
    {
      stampIdentity: (snapshot) => Effect.succeed({ ...snapshot, instanceId, driver }),
      ...(options.auth ? { auth: options.auth } : {}),
      ...(options.probeUsage
        ? {
            probeUsage: (input: { readonly force: boolean }) =>
              Ref.update(usageForces, (all) => [...all, input.force]).pipe(
                Effect.andThen(options.probeUsage!),
              ),
          }
        : {}),
      ...(options.storedSignIn ? { storedSignIn: options.storedSignIn } : {}),
      ...(options.accounts ? { accounts: options.accounts } : {}),
      ...(options.externalUpdate ? { externalUpdate: options.externalUpdate } : {}),
      ...(options.silentSignIn
        ? {
            silentSignIn: Ref.update(silentCalls, (count) => count + 1).pipe(
              Effect.andThen(Ref.get(silentBehavior)),
              Effect.flatten,
            ),
          }
        : {}),
      ...(options.rememberedRuntimeModes
        ? { rememberedRuntimeModes: options.rememberedRuntimeModes }
        : {}),
      ...(options.clearUsage ? { clearUsage: options.clearUsage } : {}),
      // fork:
      ...(options.rememberedCatalog ? { rememberedCatalog: options.rememberedCatalog } : {}),
      rememberCatalog: options.rememberCatalog ?? ((catalog) => Ref.set(savedCatalog, catalog)),
      rememberRuntimeModes: (modes) => Ref.update(savedRuntimeModes, (saved) => [...saved, modes]),
      probe: Ref.update(probeCalls, (count) => count + 1).pipe(
        Effect.andThen(Ref.get(probe)),
        Effect.flatten,
      ),
      supportsTextGeneration: Ref.update(safetyCalls, (count) => count + 1).pipe(
        Effect.andThen(Ref.get(safety)),
        Effect.flatten,
      ),
    },
  );
  const initialUpdate = yield* Stream.toPull(
    provider.snapshot.streamChanges.pipe(
      Stream.filter((snapshot) => snapshot.installed || snapshot.status === "error"),
    ),
  );
  const initialize = Deferred.succeed(initialProbe, initializeResult).pipe(
    Effect.andThen(initialUpdate),
    Effect.asVoid,
  );
  // Subscribe before the trigger; yield the returned pull to await the publish.
  const nextPublish = (predicate: (snapshot: ServerProvider) => boolean) =>
    Stream.toPull(provider.snapshot.streamChanges.pipe(Stream.filter(predicate))).pipe(
      Effect.map((pull) => pull.pipe(Effect.map((snapshots) => snapshots[0]))),
    );
  return {
    provider,
    probe,
    probeCalls,
    safety,
    safetyCalls,
    initialProbe,
    initialUpdate,
    initialize,
    nextPublish,
    silentCalls,
    silentBehavior,
    savedRuntimeModes,
    savedCatalog, // fork:
    usageForces, // fork:
  };
});

describe("Antigravity model catalog", () => {
  it("uses legacy session models only when model config is absent", () => {
    const fromLegacy = buildAntigravityModelsFromSession({
      models: sessionSetupResult.models,
    });
    expect(fromLegacy).toEqual(buildAntigravityModelsFromSession(sessionSetupResult));
    expect(
      buildAntigravityModelsFromSession({
        ...sessionSetupResult,
        configOptions: [{ ...modelConfig, options: [] }],
      }),
    ).toEqual([]);
  });

  it("flattens native option groups without combining distinct model IDs", () => {
    const models = buildAntigravityModelsFromSession({
      configOptions: [
        {
          ...modelConfig,
          currentValue: "gemini-pro-agent",
          options: [
            { groupId: "Flash", name: "Flash", options: [modelOptions[3]!, modelOptions[4]!] },
            { groupId: "Pro", name: "Pro", options: [modelOptions[9]!, modelOptions[3]!] },
          ],
        },
      ],
    });
    expect(models.map((model) => model.slug)).toEqual([
      "gemini-3.7-flash-high",
      "gemini-3.7-flash-medium",
      "gemini-pro-agent",
    ]);
    expect(models.find((model) => model.isDefault)?.slug).toBe("gemini-pro-agent");
    expect(models.find((model) => model.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL))?.slug).toBe(
      "gemini-pro-agent",
    );
  });

  it("labels models that share a display name with their IDs", () => {
    const models = buildAntigravityModelsFromSession({
      configOptions: [
        {
          ...modelConfig,
          currentValue: "gemini-3.8-flash",
          options: [
            { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
            { value: "gemini-3.8-flash-preview", name: "Gemini 3.8 Flash" },
          ],
        },
      ],
    });
    expect(models.map((model) => model.name)).toEqual([
      "Gemini 3.8 Flash",
      "Gemini 3.8 Flash (gemini-3.8-flash-preview)",
    ]);
  });

  it("offers each model only the thinking levels it reported when selected", () => {
    const thinking = (currentValue: string) =>
      ({
        id: "thinking_level",
        name: "Thinking Level",
        category: "thought_level",
        type: "select",
        currentValue,
        options: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      }) satisfies EffectAcpSchema.SessionConfigOption;
    const models = buildAntigravityModelsFromSession(
      {
        configOptions: [
          {
            ...modelConfig,
            currentValue: "gemini",
            options: [
              { value: "gemini", name: "Gemini" },
              { value: "claude", name: "Claude" },
              { value: "plain", name: "Plain" },
              { value: "unseen", name: "Unseen" },
            ],
          },
          thinking("high"),
        ],
      },
      new Map([
        ["claude", thinking("low")],
        ["plain", null],
      ]),
    );
    const thinkingOf = (slug: string) =>
      models.find((model) => model.slug === slug)?.capabilities?.optionDescriptors?.[0];

    expect(thinkingOf("gemini")).toMatchObject({ id: "thinking_level", currentValue: "high" });
    expect(thinkingOf("claude")).toMatchObject({ id: "thinking_level", currentValue: "low" });
    expect(thinkingOf("plain")).toBeUndefined();
    expect(thinkingOf("unseen")).toBeUndefined();
  });

  it("keeps each model's probed thinking levels after a restart observes only the active model", () => {
    const thinking = (levels: ReadonlyArray<string>) =>
      ({
        id: "thinking_level",
        name: "Thinking Level",
        category: "thought_level",
        type: "select",
        currentValue: "low",
        options: levels.map((value) => ({ value, name: value })),
      }) satisfies EffectAcpSchema.SessionConfigOption;
    const deep = thinking(["low", "medium", "high", "xhigh"]);
    const models = {
      ...modelConfig,
      currentValue: "neon",
      options: [
        { value: "neon", name: "Neon" },
        { value: "carbon", name: "Carbon" },
        { value: "fixed", name: "Fixed effort" },
      ],
    } satisfies EffectAcpSchema.SessionConfigOption;
    const setup = { configOptions: [models, deep] };
    const provider = {
      instanceId,
      driver,
      status: "ready",
      enabled: true,
      installed: true,
      version: null,
      auth: { status: "authenticated" },
      checkedAt: "2026-11-23T00:00:00.000Z",
      slashCommands: [],
      skills: [],
    } as const;
    // Sign-in or Refresh models walks every model, so each reports its own levels.
    const probed = {
      ...provider,
      models: buildAntigravityModelsFromSession(
        setup,
        new Map([
          ["carbon", thinking(["low", "medium", "high"])],
          ["fixed", null],
        ]),
      ),
    } satisfies ServerProvider;
    // After a restart the provider has observed only the session's model.
    const restarted = {
      ...provider,
      checkedAt: "2026-11-23T01:00:00.000Z",
      models: buildAntigravityModelsFromSession(setup, new Map([["neon", deep]])),
    } satisfies ServerProvider;

    const merged = mergeProviderSnapshot(probed, restarted);
    const levelsOf = (slug: string) => {
      const descriptor = merged.models.find((model) => model.slug === slug)?.capabilities
        ?.optionDescriptors?.[0];
      return descriptor?.type === "select" ? descriptor.options.map((option) => option.id) : [];
    };

    expect(levelsOf("neon")).toEqual(["low", "medium", "high", "xhigh"]);
    expect(levelsOf("carbon")).toEqual(["low", "medium", "high"]);
    expect(levelsOf("fixed")).toEqual([]);
  });

  // fork: an unverified check carries the earlier sign-in, but never an account list that has changed since.
  it("carries the verified sign-in over an unchecked one without bringing back a removed account", () => {
    const reading = {
      checkedAt: "2026-11-23T00:00:00.000Z",
      windows: [{ id: "gemini-5h", kind: "session", label: "Gemini", usedPercent: 40 }],
    } satisfies ServerProviderUsageLimits;
    const base = {
      instanceId,
      driver,
      status: "ready",
      enabled: true,
      installed: true,
      version: null,
      models: [],
      slashCommands: [],
      skills: [],
      checkedAt: "2026-11-23T00:00:00.000Z",
    } as const;
    const kept = { id: "1111111111111111", email: "a@example.com", current: true } as const;
    const removed = {
      id: "2222222222222222",
      email: "b@example.com",
      current: false,
      usageLimits: reading,
    } as const;
    const before = {
      ...base,
      auth: {
        status: "authenticated",
        type: "oauth-personal",
        label: "Google account",
        accounts: [kept, removed],
      },
    } satisfies ServerProvider;
    const unchecked = {
      ...base,
      status: "warning",
      auth: { status: "unknown", type: "oauth-personal", accounts: [kept] },
    } satisfies ServerProvider;

    const merged = mergeProviderSnapshot(before, unchecked);

    expect(merged.auth.status).toBe("authenticated");
    expect(merged.auth.label).toBe("Google account");
    expect(merged.auth.accounts?.map((account) => account.id)).toEqual([kept.id]);

    const lastOneGone = mergeProviderSnapshot(before, {
      ...base,
      status: "warning",
      auth: { status: "unknown", type: "oauth-personal" },
    } satisfies ServerProvider);
    expect(lastOneGone.auth.status).toBe("authenticated");
    expect(lastOneGone.auth.accounts).toBeUndefined();
  });
});

it.layer(layerTest)("Antigravity provider snapshots", (it) => {
  it.effect("does not probe or run helper safety checks while disabled", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ enabled: false });
      const snapshot = yield* harness.provider.snapshot.refresh;
      expect(snapshot).toMatchObject({
        enabled: false,
        installed: false,
        status: "disabled",
        auth: { status: "unknown" },
        models: [],
        setup: { canAuthenticate: true, canInstall: true },
        showInteractionModeToggle: false,
        supportsConversationRollback: true,
        supportsTextGeneration: false,
      });
      expect(yield* Ref.get(harness.probeCalls)).toBe(0);
      expect(yield* Ref.get(harness.safetyCalls)).toBe(0);
    }),
  );

  // fork: the status sentence travels with a code, so a client can say it in its own language.
  it.effect("sends a code with the status sentences it wrote, and none with other text", () =>
    Effect.gen(function* () {
      const disabled = yield* makeHarness({ enabled: false });
      expect(yield* disabled.provider.snapshot.refresh).toMatchObject({
        message: "Antigravity is disabled in T3 Extend settings.",
        i18n: { code: "providerDisabled" },
      });
      const harness = yield* makeHarness();
      expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
        message: "Checking Antigravity availability.",
        i18n: { code: "providerChecking" },
      });
      yield* harness.initialize;
      expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
        message: "Antigravity is installed. Google account access is not checked yet.",
        i18n: { code: "providerAuthUnchecked" },
      });
    }),
  );

  // fork: the sentences that carry a value say which one in params.
  it.effect("sends the label of a key or cloud sign-in, and the seconds of a silent probe", () =>
    Effect.gen(function* () {
      const keyed = yield* makeHarness({
        auth: { type: "gemini-api-key", label: "Gemini API key" },
      });
      const timedOut = yield* keyed.provider.snapshot.refresh.pipe(Effect.forkChild);
      // The check the provider started on its own waits for the same probe first.
      yield* Effect.yieldNow;
      yield* TestClock.adjust("90 seconds");
      yield* Effect.yieldNow;
      yield* TestClock.adjust("90 seconds");
      expect(yield* Fiber.join(timedOut)).toMatchObject({
        message: "Antigravity did not respond to its local health check within 90 seconds.",
        i18n: { code: "providerHealthCheckTimeout", params: { seconds: "90" } },
      });
      yield* Deferred.succeed(keyed.initialProbe, initializeResult);
      expect(yield* keyed.provider.snapshot.refresh).toMatchObject({
        message: "Antigravity is installed. Connect with Gemini API key to load models.",
        i18n: { code: "providerAuthUncheckedConnectWith", params: { label: "Gemini API key" } },
      });
      yield* keyed.provider.onSignedOut;
      expect(yield* keyed.provider.snapshot.getSnapshot).toMatchObject({
        message: "Connect with Gemini API key to use Antigravity and load models.",
        i18n: { code: "providerConnectWith", params: { label: "Gemini API key" } },
      });
    }),
  );

  // fork: an agy the user installed is never updated by T3, so a newer release is only announced.
  it.effect.each([
    {
      name: "a custom path behind the latest release",
      update: { source: "override", version: "1.5.16", latestVersion: "1.5.21" },
      expected: { status: "behind_latest", message: /custom executable/ },
    },
    {
      name: "the PATH agy behind the latest release",
      update: { source: "path", version: "1.5.16", latestVersion: "1.5.21" },
      expected: { status: "behind_latest", message: /found on your PATH/ },
    },
    {
      name: "an agy on the latest release",
      update: { source: "path", version: "1.5.21", latestVersion: "1.5.21" },
      expected: { status: "current", message: null },
    },
    {
      name: "an agy newer than the manifest",
      update: { source: "override", version: "1.5.30", latestVersion: "1.5.21" },
      expected: { status: "current", message: null },
    },
    {
      name: "an agy that would not give its version",
      update: { source: "override", version: null, latestVersion: "1.5.21" },
      expected: { status: "unknown", message: null },
    },
  ] as const)(
    "announces updates for $name without offering to apply them",
    ({ update, expected }) =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          externalUpdate: Effect.succeed({
            ...update,
            executablePath: "/opt/agy/bin/agy",
          }),
        });
        const published = yield* harness.nextPublish(
          (snapshot) => snapshot.versionAdvisory?.latestVersion === "1.5.21",
        );
        yield* harness.initialize;
        const snapshot = yield* published;
        expect(snapshot?.versionAdvisory).toMatchObject({
          status: expected.status,
          currentVersion: update.version,
          latestVersion: "1.5.21",
          canUpdate: false,
          updateCommand: null,
          unmanagedExecutable: { source: update.source, path: "/opt/agy/bin/agy" },
        });
        if (expected.message === null) {
          expect(snapshot?.versionAdvisory?.message).toBeNull();
        } else {
          expect(snapshot?.versionAdvisory?.message).toMatch(expected.message);
        }
        expect(snapshot).toMatchObject({ installed: true, status: "warning" });
        expect(snapshot?.version).toBe(update.version ?? "1.5.12");
      }),
  );

  it.effect("treats initialize as installation proof, not account or model discovery", () =>
    Effect.gen(function* () {
      for (const auth of [
        undefined,
        { type: "oauth-personal", label: "Google account" },
        { type: "oauth-business", label: "Gemini Enterprise" },
        { type: "gemini-api-key", label: "Gemini API key" },
        { type: "agent-platform", label: "Agent Platform" },
      ]) {
        const harness = yield* makeHarness(auth ? { auth } : {});
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          installed: false,
          status: "warning",
          auth: { status: "unknown" },
          models: [],
        });
        yield* harness.initialize;
        const snapshot = yield* harness.provider.snapshot.getSnapshot;
        expect(snapshot).toMatchObject({
          installed: true,
          status: "warning",
          version: "1.5.12",
          auth: { status: "unknown", ...(auth ? { type: auth.type } : {}) },
          message:
            auth?.type === "gemini-api-key" || auth?.type === "agent-platform"
              ? `Antigravity is installed. Connect with ${auth.label} to load models.`
              : "Antigravity is installed. Google account access is not checked yet.",
          models: [],
        });
        expect(yield* Ref.get(harness.probeCalls)).toBe(1);
      }
    }),
  );

  // fork: only the saved levels let a resumed session rebuild what an earlier run had observed.
  it.effect("a session resumed after a restart keeps the saved thinking levels and default", () =>
    Effect.gen(function* () {
      const catalog = (currentValue: string) =>
        [
          {
            ...modelConfig,
            currentValue,
            options: [
              { value: "neon", name: "Neon" },
              { value: "carbon", name: "Carbon" },
            ],
          },
          {
            id: "thought_level",
            name: "Thinking Level",
            category: "thought_level",
            type: "select",
            currentValue: currentValue === "neon" ? "high" : "low",
            options: ["low", "high"].map((value) => ({ value, name: value })),
          },
        ] satisfies ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
      const sessionOn = (currentValue: string) => ({
        ...started,
        sessionSetupResult: { sessionId: "session-1", configOptions: catalog(currentValue) },
      });
      const first = yield* makeHarness();
      yield* first.initialize;
      yield* first.provider.onSessionStarted(sessionOn("neon"));
      yield* first.provider.onConfigOptionsUpdated(catalog("carbon"), { fromCatalogProbe: true });
      const probed = (yield* first.provider.snapshot.getSnapshot).models;
      const saved = yield* Ref.get(first.savedCatalog);

      const restarted = yield* makeHarness(saved ? { rememberedCatalog: saved } : {});
      yield* restarted.initialize;
      yield* restarted.provider.onSessionStarted(sessionOn("carbon"), "/workspace", {
        resumed: true,
      });
      expect((yield* restarted.provider.snapshot.getSnapshot).models).toEqual(probed);
      // The same answer as the saved one, so the file is not rewritten.
      expect(yield* Ref.get(restarted.savedCatalog)).toBeUndefined();
    }),
  );

  // fork: these have no token to find, so no health check would ever restore their sign-in, and the
  // models would be listed beside a message asking to connect to load them.
  it.effect("a key or cloud credential keeps its sign-in with its models across a restart", () =>
    Effect.gen(function* () {
      for (const auth of [
        { type: "gemini-api-key", label: "Gemini API key" },
        { type: "agent-platform", label: "Agent Platform" },
      ]) {
        const first = yield* makeHarness({ auth });
        yield* first.initialize;
        yield* first.provider.onSessionStarted(started);
        const saved = yield* Ref.get(first.savedCatalog);
        if (!saved) return yield* Effect.die("The session saved nothing.");

        const restarted = yield* makeHarness({ auth, rememberedCatalog: saved });
        expect(yield* restarted.provider.snapshot.getSnapshot).toMatchObject({
          models: saved.models,
          auth: { status: "authenticated", ...auth },
        });
        yield* restarted.initialize;
        const checked = yield* restarted.provider.snapshot.getSnapshot;
        expect(checked).toMatchObject({
          status: "ready",
          models: saved.models,
          auth: { status: "authenticated" },
        });
        expect(checked.message).toBeUndefined();

        yield* restarted.provider.onAuthRequired;
        expect(yield* restarted.provider.snapshot.getSnapshot).toMatchObject({
          models: [],
          auth: { status: "unauthenticated" },
        });
        expect(yield* Ref.get(restarted.savedCatalog)).toBeUndefined();
      }
    }),
  );

  // fork: a save that was already under way must not put the file back after a sign-out.
  it.effect("a sign-out overtakes a save that started before it", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const firstSave = yield* Ref.make(true);
      const saves = yield* Ref.make<ReadonlyArray<AntigravityRememberedCatalog | undefined>>([]);
      const harness = yield* makeHarness({
        storedSignIn: Effect.succeed(true),
        rememberCatalog: (catalog) =>
          Ref.update(saves, (all) => [...all, catalog]).pipe(
            Effect.andThen(
              Ref.getAndSet(firstSave, false).pipe(
                Effect.flatMap((first) =>
                  first
                    ? Deferred.succeed(entered, void 0).pipe(
                        Effect.andThen(Deferred.await(release)),
                      )
                    : Effect.void,
                ),
              ),
            ),
          ),
      });
      yield* harness.initialize;

      const session = yield* harness.provider.onSessionStarted(started).pipe(Effect.forkChild);
      // The save this session started is now held in flight.
      yield* Deferred.await(entered);
      const signOut = yield* harness.provider.onSignedOut.pipe(Effect.forkChild);
      yield* Deferred.succeed(release, void 0);
      yield* Fiber.join(session);
      yield* Fiber.join(signOut);

      const all = yield* Ref.get(saves);
      expect(all.length).toBe(2);
      expect(all[0]).toBeDefined();
      // Whatever the order the saves reached the file, the sign-out is what the file ends on.
      expect(all.at(-1)).toBeUndefined();
      expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
        models: [],
        slashCommands: [],
        auth: { status: "unauthenticated" },
      });
    }),
  );

  it.effect("offers Auto only while the signed-in session advertises agy's own Auto", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      const supportedModes = harness.provider.snapshot.getSnapshot.pipe(
        Effect.map((snapshot) => snapshot.supportedRuntimeModes),
      );
      const withoutAuto = ["approval-required", "auto-accept-edits", "full-access"];
      const startedWithAuto = {
        ...started,
        sessionSetupResult: {
          ...sessionSetupResult,
          modes: {
            currentModeId: "default",
            availableModes: [
              { id: "default", name: "Default" },
              { id: "auto", name: "Auto" },
            ],
          },
        },
      };
      expect(yield* supportedModes).toEqual(withoutAuto);
      yield* harness.provider.onSessionStarted(startedWithAuto);
      expect(yield* supportedModes).toEqual([
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ]);
      yield* harness.provider.onSessionStarted(started);
      expect(yield* supportedModes).toEqual(withoutAuto);
      yield* harness.provider.onSessionStarted(startedWithAuto);
      yield* harness.provider.onSignedOut;
      expect(yield* supportedModes).toEqual(withoutAuto);
      const withAuto: ReadonlyArray<RuntimeMode> = [
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ];
      expect(yield* Ref.get(harness.savedRuntimeModes)).toEqual([
        withAuto,
        withoutAuto,
        withAuto,
        withoutAuto,
      ]);

      // A restart offers what the last session advertised before any session starts.
      const restarted = yield* makeHarness({ rememberedRuntimeModes: withAuto });
      yield* restarted.initialize;
      expect(yield* restarted.provider.snapshot.getSnapshot).toMatchObject({
        supportedRuntimeModes: withAuto,
      });
    }),
  );

  it.effect("publishes session metadata and native commands without another health probe", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      const nextReady = yield* Stream.toPull(
        harness.provider.snapshot.streamChanges.pipe(
          Stream.filter(
            (snapshot) =>
              snapshot.auth.status === "authenticated" && snapshot.slashCommands.length > 0,
          ),
        ),
      );
      yield* harness.provider.onSessionStarted(started, "/workspace");
      yield* harness.provider.onAvailableCommands(commands, "/workspace");
      const [snapshot] = yield* nextReady;
      expect(snapshot).toMatchObject({
        status: "ready",
        auth: { status: "authenticated", type: "oauth-personal" },
        supportsTextGeneration: true,
      });
      expect(snapshot.models).toEqual(buildAntigravityModelsFromSession(sessionSetupResult));
      expect(snapshot.slashCommands).toEqual(expectedCommands);
      expect((yield* harness.provider.snapshotForCwd("/workspace")).slashCommands).toEqual(
        expectedCommands,
      );
      expect(yield* Ref.get(harness.probeCalls)).toBe(1);
    }),
  );

  it.effect("reports a profile with no stored sign-in as signed out instead of unchecked", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ storedSignIn: Effect.succeed(false) });
      yield* harness.initialize;
      expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
        installed: true,
        status: "warning",
        auth: { status: "unauthenticated" },
        message: "Sign in with Google to use Antigravity.",
        supportsTextGeneration: false,
      });
      // A completed sign-in still wins over the earlier file check.
      yield* harness.provider.onSessionStarted(started);
      expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
        status: "ready",
        auth: { status: "authenticated" },
      });
    }),
  );

  // fork: an instance with several saved accounts lists them in its snapshot, current account first in use.
  it.effect("lists the saved accounts in the snapshot and follows changes to them", () =>
    Effect.gen(function* () {
      const accounts = yield* Ref.make<ReadonlyArray<ServerProviderAccount>>([]);
      const harness = yield* makeHarness({
        storedSignIn: Effect.succeed(true),
        accounts: Ref.get(accounts),
      });
      yield* harness.initialize;
      // No saved account means no list.
      expect((yield* harness.provider.snapshot.getSnapshot).auth.accounts).toBeUndefined();
      yield* Ref.set(accounts, [
        { id: "0123456789abcdef", email: "a@example.com", current: true },
        {
          id: "fedcba9876543210",
          email: "b@example.com",
          current: false,
          exhaustedUntil: "2026-11-21T20:00:00.000Z",
        },
      ]);
      const snapshot = yield* harness.provider.snapshot.getSnapshot;
      expect(snapshot.auth.accounts?.map((account) => account.email)).toEqual([
        "a@example.com",
        "b@example.com",
      ]);
      expect(snapshot.auth.accounts?.[1]?.exhaustedUntil).toBe("2026-11-21T20:00:00.000Z");
      // The sign-in state is untouched by the list.
      expect(snapshot.auth.status).not.toBe("unauthenticated");
    }),
  );

  // fork: a shared CLI login can end outside T3 (`agy logout`), so "signed in" expires.
  it.effect("asks the agent again once a shared CLI login has gone unconfirmed for the TTL", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ silentSignIn: true });
      yield* harness.initialize;
      const calls = Ref.get(harness.silentCalls);
      yield* Ref.set(harness.silentBehavior, harness.provider.onAuthConfirmed);
      expect(yield* harness.provider.snapshot.refresh).toMatchObject({
        status: "ready",
        auth: { status: "authenticated" },
      });
      const confirmed = yield* calls;

      // Within the TTL the answer stands and the agent is left alone.
      yield* TestClock.adjust(SHARED_SIGN_IN_TTL_MS - 60_000);
      expect(yield* harness.provider.snapshot.refresh).toMatchObject({
        auth: { status: "authenticated" },
      });
      expect(yield* calls).toBe(confirmed);

      // Past it the state is unknown until the agent answers; here it says the CLI signed out.
      yield* Ref.set(harness.silentBehavior, harness.provider.onAuthRequired);
      yield* TestClock.adjust(120_000);
      expect(yield* harness.provider.snapshot.refresh).toMatchObject({
        status: "warning",
        auth: { status: "unauthenticated" },
      });
      expect(yield* calls).toBe(confirmed + 1);
    }),
  );

  it.effect("an unknown answer replaces signed out, and leaves a signed-in account alone", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ silentSignIn: true });
      yield* harness.initialize;
      yield* Ref.set(harness.silentBehavior, harness.provider.onAuthRequired);
      expect(yield* harness.provider.snapshot.refresh).toMatchObject({
        auth: { status: "unauthenticated" },
      });
      yield* Ref.set(harness.silentBehavior, harness.provider.onAuthUnknown);
      expect(yield* harness.provider.snapshot.refresh).toMatchObject({
        status: "warning",
        auth: { status: "unknown" },
      });
      yield* harness.provider.onSessionStarted(started);
      yield* harness.provider.onAuthUnknown;
      expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
        auth: { status: "authenticated" },
      });
    }),
  );

  it.effect(
    "leaves a shared CLI login unchecked, not signed out, when the agent cannot answer",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ silentSignIn: true });
        yield* harness.initialize;
        yield* Ref.set(harness.silentBehavior, harness.provider.onAuthConfirmed);
        yield* harness.provider.snapshot.refresh;
        yield* Ref.set(harness.silentBehavior, Effect.void);
        yield* TestClock.adjust(SHARED_SIGN_IN_TTL_MS);
        expect(yield* harness.provider.snapshot.refresh).toMatchObject({
          status: "warning",
          auth: { status: "unknown" },
        });
      }),
  );

  it.effect("a successful quota read proves the stored sign-in without starting a session", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        storedSignIn: Effect.succeed(true),
        probeUsage: Effect.succeed({
          checkedAt: "2026-10-09T12:00:00.000Z",
          windows: [
            { id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 10 },
          ],
        }),
      });
      yield* harness.initialize;
      yield* harness.provider.readUsageForView;
      const ready = yield* harness.provider.snapshot.getSnapshot;
      expect(ready).toMatchObject({
        status: "ready",
        auth: { status: "authenticated", type: "oauth-personal", label: "Google account" },
      });
      expect(ready.message).toBeUndefined();
    }),
  );

  it.effect("keeps sign-in unchecked when a stored sign-in could not be verified", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        storedSignIn: Effect.succeed(true),
        probeUsage: Effect.succeed({
          checkedAt: "2026-10-09T12:00:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed" },
        }),
      });
      yield* harness.initialize;
      yield* harness.provider.readUsageForView;
      expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
        status: "warning",
        auth: { status: "unknown" },
        message: "Antigravity is installed. Google account access is not checked yet.",
      });
    }),
  );

  it.effect.each([
    { code: "antigravitySignInRequired", version: "1.5.12" },
    { code: "antigravityVersionUnknown", version: "1.5.12" },
  ] as const)("drops a $code notice a session contradicts, and forgets that reading", ({ code }) =>
    Effect.gen(function* () {
      const cleared = yield* Ref.make(0);
      const harness = yield* makeHarness({
        storedSignIn: Effect.succeed(true),
        clearUsage: Ref.update(cleared, (count) => count + 1),
        probeUsage: Effect.succeed({
          checkedAt: "2026-10-09T12:00:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported", message: "why", code },
        }),
      });
      yield* harness.initialize;
      yield* harness.provider.readUsageForView;
      expect((yield* harness.provider.snapshot.getSnapshot).usageLimits?.unavailable?.code).toBe(
        code,
      );
      yield* harness.provider.onSessionStarted(started);
      expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toBeUndefined();
      expect(yield* Ref.get(cleared)).toBe(1);
      expect(yield* Ref.get(harness.usageForces)).toEqual([false]);
    }),
  );

  describe("a manual read of the account in use", () => {
    const limits = (usedPercent: number) =>
      ({
        checkedAt: "2026-10-09T12:00:00.000Z",
        windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent }],
      }) satisfies ServerProviderUsageLimits;

    /** The first read answers at once; every later one waits for `release`, and counts itself. */
    const gatedReads = Effect.fn("gatedReads")(function* (options?: {
      readonly gateFirst?: boolean;
    }) {
      const calls = yield* Ref.make(0);
      const release = yield* Deferred.make<void>();
      const started = yield* Deferred.make<void>();
      const probeUsage = Ref.modify(calls, (count) => [count, count + 1] as const).pipe(
        Effect.flatMap((count) =>
          count === 0 && options?.gateFirst !== true
            ? Effect.succeed(limits(10))
            : Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.as(limits(77)),
              ),
        ),
      );
      return { calls, release, started, probeUsage };
    });

    /** The used percent of every snapshot published from now on, in order. */
    const watchPublished = Effect.fn("watchPublished")(function* (
      harness: Effect.Success<ReturnType<typeof makeHarness>>,
    ) {
      const seen = yield* Ref.make<ReadonlyArray<number | undefined>>([]);
      yield* Effect.forkChild(
        harness.provider.snapshot.streamChanges.pipe(
          Stream.runForEach((snapshot) =>
            Ref.update(seen, (all) => [...all, snapshot.usageLimits?.windows[0]?.usedPercent]),
          ),
        ),
      );
      yield* Effect.yieldNow;
      return seen;
    });

    /** Lets republishes that are queued behind the one just awaited run, so a count is final. */
    const settle = Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, {
      discard: true,
    });

    it.effect("reads the quota, publishes it, and only then answers", () =>
      Effect.gen(function* () {
        const reads = yield* gatedReads();
        const harness = yield* makeHarness({
          storedSignIn: Effect.succeed(true),
          probeUsage: reads.probeUsage,
        });
        yield* harness.initialize;
        yield* harness.provider.readUsageForView;
        const seen = yield* watchPublished(harness);
        // The republish after the read is a health check; hold it, to see the answer wait for it.
        const republishGate = yield* Deferred.make<void>();
        yield* Ref.set(
          harness.probe,
          Deferred.await(republishGate).pipe(Effect.as(initializeResult)),
        );
        yield* settle;
        const checksBefore = yield* Ref.get(harness.probeCalls);
        const request = yield* Effect.forkChild(harness.provider.readUsageNow);
        yield* Deferred.await(reads.started);
        yield* Deferred.succeed(reads.release, undefined);
        yield* Effect.yieldNow;
        expect(request.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(republishGate, undefined);
        yield* Fiber.join(request);
        // The new limits are out by the time the request answers.
        expect(yield* Ref.get(seen)).toContain(77);
        expect(yield* Ref.get(reads.calls)).toBe(2);
        // One manual read publishes once: the read's own republish is the one the request waited for.
        yield* settle;
        expect((yield* Ref.get(harness.probeCalls)) - checksBefore).toBe(1);
      }),
    );

    it.effect("waits for a refresh already under way instead of starting another", () =>
      Effect.gen(function* () {
        const reads = yield* gatedReads({ gateFirst: true });
        const harness = yield* makeHarness({
          storedSignIn: Effect.succeed(true),
          probeUsage: reads.probeUsage,
        });
        yield* harness.initialize;
        const first = yield* Effect.forkChild(harness.provider.readUsageNow);
        yield* Deferred.await(reads.started);
        const seen = yield* watchPublished(harness);
        const request = yield* Effect.forkChild(harness.provider.readUsageNow);
        yield* Effect.yieldNow;
        expect(request.pollUnsafe()).toBeUndefined();
        yield* Deferred.succeed(reads.release, undefined);
        yield* Fiber.join(request);
        yield* Fiber.join(first);
        expect(yield* Ref.get(seen)).toContain(77);
        expect(yield* Ref.get(reads.calls)).toBe(1);
        // The check that initialized the provider, and the single republish after the read.
        yield* settle;
        expect(yield* Ref.get(harness.probeCalls)).toBe(2);
      }),
    );

    it.effect("reads again for a refresh pressed while the Usage page is reading", () =>
      Effect.gen(function* () {
        const reads = yield* gatedReads({ gateFirst: true });
        const harness = yield* makeHarness({
          storedSignIn: Effect.succeed(true),
          probeUsage: reads.probeUsage,
        });
        yield* harness.initialize;
        const view = yield* Effect.forkChild(harness.provider.readUsageForView);
        yield* Deferred.await(reads.started);
        const request = yield* Effect.forkChild(harness.provider.readUsageNow);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(reads.release, undefined);
        yield* Fiber.join(view);
        yield* Fiber.join(request);
        // The page's read may answer from the cache, so the refresh made its own, forced.
        expect(yield* Ref.get(harness.usageForces)).toEqual([false, true]);
      }),
    );

    it.effect("does nothing for an instance that cannot read quota", () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({ storedSignIn: Effect.succeed(true) });
        yield* harness.initialize;
        yield* harness.provider.readUsageNow;
      }),
    );

    it.effect("answers without being interrupted once the provider's scope has closed", () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const reads = yield* gatedReads();
        const harness = yield* makeHarness({
          storedSignIn: Effect.succeed(true),
          probeUsage: reads.probeUsage,
        }).pipe(Effect.provideService(Scope.Scope, scope));
        yield* Scope.close(scope, Exit.void);
        const exit = yield* Effect.exit(harness.provider.readUsageNow);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(yield* Ref.get(reads.calls)).toBe(0);
      }),
    );

    // sign-in and sign-out clear the in-flight read; a manual refresh waiting on it must still answer,
    // and the interrupted account's numbers must never land.
    it.effect("answers and forgets the old account when a new sign-in interrupts the read", () =>
      Effect.gen(function* () {
        const reads = yield* gatedReads({ gateFirst: true });
        const cleared = yield* Ref.make(0);
        const harness = yield* makeHarness({
          storedSignIn: Effect.succeed(true),
          probeUsage: reads.probeUsage,
          clearUsage: Ref.update(cleared, (count) => count + 1),
        });
        yield* harness.initialize;
        yield* Effect.forkChild(harness.provider.readUsageNow);
        yield* Deferred.await(reads.started);
        const request = yield* Effect.forkChild(harness.provider.readUsageNow);
        yield* Effect.yieldNow;
        // The read is still held, so the request cannot have answered.
        expect(request.pollUnsafe()).toBeUndefined();
        yield* harness.provider.onSignedIn;
        yield* Fiber.join(request);
        expect(yield* Ref.get(cleared)).toBe(1);
        // Waiting for the in-flight read never starts a second one.
        expect(yield* Ref.get(reads.calls)).toBe(1);
        expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toBeUndefined();
      }),
    );

    it.effect(
      "answers when a sign-out interrupts the read, without the old account's numbers",
      () =>
        Effect.gen(function* () {
          const reads = yield* gatedReads({ gateFirst: true });
          const cleared = yield* Ref.make(0);
          const harness = yield* makeHarness({
            storedSignIn: Effect.succeed(true),
            probeUsage: reads.probeUsage,
            clearUsage: Ref.update(cleared, (count) => count + 1),
          });
          yield* harness.initialize;
          yield* Effect.forkChild(harness.provider.readUsageNow);
          yield* Deferred.await(reads.started);
          const request = yield* Effect.forkChild(harness.provider.readUsageNow);
          yield* Effect.yieldNow;
          expect(request.pollUnsafe()).toBeUndefined();
          yield* harness.provider.onSignedOut;
          yield* Fiber.join(request);
          expect(yield* Ref.get(cleared)).toBe(1);
          const snapshot = yield* harness.provider.snapshot.getSnapshot;
          expect(snapshot.usageLimits).toBeUndefined();
          expect(snapshot.auth.status).not.toBe("authenticated");
        }),
    );
  });

  describe("sign-in state follows the stored token and the quota read", () => {
    const quotaOk = {
      checkedAt: "2026-10-09T12:00:00.000Z",
      windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 10 }],
    } satisfies ServerProviderUsageLimits;
    const quotaFailed = {
      checkedAt: "2026-10-09T12:01:00.000Z",
      windows: [],
      unavailable: { reason: "probeFailed" },
    } satisfies ServerProviderUsageLimits;
    const quotaUnsigned = {
      checkedAt: "2026-10-09T12:00:00.000Z",
      windows: [],
      unavailable: { reason: "unsupported" },
    } satisfies ServerProviderUsageLimits;

    const makeSignInHarness = Effect.fn("makeSignInHarness")(function* (input: {
      readonly token: boolean;
      readonly usage: ServerProviderUsageLimits;
    }) {
      const tokenRead = yield* Ref.make<Effect.Effect<boolean>>(Effect.succeed(input.token));
      const usage = yield* Ref.make(input.usage);
      const harness = yield* makeHarness({
        storedSignIn: Ref.get(tokenRead).pipe(Effect.flatten),
        probeUsage: Ref.get(usage),
      });
      const token = { set: (present: boolean) => Ref.set(tokenRead, Effect.succeed(present)) };
      yield* harness.initialize;
      yield* harness.provider.readUsageForView;
      return { harness, token, tokenRead, usage };
    });

    it.effect("a profile that signs in later becomes signed in on the next read", () =>
      Effect.gen(function* () {
        const { harness, token, usage } = yield* makeSignInHarness({
          token: false,
          usage: quotaUnsigned,
        });
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          auth: { status: "unauthenticated" },
        });
        yield* token.set(true);
        yield* Ref.set(usage, quotaOk);
        yield* harness.provider.readUsageForView;
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          status: "ready",
          auth: { status: "authenticated" },
        });
      }),
    );

    it.effect("a deleted token turns a signed-in profile into a signed-out one", () =>
      Effect.gen(function* () {
        const { harness, token } = yield* makeSignInHarness({ token: true, usage: quotaOk });
        yield* harness.provider.snapshot.refresh;
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          status: "ready",
          auth: { status: "authenticated" },
        });
        yield* token.set(false);
        expect(yield* harness.provider.snapshot.refresh).toMatchObject({
          status: "warning",
          auth: { status: "unauthenticated" },
          message: "Sign in with Google to use Antigravity.",
        });
      }),
    );

    it.effect("a failed quota read turns a signed-in profile back into unchecked", () =>
      Effect.gen(function* () {
        const { harness, usage } = yield* makeSignInHarness({ token: true, usage: quotaOk });
        yield* harness.provider.snapshot.refresh;
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          auth: { status: "authenticated" },
        });
        yield* Ref.set(usage, quotaFailed);
        yield* harness.provider.readUsageForView;
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          auth: { status: "unknown" },
          status: "warning",
          message: "Antigravity is installed. Google account access is not checked yet.",
        });
      }),
    );

    it.effect("a stored token whose quota read fails is unchecked, not signed out", () =>
      Effect.gen(function* () {
        const { harness, token, usage } = yield* makeSignInHarness({
          token: false,
          usage: quotaUnsigned,
        });
        yield* token.set(true);
        yield* Ref.set(usage, quotaFailed);
        yield* harness.provider.readUsageForView;
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          auth: { status: "unknown" },
          status: "warning",
        });
      }),
    );

    it.effect("a health check that started before a session sign-in cannot overwrite it", () =>
      Effect.gen(function* () {
        const { harness, tokenRead } = yield* makeSignInHarness({ token: true, usage: quotaOk });
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* Ref.set(
          tokenRead,
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(false),
          ),
        );
        const refresh = yield* harness.provider.snapshot.refresh.pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        yield* harness.provider.onSessionStarted(started);
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(refresh)).toMatchObject({
          status: "ready",
          auth: { status: "authenticated" },
        });
      }),
    );
  });

  it.effect("keeps a workspace's native commands when the catalog reports its own", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started, "/workspace");
      yield* harness.provider.onAvailableCommands(commands, "/workspace");
      // The catalog probe runs in a scratch directory and reports no cwd.
      yield* harness.provider.onAvailableCommands(commands.slice(1));
      expect((yield* harness.provider.snapshotForCwd("/workspace")).slashCommands).toEqual(
        expectedCommands,
      );
      expect((yield* harness.provider.snapshot.getSnapshot).slashCommands).toEqual(
        expectedCommands.slice(1),
      );
    }),
  );

  it.effect("clears all account metadata on sign-out and authentication failure", () =>
    Effect.gen(function* () {
      const auth = { type: "gemini-api-key", label: "Gemini API key" };
      const harness = yield* makeHarness({ auth });
      yield* harness.initialize;
      for (const clear of [harness.provider.onSignedOut, harness.provider.onAuthRequired]) {
        yield* harness.provider.onSessionStarted(started, "/workspace");
        yield* harness.provider.onAvailableCommands(commands, "/workspace");
        yield* clear;
        expect(yield* harness.provider.snapshot.getSnapshot).toMatchObject({
          installed: true,
          status: "warning",
          auth: { status: "unauthenticated", type: auth.type, label: auth.label },
          message: "Connect with Gemini API key to use Antigravity and load models.",
          models: [],
          slashCommands: [],
          skills: [],
          workspaceSnapshots: [],
          supportsTextGeneration: false,
        });
        yield* harness.provider.onAvailableCommands(commands, "/workspace");
        yield* harness.provider.onConfigOptionsUpdated([modelConfig]);
        expect((yield* harness.provider.snapshotForCwd("/workspace")).slashCommands).toEqual([]);
        expect((yield* harness.provider.snapshot.getSnapshot).models).toEqual([]);
      }
      const refreshed = yield* harness.provider.snapshot.refresh;
      expect(refreshed.auth).toEqual({
        status: "unauthenticated",
        type: auth.type,
        label: auth.label,
      });
      expect(refreshed.message).toBe(
        "Connect with Gemini API key to use Antigravity and load models.",
      );
      expect(refreshed.supportsTextGeneration).toBe(false);
    }),
  );

  it.effect("replaces live model choices and accepts an empty catalog", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started, "/workspace");
      yield* harness.provider.onAvailableCommands(commands, "/workspace");
      const before = yield* harness.provider.snapshot.getSnapshot;
      const configOptions = [
        {
          ...modelConfig,
          currentValue: "gemini-3.8-flash-high",
          options: modelOptions.slice(0, 3),
        },
      ];
      const nextSnapshot = yield* Stream.toPull(
        harness.provider.snapshot.streamChanges.pipe(
          Stream.filter((snapshot) => snapshot.models.length === 3),
        ),
      );
      yield* harness.provider.onConfigOptionsUpdated(configOptions);
      expect((yield* nextSnapshot)[0]).toMatchObject({
        models: buildAntigravityModelsFromSession({ configOptions }),
        auth: before.auth,
        workspaceSnapshots: before.workspaceSnapshots,
        slashCommands: expectedCommands,
      });
      yield* harness.provider.onConfigOptionsUpdated([]);
      expect((yield* harness.provider.snapshot.getSnapshot).models).toEqual([]);
    }),
  );

  it.effect(
    "does not let live session thinking-level or model changes overwrite catalog defaults",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* harness.initialize;
        const thinking = (
          currentValue: string,
          levels: ReadonlyArray<string> = ["low", "medium", "high", "xhigh"],
        ) =>
          ({
            id: "thought_level",
            name: "Thinking Level",
            category: "thought_level",
            type: "select",
            currentValue,
            options: levels.map((value) => ({ value, name: value })),
          }) satisfies EffectAcpSchema.SessionConfigOption;
        const catalogModels = {
          ...modelConfig,
          currentValue: "neon",
          options: [
            { value: "neon", name: "Neon" },
            { value: "carbon", name: "Carbon" },
          ],
        } satisfies EffectAcpSchema.SessionConfigOption;
        yield* harness.provider.onSessionStarted(
          {
            ...started,
            sessionSetupResult: {
              sessionId: "session-fresh",
              configOptions: [catalogModels, thinking("high")],
            },
          },
          "/workspace",
        );

        // A live chat session setting thought_level=xhigh must not pollute the catalog default.
        yield* harness.provider.onConfigOptionsUpdated([catalogModels, thinking("xhigh")]);
        // A live chat session switching to another model with a custom level must neither move
        // isDefault nor overwrite cached thinking defaults for that model.
        const switchedToCarbon = {
          ...catalogModels,
          currentValue: "carbon",
        } satisfies EffectAcpSchema.SessionConfigOption;
        yield* harness.provider.onConfigOptionsUpdated([
          switchedToCarbon,
          thinking("low", ["low", "medium", "high"]),
        ]);

        const snapshot = yield* harness.provider.snapshot.getSnapshot;
        const neon = snapshot.models.find((model) => model.slug === "neon");
        const carbon = snapshot.models.find((model) => model.slug === "carbon");
        expect(neon?.isDefault).toBe(true);
        expect(neon?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        expect(neon?.capabilities?.optionDescriptors?.[0]).toMatchObject({
          id: "thought_level",
          currentValue: "high",
        });
        expect(carbon?.isDefault).toBeUndefined();
        expect(carbon?.capabilities?.optionDescriptors).toEqual([]);

        // Updating an observed model's choices keeps its recorded default while still offered,
        // and falls back if the agent removes that default.
        yield* harness.provider.onConfigOptionsUpdated([
          catalogModels,
          thinking("max", ["low", "medium", "high", "xhigh", "max"]),
        ]);
        const expanded = (yield* harness.provider.snapshot.getSnapshot).models.find(
          (model) => model.slug === "neon",
        )?.capabilities?.optionDescriptors?.[0];
        expect(expanded).toMatchObject({
          id: "thought_level",
          currentValue: "high",
          options: [
            { id: "low" },
            { id: "medium" },
            { id: "high" },
            { id: "xhigh" },
            { id: "max" },
          ],
        });

        yield* harness.provider.onConfigOptionsUpdated([
          catalogModels,
          thinking("medium", ["low", "medium"]),
        ]);
        const narrowed = (yield* harness.provider.snapshot.getSnapshot).models.find(
          (model) => model.slug === "neon",
        )?.capabilities?.optionDescriptors?.[0];
        expect(narrowed).toMatchObject({
          id: "thought_level",
          currentValue: "medium",
          options: [{ id: "low" }, { id: "medium" }],
        });

        // A catalog probe records each model's default level and keeps the default model intact.
        yield* harness.provider.onConfigOptionsUpdated(
          [switchedToCarbon, thinking("medium", ["low", "medium", "high"])],
          { fromCatalogProbe: true },
        );
        const probed = yield* harness.provider.snapshot.getSnapshot;
        expect(probed.models.find((model) => model.slug === "neon")?.isDefault).toBe(true);
        expect(
          probed.models.find((model) => model.slug === "carbon")?.capabilities
            ?.optionDescriptors?.[0],
        ).toMatchObject({ id: "thought_level", currentValue: "medium" });

        // After a restart, resuming a session on another model at xhigh leaves unobserved
        // models and default identity unset so the registry retains the cached defaults.
        const restarted = yield* makeHarness();
        yield* restarted.initialize;
        yield* restarted.provider.onSessionStarted(
          {
            ...started,
            sessionSetupResult: {
              sessionId: "session-resumed",
              configOptions: [switchedToCarbon, thinking("xhigh")],
            },
          },
          "/workspace",
          { resumed: true },
        );
        const merged = mergeProviderSnapshot(
          probed,
          yield* restarted.provider.snapshot.getSnapshot,
        );
        const mergedNeon = merged.models.find((model) => model.slug === "neon");
        const mergedCarbon = merged.models.find((model) => model.slug === "carbon");
        expect(mergedNeon?.isDefault).toBe(true);
        expect(mergedNeon?.aliases).toContain(ANTIGRAVITY_DEFAULT_MODEL);
        expect(mergedNeon?.capabilities?.optionDescriptors?.[0]).toMatchObject({
          id: "thought_level",
          currentValue: "medium",
        });
        expect(mergedCarbon?.isDefault).toBeUndefined();
        expect(mergedCarbon?.aliases).toBeUndefined();
        expect(mergedCarbon?.capabilities?.optionDescriptors?.[0]).toMatchObject({
          id: "thought_level",
          currentValue: "medium",
        });

        // A later authoritative session start replaces the cached default model.
        yield* restarted.provider.onSessionStarted(
          {
            ...started,
            sessionSetupResult: {
              sessionId: "session-fresh-after-restart",
              configOptions: [switchedToCarbon, thinking("low", ["low", "medium", "high"])],
            },
          },
          "/workspace",
        );
        const updatedAfterFresh = mergeProviderSnapshot(
          merged,
          yield* restarted.provider.snapshot.getSnapshot,
        );
        expect(updatedAfterFresh.models.find((model) => model.slug === "neon")?.isDefault).toBe(
          undefined,
        );
        expect(updatedAfterFresh.models.find((model) => model.slug === "carbon")?.isDefault).toBe(
          true,
        );
        expect(
          updatedAfterFresh.models.find((model) => model.slug === "carbon")?.aliases,
        ).toContain(ANTIGRAVITY_DEFAULT_MODEL);
      }),
  );

  it.effect("does not guess a version before a custom launcher's first handshake", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* Deferred.succeed(harness.initialProbe, {
        ...initializeResult,
        agentInfo: { ...initializeResult.agentInfo, version: "unknown" },
      });
      yield* harness.initialUpdate;
      expect((yield* harness.provider.snapshot.getSnapshot).version).toBeNull();
    }),
  );

  it.effect("does not replace a handshake version with an unknown custom-launcher probe", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted({
        ...started,
        initializeResult: {
          ...initializeResult,
          agentInfo: { ...initializeResult.agentInfo, version: "1.5.13" },
        },
      });
      yield* Ref.set(
        harness.probe,
        Effect.succeed({
          ...initializeResult,
          agentInfo: { ...initializeResult.agentInfo, version: "unknown" },
        }),
      );
      expect((yield* harness.provider.snapshot.refresh).version).toBe("1.5.13");
    }),
  );

  it.effect("replaces one account's catalog instead of combining accounts", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started);
      yield* harness.provider.onSignedOut;
      yield* harness.provider.onSessionStarted({
        ...started,
        sessionSetupResult: {
          sessionId: "new-account-session",
          configOptions: [
            { ...modelConfig, currentValue: "gemini-pro-agent", options: [modelOptions[9]!] },
          ],
        },
      });
      expect(
        (yield* harness.provider.snapshot.getSnapshot).models.map((model) => model.slug),
      ).toEqual(["gemini-pro-agent"]);
    }),
  );

  it.effect("retains known account metadata when a local health check fails", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started, "/workspace");
      yield* harness.provider.onAvailableCommands(commands, "/workspace");
      yield* Ref.set(
        harness.probe,
        Effect.fail(EffectAcpErrors.AcpRequestError.internalError("probe failed")),
      );
      const snapshot = yield* harness.provider.snapshot.refresh;
      expect(snapshot).toMatchObject({
        installed: true,
        status: "error",
        auth: { status: "authenticated" },
      });
      expect(snapshot.models).toEqual(buildAntigravityModelsFromSession(sessionSetupResult));
      expect(snapshot.slashCommands).toEqual(expectedCommands);
      expect(snapshot.workspaceSnapshots?.[0]?.cwd).toBe("/workspace");
    }),
  );

  it.effect("distinguishes missing executables from a failed installed executable", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      const failures = [
        {
          error: new EffectAcpErrors.AcpSpawnError({ cause: { code: "ENOENT" } }),
          installed: false,
        },
        {
          error: new EffectAcpErrors.AcpSpawnError({ cause: { code: "EACCES" } }),
          installed: true,
        },
        {
          error: new ProviderSetupError({
            instanceId,
            operation: "resolve",
            detail: "Antigravity is not installed.",
          }),
          installed: false,
        },
        {
          error: new ProviderSetupError({
            instanceId,
            operation: "resolve",
            detail:
              "The managed Antigravity runtime changed on disk. Reinstall it in Antigravity setup.",
          }),
          installed: false,
        },
      ];
      for (const { error, installed } of failures) {
        yield* harness.provider.onSessionStarted(started, "/workspace");
        yield* harness.provider.onAvailableCommands(commands, "/workspace");
        yield* Ref.set(harness.probe, Effect.fail(error));
        const snapshot = yield* harness.provider.snapshot.refresh;
        expect(snapshot).toMatchObject({
          installed,
          status: "error",
          auth: { status: "authenticated" },
        });
        expect(snapshot.models).toHaveLength(installed ? 11 : 0);
        expect(snapshot.slashCommands).toHaveLength(installed ? 2 : 0);
        expect(snapshot.workspaceSnapshots).toHaveLength(installed ? 1 : 0);
        expect(snapshot.supportsTextGeneration).toBe(installed);
      }
    }),
  );

  it.effect("does not let an old health result restore a signed-out account", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started);
      const releaseProbe = yield* Deferred.make<EffectAcpSchema.InitializeResponse>();
      const probeEntered = yield* Deferred.make<void>();
      yield* Ref.set(
        harness.probe,
        Deferred.succeed(probeEntered, undefined).pipe(
          Effect.andThen(Deferred.await(releaseProbe)),
        ),
      );
      const refresh = yield* harness.provider.snapshot.refresh.pipe(Effect.forkChild);
      yield* Deferred.await(probeEntered);
      yield* harness.provider.onSignedOut;
      yield* Deferred.succeed(releaseProbe, initializeResult);
      const snapshot = yield* Fiber.join(refresh);
      expect(snapshot).toMatchObject({
        auth: { status: "unauthenticated" },
        models: [],
        supportsTextGeneration: false,
      });
    }),
  );

  it.effect("exposes helper support only when the supplied safety check allows it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ safe: false });
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started);
      expect((yield* harness.provider.snapshot.getSnapshot).supportsTextGeneration).toBe(false);
      yield* Ref.set(harness.safety, Effect.succeed(true));
      yield* harness.provider.snapshot.refresh;
      expect((yield* harness.provider.snapshot.getSnapshot).supportsTextGeneration).toBe(true);
    }),
  );

  it.effect("keeps discovered workspace skills through session and command updates", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      const skills = [
        {
          name: "deploy",
          description: "Ship it",
          path: "/workspace/.agent/skills/deploy",
          enabled: true,
        },
      ];
      const discovered = yield* harness.provider.snapshotForCwd("/workspace", skills);
      expect(discovered.skills).toEqual(skills);
      yield* harness.provider.onSessionStarted(started, "/workspace");
      yield* harness.provider.onAvailableCommands(commands, "/workspace");
      const after = yield* harness.provider.snapshot.getSnapshot;
      expect(after.workspaceSnapshots?.find((entry) => entry.cwd === "/workspace")?.skills).toEqual(
        skills,
      );
      expect((yield* harness.provider.snapshotForCwd("/workspace")).skills).toEqual(skills);

      const rescanned = [
        ...skills,
        { name: "review", path: "/workspace/.agent/skills/review", enabled: true },
      ];
      yield* harness.provider.snapshotForCwd("/workspace", rescanned);
      yield* harness.provider.onSessionStarted(started, "/workspace");
      expect(
        (yield* harness.provider.snapshot.getSnapshot).workspaceSnapshots?.find(
          (entry) => entry.cwd === "/workspace",
        )?.skills,
      ).toEqual(rescanned);
    }),
  );

  it.effect("a session in an unscanned folder does not publish its skills as scanned", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      const unscanned = () =>
        Effect.map(harness.provider.snapshot.getSnapshot, (snapshot) => {
          const entry = snapshot.workspaceSnapshots?.find((item) => item.cwd === "/workspace");
          // ProviderRegistry skips the skill scan for a current entry that is not pending.
          return entry === undefined || isProviderWorkspaceSnapshotPending(entry);
        });

      yield* harness.provider.onSessionStarted(started, "/workspace");
      expect(yield* unscanned()).toBe(true);
      yield* harness.provider.onAvailableCommands(commands, "/workspace");
      expect(yield* unscanned()).toBe(true);
    }),
  );

  it.effect("a skill scan leaves the folder entry it scanned from unchanged", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started, "/workspace");
      const published = yield* harness.provider.snapshot.getSnapshot;
      const entryOf = (provider: ServerProvider) =>
        provider.workspaceSnapshots?.find((entry) => entry.cwd === "/workspace");
      const skills = [{ name: "deploy", path: "/workspace/.agent/skills/deploy", enabled: true }];

      yield* harness.provider.snapshotForCwd("/workspace", skills);
      // ProviderRegistry saves the scan only if the entry it scanned from is still published.
      const republished = mergeProviderSnapshot(
        published,
        yield* harness.provider.snapshot.getSnapshot,
      );
      expect(entryOf(republished)).toEqual(entryOf(published));
    }),
  );

  it.effect(
    "keeps a scanned folder's own commands when another folder reports different ones",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* harness.initialize;
        yield* harness.provider.onAvailableCommands(commands, "/a");
        yield* harness.provider.snapshotForCwd("/a", []);
        yield* harness.provider.onAvailableCommands(commands.slice(1), "/b");
        expect((yield* harness.provider.snapshotForCwd("/a", [])).slashCommands).toEqual(
          expectedCommands,
        );
        yield* harness.provider.onSessionStarted(started, "/a");
        expect(
          (yield* harness.provider.snapshot.getSnapshot).workspaceSnapshots?.find(
            (entry) => entry.cwd === "/a",
          )?.slashCommands,
        ).toEqual(expectedCommands);
      }),
  );

  it.effect("bounds workspace metadata without starting sessions for workspace lookup", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started);
      for (let index = 0; index < 35; index++) {
        yield* harness.provider.onAvailableCommands(commands, `/workspace-${index}`);
      }
      const snapshot = yield* harness.provider.snapshotForCwd("/workspace-34");
      expect(snapshot.workspaceSnapshots).toHaveLength(32);
      expect(snapshot.workspaceSnapshots?.[0]?.cwd).toBe("/workspace-3");
      expect(snapshot.slashCommands).toEqual(expectedCommands);
      expect(yield* Ref.get(harness.probeCalls)).toBe(1);
    }),
  );

  it.effect(
    "publishes limits, retains a successful read on failure, and clears them on sign-out",
    () =>
      Effect.gen(function* () {
        const limits: ServerProviderUsageLimits = {
          checkedAt: "2026-10-09T12:00:00.000Z",
          windows: [
            {
              id: "3p-weekly",
              kind: "weekly",
              label: "Claude & GPT (shared) · Weekly",
              usedPercent: 75,
            },
          ],
        };
        const usage = yield* Ref.make(limits);
        const harness = yield* makeHarness({ probeUsage: Ref.get(usage) });
        yield* harness.initialize;
        yield* harness.provider.readUsageForView;
        expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toEqual(limits);
        yield* Ref.set(usage, {
          checkedAt: "2026-10-09T12:01:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed" },
        });
        yield* harness.provider.readUsageForView;
        expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toEqual(limits);
        yield* harness.provider.onSignedOut;
        expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toBeUndefined();
        yield* Ref.set(usage, {
          checkedAt: "2026-10-09T12:02:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported" },
        });
        yield* harness.provider.readUsageForView;
        const unsupported = yield* harness.provider.snapshot.getSnapshot;
        expect(unsupported.usageLimits?.unavailable?.reason).toBe("unsupported");
        expect(unsupported.usageLimits?.windows).toEqual([]);
      }),
  );

  it.effect("a quota read finishing after sign-out cannot restore account limits", () =>
    Effect.gen(function* () {
      const readStarted = yield* Deferred.make<void>();
      const readResult = yield* Deferred.make<ServerProviderUsageLimits>();
      const usage = yield* Ref.make<Effect.Effect<ServerProviderUsageLimits>>(
        Effect.succeed({ checkedAt: "2026-10-09T12:00:00.000Z", windows: [] }),
      );
      const harness = yield* makeHarness({ probeUsage: Ref.get(usage).pipe(Effect.flatten) });
      yield* harness.initialize;
      yield* Ref.set(harness.probe, Effect.succeed(initializeResult));
      yield* Ref.set(
        usage,
        Deferred.succeed(readStarted, undefined).pipe(Effect.andThen(Deferred.await(readResult))),
      );
      const refresh = yield* harness.provider.readUsageForView.pipe(Effect.forkChild);
      yield* Deferred.await(readStarted);
      yield* harness.provider.onSignedOut;
      yield* Deferred.succeed(readResult, {
        checkedAt: "2026-10-09T12:01:00.000Z",
        windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 10 }],
      });
      yield* Fiber.join(refresh);
      expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toBeUndefined();
    }),
  );

  it.effect("reports ready and starts sessions while one shared quota read is pending", () =>
    Effect.gen(function* () {
      const reads = yield* Ref.make(0);
      const readStarted = yield* Deferred.make<void>();
      const readResult = yield* Deferred.make<ServerProviderUsageLimits>();
      const harness = yield* makeHarness({
        probeUsage: Ref.update(reads, (count) => count + 1).pipe(
          Effect.andThen(Deferred.succeed(readStarted, undefined)),
          Effect.andThen(Deferred.await(readResult)),
        ),
      });
      const published = yield* harness.nextPublish((snapshot) => !!snapshot.usageLimits);
      yield* harness.initialize;
      yield* Effect.forkChild(harness.provider.readUsageForView);
      yield* Deferred.await(readStarted);
      yield* harness.provider.onSessionStarted(started, "/workspace");
      yield* harness.provider.onSessionStarted(started, "/other");
      const ready = yield* harness.provider.snapshot.getSnapshot;
      expect(ready).toMatchObject({ status: "ready", auth: { status: "authenticated" } });
      expect(ready.usageLimits).toBeUndefined();
      expect(yield* Ref.get(reads)).toBe(1);
      const limits = {
        checkedAt: "2026-10-09T12:00:00.000Z",
        windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent: 10 }],
      } satisfies ServerProviderUsageLimits;
      yield* Deferred.succeed(readResult, limits);
      expect((yield* published)?.usageLimits).toEqual(limits);
    }),
  );

  it.effect("a quota read for the previous account is dropped after a new sign-in", () =>
    Effect.gen(function* () {
      const oldReadStarted = yield* Deferred.make<void>();
      const newLimits = {
        checkedAt: "2026-10-09T12:01:00.000Z",
        windows: [{ id: "3p-weekly", kind: "weekly", label: "Weekly", usedPercent: 40 }],
      } satisfies ServerProviderUsageLimits;
      const usage = yield* Ref.make<Effect.Effect<ServerProviderUsageLimits>>(
        Deferred.succeed(oldReadStarted, undefined).pipe(Effect.andThen(Effect.never)),
      );
      const harness = yield* makeHarness({ probeUsage: Ref.get(usage).pipe(Effect.flatten) });
      yield* harness.initialize;
      yield* Effect.forkChild(harness.provider.readUsageForView);
      yield* Deferred.await(oldReadStarted);
      yield* Ref.set(usage, Effect.succeed(newLimits));
      yield* harness.provider.onSignedIn;
      yield* harness.provider.onSessionStarted(started);
      yield* harness.provider.readUsageForView;
      expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toEqual(newLimits);
      // Switching again must not republish the previous account's limits, even if the read fails.
      const failed = {
        checkedAt: "2026-10-09T12:02:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed" },
      } satisfies ServerProviderUsageLimits;
      yield* Ref.set(usage, Effect.succeed(failed));
      yield* harness.provider.onSignedIn;
      expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toBeUndefined();
      yield* harness.provider.onSessionStarted(started);
      yield* harness.provider.readUsageForView;
      expect((yield* harness.provider.snapshot.getSnapshot).usageLimits).toEqual(failed);
    }),
  );
});

it.layer(makeLayerTest(true))("Antigravity periodic health checks", (it) => {
  // fork: reading limits starts a whole agy, so only the Usage page and a refresh may ask.
  it.effect("health checks, periodic ones included, and session starts never read limits", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        storedSignIn: Effect.succeed(true),
        probeUsage: Effect.succeed({ checkedAt: "2026-10-09T12:00:00.000Z", windows: [] }),
      });
      yield* harness.initialize;
      yield* Ref.set(harness.probe, Effect.succeed(initializeResult));
      yield* harness.provider.snapshot.refresh;
      yield* harness.provider.onSessionStarted(started, "/workspace");
      yield* harness.provider.onSignedIn;
      yield* harness.provider.onAccountsChanged;
      const before = yield* Ref.get(harness.probeCalls);
      for (let tick = 0; tick < 12; tick++) yield* TestClock.adjust("5 minutes");
      // The periodic checks really ran; none of them asked for limits.
      expect((yield* Ref.get(harness.probeCalls)) - before).toBeGreaterThanOrEqual(10);
      expect(yield* Ref.get(harness.usageForces)).toEqual([]);
      yield* harness.provider.readUsageForView;
      yield* harness.provider.readUsageNow;
      expect(yield* Ref.get(harness.usageForces)).toEqual([false, true]);
    }),
  );

  it.effect("rechecks a ready provider after one failed periodic check before publishing it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started, "/workspace");
      expect((yield* harness.provider.snapshot.getSnapshot).status).toBe("ready");
      const published = yield* Ref.make<ReadonlyArray<ServerProvider>>([]);
      yield* harness.provider.snapshot.streamChanges.pipe(
        Stream.runForEach((snapshot) => Ref.update(published, (all) => [...all, snapshot])),
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* Ref.set(
        harness.probe,
        Effect.fail(EffectAcpErrors.AcpRequestError.internalError("probe failed")),
      );

      yield* TestClock.adjust("5 minutes");

      expect((yield* harness.provider.snapshot.getSnapshot).status).toBe("ready");
      expect((yield* Ref.get(published)).map((snapshot) => snapshot.status)).not.toContain("error");

      yield* Ref.set(harness.probe, Effect.succeed(initializeResult));
      yield* TestClock.adjust("30 seconds");
      const failProbe = yield* Deferred.make<void>();
      yield* Ref.set(
        harness.probe,
        Deferred.await(failProbe).pipe(
          Effect.andThen(
            Effect.fail(EffectAcpErrors.AcpRequestError.internalError("probe failed")),
          ),
        ),
      );
      yield* TestClock.adjust("5 minutes");
      yield* harness.provider.onSignedOut;
      yield* Deferred.succeed(failProbe, undefined);
      yield* TestClock.adjust("30 seconds");

      const auth = (yield* Ref.get(published)).map((snapshot) => snapshot.auth.status);
      expect(auth.slice(auth.indexOf("unauthenticated"))).not.toContain("authenticated");
      expect(auth.at(-1)).toBe("unauthenticated");
    }),
  );
});
