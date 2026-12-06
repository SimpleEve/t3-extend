import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ProviderDriverKind,
  type AntigravitySettings,
  type ProviderSetupError,
  type RuntimeMode,
  type ServerProvider,
  type ServerProviderAccount,
  type ServerProviderModel,
  type ServerProviderSlashCommand,
} from "@t3tools/contracts";
import { FORK } from "@t3tools/shared/forkIdentity"; // fork:
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore"; // fork:
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { parseSessionModeState } from "@t3tools/provider-acp/server/runtimeModel";
import { acpProviderOptionDescriptors } from "@t3tools/provider-acp/server/sessionConfig";
import {
  DeferringFailedCheck,
  makeManagedServerProvider,
} from "@t3tools/provider-core/server/managedProvider";
import {
  createProviderVersionAdvisory,
  makeManualOnlyProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  buildServerProvider,
  isCommandMissingCause,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import { resolveUsageLimitsAfterProbe } from "@t3tools/provider-core/server/usageLimits";

import { antigravityThinkingConfig } from "./acp/AntigravityAcpSupport.ts";
import type { AntigravityExternalUpdate } from "./antigravityExternalAgy.ts"; // fork:
import { withoutLiveReadingCopy } from "./antigravityAccountRotation.ts"; // fork:
import { antigravityNotice, antigravityNoticeForEnglish } from "./antigravityNotices.ts"; // fork:
import type { AntigravityRememberedCatalog } from "./antigravityRememberedCatalog.ts"; // fork:
import {
  type AntigravityUsageReading,
  isAntigravityInconclusiveReading,
} from "./antigravityUsageRead.ts"; // fork:

const EMPTY_MODEL_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });
const MAX_WORKSPACE_SNAPSHOTS = 32;
const HEALTH_CHECK_TIMEOUT_MS = 90_000;
// fork: how long a shared CLI login counts as signed in without asking the agent again. Signing out
// with `agy` in a terminal leaves nothing here to notice, so this bounds how stale "signed in" can
// be. 30 minutes costs one short agent start per instance per half hour, and a session or a manual
// refresh confirms sooner.
export const SHARED_SIGN_IN_TTL_MS = 30 * 60_000;
// fork: the English of these lives with its code, in `antigravityNotices.ts`.
const SIGN_IN_MESSAGE = antigravityNotice("providerSignIn").message;
const AUTH_UNCHECKED_MESSAGE = antigravityNotice("providerAuthUnchecked").message;
const HEALTH_CHECK_FAILED_MESSAGE = antigravityNotice("providerHealthCheckFailed").message;
type SessionSetupResult = Pick<
  AcpSessionRuntime.AcpSessionRuntimeStartResult["sessionSetupResult"],
  "configOptions" | "models"
>;

type ThinkingConfig = NonNullable<ReturnType<typeof antigravityThinkingConfig>>;

/** Thinking options each model reported when selected; `null` means it has none. */
export type AntigravityThinkingLevels = ReadonlyMap<string, ThinkingConfig | null>;

function thinkingCapabilities(config: ThinkingConfig | null | undefined) {
  const descriptor = config
    ? acpProviderOptionDescriptors({ configOptions: [config], modeState: undefined })[0]
    : undefined;
  if (descriptor?.type !== "select") return EMPTY_MODEL_CAPABILITIES;
  return createModelCapabilities({ optionDescriptors: [descriptor] });
}

function selectOptionValues(config: ThinkingConfig): ReadonlyArray<string> {
  return config.options.flatMap((entry) =>
    "value" in entry ? [entry.value] : entry.options.map((option) => option.value),
  );
}

function mergeLiveThinkingConfig(
  existing: ThinkingConfig | null | undefined,
  next: ThinkingConfig | null,
): ThinkingConfig | null | undefined {
  if (existing === undefined) return undefined;
  if (next === null) return null;
  if (existing === null) return undefined;
  return selectOptionValues(next).includes(existing.currentValue)
    ? { ...next, currentValue: existing.currentValue }
    : next;
}

function sessionModelSlug(setup: SessionSetupResult): string | undefined {
  const config = setup.configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
  return config?.type === "select" ? config.currentValue : setup.models?.currentModelId;
}

export function buildAntigravityModelsFromSession(
  setup: SessionSetupResult,
  thinkingLevels: AntigravityThinkingLevels = new Map(),
  options?: {
    readonly defaultModel?: string | undefined;
    readonly authoritative?: boolean;
  },
): ReadonlyArray<ServerProviderModel> {
  const config = setup.configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
  const currentValue =
    config?.type === "select" ? config.currentValue : setup.models?.currentModelId;
  const entries =
    config?.type === "select"
      ? config.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options))
      : config === undefined
        ? (setup.models?.availableModels.map((model) => ({
            value: model.modelId,
            name: model.name,
          })) ?? [])
        : [];
  const authoritative = options?.authoritative ?? true;
  const defaultModel =
    options?.defaultModel !== undefined
      ? entries.some((entry) => entry.value === options.defaultModel)
        ? options.defaultModel
        : currentValue
      : authoritative
        ? currentValue
        : undefined;
  const currentThinking = antigravityThinkingConfig(setup.configOptions);
  const seen = new Set<string>();
  // The agent can list two IDs under one name; label the later ones so the picker tells them apart.
  const names = new Set<string>();
  return entries.flatMap((entry): ServerProviderModel[] => {
    if (!entry.value.trim() || seen.has(entry.value)) return [];
    seen.add(entry.value);
    const baseName = entry.name.trim() ? entry.name : entry.value;
    const name = names.has(baseName) ? `${baseName} (${entry.value})` : baseName;
    names.add(baseName);
    const observed =
      authoritative && entry.value === currentValue
        ? (currentThinking ?? null)
        : thinkingLevels.get(entry.value);
    return [
      {
        slug: entry.value,
        name,
        isCustom: false,
        ...(entry.value === defaultModel
          ? { isDefault: true, aliases: [ANTIGRAVITY_DEFAULT_MODEL] }
          : {}),
        // Levels differ per model; an unobserved model reports none so the registry keeps its cached ones.
        capabilities: thinkingCapabilities(observed),
      },
    ];
  });
}

