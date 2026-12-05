import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSetupError, type ProviderAuthState } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as AcpErrors from "effect-acp/errors";
import type * as AcpSchema from "effect-acp/compat";

import {
  makeAntigravityAuth,
  type AntigravityAuth,
  type AntigravityAuthRuntime,
} from "./AntigravityAuth.ts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";

const instanceId = ProviderInstanceId.make("antigravity-auth-test");
const owner = "t3-auth-session-owner";
const otherOwner = "t3-auth-session-other";
const authorizationUrl =
  "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A51234%2F&state=test-state";
const callbackUrl = "http://127.0.0.1:51234/?state=test-state&code=test-code";
const loginUrl =
  "https://accounts.google.com/o/oauth2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=login-state";

const initialized = {
  protocolVersion: 1,
  authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
  agentCapabilities: { auth: { logout: {} } },
} satisfies AcpSchema.InitializeResponse;
const started: AcpSessionRuntime.AcpSessionRuntimeStartResult = {
  sessionId: "native-session",
  initializeResult: initialized,
  sessionSetupResult: {
    sessionId: "native-session",
    models: {
      currentModelId: "gemini-test",
      availableModels: [{ modelId: "gemini-test", name: "Gemini test" }],
    },
  },
  modelConfigId: "model",
};

const phase = (auth: AntigravityAuth, value: ProviderAuthState["phase"], sessionId = owner) =>
  auth.controller.subscribe(sessionId).pipe(
    Stream.filter((state) => state.phase === value),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const makeHarness = Effect.fn("makeAuthTestHarness")(function* (
  options: {
    readonly interactive?: boolean;
    readonly authorizationUrls?: ReadonlyArray<string>;
    readonly supportsLogout?: boolean;
    readonly logoutBlockedMessage?: string;
    readonly beforeInitialize?: Effect.Effect<void>;
    readonly forwardCallback?: Effect.Effect<void, ProviderSetupError>;
    readonly codeLogin?: boolean;
    // fork: the sign-in is saved as another account while the one in use stays as it is.
    readonly addsBesideCurrent?: boolean;
    // fork: whether the account in use works as the sign-in starts, and how long finding out takes.
    readonly keepsSessions?: Effect.Effect<boolean>;
    // fork: the login ends up replacing the account in use, without having released it.
    readonly replacesAccountLate?: boolean;
    // fork: an instance with several saved accounts.
    readonly accounts?: {
      readonly selectMethod: (id: string) => Effect.Effect<void, ProviderSetupError>;
      readonly removeMethod: (id: string) => Effect.Effect<void, ProviderSetupError>;
    };
  } = {},
) {
  const loginCodes: string[] = [];
  const loginCode = yield* Deferred.make<void>();
  const authenticated = yield* Deferred.make<void, AcpErrors.AcpError>();
  const discovered = yield* Deferred.make<void, AcpErrors.AcpError>();
  const closed = yield* Deferred.make<void>();
  const authenticateCalled = yield* Deferred.make<void>();
  const events: string[] = [];
  let receiveAuthorizationUrl:
    | ((url: string) => Effect.Effect<void, AcpErrors.AcpError>)
    | undefined;
  let forwarded = 0;
  let catalog = ["previous-account-model"];
  const auth = yield* makeAntigravityAuth({
    instanceId,
    ...(options.logoutBlockedMessage === undefined
      ? {}
      : { logoutBlockedMessage: options.logoutBlockedMessage }),
    ...options.accounts, // fork:
    ...(options.addsBesideCurrent
      ? {
          signInKeepsSessions: options.keepsSessions ?? Effect.succeed(true),
          onAccountAdded: Effect.sync(() => events.push("accounts-changed")),
        }
      : {}),
    makeRuntime: (input) =>
      Effect.gen(function* () {
        receiveAuthorizationUrl = input.onAuthorizationUrl;
        events.push("process-open");
        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            events.push("process-close");
            yield* Deferred.succeed(closed, undefined);
          }),
        );
        // Like AcpSessionRuntime, `start` reuses one memoized initialize handshake.
        const initialize = yield* Effect.cached(
          Effect.gen(function* () {
            events.push("initialize");
            yield* options.beforeInitialize ?? Effect.void;
            return options.supportsLogout === false
              ? { ...initialized, agentCapabilities: {} }
              : initialized;
          }),
        );
        return {
          initialize: () => initialize,
          start: () =>
            Effect.gen(function* () {
              yield* initialize;
              events.push("authenticate");
              yield* Deferred.succeed(authenticateCalled, undefined);
              if (options.interactive !== false && input.onAuthorizationUrl) {
                for (const url of options.authorizationUrls ?? [authorizationUrl]) {
                  yield* input.onAuthorizationUrl(url);
                }
              }
              yield* Deferred.await(authenticated);
              events.push("session-new");
              yield* Deferred.await(discovered);
              return started;
            }),
          request: (method) =>
            Effect.sync(() => {
              events.push(method);
              return {};
            }),
        } satisfies AntigravityAuthRuntime;
      }),
    onAuthenticated: () =>
      Effect.sync(() => {
        catalog = ["gemini-test"];
        events.push("catalog-published");
      }),
    onSignedOut: Effect.sync(() => {
      catalog = [];
      events.push("catalog-cleared");
    }),
    forwardCallback: () =>
      options.forwardCallback ??
      Effect.sync(() => {
        forwarded += 1;
      }),
    codeLogin: ({ onAuthorizationUrl }) =>
      Effect.gen(function* () {
        if (!options.codeLogin) return undefined;
        events.push("login-open");
        yield* Effect.addFinalizer(() => Effect.sync(() => events.push("login-close")));
        yield* onAuthorizationUrl(loginUrl);
        return {
          submit: (response: string) =>
            Effect.sync(() => loginCodes.push(response)).pipe(
              Effect.andThen(Deferred.succeed(loginCode, undefined)),
              Effect.asVoid,
            ),
          completed: Deferred.await(loginCode).pipe(
            Effect.as(
              options.addsBesideCurrent
                ? { switched: options.replacesAccountLate === true }
                : undefined,
            ),
          ),
        };
      }),
  });
  return {
    auth,
    authenticated,
    discovered,
    closed,
    authenticateCalled,
    events,
    catalog: () => catalog,
    forwarded: () => forwarded,
    loginCodes,
    receiveAuthorizationUrl: (url: string) =>
      Effect.suspend(() =>
        receiveAuthorizationUrl
          ? receiveAuthorizationUrl(url)
          : Effect.die("Authorization URL receiver is not ready."),
      ),
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AntigravityAuth", (it) => {
  it.effect("accepts a delayed duplicate after callback completion starts", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      yield* harness.auth.controller.complete(owner, {
        flowId: state.flowId!,
        callbackUrl,
      });

      yield* harness.receiveAuthorizationUrl(authorizationUrl);

      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* phase(harness.auth, "succeeded");
    }),
  );

  it.effect("signs in through the CLI's code login, then authenticates a fresh process", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true });
      const state = yield* harness.auth.controller.start(owner);
      const waiting = yield* phase(harness.auth, "waiting");
      assert.equal(waiting.authorizationUrl, loginUrl);
      assert.equal(waiting.interaction?.type, "credentials");
      // fork: the field's label travels with a code, so a client shows it in its own language.
      assert.deepEqual(
        waiting.interaction?.type === "credentials" ? waiting.interaction.fields : undefined,
        [
          {
            name: "code",
            label: "Code from the Antigravity page",
            labelI18n: { code: "fieldLoginCode" },
            secret: false,
          },
        ],
      );
      const respond = (code: string) =>
        harness.auth.controller.respond!(owner, {
          instanceId,
          flowId: state.flowId!,
          interactionId: state.flowId!,
          response: { type: "credentials", values: { code } },
        });
      for (const invalid of [callbackUrl, "two words", ""]) {
        assert.isTrue(Exit.isFailure(yield* respond(invalid).pipe(Effect.exit)), invalid);
      }
      assert.equal((yield* respond("4/0Ab-code")).phase, "verifying");
      assert.deepEqual(harness.loginCodes, ["4/0Ab-code"]);

      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* phase(harness.auth, "succeeded");
      assert.deepEqual(harness.events, [
        "login-open",
        "login-close",
        "process-open",
        "initialize",
        "authenticate",
        "session-new",
        "catalog-published",
        "process-close",
      ]);
    }),
  );

  // fork: adding an account beside the one in use must not stop its sessions or start a check.
  it.effect("adds an account beside the one in use without stopping sessions", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true, addsBesideCurrent: true });
      const stopped: string[] = [];
      const state = yield* harness.auth.controller.start(
        owner,
        Effect.sync(() => stopped.push("sessions")).pipe(Effect.asVoid),
      );
      yield* phase(harness.auth, "waiting");
      // agy may still start for a thread while the account is being added.
      let started = false;
      yield* harness.auth.withProcess(
        Effect.void,
        Effect.sync(() => {
          started = true;
        }),
      );
      assert.isTrue(started);
      yield* harness.auth.controller.respond!(owner, {
        instanceId,
        flowId: state.flowId!,
        interactionId: state.flowId!,
        response: { type: "credentials", values: { code: "4/0Ab-code" } },
      });
      yield* phase(harness.auth, "succeeded");
      assert.deepEqual(stopped, []);
      assert.deepEqual(harness.events, ["login-open", "login-close", "accounts-changed"]);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("says an account was added when the one in use stayed", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true, addsBesideCurrent: true });
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      yield* harness.auth.controller.respond!(owner, {
        instanceId,
        flowId: state.flowId!,
        interactionId: state.flowId!,
        response: { type: "credentials", values: { code: "4/0Ab-code" } },
      });
      const added = yield* phase(harness.auth, "succeeded");
      assert.equal(added.message, "Account added.");
      assert.deepEqual(added.i18n, { code: "authAccountAdded" }); // fork:
    }),
  );

  // fork: a login that was added beside the account in use but replaced it after all.
  it.effect("stops sessions before checking a sign-in that replaced the account after all", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        codeLogin: true,
        addsBesideCurrent: true,
        replacesAccountLate: true,
      });
      const session = yield* Scope.make();
      yield* harness.auth
        .withProcess(
          Effect.sync(() => harness.events.push("session-stopped")),
          Effect.void,
        )
        .pipe(Scope.provide(session));
      const state = yield* harness.auth.controller.start(
        owner,
        Effect.sync(() => harness.events.push("sessions-stopped")).pipe(Effect.asVoid),
      );
      yield* phase(harness.auth, "waiting");
      yield* harness.auth.controller.respond!(owner, {
        instanceId,
        flowId: state.flowId!,
        interactionId: state.flowId!,
        response: { type: "credentials", values: { code: "4/0Ab-code" } },
      });
      yield* Deferred.await(harness.authenticateCalled);
      // No new agy may start while the new sign-in is being checked.
      const refused = yield* harness.auth.withProcess(Effect.void, Effect.void).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(refused));
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      assert.equal((yield* phase(harness.auth, "succeeded")).message, "Signed in with Google.");
      assert.deepEqual(harness.events.slice(0, 5), [
        "login-open",
        "login-close",
        "sessions-stopped",
        "session-stopped",
        "process-open",
      ]);
      assert.include(harness.events, "catalog-published");
      yield* Scope.close(session, Exit.void);
    }),
  );

  // fork: working out whether sessions are kept must not refuse a thread that starts meanwhile.
  it.effect("lets a thread start while it is still working out whether sessions are kept", () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const answer = yield* Deferred.make<boolean>();
      const harness = yield* makeHarness({
        codeLogin: true,
        addsBesideCurrent: true,
        keepsSessions: Deferred.succeed(asked, undefined).pipe(
          Effect.andThen(Deferred.await(answer)),
        ),
      });
      const starting = yield* harness.auth.controller.start(owner).pipe(Effect.forkChild);
      yield* Deferred.await(asked);
      const thread = yield* harness.auth
        .withProcess(Effect.void, Effect.succeed("started"))
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(answer, true);
      yield* Fiber.join(starting);
      assert.equal(yield* Fiber.join(thread), "started");
    }),
  );

  it.effect("still stops sessions for a sign-in that changes the account in use", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ codeLogin: true });
      const stopped: string[] = [];
      const state = yield* harness.auth.controller.start(
        owner,
        Effect.sync(() => stopped.push("sessions")).pipe(Effect.asVoid),
      );
      yield* phase(harness.auth, "waiting");
      const refused = yield* harness.auth.withProcess(Effect.void, Effect.void).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(refused));
      yield* harness.auth.controller.respond!(owner, {
        instanceId,
        flowId: state.flowId!,
        interactionId: state.flowId!,
        response: { type: "credentials", values: { code: "4/0Ab-code" } },
      });
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* phase(harness.auth, "succeeded");
      assert.deepEqual(stopped, ["sessions"]);
    }),
  );

  it.effect("rejects a different second authorization URL", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        authorizationUrls: [authorizationUrl, `${authorizationUrl}&scope=another-request`],
      });
      yield* harness.auth.controller.start(owner);

      const failed = yield* phase(harness.auth, "failed");
      assert.isNull(failed.authorizationUrl);
      assert.equal(failed.message, "Antigravity started more than one Google sign-in request.");
      assert.equal(failed.i18n?.code, "authMultipleRequests");
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("keeps a remote flow private and waits for native auth and catalog discovery", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      assert.isNotNull(state.flowId);
      const waiting = yield* phase(harness.auth, "waiting");
      assert.equal(waiting.authorizationUrl, authorizationUrl);

      const other = yield* phase(harness.auth, "waiting", otherOwner);
      assert.isNull(other.authorizationUrl);
      assert.isNull(other.flowId);
      const stolen = yield* harness.auth.controller
        .complete(otherOwner, { flowId: state.flowId!, callbackUrl })
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(stolen));
      assert.equal(harness.forwarded(), 0);

      const verifying = yield* harness.auth.controller.complete(owner, {
        flowId: state.flowId!,
        callbackUrl,
      });
      assert.equal(verifying.phase, "verifying");
      assert.equal(harness.forwarded(), 1);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);

      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      const succeeded = yield* phase(harness.auth, "succeeded");
      assert.deepEqual(harness.catalog(), ["gemini-test"]);
      assert.isNull(succeeded.authorizationUrl);
      assert.isNull(succeeded.expiresAt);
      assert.equal(harness.events.at(-1), "process-close");
    }),
  );

  it.effect(
    "distinguishes a post-authentication session failure without exposing its payload",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        yield* harness.auth.controller.start(owner);
        yield* phase(harness.auth, "waiting");
        yield* Deferred.succeed(harness.authenticated, undefined);
        yield* Deferred.fail(
          harness.discovered,
          new AcpErrors.AcpRequestError({
            code: -32603,
            errorMessage: `Internal error ${callbackUrl}`,
            method: "session/new",
          }),
        );
        const failed = yield* phase(harness.auth, "failed");
        assert.equal(
          failed.message,
          "Antigravity authenticated, but could not initialize a session or load models.",
        );
        assert.isNull(failed.authorizationUrl);
        assert.deepEqual(harness.catalog(), ["previous-account-model"]);
        yield* Deferred.await(harness.closed);
      }),
  );

  it.effect("does not call callback HTTP success a successful Google sign-in", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      yield* harness.auth.controller.complete(owner, { flowId: state.flowId!, callbackUrl });
      yield* Deferred.fail(
        harness.authenticated,
        AcpErrors.AcpRequestError.internalError(`access_denied ${callbackUrl}`),
      );
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "not approved");
      assert.notInclude(failed.message ?? "", "test-code");
      assert.isNull(failed.authorizationUrl);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
      yield* Deferred.await(harness.closed);
    }),
  );

  it.effect("says Antigravity exited when its process dies during sign-in", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ interactive: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(harness.authenticateCalled);
      yield* Deferred.fail(
        harness.authenticated,
        new AcpErrors.AcpProcessExitedError({
          signal: "SIGILL",
          stderr: `runtime crashed ${callbackUrl}`,
        }),
      );
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "exited");
      assert.include(failed.message ?? "", "SIGILL");
      assert.notInclude(failed.message ?? "", "Google sign-in failed");
      assert.notInclude(failed.message ?? "", "runtime crashed");
      // fork: a client says it in its language from the code and the signal name alone.
      assert.deepEqual(failed.i18n, { code: "authExitedSignal", params: { signal: "SIGILL" } });
    }),
  );

  it.effect("keeps the runtime update instruction when the runtime is refused", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ interactive: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(harness.authenticateCalled);
      const detail = "Antigravity 1.5.0 only serves allowlisted editors, not T3 Code.";
      yield* Deferred.fail(
        harness.authenticated,
        new AcpErrors.AcpTransportError({
          detail,
          cause: new ProviderSetupError({ instanceId, operation: "runtime", detail }),
        }),
      );
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.message, detail);
      // fork: a sentence this build did not write has no code, so every client shows it as it is.
      assert.isUndefined(failed.i18n);
    }),
  );

  it.effect("tells the user when the agent cannot reach Google", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ interactive: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(harness.authenticateCalled);

      yield* TestClock.adjust("30 seconds");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message?.includes("Broken IPv6") === true),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(stalled.phase, "starting");

      yield* TestClock.adjust("270 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "could not reach Google");

      yield* harness.auth.onSignedInElsewhere;
      const cleared = yield* phase(harness.auth, "idle");
      assert.isNull(cleared.message);
    }),
  );

  it.effect("does not blame the network while the runtime is still starting", () =>
    Effect.gen(function* () {
      const initializing = yield* Deferred.make<void>();
      const ready = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        interactive: false,
        beforeInitialize: Deferred.succeed(initializing, undefined).pipe(
          Effect.andThen(Deferred.await(ready)),
        ),
      });
      const hasHint = harness.auth.controller.subscribe(owner).pipe(
        Stream.runHead,
        Effect.map((state) => Option.getOrThrow(state).message?.includes("Broken IPv6") === true),
      );
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(initializing);

      // A one-file runtime can take about a minute to unpack before it answers initialize.
      yield* TestClock.adjust("60 seconds");
      assert.isFalse(yield* hasHint);

      yield* Deferred.succeed(ready, undefined);
      yield* Deferred.await(harness.authenticateCalled);
      yield* TestClock.adjust("29 seconds");
      assert.isFalse(yield* hasHint);

      yield* TestClock.adjust("1 second");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message?.includes("Broken IPv6") === true),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(stalled.phase, "starting");
    }),
  );

  it.effect("does not blame the network when the runtime never answers initialize", () =>
    Effect.gen(function* () {
      const initializing = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        beforeInitialize: Deferred.succeed(initializing, undefined).pipe(
          Effect.andThen(Effect.never),
        ),
      });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.await(initializing);
      const blamesNetwork = /reach(ed)? Google|network|ipv6/i;

      yield* TestClock.adjust("90 seconds");
      const stalled = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message !== "Starting Google sign-in."),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(stalled.phase, "starting");
      assert.notMatch(stalled.message ?? "", blamesNetwork);
      assert.match(stalled.message ?? "", /not started|stuck/i);

      yield* TestClock.adjust("210 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.notMatch(failed.message ?? "", blamesNetwork);
      assert.match(failed.message ?? "", /not respond|may not run/i);
    }),
  );

  it.effect("keeps the expired message once the Google link was shown", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");

      yield* TestClock.adjust("300 seconds");
      const failed = yield* phase(harness.auth, "failed");
      assert.equal(failed.message, "Google sign-in expired. Start sign-in again.");
      assert.deepEqual(failed.i18n, { code: "authExpired" }); // fork:
    }),
  );

  it.effect("accepts direct local or cached completion without a callback RPC", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ interactive: false });
      yield* harness.auth.controller.start(owner);
      yield* Deferred.succeed(harness.authenticated, undefined);
      yield* Deferred.succeed(harness.discovered, undefined);
      yield* phase(harness.auth, "succeeded");
      assert.equal(harness.forwarded(), 0);
      assert.deepEqual(harness.catalog(), ["gemini-test"]);
    }),
  );

  it.effect("rejects mismatched callbacks without sending any HTTP request", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      for (const invalidUrl of [
        callbackUrl.replace("51234", "51235"),
        callbackUrl.replace("test-state", "wrong-state"),
        callbackUrl.replace("/?", "/other?"),
        `${callbackUrl}&state=test-state`,
      ]) {
        const result = yield* harness.auth.controller
          .complete(owner, { flowId: state.flowId!, callbackUrl: invalidUrl })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(result));
      }
      assert.equal(harness.forwarded(), 0);
      assert.equal((yield* phase(harness.auth, "waiting")).authorizationUrl, authorizationUrl);
      yield* harness.auth.controller.cancel(owner, state.flowId!);
    }),
  );

  it.effect("fails the flow when delivery fails after the requesting client disconnects", () =>
    Effect.gen(function* () {
      const deliveryGate = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        forwardCallback: Deferred.await(deliveryGate).pipe(
          Effect.andThen(
            Effect.fail(
              new ProviderSetupError({
                instanceId,
                operation: "complete",
                detail: "loopback refused",
              }),
            ),
          ),
        ),
      });
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const request = yield* harness.auth.controller
        .complete(owner, { flowId: state.flowId!, callbackUrl })
        .pipe(Effect.forkScoped);
      yield* phase(harness.auth, "verifying");
      yield* Fiber.interrupt(request);
      yield* Deferred.succeed(deliveryGate, undefined);
      const failed = yield* phase(harness.auth, "failed");
      assert.include(failed.message ?? "", "Could not deliver");
      assert.isTrue(harness.events.includes("process-close"));
    }),
  );

  it.effect("cancel closes the owned process without forwarding a denial", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const state = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const wrongOwner = yield* harness.auth.controller
        .cancel(otherOwner, state.flowId!)
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(wrongOwner));
      const cancelled = yield* harness.auth.controller.cancel(owner, state.flowId!);
      assert.equal(cancelled.phase, "cancelled");
      assert.equal(cancelled.message, "Google sign-in was cancelled.");
      assert.deepEqual(cancelled.i18n, { code: "authCancelled" }); // fork:
      assert.isNull(cancelled.authorizationUrl);
      assert.equal(harness.forwarded(), 0);
      yield* Deferred.await(harness.closed);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("survives subscriber disconnect and does not replace a competing client's flow", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const first = yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const second = yield* harness.auth.controller.start(owner);
      assert.equal(first.flowId, second.flowId);
      const competing = yield* harness.auth.controller.start(otherOwner).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(competing));
      const resumed = yield* phase(harness.auth, "waiting");
      assert.equal(resumed.flowId, first.flowId);
      assert.deepEqual(harness.events, ["process-open", "initialize", "authenticate"]);
      yield* harness.auth.controller.cancel(owner, first.flowId!);
    }),
  );

  it.effect("sign-out closes admission and every process before fresh native logout", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const processScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
      const stop = Effect.gen(function* () {
        harness.events.push("chat-close");
        yield* Scope.close(processScope, Exit.void);
      });
      yield* harness.auth.withProcess(stop, Effect.void).pipe(Scope.provide(processScope));
      const stopSessions = Effect.gen(function* () {
        harness.events.push("sessions-stop");
        const denied = yield* harness.auth
          .withProcess(
            Effect.void,
            Effect.sync(() => harness.events.push("late-process")),
          )
          .pipe(Effect.scoped, Effect.exit);
        assert.isTrue(Exit.isFailure(denied));
      });
      const result = yield* harness.auth.controller.logout(stopSessions);
      assert.equal(result.phase, "idle");
      assert.deepEqual(harness.events, [
        "sessions-stop",
        "chat-close",
        "process-open",
        "initialize",
        "logout",
        "catalog-cleared",
        "process-close",
      ]);
      assert.deepEqual(harness.catalog(), []);
      yield* harness.auth.withProcess(Effect.void, Effect.void).pipe(Effect.scoped);
    }),
  );

  // fork: saved accounts are swapped with agy stopped, so it cannot write its own account back.
  it.effect("changes a saved account only after sessions and processes have stopped", () =>
    Effect.gen(function* () {
      const events: string[] = [];
      const harness = yield* makeHarness({
        accounts: {
          selectMethod: (id) => Effect.sync(() => events.push(`select:${id}`)).pipe(Effect.asVoid),
          removeMethod: (id) =>
            id === "bad"
              ? Effect.fail(
                  new ProviderSetupError({ instanceId, operation: "removeMethod", detail: "No." }),
                )
              : Effect.sync(() => events.push(`remove:${id}`)).pipe(Effect.asVoid),
        },
      });
      const processScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
      yield* harness.auth
        .withProcess(
          Effect.sync(() => events.push("process-stop")).pipe(
            Effect.andThen(Scope.close(processScope, Exit.void)),
          ),
          Effect.void,
        )
        .pipe(Scope.provide(processScope));
      const stopSessions = Effect.sync(() => events.push("sessions-stop")).pipe(Effect.asVoid);
      const state = yield* harness.auth.controller.selectMethod!("one", stopSessions);
      assert.equal(state.phase, "idle");
      assert.deepEqual(events, ["sessions-stop", "process-stop", "select:one"]);

      // A failed change reports its error and does not leave the instance locked.
      const failed = yield* harness.auth.controller.removeMethod!("bad", stopSessions).pipe(
        Effect.flip,
      );
      assert.equal(failed.detail, "No.");
      yield* harness.auth.controller.removeMethod!("two", stopSessions);
      assert.include(events, "remove:two");
      yield* harness.auth.withProcess(Effect.void, Effect.void).pipe(Effect.scoped);
    }),
  );

  it.effect("refuses to change a saved account while a sign-in is running", () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      const harness = yield* makeHarness({
        accounts: {
          selectMethod: (id) => Effect.sync(() => calls.push(id)).pipe(Effect.asVoid),
          removeMethod: (id) => Effect.sync(() => calls.push(id)).pipe(Effect.asVoid),
        },
      });
      yield* harness.auth.controller.start(owner);
      yield* phase(harness.auth, "waiting");
      const refused = yield* harness.auth.controller.selectMethod!("one", Effect.void).pipe(
        Effect.flip,
      );
      assert.include(refused.detail, "already in progress");
      assert.deepEqual(calls, []);
    }),
  );

  it.effect(
    "sign-out interrupts startup without interrupting its caller after startup returns",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const entering = yield* Deferred.make<void>();
        const continueStartup = yield* Deferred.make<void>();
        const processScope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
        const task = Effect.gen(function* () {
          yield* Deferred.succeed(entering, undefined);
          yield* Deferred.await(continueStartup);
          harness.events.push("late-spawn");
        });
        const startup = yield* harness.auth
          .withProcess(Scope.close(processScope, Exit.void), task)
          .pipe(Scope.provide(processScope), Effect.forkScoped);
        yield* Deferred.await(entering);
        yield* harness.auth.controller.logout(Effect.void);
        yield* Deferred.succeed(continueStartup, undefined);
        assert.isTrue(Exit.isFailure(yield* Fiber.await(startup)));
        assert.notInclude(harness.events, "late-spawn");
        assert.include(harness.events, "logout");
      }),
  );

  it.effect("failed session stopping still closes owned processes and skips native logout", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const processScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(processScope, Exit.void));
      const stop = Effect.gen(function* () {
        harness.events.push("chat-close");
        yield* Scope.close(processScope, Exit.void);
      });
      yield* harness.auth.withProcess(stop, Effect.void).pipe(Scope.provide(processScope));
      const result = yield* harness.auth.controller
        .logout(
          Effect.fail(
            new ProviderSetupError({
              instanceId,
              operation: "stopSessions",
              detail: "Stop failed.",
            }),
          ),
        )
        .pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(result));
      assert.deepEqual(harness.events, ["chat-close"]);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("finishes sign-out when the requesting client disconnects", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const stopping = yield* Deferred.make<void>();
      const continueStop = yield* Deferred.make<void>();
      const request = yield* harness.auth.controller
        .logout(
          Effect.gen(function* () {
            yield* Deferred.succeed(stopping, undefined);
            yield* Deferred.await(continueStop);
          }),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(stopping);
      yield* Fiber.interrupt(request);
      yield* Deferred.succeed(continueStop, undefined);
      const result = yield* harness.auth.controller.subscribe(owner).pipe(
        Stream.filter((state) => state.message === "Signed out of Google."),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.equal(result.phase, "idle");
      assert.deepEqual(harness.catalog(), []);
      assert.include(harness.events, "logout");
    }),
  );

  // fork: a shared login is the agy CLI's own, and a native logout would sign the terminal out too.
  it.effect("refuses sign-out before starting anything when the login belongs to the agy CLI", () =>
    Effect.gen(function* () {
      const message = "This instance uses your agy CLI sign-in. Sign out from agy in a terminal.";
      const harness = yield* makeHarness({ logoutBlockedMessage: message });
      let stopped = false;
      const error = yield* harness.auth.controller
        .logout(
          Effect.sync(() => {
            stopped = true;
          }),
        )
        .pipe(Effect.flip);
      assert.strictEqual((error as ProviderSetupError).detail, message);
      assert.deepEqual(harness.events, []);
      assert.isFalse(stopped);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );

  it.effect("does not call logout unless the official process advertises it", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ supportsLogout: false });
      const result = yield* harness.auth.controller.logout(Effect.void).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(result));
      assert.deepEqual(harness.events, ["process-open", "initialize", "process-close"]);
      assert.deepEqual(harness.catalog(), ["previous-account-model"]);
    }),
  );
});
