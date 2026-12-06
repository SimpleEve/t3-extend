import {
  ProviderSetupError,
  type ProviderAuthState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AcpErrors from "effect-acp/errors";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import { antigravityNotice, antigravityNoticeForEnglish } from "./antigravityNotices.ts"; // fork:
import {
  antigravityLoginResponse,
  parseAntigravityAuthorizationUrl,
  type AntigravityAuthorizationUrl,
} from "./antigravityAuthSupport.ts";
import {
  forwardAntigravityCallback,
  validateAntigravityCallbackUrl,
} from "./antigravityCallback.ts";
import type { ProviderAuthController } from "./ProviderAuthService.ts";

const AUTH_TIMEOUT_MS = 300_000;
// Once initialized, a healthy agent shows the Google link within seconds; its bundled Python has no
// IPv4 fallback, so broken IPv6 stalls each Google request. Startup is timed separately: the
// one-file runtime unpacks on every launch (about a minute on Windows) before it answers initialize.
const NO_RESPONSE_HINT_MS = 30_000;
const STARTUP_HINT_MS = 90_000;
const NOT_RESPONDING_MESSAGE = antigravityNotice("authNotResponding").message;
const UNREACHABLE_MESSAGE = antigravityNotice("authUnreachable").message;
const FORWARDING_FAILED_MESSAGE = antigravityNotice("authForwardingFailed").message;
const LOGIN_CODE_FIELD = "code";
const isSetupError = Schema.is(ProviderSetupError);
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isAcpProcessExitedError = Schema.is(AcpErrors.AcpProcessExitedError);
const isAcpTransportError = Schema.is(AcpErrors.AcpTransportError);

interface AuthSnapshot {
  readonly ownerSessionId: string | null;
  readonly state: ProviderAuthState;
  readonly codeLogin?: boolean;
}

interface AuthFlow {
  readonly id: string;
  readonly ownerSessionId: string;
  readonly expiresAtMillis: number;
  state: ProviderAuthState;
  pending: AntigravityAuthorizationUrl | undefined;
  initialized: boolean;
  callbackSent: boolean;
  codeLogin: boolean;
  submitCode: ((response: string) => Effect.Effect<void>) | undefined;
  fiber: Fiber.Fiber<void> | undefined;
  forwarding: Fiber.Fiber<void, ProviderSetupError> | undefined;
  // fork: an account added beside the one in use; agy keeps running and may start meanwhile.
  keepsSessions: boolean;
  accountAdded: boolean; // fork: the sign-in left the account in use as it was
}

interface OwnedProcess {
  readonly stop: Effect.Effect<void>;
  startup: Fiber.Fiber<unknown, unknown> | undefined;
}

export interface AntigravityAuth {
  readonly controller: ProviderAuthController;
  readonly withProcess: <A, E, R>(
    stop: Effect.Effect<void>,
    task: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ProviderSetupError, R | Scope.Scope>;
  /** A session started outside a flow, so an earlier flow's failure no longer describes sign-in. */
  readonly onSignedInElsewhere: Effect.Effect<void>;
}

/** `agy acp --login`: it prints a Google link and reads the code the Antigravity page shows. */
export interface AntigravityCodeLogin {
  readonly submit: (response: string) => Effect.Effect<void>;
  /**
   * Succeeds once the runtime has stored the sign-in. fork: `switched: false` says the account in
   * use did not change, so nothing needs starting to check it.
   */
  readonly completed: Effect.Effect<{ readonly switched: boolean } | void, ProviderSetupError>;
}

export type AntigravityAuthRuntime = Pick<
  AcpSessionRuntime.AcpSessionRuntime["Service"],
  "initialize" | "start" | "request"
>;

export interface AntigravityAuthOptions<
  Runtime extends AntigravityAuthRuntime = AcpSessionRuntime.AcpSessionRuntime["Service"],
> {
  readonly instanceId: ProviderInstanceId;
  readonly makeRuntime: (input: {
    readonly onAuthorizationUrl?: (url: string) => Effect.Effect<void, AcpErrors.AcpError>;
  }) => Effect.Effect<Runtime, AcpErrors.AcpError | ProviderSetupError, Scope.Scope>;
  readonly onAuthenticated: (
    result: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    runtime: Runtime,
  ) => Effect.Effect<void>;
  readonly onSignedOut: Effect.Effect<void>;
  readonly forwardCallback?: (callback: URL) => Effect.Effect<void, ProviderSetupError>;
  readonly usesBrowser?: boolean;
  // fork: the login belongs to the agy CLI, and a native logout would end it there too.
  readonly logoutBlockedMessage?: string;
  // fork: an instance that keeps several saved accounts. Each runs with agy stopped.
  readonly selectMethod?: (methodId: string) => Effect.Effect<void, ProviderSetupError>;
  readonly removeMethod?: (methodId: string) => Effect.Effect<void, ProviderSetupError>;
  // fork: puts the saved accounts in this order. Agy keeps running; only the rotation order changes.
  readonly reorderMethods?: (
    methodIds: ReadonlyArray<string>,
  ) => Effect.Effect<void, ProviderSetupError>;
  // fork: true when the account in use works, so a sign-in is added beside it and sessions keep
  // running. Asked as a sign-in starts, before any new agy could be refused.
  readonly signInKeepsSessions?: Effect.Effect<boolean>;
  // fork: a sign-in saved an account without changing the one in use; the account list is stale.
  readonly onAccountAdded?: Effect.Effect<void>;
  // fork: reads the quota of accounts that are not in use. Agy keeps running; it never reads their slots.
  readonly refreshAccounts?: (methodId?: string) => Effect.Effect<void, ProviderSetupError>;
  /** Undefined when the runtime signs in through ACP `authenticate` and T3's browser helper. */
  readonly codeLogin?: (input: {
    readonly onAuthorizationUrl: (url: string) => Effect.Effect<void, AcpErrors.AcpError>;
    // fork: whether this sign-in is added beside the account in use, and what to run before
    // replacing that account after all.
    readonly besideAccountInUse: boolean;
    readonly releaseAccountInUse: Effect.Effect<void, ProviderSetupError>;
  }) => Effect.Effect<
    AntigravityCodeLogin | undefined,
    AcpErrors.AcpError | ProviderSetupError,
    Scope.Scope
  >;
}

function visibleSnapshot(snapshot: AuthSnapshot, ownerSessionId: string): ProviderAuthState {
  if (snapshot.ownerSessionId === null || snapshot.ownerSessionId === ownerSessionId) {
    return snapshot.state;
  }
  const busy = ["starting", "waiting", "verifying"].includes(snapshot.state.phase);
  return {
    ...snapshot.state,
    flowId: null,
    authorizationUrl: null,
    interaction: null,
    expiresAt: null,
    ...(busy ? antigravityNotice("authBusyElsewhere") : {}), // fork:
  };
}

// fork: `i18n` is undefined, not absent, for a sentence with no code: published states spread the
// previous one, and a code left from an earlier step would translate the wrong sentence.
type AuthMessage =
  | ReturnType<typeof antigravityNotice>
  | { readonly message: string; readonly i18n: undefined };

// fork: a sentence this file wrote travels with its code, so a client can show it in its language.
const knownDetail = (detail: string): AuthMessage => {
  const i18n = antigravityNoticeForEnglish(detail);
  return i18n === undefined ? { message: detail, i18n: undefined } : { message: detail, i18n };
};

function safeAuthFailure(cause: Cause.Cause<unknown>, usesBrowser: boolean): AuthMessage {
  const error = Cause.findErrorOption(cause);
  if (Option.isSome(error)) {
    if (isSetupError(error.value)) {
      return knownDetail(error.value.detail);
    }
    // The driver wraps a refused runtime's update instruction in a transport error.
    if (isAcpTransportError(error.value) && isSetupError(error.value.cause)) {
      return knownDetail(error.value.cause.detail);
    }
    if (isAcpProcessExitedError(error.value)) {
      const { code, signal } = error.value;
      return signal !== undefined
        ? antigravityNotice("authExitedSignal", { signal: String(signal) })
        : code !== undefined
          ? antigravityNotice("authExitedCode", { code: String(code) })
          : antigravityNotice("authExited");
    }
    if (isAcpRequestError(error.value)) {
      if (error.value.errorMessage.includes("SUBSCRIPTION_REQUIRED")) {
        return antigravityNotice("authSubscriptionRequired");
      }
      if (/access_denied|denied access|cancelled/i.test(error.value.errorMessage)) {
        return antigravityNotice("authNotApproved");
      }
      if (error.value.method === "session/new" && error.value.code === -32603) {
        return antigravityNotice("authSessionInitFailed");
      }
      if (!usesBrowser && error.value.code === -32602) {
        return antigravityNotice("authCredentialsRejected");
      }
    }
  }
  return usesBrowser
    ? antigravityNotice("authSignInFailed")
    : antigravityNotice("authCouldNotAuthenticate");
}

export const makeAntigravityAuth = Effect.fn("makeAntigravityAuth")(function* <
  Runtime extends AntigravityAuthRuntime,
>(
  options: AntigravityAuthOptions<Runtime>,
): Effect.fn.Return<AntigravityAuth, never, SecureRandom.SecureRandom | Scope.Scope> {
  const random = yield* SecureRandom.SecureRandom;
  const instanceScope = yield* Scope.Scope;
  const usesBrowser = options.usesBrowser ?? true;
  const lock = yield* Semaphore.make(1);
  const closed = yield* Deferred.make<void>();
  const emptyState: ProviderAuthState = {
    instanceId: options.instanceId,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
  };
  const snapshot = yield* SubscriptionRef.make<AuthSnapshot>({
    ownerSessionId: null,
    state: emptyState,
  });
  const processes = new Set<OwnedProcess>();
  let activeFlow: AuthFlow | undefined;
  let operation: "idle" | "auth" | "logout" | "cancel" | "closed" = "idle";

  const setupError = (name: string, detail: string) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation: name, detail });
  const currentState = (ownerSessionId: string) =>
    SubscriptionRef.get(snapshot).pipe(
      Effect.map((value) => visibleSnapshot(value, ownerSessionId)),
    );
  const publishFlow = (flow: AuthFlow, state: ProviderAuthState) => {
    flow.state = state;
    return SubscriptionRef.set(snapshot, {
      ownerSessionId: flow.ownerSessionId,
      state,
      codeLogin: flow.codeLogin,
    });
  };
  const stopOwnedProcesses = Effect.suspend(() =>
    Effect.forEach(
      Array.from(processes),
      (owned) =>
        Effect.gen(function* () {
          if (owned.startup) {
            yield* Fiber.interrupt(owned.startup);
          }
          yield* owned.stop;
        }),
      { discard: true, concurrency: "unbounded" },
    ),
  );

  const withProcess: AntigravityAuth["withProcess"] = (stop, task) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const scope = yield* Scope.Scope;
        const owned: OwnedProcess = { stop, startup: undefined };
        const fiber = yield* lock.withPermits(1)(
          Effect.gen(function* () {
            // fork: adding an account leaves the one in use alone, so agy may still start.
            if (operation !== "idle" && !(operation === "auth" && activeFlow?.keepsSessions)) {
              return yield* setupError(
                "startProcess",
                operation === "closed"
                  ? "This Antigravity session belongs to a provider instance that was reconfigured. Send the message again to start a new session."
                  : "Antigravity sign-in or sign-out is in progress. Try again after it finishes.",
              );
            }
            processes.add(owned);
            yield* Scope.addFinalizer(
              scope,
              Effect.sync(() => {
                processes.delete(owned);
              }),
            );
            const child = yield* restore(task).pipe(Effect.forkIn(scope));
            owned.startup = child;
            return child;
          }),
        );
        // Propagate interruption after the exit wait so concurrent stop waiters stay attached.
        return yield* restore(Fiber.await(fiber)).pipe(
          Effect.flatten,
          Effect.ensuring(Fiber.interrupt(fiber)),
          Effect.ensuring(
            Effect.sync(() => {
              owned.startup = undefined;
            }),
          ),
        );
      }),
    );

  const finishFlow = (flow: AuthFlow, result: Exit.Exit<void, unknown>) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (activeFlow !== flow) return;
        activeFlow = undefined;
        operation = "idle";
        flow.pending = undefined;
        yield* publishFlow(flow, {
          ...flow.state,
          phase: Exit.isSuccess(result) ? "succeeded" : "failed",
          authorizationUrl: null,
          expiresAt: null,
          ...(Exit.isSuccess(result)
            ? antigravityNotice(
                flow.accountAdded // fork:
                  ? "authAccountAdded"
                  : usesBrowser
                    ? "authSignedIn"
                    : "authConnected",
              )
            : safeAuthFailure(result.cause, usesBrowser)),
        });
      }),
    );

  const receiveAuthorizationUrl = (flow: AuthFlow, url: string, redirect: "loopback" | "code") =>
    parseAntigravityAuthorizationUrl(url, redirect).pipe(
      Effect.flatMap((authorization) =>
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow || operation !== "auth") return;
            if (flow.pending) {
              if (flow.pending.authorizationUrl === authorization.authorizationUrl) return;
              const detail = antigravityNotice("authMultipleRequests").message; // fork:
              return yield* new AcpErrors.AcpTransportError({
                detail,
                cause: setupError("start", detail), // fork: so safeAuthFailure keeps the coded notice
              });
            }
            flow.pending = authorization;
            flow.codeLogin = redirect === "code";
            yield* publishFlow(flow, {
              ...flow.state,
              phase: "waiting",
              authorizationUrl: authorization.authorizationUrl,
              ...antigravityNotice(
                redirect === "loopback" ? "authOpenLinkRemote" : "authOpenLinkCode",
              ),
            });
          }),
        ),
      ),
    );

  const publishStartingHint = (
    flow: AuthFlow,
    delayMs: number,
    notice: ReturnType<typeof antigravityNotice>,
  ) =>
    Effect.sleep(delayMs).pipe(
      Effect.andThen(
        lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow || flow.state.phase !== "starting") return;
            yield* publishFlow(flow, { ...flow.state, ...notice });
          }),
        ),
      ),
      Effect.forkScoped,
    );

  const runSignIn = Effect.fn("AntigravityAuth.runSignIn")(
    function* (flow: AuthFlow, stopSessions: Effect.Effect<void, ProviderSetupError>) {
      // fork: an account added beside the one in use leaves agy running; nothing it reads changes.
      if (!flow.keepsSessions) yield* stopSessions.pipe(Effect.ensuring(stopOwnedProcesses));
      // fork: before the account in use is replaced after all, agy stops and may not start again
      // until the new sign-in is checked. Does nothing for a sign-in that stopped it already.
      const releaseAccountInUse = Effect.gen(function* () {
        if (!flow.keepsSessions) return;
        yield* lock.withPermits(1)(
          Effect.sync(() => {
            flow.keepsSessions = false;
          }),
        );
        yield* stopSessions.pipe(Effect.ensuring(stopOwnedProcesses));
      });
      let switched = true; // fork:
      const signedIn = yield* Effect.scoped(
        Effect.gen(function* () {
          const login = yield* (
            options.codeLogin?.({
              onAuthorizationUrl: (url) => receiveAuthorizationUrl(flow, url, "code"),
              besideAccountInUse: flow.keepsSessions, // fork:
              releaseAccountInUse, // fork:
            }) ?? Effect.undefined
          );
          if (login === undefined) return false;
          flow.submitCode = login.submit;
          switched = (yield* login.completed)?.switched !== false; // fork:
          return true;
        }),
      );
      // fork: the saved accounts changed, the one in use did not, so there is nothing to start or check.
      if (!switched) {
        flow.accountAdded = true;
        yield* options.onAccountAdded ?? Effect.void;
        return;
      }
      // fork: the account in use may have changed while the sign-in was out.
      yield* releaseAccountInUse;
      const runtime = yield* options.makeRuntime(
        signedIn
          ? {}
          : { onAuthorizationUrl: (url) => receiveAuthorizationUrl(flow, url, "loopback") },
      );
      const startupHint = yield* publishStartingHint(
        flow,
        STARTUP_HINT_MS,
        antigravityNotice("authNotStarted"),
      );
      // `start` reuses this memoized handshake.
      yield* runtime.initialize();
      flow.initialized = true;
      yield* Fiber.interrupt(startupHint);
      yield* publishStartingHint(flow, NO_RESPONSE_HINT_MS, antigravityNotice("authNoResponse"));
      const started = yield* runtime.start();
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          if (activeFlow !== flow) return;
          flow.pending = undefined;
          yield* publishFlow(flow, {
            ...flow.state,
            phase: "verifying",
            authorizationUrl: null,
            ...antigravityNotice("authChecking"),
          });
        }),
      );
      yield* options.onAuthenticated(started, runtime);
    },
    (effect, flow, _stopSessions) =>
      effect.pipe(
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: AUTH_TIMEOUT_MS,
          orElse: () =>
            Effect.fail(
              setupError(
                "start",
                flow.state.phase !== "starting"
                  ? "Google sign-in expired. Start sign-in again."
                  : flow.initialized
                    ? UNREACHABLE_MESSAGE
                    : NOT_RESPONDING_MESSAGE,
              ),
            ),
        }),
        Effect.exit,
        Effect.flatMap((result) => finishFlow(flow, result)),
      ),
  );

  const stopFlow = (flow: AuthFlow, phase: "cancelled" | "failed", text: AuthMessage) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const detached = yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (activeFlow !== flow) return false;
            activeFlow = undefined;
            operation = "cancel";
            flow.pending = undefined;
            yield* publishFlow(flow, {
              ...flow.state,
              phase,
              authorizationUrl: null,
              expiresAt: null,
              ...text,
            });
            return true;
          }),
        );
        if (!detached) return;
        if (flow.forwarding) yield* Fiber.interrupt(flow.forwarding);
        if (flow.fiber) yield* Fiber.interrupt(flow.fiber);
        yield* lock.withPermits(1)(
          Effect.sync(() => {
            if (operation === "cancel") operation = "idle";
          }),
        );
      }),
    );

  const requireFlow = Effect.fn("AntigravityAuth.requireFlow")(function* (
    ownerSessionId: string,
    flowId: string,
    name: string,
  ) {
    const flow = activeFlow;
    if (!flow || flow.id !== flowId || flow.ownerSessionId !== ownerSessionId) {
      return yield* setupError(name, antigravityNotice("setupNotActive").message);
    }
    const now = yield* Clock.currentTimeMillis;
    if (now >= flow.expiresAtMillis) {
      return yield* setupError(name, "Google sign-in expired. Start sign-in again.");
    }
    return flow;
  });

  const changeAccounts = (
    name: string,
    stopSessions: Effect.Effect<void, ProviderSetupError>,
    change: Effect.Effect<void, ProviderSetupError>,
  ) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* lock.withPermits(1)(
          Effect.gen(function* () {
            if (operation !== "idle") {
              return yield* setupError(name, antigravityNotice("setupInProgress").message);
            }
            // Held like a sign-out: no agy may start until the account is in place.
            operation = "logout";
          }),
        );
        const result = yield* restore(
          stopSessions.pipe(
            Effect.ensuring(stopOwnedProcesses),
            Effect.andThen(change),
            Effect.timeoutOrElse({
              duration: "30 seconds",
              orElse: () =>
                Effect.fail(
                  setupError(name, antigravityNotice("setupAccountChangeTimedOut").message),
                ),
            }),
          ),
        ).pipe(Effect.exit);
        yield* lock.withPermits(1)(
          Effect.sync(() => {
            operation = "idle";
          }),
        );
        if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
        return (yield* SubscriptionRef.get(snapshot)).state;
      }),
    );

  const controller: ProviderAuthController = {
    start: (ownerSessionId, stopSessions = Effect.void) =>
      lock.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            if (activeFlow?.ownerSessionId === ownerSessionId && operation === "auth") {
              return activeFlow.state;
            }
            if (operation !== "idle") {
              return yield* setupError("start", antigravityNotice("setupInProgress").message);
            }
            const flowId = yield* random
              .uuidV4()
              .pipe(
                Effect.mapError(() =>
                  setupError("start", antigravityNotice("setupSignInStartFailed").message),
                ),
              );
            const expiresAtMillis = (yield* Clock.currentTimeMillis) + AUTH_TIMEOUT_MS;
            const state: ProviderAuthState = {
              ...emptyState,
              phase: "starting",
              flowId,
              expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAtMillis)),
              ...antigravityNotice(usesBrowser ? "authStarting" : "authCheckingCredentials"),
            };
            const flow: AuthFlow = {
              id: flowId,
              ownerSessionId,
              expiresAtMillis,
              state,
              pending: undefined,
              initialized: false,
              callbackSent: false,
              codeLogin: false,
              submitCode: undefined,
              fiber: undefined,
              forwarding: undefined,
              // fork: settled under this lock, so a thread starting meanwhile waits instead of being refused.
              keepsSessions: yield* options.signInKeepsSessions ?? Effect.succeed(false),
              accountAdded: false, // fork:
            };
            activeFlow = flow;
            operation = "auth";
            yield* publishFlow(flow, state);
            flow.fiber = yield* runSignIn(flow, stopSessions).pipe(
              Effect.interruptible,
              Effect.forkIn(instanceScope),
            );
            return state;
          }),
        ),
      ),
    complete: Effect.fn("AntigravityAuth.complete")(function* (ownerSessionId, input) {
      const pending = yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const flow = yield* requireFlow(ownerSessionId, input.flowId, "complete");
          if (!flow.pending || flow.callbackSent) {
            return yield* setupError(
              "complete",
              flow.callbackSent
                ? antigravityNotice("setupResponseAlreadySent").message
                : antigravityNotice("setupWaitForLinkRedirect").message,
            );
          }
          const callback = yield* validateAntigravityCallbackUrl(
            options.instanceId,
            flow.pending,
            input.callbackUrl,
          );
          flow.callbackSent = true;
          yield* publishFlow(flow, {
            ...flow.state,
            phase: "verifying",
            authorizationUrl: null,
            ...antigravityNotice("authWaiting"),
          });
          const forwarding = yield* (
            options.forwardCallback?.(callback) ??
            forwardAntigravityCallback(options.instanceId, callback)
          ).pipe(
            // stopFlow interrupts this fiber, so it runs from a sibling fiber.
            Effect.tapError(() =>
              stopFlow(flow, "failed", antigravityNotice("authForwardingFailed")).pipe(
                Effect.forkIn(instanceScope),
              ),
            ),
            Effect.interruptible,
            Effect.forkIn(instanceScope),
          );
          flow.forwarding = forwarding;
          return { flow, forwarding };
        }),
      );
      const forwarded = yield* Fiber.await(pending.forwarding);
      if (Exit.isFailure(forwarded)) {
        return yield* setupError("complete", FORWARDING_FAILED_MESSAGE);
      }
      return pending.flow.state;
    }),
    respond: Effect.fn("AntigravityAuth.respond")(function* (ownerSessionId, input) {
      return yield* lock.withPermits(1)(
        Effect.gen(function* () {
          const flow = yield* requireFlow(ownerSessionId, input.flowId, "respond");
          if (!flow.pending || !flow.submitCode || flow.callbackSent) {
            return yield* setupError(
              "respond",
              flow.callbackSent
                ? antigravityNotice("setupResponseAlreadySent").message
                : antigravityNotice("setupWaitForLinkCode").message,
            );
          }
          const response =
            input.interactionId === flow.id && input.response.type === "credentials"
              ? antigravityLoginResponse(
                  flow.pending,
                  input.response.values[LOGIN_CODE_FIELD] ?? "",
                )
              : undefined;
          if (response === undefined) {
            return yield* setupError("respond", antigravityNotice("setupPasteCode").message);
          }
          flow.callbackSent = true;
          yield* flow.submitCode(response);
          yield* publishFlow(flow, {
            ...flow.state,
            phase: "verifying",
            authorizationUrl: null,
            ...antigravityNotice("authWaiting"),
          });
          return flow.state;
        }),
      );
    }),
    cancel: Effect.fn("AntigravityAuth.cancel")(function* (ownerSessionId, flowId) {
      const flow = yield* lock.withPermits(1)(requireFlow(ownerSessionId, flowId, "cancel"));
      yield* stopFlow(flow, "cancelled", antigravityNotice("authCancelled"));
      return flow.state;
    }),
    // fork: replacing the account agy reads must not race a running agy, which would write its own
    // account back, so sessions stop first as they do for sign-in and sign-out.
    ...(options.selectMethod === undefined
      ? {}
      : {
          selectMethod: (methodId: string, stopSessions: Effect.Effect<void, ProviderSetupError>) =>
            changeAccounts("selectMethod", stopSessions, options.selectMethod!(methodId)),
        }),
    ...(options.removeMethod === undefined
      ? {}
      : {
          removeMethod: (
            methodId: string,
            stopSessions: Effect.Effect<void, ProviderSetupError> = Effect.void,
          ) => changeAccounts("removeMethod", stopSessions, options.removeMethod!(methodId)),
        }),
    ...(options.refreshAccounts === undefined ? {} : { refreshAccounts: options.refreshAccounts }),
    // fork: the order only changes which account a spent one hands over to, so sessions keep running.
    ...(options.reorderMethods === undefined ? {} : { reorderMethods: options.reorderMethods }),
    logout: Effect.fn("AntigravityAuth.logout")(function* (stopSessions) {
      if (options.logoutBlockedMessage !== undefined) {
        return yield* setupError("logout", options.logoutBlockedMessage); // fork:
      }
      const task = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const flow = yield* lock.withPermits(1)(
            Effect.gen(function* () {
              if (operation !== "idle" && operation !== "auth") {
                return yield* setupError("logout", antigravityNotice("setupStopping").message);
              }
              operation = "logout";
              const currentFlow = activeFlow;
              activeFlow = undefined;
              if (currentFlow) {
                currentFlow.pending = undefined;
                yield* publishFlow(currentFlow, {
                  ...currentFlow.state,
                  phase: "cancelled",
                  authorizationUrl: null,
                  expiresAt: null,
                  ...antigravityNotice("authCancelledBySignOut"),
                });
              }
              return currentFlow;
            }),
          );
          const stopRemaining = Effect.gen(function* () {
            if (flow?.forwarding) yield* Fiber.interrupt(flow.forwarding);
            if (flow?.fiber) yield* Fiber.interrupt(flow.fiber);
            yield* stopOwnedProcesses;
          });
          const result = yield* restore(
            Effect.gen(function* () {
              yield* stopSessions.pipe(Effect.ensuring(stopRemaining));
              const runtime = yield* options.makeRuntime({});
              const initialized = yield* runtime.initialize();
              if (!initialized.agentCapabilities?.auth?.logout) {
                return yield* setupError(
                  "logout",
                  antigravityNotice("setupSignOutUnsupported").message,
                );
              }
              yield* runtime.request("logout", {});
              yield* options.onSignedOut;
            }).pipe(
              Effect.scoped,
              Effect.timeoutOrElse({
                duration: "90 seconds",
                orElse: () =>
                  Effect.fail(
                    setupError("logout", antigravityNotice("setupSignOutTimedOut").message),
                  ),
              }),
            ),
          ).pipe(Effect.exit);
          yield* lock.withPermits(1)(
            Effect.gen(function* () {
              operation = "idle";
              yield* SubscriptionRef.set(snapshot, {
                ownerSessionId: null,
                state: {
                  ...emptyState,
                  phase: Exit.isSuccess(result) ? "idle" : "failed",
                  ...antigravityNotice(
                    Exit.isSuccess(result) ? "authSignedOut" : "authSignOutFailed",
                  ),
                },
              });
            }),
          );
          if (Exit.isFailure(result)) {
            const failure = Cause.findErrorOption(result.cause);
            return yield* Option.isSome(failure) && isSetupError(failure.value)
              ? failure.value
              : setupError("logout", "Antigravity sign-out failed. Try again.");
          }
          return yield* currentState("");
        }),
      );
      const worker = yield* task.pipe(Effect.forkIn(instanceScope));
      return yield* Fiber.await(worker).pipe(Effect.flatten);
    }),
    subscribe: (ownerSessionId) =>
      SubscriptionRef.changes(snapshot).pipe(
        Stream.map((value) => {
          const state = visibleSnapshot(value, ownerSessionId);
          return {
            ...state,
            credentialOwner: "provider" as const,
            interaction:
              state.phase === "waiting" && state.authorizationUrl && state.flowId
                ? value.codeLogin
                  ? {
                      type: "credentials" as const,
                      id: state.flowId,
                      fields: [
                        {
                          name: LOGIN_CODE_FIELD,
                          // fork: the label travels with its code, so a client shows it in its language.
                          label: antigravityNotice("fieldLoginCode").message,
                          labelI18n: antigravityNotice("fieldLoginCode").i18n,
                          secret: false,
                        },
                      ],
                    }
                  : {
                      type: "browser" as const,
                      id: state.flowId,
                      url: state.authorizationUrl,
                      requiresConsent: false,
                      acceptsCallback: true,
                    }
                : null,
          };
        }),
        Stream.interruptWhen(Deferred.await(closed)),
      ),
    isLogoutPrompt: (text, hasAttachments) => !hasAttachments && text.trim() === "/logout",
  };

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      operation = "closed";
      const flow = activeFlow;
      activeFlow = undefined;
      if (flow) {
        flow.pending = undefined;
        if (flow.forwarding) yield* Fiber.interrupt(flow.forwarding);
        if (flow.fiber) yield* Fiber.interrupt(flow.fiber);
      }
      yield* stopOwnedProcesses;
      yield* Deferred.succeed(closed, undefined);
    }),
  );

  const onSignedInElsewhere = SubscriptionRef.update(snapshot, (value) =>
    activeFlow === undefined &&
    operation === "idle" &&
    (value.state.phase === "failed" || value.state.phase === "cancelled")
      ? { ownerSessionId: null, state: emptyState }
      : value,
  );

  return { controller, withProcess, onSignedInElsewhere };
});