function nativeCommands(
  commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const seen = new Set<string>();
  return commands.flatMap((command): ServerProviderSlashCommand[] => {
    if (!command.name.trim() || seen.has(command.name)) return [];
    seen.add(command.name);
    const description = command.description.trim();
    const hint = command.input?.hint.trim();
    return [
      {
        name: command.name,
        ...(description ? { description } : {}),
        ...(hint ? { input: { hint } } : {}),
      },
    ];
  });
}

function isMissingInstallation(
  error: EffectAcpErrors.AcpError | ProviderSetupError | AntigravityProbeIncompatibility,
): boolean {
  if (error._tag === "AcpSpawnError") {
    return (
      isCommandMissingCause(error.cause) ||
      (Predicate.isObject(error.cause) && error.cause.code === "ENOENT")
    );
  }
  return (
    error._tag === "ProviderSetupError" &&
    error.operation === "resolve" &&
    /not installed|missing|incomplete|changed on disk|does not publish/i.test(error.detail)
  );
}

interface AntigravityProviderState {
  readonly draft: ServerProviderDraft;
  readonly authRevision: number;
  // fork: what the last quota read said about the sign-in. One that answered proves the stored
  // token; "failed" is a sign-in agy says no longer works; "inconclusive" is a read agy could not
  // finish, which says nothing about it.
  readonly quotaRead?: "accepted" | "failed" | "inconclusive" | undefined;
  // fork: what agy reported for a sign-in nothing has contradicted since; saved across restarts.
  readonly catalog?: AntigravityRememberedCatalog | undefined;
  // fork: when a shared CLI login last worked, from the agent or a session.
  readonly signInConfirmedAt?: number | undefined;
}

export class AntigravityProbeIncompatibility extends Schema.TaggedError<AntigravityProbeIncompatibility>()(
  "AntigravityProbeIncompatibility",
  { version: Schema.String, detail: Schema.String },
) {}

interface AntigravityProviderOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly stampIdentity: (snapshot: ServerProviderDraft) => Effect.Effect<ServerProvider>;
  readonly probe: Effect.Effect<
    EffectAcpSchema.InitializeResponse & { readonly invalidatedVersion?: string },
    EffectAcpErrors.AcpError | ProviderSetupError | AntigravityProbeIncompatibility
  >;
  readonly supportsTextGeneration: Effect.Effect<boolean>;
  // fork: only the Usage page and a manual refresh read limits; health checks and sessions never
  // start agy for them. `force` skips the reuse window, as a manual refresh does.
  readonly probeUsage?: (input: {
    readonly force: boolean;
  }) => Effect.Effect<AntigravityUsageReading>;
  readonly clearUsage?: Effect.Effect<void>;
  // fork: whether the profile holds a sign-in token. Absent for sign-in methods without one.
  readonly storedSignIn?: Effect.Effect<boolean>;
  // fork: asks the agent whether the shared agy CLI login works, for profiles that hold no token.
  // It authenticates without opening a session, so nothing else starts.
  readonly silentSignIn?: Effect.Effect<void>;
  readonly resolveMaintenance?: Effect.Effect<ProviderMaintenanceCapabilities>;
  /** Republishes the snapshot when something `stampIdentity` reads besides the draft changes. */
  readonly snapshotInputChanges?: Stream.Stream<unknown>;
  // fork: whether a newer agy exists than the one T3 did not install. `null` says nothing applies.
  readonly externalUpdate?: Effect.Effect<AntigravityExternalUpdate | null>;
  readonly auth?: { readonly type: string; readonly label: string };
  // fork: the accounts an instance with several saved sign-ins offers, read each time a snapshot is built.
  readonly accounts?: Effect.Effect<ReadonlyArray<ServerProviderAccount>>;
  /** Modes the last session advertised, saved because initialize alone does not report them. */
  readonly rememberedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  readonly rememberRuntimeModes?: (modes: ReadonlyArray<RuntimeMode>) => Effect.Effect<void>;
  // fork: the catalog the last run saved for this sign-in method, and where to save the next one.
  // `undefined` deletes it.
  readonly rememberedCatalog?: AntigravityRememberedCatalog;
  readonly rememberCatalog?: (
    catalog: AntigravityRememberedCatalog | undefined,
  ) => Effect.Effect<void>;
  // fork: the saved account in use, so one account's catalog is never taken for another's.
  // `undefined` when it cannot be read, which says nothing about a change of account.
  readonly currentAccount?: Effect.Effect<string | null | undefined>;
  /** Last saved values, because the health check does not run a PATH agy and observes neither. */
  readonly rememberedMetadata?: Pick<ServerProvider, "version" | "slashCommands">;
}

const RUNTIME_MODES_WITHOUT_AUTO = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
] as const;

/** Auto is offered only where the session advertises agy's own Auto; elsewhere it runs Supervised. */
function antigravityRuntimeModes(
  sessionSetupResult: AcpSessionRuntime.AcpSessionRuntimeStartResult["sessionSetupResult"],
): ReadonlyArray<RuntimeMode> {
  return parseSessionModeState(sessionSetupResult)?.availableModes.some(
    (mode) => mode.id === "auto",
  )
    ? ["approval-required", "auto-accept-edits", "auto", "full-access"]
    : RUNTIME_MODES_WITHOUT_AUTO;
}

// fork: the code a client translates the status line by. Derived from the English at the one place
// every snapshot leaves, so a message the state kept from an earlier check never keeps a stale code.
const withNoticeCode = (draft: ServerProviderDraft): ServerProviderDraft => {
  const { i18n: _previous, ...rest } = draft;
  const i18n = draft.message === undefined ? undefined : antigravityNoticeForEnglish(draft.message);
  return i18n === undefined ? rest : { ...rest, i18n };
};

export const makeAntigravityProvider = Effect.fn("makeAntigravityProvider")(function* (
  settings: AntigravitySettings,
  options: AntigravityProviderOptions,
) {
  const usesCredentials =
    options.auth?.type === "gemini-api-key" || options.auth?.type === "agent-platform";
  const signInMessage = usesCredentials
    ? antigravityNotice("providerConnectWith", { label: options.auth.label }).message
    : SIGN_IN_MESSAGE;
  const authUncheckedMessage = usesCredentials
    ? antigravityNotice("providerAuthUncheckedConnectWith", { label: options.auth.label }).message
    : AUTH_UNCHECKED_MESSAGE;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const signedInAuth = {
    status: "authenticated",
    type: options.auth?.type ?? "oauth-personal",
    label: options.auth?.label ?? "Google account",
  } as const; // fork:
  const currentAccount = options.currentAccount ?? Effect.succeed(null); // fork:
  // fork: the last run's catalog, so a restart does not start empty. Local files only: nothing here
  // starts agy or asks Google. A missing token or another account makes it worthless.
  let restored = settings.enabled ? options.rememberedCatalog : undefined;
  let restoredSignIn = false;
  if (restored !== undefined) {
    const storedSignIn = options.storedSignIn ? yield* options.storedSignIn : undefined;
    const account = yield* currentAccount;
    if (storedSignIn === false || (account !== undefined && restored.account !== account)) {
      restored = undefined;
      yield* options.rememberCatalog?.(undefined) ?? Effect.void;
    } else {
      // A key or cloud credential has no token to find, and no check would ever restore it. A
      // shared CLI login has none either, but there the health check asks the agent.
      restoredSignIn = usesCredentials || storedSignIn === true;
    }
  }
  const initialDraft = {
    ...buildServerProvider({
      presentation: {
        displayName: "Antigravity",
        showInteractionModeToggle: false,
        supportedRuntimeModes: options.rememberedRuntimeModes ?? RUNTIME_MODES_WITHOUT_AUTO,
      },
      enabled: settings.enabled,
      checkedAt,
      models: restored?.models ?? [], // fork:
      slashCommands: restored?.slashCommands ?? options.rememberedMetadata?.slashCommands ?? [], // fork:
      probe: {
        installed: false,
        version: options.rememberedMetadata?.version ?? null,
        status: "warning",
        auth: restoredSignIn
          ? signedInAuth // fork:
          : { status: "unknown", ...(options.auth ? { type: options.auth.type } : {}) },
        message: settings.enabled
          ? antigravityNotice("providerChecking").message
          : antigravityNotice("providerDisabled").message,
      },
    }),
    setup: { canAuthenticate: true, canInstall: true },
    supportsConversationRollback: true,
    supportsTextGeneration: false,
    workspaceSnapshots: [],
  } satisfies ServerProviderDraft;
  const metadata = yield* SubscriptionRef.make<AntigravityProviderState>({
    draft: initialDraft,
    authRevision: 0,
    catalog: restored, // fork:
  });
  // Skills from the registry's last scan of each folder. A folder without them stays pending so it is scanned.
  const discoveredSkills = new Map<string, ServerProvider["skills"]>();
  // Commands of folders whose draft entry a skill scan dropped, so later scans still report them.
  const workspaceCommands = new Map<string, ServerProvider["slashCommands"]>();
  // fork: seeded so a resumed session after a restart keeps every model's levels and the default.
  const thinkingLevels = new Map<string, ThinkingConfig | null>(
    Object.entries(restored?.thinkingLevels ?? {}),
  );
  let defaultModelSlug: string | undefined = restored?.defaultModel;
  const observeThinkingLevels = (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
    authoritative: boolean,
  ) => {
    const model = configOptions?.find(
      (option) => option.id === "model" || option.category === "model",
    );
    if (model?.type !== "select" || !model.currentValue) return;
    const next = antigravityThinkingConfig(configOptions) ?? null;
    if (authoritative) {
      thinkingLevels.set(model.currentValue, next);
      return;
    }
    const merged = mergeLiveThinkingConfig(thinkingLevels.get(model.currentValue), next);
    if (merged !== undefined) {
      thinkingLevels.set(model.currentValue, merged);
    }
  };
  // fork: the saved accounts ride along on every snapshot, so a change to them needs no state of its own.
  const stamp = (draft: ServerProviderDraft) =>
    (options.accounts ?? Effect.succeed([])).pipe(
      Effect.map((accounts) => withoutLiveReadingCopy(accounts, draft.usageLimits)),
      Effect.flatMap((accounts) =>
        options.stampIdentity(
          withNoticeCode(
            accounts.length === 0 ? draft : { ...draft, auth: { ...draft.auth, accounts } },
          ),
        ),
      ),
    );
  const rememberRuntimeModes = Effect.fn("AntigravityProvider.rememberRuntimeModes")(function* (
    previous: ReadonlyArray<RuntimeMode> | undefined,
    next: ReadonlyArray<RuntimeMode>,
  ) {
    if (options.rememberRuntimeModes && previous?.join() !== next.join()) {
      yield* options.rememberRuntimeModes(next);
    }
  });
  const getSnapshot = SubscriptionRef.get(metadata).pipe(
    Effect.flatMap((state) => stamp(state.draft)),
  );
  // fork: writes whatever the state holds by the time it runs, one write at a time, so a save that a
  // sign-out overtakes cannot bring the file back.
  const catalogLock = yield* Semaphore.make(1);
  const saveCatalog = catalogLock.withPermits(1)(
    SubscriptionRef.get(metadata).pipe(
      Effect.flatMap((state) => options.rememberCatalog?.(state.catalog) ?? Effect.void),
    ),
  );
  // fork: a later report only edits a catalog a session created; it never creates one.
  const updateCatalog = (
    state: AntigravityProviderState,
    changes: Partial<AntigravityRememberedCatalog>,
  ): AntigravityProviderState =>
    state.catalog === undefined ? state : { ...state, catalog: { ...state.catalog, ...changes } };

  // The quota read can take 30 seconds, so it never blocks readiness or a session start.
  // One read runs at a time; sign-in and sign-out interrupt it so a stale account never lands.
  const usageRead = yield* FiberHandle.make<void, never>();
  const republish = yield* Deferred.make<Effect.Effect<ServerProvider>>();
  const scope = yield* Effect.scope;
  // fork: the republish the last finished read started, so a manual read waits for that one
  // instead of publishing a second time.
  const lastRepublish = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);
  // fork: whether the read under way was forced. Only read while one runs, so a value left over from
  // a read that ended is harmless: with none running, awaiting the handle returns at once.
  let readUnderWayIsForced = false;
  const startUsageRead = (probeUsage: Effect.Effect<AntigravityUsageReading>) =>
    FiberHandle.run(
      usageRead,
      probeUsage.pipe(
        Effect.flatMap((reading) => {
          const { readInconclusive: _serverOnly, signInRequired: _alsoServer, ...probed } = reading; // fork:
          return SubscriptionRef.update(metadata, (state) => ({
            ...state,
            quotaRead:
              probed.unavailable === undefined
                ? ("accepted" as const)
                : isAntigravityInconclusiveReading(reading)
                  ? ("inconclusive" as const) // fork:
                  : ("failed" as const),
            draft: {
              ...state.draft,
              usageLimits: resolveUsageLimitsAfterProbe({
                published: state.draft.usageLimits,
                probed,
              }),
            },
          }));
        }),
        // Enrichment cannot change published limits; a health check publishes them.
        Effect.andThen(
          Deferred.await(republish).pipe(
            Effect.flatten,
            Effect.ignoreCause({ log: true }),
            Effect.forkIn(scope),
            Effect.flatMap((fiber) => Ref.set(lastRepublish, fiber)),
          ),
        ),
        // fork: a read may have just learned the version an update notice compares.
        Effect.andThen(Effect.suspend(() => refreshExternalUpdate())),
      ),
      // Store the fiber before it runs, so a sign-out during the read can interrupt it.
      { onlyIfMissing: true, startImmediately: false },
    );
  // fork: reads the account in use now and answers once the numbers are out. A read already under
  // way is waited for, not repeated, and so is the republish it starts; one is made here only when
  // the read ended without it (signed out or in meanwhile, and then the new account has no reading
  // until the next one is asked for).
  const readUsage = Effect.fn("AntigravityProvider.readUsage")(function* (force: boolean) {
    if (!settings.enabled || !options.probeUsage) return;
    // A Usage page read may answer from the cache, which is not what a refresh asked for.
    if (force && !readUnderWayIsForced) yield* FiberHandle.awaitEmpty(usageRead);
    const running = yield* FiberHandle.get(usageRead);
    if (Option.isNone(running)) readUnderWayIsForced = force;
    yield* Ref.set(lastRepublish, undefined);
    // A handle whose scope has closed interrupts the caller; for a refresh that is nothing to do.
    const started = yield* startUsageRead(options.probeUsage({ force })).pipe(
      Effect.as(true),
      Effect.catchCause(() => Effect.succeed(false)),
    );
    if (!started) return;
    yield* FiberHandle.awaitEmpty(usageRead);
    const republishing = yield* Ref.get(lastRepublish);
    if (republishing !== undefined) {
      yield* Fiber.await(republishing);
      return;
    }
    yield* Deferred.await(republish).pipe(Effect.flatten, Effect.ignoreCause({ log: true }));
  });
  const resetUsage = Effect.gen(function* () {
    yield* FiberHandle.clear(usageRead);
    if (options.clearUsage) yield* options.clearUsage;
  });

  // fork: an agy the user installed (a custom path or PATH) is never updated by T3, so the notice
  // says so. It compares versions agy already reported, so it never starts agy; it runs apart from
  // the health check because the release manifest is a network read.
  const externalUpdateRunning = yield* Ref.make(false);
  const refreshExternalUpdate = Effect.fn("AntigravityProvider.refreshExternalUpdate")(
    function* () {
      const read = options.externalUpdate;
      if (!read || (yield* Ref.getAndSet(externalUpdateRunning, true))) return;
      yield* read.pipe(
        Effect.flatMap((update) =>
          Effect.gen(function* () {
            const checkedAt = DateTime.formatIso(yield* DateTime.now);
            yield* SubscriptionRef.update(metadata, (state) => {
              const { versionAdvisory: _previous, ...draft } = state.draft;
              if (update === null) {
                return state.draft.versionAdvisory &&
                  state.draft.versionAdvisory.status !== "unknown"
                  ? { ...state, draft }
                  : state;
              }
              const version = update.version ?? state.draft.version;
              const advisory = createProviderVersionAdvisory({
                driver: ProviderDriverKind.make("antigravity"),
                currentVersion: update.version,
                latestVersion: update.latestVersion,
                checkedAt,
                maintenanceCapabilities: makeManualOnlyProviderMaintenanceCapabilities({
                  provider: ProviderDriverKind.make("antigravity"),
                  packageName: null,
                  installPath: update.executablePath,
                }),
              });
              const unmanagedAdvisory = {
                ...advisory,
                unmanagedExecutable: { source: update.source, path: update.executablePath },
              };
              const next =
                advisory.status === "behind_latest" && update.latestVersion !== null
                  ? {
                      ...unmanagedAdvisory,
                      message:
                        update.source === "override"
                          ? `Version ${update.latestVersion} is out. ${FORK.appBaseName} runs the custom executable ${update.executablePath} and does not update it. Update that executable yourself, or clear the binary path to use a runtime ${FORK.appBaseName} manages.`
                          : `Version ${update.latestVersion} is out. ${FORK.appBaseName} runs the agy found on your PATH (${update.executablePath}) and does not update it. Update it yourself, or install the managed runtime in Antigravity setup.`,
                    }
                  : unmanagedAdvisory;
              const previous = state.draft.versionAdvisory;
              return previous?.status === next.status &&
                previous.currentVersion === next.currentVersion &&
                previous.latestVersion === next.latestVersion &&
                previous.message === next.message &&
                state.draft.version === version
                ? state
                : { ...state, draft: { ...state.draft, version, versionAdvisory: next } };
            });
          }),
        ),
        Effect.ignoreCause({ log: true }),
        Effect.ensuring(Ref.set(externalUpdateRunning, false)),
        Effect.forkIn(scope),
      );
    },
  );

  const checkProvider = Effect.fn("checkAntigravityProvider")(function* () {
    if (!settings.enabled) return yield* getSnapshot;
    // fork: a shared CLI login leaves no token to read, so only the agent can say whether it is signed in.
    if (options.silentSignIn) {
      const now = yield* Clock.currentTimeMillis;
      const state = yield* SubscriptionRef.updateAndGet(
        metadata,
        (current): AntigravityProviderState =>
          current.draft.auth.status === "authenticated" &&
          (current.signInConfirmedAt === undefined ||
            now - current.signInConfirmedAt >= SHARED_SIGN_IN_TTL_MS)
            ? {
                ...current,
                draft: {
                  ...current.draft,
                  auth: { status: "unknown", ...(options.auth ? { type: options.auth.type } : {}) },
                },
              }
            : current,
      );
      if (state.draft.auth.status !== "authenticated") yield* options.silentSignIn;
    }
    const before = yield* SubscriptionRef.get(metadata);
    const timeoutMs = resolveProviderProbeTimeoutMs(
      "antigravity",
      HEALTH_CHECK_TIMEOUT_MS,
      options.environment,
    );
    const result = yield* options.probe.pipe(Effect.timeoutOption(timeoutMs), Effect.result);
    const initialized =
      Result.isSuccess(result) && Option.isSome(result.success) ? result.success.value : undefined;
    const failure = Result.isFailure(result) ? result.failure : undefined;
    const incompatible = failure?._tag === "AntigravityProbeIncompatibility" ? failure : undefined;
    const version = incompatible?.version ?? initialized?.agentInfo?.version;
    const missingInstallation = failure !== undefined && isMissingInstallation(failure);
    const detail = failure?._tag === "ProviderSetupError" ? failure.detail : incompatible?.detail;
    const errorMessage =
      initialized !== undefined
        ? undefined
        : detail !== undefined
          ? detail.trim() || HEALTH_CHECK_FAILED_MESSAGE
          : missingInstallation
            ? antigravityNotice("providerNotInstalled").message
            : failure
              ? HEALTH_CHECK_FAILED_MESSAGE
              : antigravityNotice("providerHealthCheckTimeout", {
                  seconds: String(timeoutMs / 1_000),
                }).message;
    const supportsTextGeneration =
      initialized !== undefined ? yield* options.supportsTextGeneration : false;
    // fork: reading the token file spawns nothing, so the check can tell "signed out" from "unchecked".
    const hasStoredSignIn = options.storedSignIn ? yield* options.storedSignIn : undefined;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const account = yield* currentAccount; // fork:
    const applyCheck = (state: AntigravityProviderState) => {
      if (state.authRevision !== before.authRevision) return state;
      const { message: _previousMessage, ...draft } = state.draft;
      const previousVersion =
        initialized?.invalidatedVersion === draft.version ? null : draft.version;
      // fork: every check decides again: no token is signed out, a token Google accepts is signed in,
      // and a token that cannot be verified is unchecked. Only a session sign-in outranks it.
      // A session's sign-in, from this run or an earlier one, also outlasts the token's expiry.
      const confirmed =
        state.catalog !== undefined && (account === undefined || state.catalog.account === account);
      const auth: ServerProvider["auth"] =
        hasStoredSignIn === undefined
          ? draft.auth
          : !hasStoredSignIn
            ? { status: "unauthenticated" }
            : state.quotaRead === "accepted" || (confirmed && state.quotaRead !== "failed")
              ? draft.auth.status === "authenticated"
                ? draft.auth
                : signedInAuth
              : state.quotaRead !== undefined || draft.auth.status === "unauthenticated"
                ? { status: "unknown", ...(options.auth ? { type: options.auth.type } : {}) }
                : draft.auth;
      const authenticated = auth.status === "authenticated";
      const message =
        errorMessage ??
        (authenticated
          ? undefined
          : auth.status === "unauthenticated"
            ? signInMessage
            : authUncheckedMessage);
      return {
        ...state,
        // fork: the saved catalog stays: adding an account moves the token aside for a while.
        ...(hasStoredSignIn === false ? { quotaRead: undefined } : {}),
        draft: {
          ...draft,
          auth,
          installed: !missingInstallation,
          // Lightweight custom-launcher probes lack versions; preserve the real handshake's version.
          version: version === "unknown" ? previousVersion : version || previousVersion,
          status: errorMessage ? "error" : authenticated ? "ready" : "warning",
          checkedAt: updatedAt,
          usageLimits: missingInstallation ? undefined : draft.usageLimits,
          ...(missingInstallation
            ? {
                models: [],
                slashCommands: [],
                skills: [],
                workspaceSnapshots: [],
                supportsTextGeneration: false,
              }
            : {}),
          ...(initialized !== undefined
            ? {
                supportsTextGeneration: supportsTextGeneration && auth.status !== "unauthenticated",
              }
            : {}),
          ...(message ? { message } : {}),
        },
      } satisfies AntigravityProviderState;
    };
    // This state is published as it changes, so a failure the managed provider discards stays out.
    const deferFailure = errorMessage !== undefined && (yield* DeferringFailedCheck);
    const next = yield* SubscriptionRef.modifySome(metadata, (state) => {
      const checked = applyCheck(state);
      const stored = deferFailure && state.draft.status === "ready" ? state : checked;
      return [checked, stored === state ? Option.none() : Option.some(stored)];
    });
    // fork: a health check starts no agy, so limits are only what the last read published.
    yield* refreshExternalUpdate(); // fork:
    return yield* stamp(next.draft);
  });

  const resolveMaintenance =
    options.resolveMaintenance ??
    Effect.succeed(
      makeManualOnlyProviderMaintenanceCapabilities({
        provider: ProviderDriverKind.make("antigravity"),
        packageName: null,
      }),
    );
  const managed = yield* makeManagedServerProvider({
    // fork: a turn that ended on a usage limit makes the last reading stale, so the next read is not reused.
    ...(options.clearUsage ? { invalidateUsageCache: options.clearUsage } : {}),
    resolveMaintenance: () => resolveMaintenance,
    getSettings: Effect.succeed(settings),
    streamSettings: Stream.empty,
    haveSettingsChanged: () => false,
    initialSnapshot: () => getSnapshot,
    checkProvider: checkProvider(),
    enrichSnapshot: ({ publishSnapshot }) =>
      Stream.merge(
        SubscriptionRef.changes(metadata),
        Stream.mapEffect(options.snapshotInputChanges ?? Stream.empty, () =>
          SubscriptionRef.get(metadata),
        ),
      ).pipe(
        Stream.runForEach((state) => stamp(state.draft).pipe(Effect.flatMap(publishSnapshot))),
      ),
  });
  yield* Deferred.succeed(republish, managed.refresh);

  const onSessionStarted = Effect.fn("AntigravityProvider.onSessionStarted")(function* (
    started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    cwd?: string,
    session?: { readonly resumed?: boolean },
  ) {
    if (!settings.enabled) return;
    const authoritative = session?.resumed !== true;
    if (authoritative) {
      const modelSlug = sessionModelSlug(started.sessionSetupResult);
      if (modelSlug) defaultModelSlug = modelSlug;
    }
    observeThinkingLevels(started.sessionSetupResult.configOptions, authoritative);
    const before = yield* SubscriptionRef.get(metadata);
    const supportsTextGeneration = yield* options.supportsTextGeneration;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const confirmedAt = yield* Clock.currentTimeMillis; // fork:
    const account = yield* currentAccount; // fork:
    const supportedRuntimeModes = antigravityRuntimeModes(started.sessionSetupResult);
    const [previousModes, catalogChanged] = yield* SubscriptionRef.modify(metadata, (state) => {
      if (
        state.authRevision !== before.authRevision &&
        state.draft.auth.status === "unauthenticated"
      ) {
        return [[supportedRuntimeModes, false] as const, state] as const; // fork:
      }
      const { message: _previousMessage, ...draft } = state.draft;
      const workspaces = draft.workspaceSnapshots ?? [];
      const workspace = cwd ? workspaces.find((entry) => entry.cwd === cwd) : undefined;
      const skills = cwd ? discoveredSkills.get(cwd) : undefined;
      const next = {
        authRevision: state.authRevision + 1,
        signInConfirmedAt: confirmedAt, // fork:
        draft: {
          ...draft,
          installed: true,
          status: "ready",
          version: started.initializeResult.agentInfo?.version || draft.version,
          auth: signedInAuth, // fork:
          checkedAt: updatedAt,
          models: buildAntigravityModelsFromSession(started.sessionSetupResult, thinkingLevels, {
            defaultModel: defaultModelSlug,
            authoritative,
          }),
          supportedRuntimeModes,
          supportsTextGeneration,
          ...(cwd
            ? {
                workspaceSnapshots: [
                  ...workspaces.filter((entry) => entry.cwd !== cwd),
                  {
                    cwd,
                    checkedAt: updatedAt,
                    slashCommands:
                      workspace?.slashCommands ?? workspaceCommands.get(cwd) ?? draft.slashCommands,
                    skills: skills ?? workspace?.skills ?? [],
                    ...(skills ? {} : { slashCommandsPending: true }),
                  },
                ].slice(-MAX_WORKSPACE_SNAPSHOTS),
              }
            : {}),
        },
      } satisfies AntigravityProviderState;
      // fork: without knowing the account, the saved file is better left as it is.
      const catalog: AntigravityRememberedCatalog | undefined =
        account === undefined
          ? state.catalog
          : {
              account,
              models: next.draft.models,
              slashCommands: next.draft.slashCommands,
              ...(defaultModelSlug === undefined ? {} : { defaultModel: defaultModelSlug }),
              thinkingLevels: Object.fromEntries(thinkingLevels),
            };
      return [
        [draft.supportedRuntimeModes, !Equal.equals(state.catalog, catalog)] as const, // fork:
        { ...next, catalog }, // fork:
      ] as const;
    });
    if (catalogChanged) yield* saveCatalog; // fork:
    yield* rememberRuntimeModes(previousModes, supportedRuntimeModes);
    // fork: no limits are read here. A notice the session just contradicted (a dead sign-in, an
    // unknown version) goes, and the next read asks again instead of repeating it.
    const code = before.draft.usageLimits?.unavailable?.code;
    if (
      code === "antigravitySignInRequired" ||
      (code === "antigravityVersionUnknown" && started.initializeResult.agentInfo?.version)
    ) {
      yield* options.clearUsage ?? Effect.void;
      yield* SubscriptionRef.update(metadata, (state) => {
        if (state.draft.usageLimits?.unavailable?.code !== code) return state;
        const { usageLimits: _stale, ...draft } = state.draft;
        return { ...state, draft };
      });
    }
  });

  const onConfigOptionsUpdated = Effect.fn("AntigravityProvider.onConfigOptionsUpdated")(function* (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
    update?: { readonly fromCatalogProbe?: boolean },
  ) {
    // Only catalog probes report a model's default level; live sessions carry per-thread overrides.
    const authoritative = update?.fromCatalogProbe === true;
    observeThinkingLevels(configOptions, authoritative);
    const models = buildAntigravityModelsFromSession({ configOptions }, thinkingLevels, {
      defaultModel: defaultModelSlug,
      authoritative,
    });
    const catalogChanged = yield* SubscriptionRef.modifySome(metadata, (state) => {
      if (state.draft.auth.status !== "authenticated" || Equal.equals(state.draft.models, models)) {
        return [false, Option.none()]; // fork:
      }
      const next = { ...state, draft: { ...state.draft, models } };
      // fork: a catalog probe is agy's own answer; a live session's carries that thread's choices.
      return authoritative && state.catalog !== undefined
        ? [
            true,
            Option.some(
              updateCatalog(next, { models, thinkingLevels: Object.fromEntries(thinkingLevels) }),
            ),
          ]
        : [false, Option.some(next)];
    });
    if (catalogChanged) yield* saveCatalog; // fork:
  });

  const onAvailableCommands = Effect.fn("AntigravityProvider.onAvailableCommands")(function* (
    commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
    cwd?: string,
  ) {
    if (!settings.enabled) return;
    const slashCommands = nativeCommands(commands);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const skills = cwd ? discoveredSkills.get(cwd) : undefined;
    const catalogChanged = yield* SubscriptionRef.modify(metadata, (state) => {
      if (state.draft.auth.status === "unauthenticated") return [false, state]; // fork:
      const next: AntigravityProviderState = {
        ...state,
        draft: {
          ...state.draft,
          slashCommands,
          ...(cwd
            ? {
                workspaceSnapshots: [
                  ...(state.draft.workspaceSnapshots ?? []).filter((entry) => entry.cwd !== cwd),
                  {
                    cwd,
                    checkedAt: updatedAt,
                    slashCommands,
                    skills:
                      skills ??
                      state.draft.workspaceSnapshots?.find((entry) => entry.cwd === cwd)?.skills ??
                      [],
                    ...(skills ? {} : { slashCommandsPending: true }),
                  },
                ].slice(-MAX_WORKSPACE_SNAPSHOTS),
              }
            : {}),
        },
      };
      // fork:
      return [
        state.catalog !== undefined && !Equal.equals(state.catalog.slashCommands, slashCommands),
        updateCatalog(next, { slashCommands }),
      ];
    });
    if (catalogChanged) yield* saveCatalog; // fork:
  });

  // fork:
  const forgetCatalog = SubscriptionRef.update(metadata, (state) => ({
    ...state,
    catalog: undefined,
  })).pipe(Effect.andThen(saveCatalog));
  // fork: only another account's catalog is worthless. Removing a saved account that is not in use
  // leaves the one in use as it was.
  const forgetOtherAccountsCatalog = Effect.gen(function* () {
    const account = yield* currentAccount;
    if (account === undefined) return;
    const forgotten = yield* SubscriptionRef.modifySome(metadata, (state) =>
      state.catalog === undefined || state.catalog.account === account
        ? [false, Option.none()]
        : [true, Option.some({ ...state, catalog: undefined })],
    );
    if (forgotten) yield* saveCatalog;
  });

  const clearAccountMetadata = Effect.fn("AntigravityProvider.clearAccountMetadata")(function* () {
    yield* resetUsage;
    // fork: even a disabled instance, which loaded nothing, must not leave a file behind.
    if (!settings.enabled) return yield* forgetCatalog;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const previousModes = yield* SubscriptionRef.modify(metadata, (state) => [
      state.draft.supportedRuntimeModes,
      {
        authRevision: state.authRevision + 1,
        quotaRead: undefined, // fork:
        draft: {
          ...state.draft,
          auth: {
            status: "unauthenticated",
            ...(usesCredentials ? options.auth : {}),
          },
          status: "warning",
          message: signInMessage,
          checkedAt: updatedAt,
          models: [],
          slashCommands: [],
          skills: [],
          workspaceSnapshots: [],
          supportedRuntimeModes: RUNTIME_MODES_WITHOUT_AUTO,
          supportsTextGeneration: false,
          usageLimits: undefined,
        },
      } satisfies AntigravityProviderState,
    ]);
    // fork: after the state is cleared. Saves run one at a time and write the state as it then is,
    // so one already under way cannot leave the old catalog on disk.
    yield* saveCatalog;
    yield* rememberRuntimeModes(previousModes, RUNTIME_MODES_WITHOUT_AUTO);
    // Enrichment keeps published limits, so only a health check removes the old account's.
    yield* Deferred.await(republish).pipe(
      Effect.flatten,
      Effect.ignoreCause({ log: true }),
      Effect.forkIn(scope),
    );
    discoveredSkills.clear();
    workspaceCommands.clear();
    thinkingLevels.clear();
    defaultModelSlug = undefined;
  });

  const snapshotForCwd = Effect.fn("AntigravityProvider.snapshotForCwd")(function* (
    cwd: string,
    skills?: ServerProvider["skills"],
  ) {
    const snapshot = yield* getSnapshot;
    const workspace = snapshot.workspaceSnapshots?.find((entry) => entry.cwd === cwd);
    if (skills) {
      discoveredSkills.set(cwd, skills);
      if (workspace) workspaceCommands.set(cwd, workspace.slashCommands);
      // The registry keeps the folder it scans. Changing the entry mid-scan would discard the scan.
      yield* SubscriptionRef.updateSome(metadata, (state) =>
        state.draft.workspaceSnapshots?.some((entry) => entry.cwd === cwd)
          ? Option.some({
              ...state,
              draft: {
                ...state.draft,
                workspaceSnapshots: state.draft.workspaceSnapshots.filter(
                  (entry) => entry.cwd !== cwd,
                ),
              },
            })
          : Option.none(),
      );
    }
    const resolvedSkills = skills ?? workspace?.skills ?? discoveredSkills.get(cwd) ?? [];
    const slashCommands = workspace?.slashCommands ?? workspaceCommands.get(cwd);
    return slashCommands
      ? { ...snapshot, slashCommands, skills: resolvedSkills }
      : { ...snapshot, skills: resolvedSkills };
  });

  return {
    snapshot: { ...managed, getSnapshot },
    onSessionStarted,
    onConfigOptionsUpdated,
    onAvailableCommands,
    // fork: a refresh the user asked for reads again; the Usage page reuses a recent reading.
    readUsageNow: readUsage(true),
    readUsageForView: readUsage(false),
    // The new sign-in may be another account. Clear and republish its limits so a failed read
    // cannot fall back to them; the next read of the Usage page reads the new account's limits.
    onSignedIn: resetUsage.pipe(
      Effect.andThen(forgetOtherAccountsCatalog), // fork:
      Effect.andThen(
        SubscriptionRef.update(metadata, (state) => {
          const { usageLimits: _previousAccount, ...draft } = state.draft;
          return { ...state, quotaRead: undefined, draft };
        }),
      ),
      Effect.andThen(Deferred.await(republish).pipe(Effect.flatten)),
      Effect.asVoid,
    ),
    // fork: a background read changed what the account list shows; one republish per read.
    onAccountsChanged: Deferred.await(republish).pipe(Effect.flatten, Effect.asVoid),
    onSignedOut: clearAccountMetadata(),
    onAuthRequired: clearAccountMetadata(),
    // fork: the agent accepted the shared login. Models load with the next session or refresh.
    onAuthConfirmed: Effect.flatMap(Clock.currentTimeMillis, (confirmedAt) =>
      SubscriptionRef.update(metadata, (state): AntigravityProviderState =>
        !settings.enabled
          ? state
          : state.draft.auth.status === "authenticated"
            ? { ...state, signInConfirmedAt: confirmedAt }
            : {
                ...state,
                authRevision: state.authRevision + 1,
                signInConfirmedAt: confirmedAt,
                draft: { ...state.draft, auth: signedInAuth },
              },
      ),
    ),
    // fork: the agent could not say (it timed out or failed). Say so, so "signed out" does not linger.
    onAuthUnknown: SubscriptionRef.update(metadata, (state): AntigravityProviderState =>
      !settings.enabled || state.draft.auth.status !== "unauthenticated"
        ? state
        : {
            ...state,
            draft: {
              ...state.draft,
              auth: { status: "unknown", ...(options.auth ? { type: options.auth.type } : {}) },
            },
          },
    ),
    snapshotForCwd,
  };
});
