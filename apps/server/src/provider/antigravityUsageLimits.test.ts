import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber"; // fork:
import * as Logger from "effect/Logger"; // fork:
import * as Path from "effect/Path";
import * as Queue from "effect/Queue"; // fork:
import * as References from "effect/References"; // fork:
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientResponse } from "effect/http"; // fork:
import type * as Undici from "undici";

import type { AntigravityCliLoginRead } from "./antigravityCliLogin.ts"; // fork:
import {
  decodeGoKeyringSecret,
  makeAntigravityUsageProbe,
  readWindowsCliCredential,
} from "./antigravityUsageLimits.ts";

const summary = {
  groups: [
    {
      displayName: "Gemini Models",
      buckets: [
        {
          bucketId: "gemini-weekly",
          window: "weekly",
          remainingFraction: 0.96,
          resetTime: "2026-10-12T19:41:43Z",
        },
        {
          bucketId: "gemini-5h",
          window: "5h",
          remainingFraction: 0.91,
          resetTime: "2026-10-09T16:06:01Z",
        },
      ],
    },
    {
      displayName: "Claude and GPT models",
      buckets: [
        {
          bucketId: "3p-weekly",
          window: "weekly",
          remainingFraction: 0,
          resetTime: "2026-10-10T15:28:22Z",
        },
        {
          bucketId: "3p-5h",
          window: "5h",
          remainingFraction: 0.44,
          resetTime: "2026-10-09T16:06:30Z",
        },
      ],
    },
  ],
};

const fixture = Effect.fn("AntigravityUsageTest.fixture")(function* (
  options: {
    summary?: unknown;
    /** Per-host quota summaries; hosts not listed fall back to `summary`. */
    summaryByHost?: Record<string, unknown>;
    models?: unknown;
    summaryStatus?: number;
    /** Per-host summary statuses; hosts not listed fall back to `summaryStatus`. */
    summaryStatusByHost?: Record<string, number>;
    summaryTransportErrorHosts?: string[]; // fork:
    summaryBodyText?: string; // fork: a summary answer that is not JSON
    tokenStatus?: number;
    refreshToken?: string;
    userId?: string | (() => string); // fork: a function lets a test switch the account
    userInfoAt?: number;
    missingToken?: boolean;
    authMethod?: "oauth-personal" | "oauth-business" | "gemini-api-key";
    sharedLogin?: boolean;
    // fork: what the keychain reader answers; without it the probe cannot read the agy CLI sign-in.
    cliLogin?: () => AntigravityCliLoginRead; // fork:
    keyringSecret?: string;
    /** Reads the OS keyring instead of `keyringSecret`. */
    nativeKeyring?: boolean;
    proxyDispatcher?: Undici.Dispatcher | null; // fork:
    /** What `loadCodeAssist` answers; without it the answer names no tier. */
    codeAssist?: unknown; // fork:
    codeAssistStatus?: number; // fork:
    /** Per-host `loadCodeAssist` answers; hosts not listed fall back to `codeAssist`. */
    codeAssistByHost?: Record<string, unknown>; // fork:
    readPlan?: boolean; // fork:
    knownPlan?: { plan: string; checkedAt: number }; // fork:
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const profileDirectory = yield* fs.makeTempDirectoryScoped();
  yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"));
  const tokenPath = path.join(profileDirectory, "antigravity-acp", "acp_token.json");
  const writeToken = (refreshToken: string) =>
    fs.writeFileString(
      tokenPath,
      JSON.stringify({
        client_id: "client-id",
        client_secret: "client-secret",
        refresh_token: refreshToken,
        project_id: "project-id",
      }),
    );
  if (!options.missingToken) yield* writeToken(options.refreshToken ?? "refresh-a");
  const requests: Array<{ url: string; body: string }> = [];
  const http = HttpClient.make((request, url, _signal, fiber) =>
    Effect.sync(() => {
      const init = Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit);
      expect(init?.redirect).toBe("manual");
      // fork: a proxied instance fetches with the undici that owns its dispatcher; an unproxied one keeps the runtime's fetch.
      expect((init as { dispatcher?: unknown } | undefined)?.dispatcher).toBeUndefined();
      expect(fiber.getRef(FetchHttpClient.Fetch) === globalThis.fetch).toBe(
        !options.proxyDispatcher,
      );
      const body =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      requests.push({ url: request.url, body });
      if (request.url.endsWith("/token")) {
        expect(new URLSearchParams(body).get("grant_type")).toBe("refresh_token");
        return HttpClientResponse.fromWeb(
          request,
          Response.json(
            { access_token: "access-token", expires_in: 3600 },
            { status: options.tokenStatus ?? 200 },
          ),
        );
      }
      expect(request.headers.authorization).toBe("Bearer access-token");
      // fork: the tier is asked for with the quota read, from the host that meters this sign-in.
      if (request.url.endsWith(":loadCodeAssist")) {
        // Google answers with the tier only to an Antigravity client, so the metadata says the same.
        expect(request.headers["user-agent"]).toMatch(/^antigravity\/hub\/2\.24\.0 /);
        expect(JSON.parse(body).metadata).toMatchObject({
          ideType: "ANTIGRAVITY",
          pluginType: "GEMINI",
        });
        return HttpClientResponse.fromWeb(
          request,
          Response.json(options.codeAssistByHost?.[url.host] ?? options.codeAssist ?? {}, {
            status: options.codeAssistStatus ?? 200,
          }),
        );
      }
      if (request.url.endsWith("/userinfo")) {
        const userId = typeof options.userId === "function" ? options.userId() : options.userId; // fork:
        return HttpClientResponse.fromWeb(
          request,
          userId // fork:
            ? Response.json({ id: userId, email: "someone@example.com" }) // fork:
            : Response.json({}, { status: 403 }),
        );
      }
      expect(JSON.parse(body)).toEqual(
        options.sharedLogin || options.missingToken ? {} : { project: "project-id" }, // fork:
      );
      expect(request.headers["user-agent"]).toMatch(/^antigravity\/hub\/2\.24\.0 /);
      return HttpClientResponse.fromWeb(
        request,
        request.url.endsWith(":retrieveUserQuotaSummary")
          ? options.summaryBodyText === undefined // fork:
            ? Response.json(options.summaryByHost?.[url.host] ?? options.summary ?? summary, {
                status: options.summaryStatusByHost?.[url.host] ?? options.summaryStatus ?? 200,
              })
            : new Response(options.summaryBodyText) // fork:
          : Response.json(options.models ?? { models: {} }),
      );
    }).pipe(
      Effect.tap(() =>
        request.url.endsWith("/userinfo") && options.userInfoAt !== undefined
          ? TestClock.setTime(options.userInfoAt)
          : Effect.void,
      ),
      // fork: a request that never reaches the host.
      Effect.filterOrFail(
        () =>
          !(
            options.summaryTransportErrorHosts?.includes(url.host) &&
            request.url.endsWith(":retrieveUserQuotaSummary")
          ),
        () =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          }),
      ),
    ),
  );
  // fork: the keychain reader is injected, so tests never touch the real keychain.
  const cliReads = { count: 0 };
  const cliLogin = options.cliLogin;
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: options.authMethod ?? "oauth-personal",
    ...(options.sharedLogin ? { sharedLogin: true } : {}),
    ...(cliLogin
      ? {
          readCliLogin: Effect.sync(() => {
            cliReads.count += 1;
            return cliLogin();
          }),
        }
      : {}),
    ...(options.nativeKeyring ? {} : { readKeyringSecret: Effect.succeed(options.keyringSecret) }),
    ...(options.proxyDispatcher === undefined ? {} : { proxyDispatcher: options.proxyDispatcher }), // fork:
    ...(options.readPlan ? { readPlan: true } : {}), // fork:
    ...(options.knownPlan ? { knownPlan: options.knownPlan } : {}), // fork:
  }).pipe(Effect.provideService(HttpClient.HttpClient, http));
  return { ...usage, requests, writeToken, tokenPath, cliReads }; // fork:
});

describe("Antigravity subscription limits", () => {
  // Oracle: the 10:16 UTC payload and its narrow Workaround rule.
  it.effect("omits rolling resets for untouched summary buckets and keeps used Gemini resets", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:04Z")));
      const { probe } = yield* fixture({
        summary: {
          groups: [
            {
              buckets: [
                {
                  bucketId: "3p-5h",
                  window: "5h",
                  remainingFraction: 1,
                  resetTime: "2026-10-21T15:16:05Z",
                },
                {
                  bucketId: "3p-weekly",
                  window: "weekly",
                  remainingFraction: 1,
                  resetTime: "2026-10-28T10:16:05Z",
                },
                {
                  bucketId: "gemini-5h",
                  window: "5h",
                  remainingFraction: 0.848104,
                  resetTime: "2026-10-21T13:29:53Z",
                  description:
                    "You have used some of your 5-hour limit, it will fully refresh in 3 hours, 13 minutes.",
                },
                {
                  bucketId: "gemini-weekly",
                  window: "weekly",
                  remainingFraction: 0.9620177,
                  resetTime: "2026-10-28T08:29:53Z",
                  description:
                    "You have used some of your weekly limit, it will fully refresh in 6 days, 22 hours.",
                },
              ],
            },
          ],
        },
      });
      const limits = yield* probe;
      const byId = new Map(limits.windows.map((window) => [window.id, window]));
      expect(byId.get("3p-5h")).toEqual({
        id: "3p-5h",
        label: "Claude & GPT (shared) · 5-hour",
        kind: "session",
        usedPercent: 0,
        windowDurationMins: 300,
      });
      expect(byId.get("3p-weekly")).toEqual({
        id: "3p-weekly",
        label: "Claude & GPT (shared) · Weekly",
        kind: "weekly",
        usedPercent: 0,
        windowDurationMins: 10080,
      });
      expect(byId.get("gemini-5h")?.resetsAt).toBe("2026-10-21T13:29:53.000Z");
      expect(byId.get("gemini-weekly")?.resetsAt).toBe("2026-10-28T08:29:53.000Z");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // Oracle: measure the tolerance from the summary request, after auth.
  it.effect("uses summary request time after authentication for the reset tolerance", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:02Z")));
      const { probe } = yield* fixture({
        userInfoAt: DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:04Z")),
        summary: {
          buckets: [
            {
              bucketId: "3p-5h",
              window: "5h",
              remainingFraction: 1,
              resetTime: "2026-10-21T15:17:03Z",
            },
          ],
        },
      });
      expect((yield* probe).windows[0]?.resetsAt).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // Oracle: keep descriptions, measured resets, and spent buckets.
  it.effect("keeps summary resets with a description, a distant reset, or no quota left", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:04Z")));
      const { probe } = yield* fixture({
        summary: {
          buckets: [
            {
              bucketId: "described",
              window: "5h",
              remainingFraction: 1,
              description: "Reported reset",
              resetTime: "2026-10-21T15:16:04Z",
            },
            {
              bucketId: "distant",
              window: "weekly",
              remainingFraction: 1,
              resetTime: "2026-10-28T12:16:04Z",
            },
            {
              bucketId: "spent",
              window: "5h",
              remainingFraction: 0,
              resetTime: "2026-10-21T15:16:04Z",
            },
            {
              bucketId: "overfull",
              window: "5h",
              remainingFraction: 1.01,
              resetTime: "2026-10-21T15:16:04Z",
            },
            // fork: proto3 JSON leaves a zero out, so a reset with no share left means spent.
            { bucketId: "omitted-zero", window: "5h", resetTime: "2026-10-21T15:16:04Z" },
            { bucketId: "nothing-known", window: "5h" },
            {
              bucketId: "empty-description",
              window: "5h",
              remainingFraction: 1,
              description: "",
              resetTime: "2026-10-21T15:16:04Z",
            },
          ],
        },
      });
      const { windows } = yield* probe;
      expect(windows.map(({ id, resetsAt }) => ({ id, resetsAt }))).toEqual([
        { id: "described", resetsAt: "2026-10-21T15:16:04.000Z" },
        { id: "empty-description", resetsAt: "2026-10-21T15:16:04.000Z" },
        { id: "omitted-zero", resetsAt: "2026-10-21T15:16:04.000Z" },
        { id: "overfull", resetsAt: "2026-10-21T15:16:04.000Z" },
        { id: "spent", resetsAt: "2026-10-21T15:16:04.000Z" },
        { id: "distant", resetsAt: "2026-10-28T12:16:04.000Z" },
      ]);
      expect(windows.find((window) => window.id === "omitted-zero")?.usedPercent).toBe(100);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // Oracle: the 60-second tolerance applies to both known window lengths.
  it.effect("omits summary resets 59 seconds away but keeps resets 61 seconds away", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:04Z")));
      const { probe } = yield* fixture({
        summary: {
          buckets: [
            {
              bucketId: "5h-before",
              window: "5h",
              remainingFraction: 1,
              resetTime: "2026-10-21T15:15:05Z",
            },
            {
              bucketId: "5h-after",
              window: "5h",
              remainingFraction: 1,
              resetTime: "2026-10-21T15:17:05Z",
            },
            {
              bucketId: "5h-edge",
              window: "5h",
              remainingFraction: 1,
              resetTime: "2026-10-21T15:17:04Z",
            },
            {
              bucketId: "weekly-after",
              window: "weekly",
              remainingFraction: 1,
              resetTime: "2026-10-28T10:17:03Z",
            },
            {
              bucketId: "weekly-before",
              window: "weekly",
              remainingFraction: 1,
              resetTime: "2026-10-28T10:15:03Z",
            },
            {
              bucketId: "weekly-edge",
              window: "weekly",
              remainingFraction: 1,
              resetTime: "2026-10-28T10:15:04Z",
            },
          ],
        },
      });
      expect((yield* probe).windows.map(({ id, resetsAt }) => ({ id, resetsAt }))).toEqual([
        { id: "5h-after", resetsAt: "2026-10-21T15:17:05.000Z" },
        { id: "5h-before", resetsAt: undefined },
        { id: "5h-edge", resetsAt: undefined },
        { id: "weekly-after", resetsAt: undefined },
        { id: "weekly-before", resetsAt: "2026-10-28T10:15:03.000Z" },
        { id: "weekly-edge", resetsAt: undefined },
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // Oracle: workspace sign-ins are metered on cloudcode-pa, so its reading wins even when less used.
  it.effect("reports a business account's quota from the endpoint it is metered on", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:04Z")));
      const { probe } = yield* fixture({
        authMethod: "oauth-business",
        summaryByHost: {
          "daily-cloudcode-pa.googleapis.com": {
            buckets: [
              {
                bucketId: "3p-5h",
                window: "5h",
                remainingFraction: 1,
                resetTime: "2026-10-21T15:16:04Z",
              },
              {
                bucketId: "3p-weekly",
                window: "weekly",
                remainingFraction: 0.5,
                resetTime: "2026-10-27T10:16:04Z",
              },
            ],
          },
          "cloudcode-pa.googleapis.com": {
            buckets: [
              {
                bucketId: "3p-5h",
                window: "5h",
                remainingFraction: 0.5,
                resetTime: "2026-10-21T13:16:04Z",
              },
              {
                bucketId: "3p-weekly",
                window: "weekly",
                remainingFraction: 1,
                resetTime: "2026-10-28T10:16:04Z",
              },
            ],
          },
        },
      });
      expect((yield* probe).windows).toEqual([
        {
          id: "3p-5h",
          label: "Claude & GPT (shared) · 5-hour",
          kind: "session",
          usedPercent: 50,
          windowDurationMins: 300,
          resetsAt: "2026-10-21T13:16:04.000Z",
        },
        {
          id: "3p-weekly",
          label: "Claude & GPT (shared) · Weekly",
          kind: "weekly",
          usedPercent: 0,
          windowDurationMins: 10080,
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // Oracle: model quotas have no evidence for the summary-only rule.
  it.effect("keeps full model fallback resets even at a full window from the request", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-21T10:16:04Z")));
      const { probe } = yield* fixture({
        summaryStatus: 404,
        models: {
          models: {
            "gemini-a": {
              quotaInfo: { remainingFraction: 1, resetTime: "2026-10-21T15:16:04Z" },
              weeklyQuotaInfo: { remainingFraction: 1, resetTime: "2026-10-28T10:16:04Z" },
            },
          },
        },
      });
      expect(
        (yield* probe).windows.map(({ id, resetsAt, windowDurationMins }) => ({
          id,
          resetsAt,
          windowDurationMins,
        })),
      ).toEqual([
        { id: "gemini-weekly", resetsAt: "2026-10-28T10:16:04.000Z", windowDurationMins: 10080 },
        { id: "gemini-quota", resetsAt: "2026-10-21T15:16:04.000Z", windowDurationMins: undefined },
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("reports separate Gemini and shared Claude/GPT five-hour and weekly limits", () =>
    Effect.gen(function* () {
      const { probe, requests } = yield* fixture();
      const limits = yield* probe;
      expect(limits.windows).toHaveLength(4);
      expect(limits.unavailable).toBeUndefined();
      expect(limits.credentialFingerprint).toMatch(/^[0-9a-f]{64}$/);
      const byId = new Map(limits.windows.map((window) => [window.id, window]));
      expect(byId.get("gemini-weekly")?.usedPercent).toBeCloseTo(4);
      expect(byId.get("gemini-5h")?.usedPercent).toBeCloseTo(9);
      expect(byId.get("3p-weekly")).toMatchObject({
        label: "Claude & GPT (shared) · Weekly",
        kind: "weekly",
        usedPercent: 100,
        windowDurationMins: 10080,
        resetsAt: "2026-10-10T15:28:22.000Z",
      });
      expect(byId.get("3p-5h")).toMatchObject({ kind: "session", windowDurationMins: 300 });
      expect(byId.get("3p-5h")?.usedPercent).toBeCloseTo(56);
      yield* probe;
      expect(requests.filter((request) => request.url.endsWith("/token"))).toHaveLength(1);
      expect(
        requests.filter((request) => request.url.endsWith(":retrieveUserQuotaSummary")),
      ).toHaveLength(4);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("merges quota groups that only one endpoint reports", () =>
    Effect.gen(function* () {
      const { probe } = yield* fixture({
        summaryByHost: {
          // The daily endpoint can omit Gemini while the other endpoint returns all groups.
          "daily-cloudcode-pa.googleapis.com": {
            groups: [
              {
                displayName: "Claude and GPT models",
                buckets: [
                  { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.5 },
                  { bucketId: "3p-5h", window: "5h", remainingFraction: 0.3 },
                ],
              },
            ],
          },
        },
      });
      const limits = yield* probe;
      expect(limits.windows.map((window) => window.id).toSorted()).toEqual([
        "3p-5h",
        "3p-weekly",
        "gemini-5h",
        "gemini-weekly",
      ]);
      const byId = new Map(limits.windows.map((window) => [window.id, window]));
      expect(byId.get("gemini-weekly")?.label).toBe("Gemini · Weekly");
      expect(byId.get("3p-5h")?.usedPercent).toBeCloseTo(70);
      expect(byId.get("3p-weekly")?.usedPercent).toBe(50);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // Oracle: reported payloads for a personal sign-in, whose runtime meters on the daily endpoint.
  it.effect("reports a personal account's quota from the daily endpoint it is metered on", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-07T12:00:00Z")));
      const argon = (remainingFraction: number, resetTime: string) => ({
        groups: [
          {
            displayName: "Gemini 4 Argon",
            buckets: [
              {
                bucketId: "gemini-argon-wtu-weekly",
                window: "weekly",
                remainingFraction,
                resetTime,
              },
            ],
          },
        ],
      });
      const { probe } = yield* fixture({
        authMethod: "oauth-personal",
        summaryByHost: {
          "daily-cloudcode-pa.googleapis.com": argon(0.8623059, "2026-11-14T08:41:35Z"),
          "cloudcode-pa.googleapis.com": argon(0, "2026-11-08T18:27:14Z"),
        },
      });
      expect((yield* probe).windows).toEqual([
        expect.objectContaining({
          id: "gemini-argon-wtu-weekly",
          usedPercent: expect.closeTo(13.77, 2),
          resetsAt: "2026-11-14T08:41:35.000Z",
        }),
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("labels Argon and Carbon quotas apart from the default Gemini quota", () =>
    Effect.gen(function* () {
      const { probe } = yield* fixture({
        summary: {
          groups: [
            ...summary.groups,
            {
              displayName: "Gemini 4 Argon",
              buckets: [
                { bucketId: "gemini-argon-wtu-weekly", window: "weekly", remainingFraction: 0.6 },
              ],
            },
            {
              displayName: "Gemini 4 Carbon",
              buckets: [
                { bucketId: "gemini-carbon-wtu-weekly", window: "weekly", remainingFraction: 0.4 },
              ],
            },
            {
              displayName: " ",
              buckets: [{ bucketId: "gemini-carbon-5h", window: "5h", remainingFraction: 0.8 }],
            },
          ],
        },
      });
      const limits = yield* probe;
      const byId = new Map(limits.windows.map((window) => [window.id, window]));
      expect(byId.get("gemini-weekly")?.label).toBe("Gemini · Weekly");
      expect(byId.get("gemini-argon-wtu-weekly")?.label).toBe("Gemini 4 Argon · Weekly");
      expect(byId.get("gemini-carbon-wtu-weekly")?.label).toBe("Gemini 4 Carbon · Weekly");
      expect(byId.get("gemini-carbon-5h")?.label).toBe("Gemini Carbon · 5-hour");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("keeps one endpoint's quotas when the other fails", () =>
    Effect.gen(function* () {
      const { probe } = yield* fixture({
        summaryStatusByHost: { "daily-cloudcode-pa.googleapis.com": 503 },
      });
      const limits = yield* probe;
      expect(limits.unavailable).toBeUndefined();
      expect(limits.windows).toHaveLength(4);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("re-reads changed credentials and clears cached access after sign-out", () =>
    Effect.gen(function* () {
      const { probe, clear, requests, writeToken, tokenPath } = yield* fixture();
      const first = yield* probe;
      yield* writeToken("refresh-b");
      const second = yield* probe;
      expect(second.credentialFingerprint).not.toBe(first.credentialFingerprint);
      expect(requests.filter((request) => request.url.endsWith("/token"))).toHaveLength(2);
      yield* (yield* FileSystem.FileSystem).remove(tokenPath);
      expect((yield* probe).unavailable?.reason).toBe("unsupported");
      yield* writeToken("refresh-b");
      yield* probe;
      expect(requests.filter((request) => request.url.endsWith("/token"))).toHaveLength(3);
      yield* clear;
      yield* probe;
      expect(requests.filter((request) => request.url.endsWith("/token"))).toHaveLength(4);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("names one Google account the same way from every sign-in", () =>
    Effect.gen(function* () {
      const read = (refreshToken: string, userId: string) =>
        fixture({ refreshToken, userId }).pipe(Effect.flatMap((usage) => usage.probe));
      const machineA = yield* read("refresh-a", "google-user-1");
      const machineB = yield* read("refresh-b", "google-user-1");
      const otherAccount = yield* read("refresh-c", "google-user-2");
      expect(machineA.credentialFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(machineB.credentialFingerprint).toBe(machineA.credentialFingerprint);
      expect(otherAccount.credentialFingerprint).not.toBe(machineA.credentialFingerprint);
      expect(JSON.stringify(machineA)).not.toMatch(/google-user-1|someone@example.com/);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("falls back to model quotas without inventing a window duration", () =>
    Effect.gen(function* () {
      const { probe } = yield* fixture({
        summaryStatus: 404,
        models: {
          models: {
            "gemini-a": {
              modelProvider: "MODEL_PROVIDER_GOOGLE",
              quotaInfo: { remainingFraction: 0.8, resetTime: "2026-10-10T12:00:00Z" },
            },
            "gemini-b": {
              modelProvider: "MODEL_PROVIDER_GOOGLE",
              quotaInfo: { remainingFraction: 0.6, resetTime: "2026-10-10T12:00:00Z" },
            },
            "claude-a": { quotaInfo: { remainingFraction: 0.2 } },
          },
        },
      });
      const limits = yield* probe;
      expect(limits.windows).toHaveLength(2);
      expect(limits.windows.find((window) => window.id === "gemini-quota")?.usedPercent).toBe(40);
      expect(
        limits.windows.every(
          (window) => window.kind === "other" && window.windowDurationMins === undefined,
        ),
      ).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // fork: a missing fraction with a reset time is a spent window (proto3 omits a zero), not a gap.
  it.effect(
    "skips disabled and unknown buckets, counts an omitted fraction as spent, and clamps",
    () =>
      Effect.gen(function* () {
        const { probe } = yield* fixture({
          summary: {
            buckets: [
              { bucketId: "disabled", remainingFraction: 0, disabled: true },
              { bucketId: "missing", resetTime: "2026-10-10T12:00:00Z" },
              { bucketId: "unknown" },
              { bucketId: "gemini-5h", window: "5h", remainingFraction: 2, resetTime: "invalid" },
            ],
          },
        });
        expect((yield* probe).windows).toEqual([
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "missing",
            kind: "other",
            label: "missing · Quota",
            usedPercent: 100,
            resetsAt: "2026-10-10T12:00:00.000Z",
          },
        ]);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("returns a safe failure when OAuth refresh fails", () =>
    Effect.gen(function* () {
      const { probe } = yield* fixture({ tokenStatus: 401 });
      const limits = yield* probe;
      expect(limits.windows).toEqual([]);
      expect(limits.unavailable?.reason).toBe("probeFailed");
      expect(JSON.stringify(limits)).not.toMatch(/client-secret|refresh-a|access-token/);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // fork: a failed read names what each host did, so a report is enough to tell why.
  describe("diagnosing an empty limits read", () => {
    const run = Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer));
    const denied = {
      error: { code: 403, status: "PERMISSION_DENIED", message: "Secret project text" },
    };
    const both = {
      "daily-cloudcode-pa.googleapis.com": denied,
      "cloudcode-pa.googleapis.com": denied,
    };
    const signedIn: AntigravityCliLoginRead = {
      _tag: "found",
      login: { accessToken: "access-token", refreshToken: "cli-refresh", expiresAt: 60 * 60_000 },
    };
    const cliFixture = (options: Parameters<typeof fixture>[0]) =>
      fixture({
        sharedLogin: true,
        missingToken: true,
        userId: "google-user-1",
        cliLogin: () => signedIn,
        ...options,
      });

    it.effect("says what both hosts answered, the sign-in route and that no project went out", () =>
      Effect.gen(function* () {
        const logs: Array<{ message: unknown; annotations: Record<string, unknown> }> = [];
        const logger = Logger.make(({ message, fiber }) => {
          logs.push({ message, annotations: fiber.getRef(References.CurrentLogAnnotations) });
        });
        const { probe } = yield* cliFixture({ summaryByHost: both, summaryStatus: 403 });
        const limits = yield* probe.pipe(Effect.provide(Logger.layer([logger])));
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable?.reason).toBe("probeFailed");
        expect(limits.unavailable?.message).toBe(
          "Antigravity did not return usable quota information. (login: agy CLI sign-in; project: no; retrieveUserQuotaSummary: daily HTTP 403 PERMISSION_DENIED, prod HTTP 403 PERMISSION_DENIED; fetchAvailableModels: daily no usable quota, prod no usable quota)",
        );
        expect(logs).toContainEqual({
          message: ["Antigravity quota request gave no usable windows."],
          annotations: {
            operation: "retrieveUserQuotaSummary",
            endpoint: "prod",
            outcome: "HTTP 403 PERMISSION_DENIED",
            status: 403,
            login: "agy CLI sign-in",
            project: "no",
          },
        });
        expect(JSON.stringify([limits, logs])).not.toMatch(
          /Secret project text|access-token|cli-refresh|google-user-1/,
        );
      }).pipe(Effect.scoped, run),
    );

    it.effect("says a project went out for a separate sign-in", () =>
      Effect.gen(function* () {
        const { probe } = yield* fixture({ summaryByHost: both, summaryStatus: 403 });
        const message = (yield* probe).unavailable?.message;
        expect(message).toContain("login: separate sign-in token file; project: yes;");
        expect(message).not.toContain("project-id");
      }).pipe(Effect.scoped, run),
    );

    it.effect("adds nothing while one host still reports quota", () =>
      Effect.gen(function* () {
        const { probe } = yield* cliFixture({
          summaryByHost: { "daily-cloudcode-pa.googleapis.com": denied },
          summaryStatusByHost: { "daily-cloudcode-pa.googleapis.com": 403 },
        });
        const limits = yield* probe;
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toHaveLength(4);
      }).pipe(Effect.scoped, run),
    );

    it.effect("tells a missing error status, a redirect and a server error apart", () =>
      Effect.gen(function* () {
        const message = (status: number, summaryByHost?: Record<string, unknown>) =>
          cliFixture({ summaryStatus: status, ...(summaryByHost ? { summaryByHost } : {}) }).pipe(
            Effect.flatMap((usage) => usage.probe),
            Effect.map((limits) => limits.unavailable?.message ?? ""),
          );
        expect(
          yield* message(401, {
            "daily-cloudcode-pa.googleapis.com": {},
            "cloudcode-pa.googleapis.com": {},
          }),
        ).toContain("retrieveUserQuotaSummary: daily HTTP 401, prod HTTP 401;");
        expect(yield* message(302)).toContain(
          "retrieveUserQuotaSummary: daily redirect HTTP 302, prod redirect HTTP 302;",
        );
        // Only a short enum is quoted; prose and anything long or odd is dropped.
        const odd = { error: { status: "Token abc.def is bad, retry later please" } };
        expect(
          yield* message(500, {
            "daily-cloudcode-pa.googleapis.com": odd,
            "cloudcode-pa.googleapis.com": odd,
          }),
        ).toContain("daily HTTP 500, prod HTTP 500");
      }).pipe(Effect.scoped, run),
    );

    it.effect("labels a transport error, a body that is not JSON and an unexpected shape", () =>
      Effect.gen(function* () {
        const { probe } = yield* cliFixture({
          summaryTransportErrorHosts: ["daily-cloudcode-pa.googleapis.com"],
          summaryBodyText: "<html>blocked</html>",
        });
        expect((yield* probe).unavailable?.message).toContain(
          "retrieveUserQuotaSummary: daily network error, prod response is not JSON;",
        );
        const shaped = yield* cliFixture({ summary: { groups: "none" } }).pipe(
          Effect.flatMap((usage) => usage.probe),
        );
        expect(shaped.unavailable?.message).toContain(
          "retrieveUserQuotaSummary: daily unexpected response, prod unexpected response;",
        );
      }).pipe(Effect.scoped, run),
    );

    it.effect("labels a request that times out", () =>
      Effect.gen(function* () {
        const asked = yield* Queue.unbounded<string>();
        const usage = yield* makeAntigravityUsageProbe({
          profileDirectory: "/unused",
          authMethod: "oauth-personal",
          sharedLogin: true,
          readCliLogin: Effect.succeed(signedIn),
        }).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              request.url.endsWith("/userinfo")
                ? Effect.succeed(
                    HttpClientResponse.fromWeb(request, Response.json({ id: "google-user-1" })),
                  )
                : Queue.offer(asked, request.url).pipe(Effect.andThen(Effect.never)),
            ),
          ),
        );
        const fiber = yield* Effect.forkChild(usage.probe);
        // Each operation asks both hosts, which then time out together.
        for (const _operation of ["summary", "models"]) {
          yield* Queue.take(asked);
          yield* Queue.take(asked);
          yield* TestClock.adjust("10 seconds");
        }
        const limits = yield* Fiber.join(fiber);
        expect(limits.unavailable?.message).toContain(
          "retrieveUserQuotaSummary: daily timeout, prod timeout; fetchAvailableModels: daily timeout, prod timeout)",
        );
      }).pipe(Effect.scoped, run),
    );

    it.effect("names why the read itself failed without echoing credentials", () =>
      Effect.gen(function* () {
        const { probe } = yield* fixture({ tokenStatus: 401 });
        const limits = yield* probe;
        expect(limits.unavailable?.message).toBe(
          "Could not read Antigravity limits. Refresh provider status to retry. (HTTP 401)",
        );
        expect(JSON.stringify(limits)).not.toMatch(/client-secret|refresh-a|access-token/);
      }).pipe(Effect.scoped, run),
    );
  });

  // fork: the shared login lives in the system keyring, which the probe never reads.
  it.effect("explains why limits are unavailable when the sign-in is the agy CLI's", () =>
    Effect.gen(function* () {
      const { probe, requests } = yield* fixture({ missingToken: true, sharedLogin: true });
      const limits = yield* probe;
      expect(limits.unavailable?.reason).toBe("unsupported");
      expect(limits.unavailable?.message).toContain("agy CLI");
      expect(requests).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("ignores a token left in the profile while the sign-in is the agy CLI's", () =>
    Effect.gen(function* () {
      const { probe, requests } = yield* fixture({ sharedLogin: true });
      const limits = yield* probe;
      expect(limits.unavailable?.reason).toBe("unsupported");
      expect(limits.unavailable?.message).toContain("agy CLI");
      expect(limits.windows).toEqual([]);
      expect(requests).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // fork: the shared login's access token comes from the keychain reader, never from a refresh.
  describe("with the agy CLI sign-in", () => {
    const signedIn = (
      expiresAt: number,
      refreshToken = "cli-refresh-a",
    ): AntigravityCliLoginRead => ({
      _tag: "found",
      login: { accessToken: "access-token", refreshToken, expiresAt },
    });
    const HOUR = 60 * 60_000;

    it.effect("reads limits with the keychain access token and never refreshes or writes it", () =>
      Effect.gen(function* () {
        const { probe, requests, cliReads } = yield* fixture({
          sharedLogin: true,
          missingToken: true,
          userId: "google-user-1",
          cliLogin: () => signedIn(HOUR),
        });
        const limits = yield* probe;
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows.map((window) => window.id).toSorted()).toEqual([
          "3p-5h",
          "3p-weekly",
          "gemini-5h",
          "gemini-weekly",
        ]);
        expect(requests.some((request) => request.url.endsWith("/token"))).toBe(false);
        // A second poll asks the keychain again but reuses the account lookup.
        const userInfoRequests = requests.filter((request) => request.url.endsWith("/userinfo"));
        yield* probe;
        expect(cliReads.count).toBe(2);
        expect(requests.filter((request) => request.url.endsWith("/userinfo"))).toEqual(
          userInfoRequests,
        );
        expect(JSON.stringify(limits)).not.toMatch(/access-token|cli-refresh|google-user-1/);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.effect("names the account like a separate sign-in of the same Google account", () =>
      Effect.gen(function* () {
        const shared = yield* fixture({
          sharedLogin: true,
          userId: "google-user-1",
          cliLogin: () => signedIn(HOUR),
        }).pipe(Effect.flatMap((usage) => usage.probe));
        const separate = yield* fixture({ userId: "google-user-1" }).pipe(
          Effect.flatMap((usage) => usage.probe),
        );
        expect(shared.credentialFingerprint).toBe(separate.credentialFingerprint);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.effect("follows agy to another account while the first access token is still valid", () =>
      Effect.gen(function* () {
        let signedInAs = { refresh: "cli-refresh-a", user: "google-user-1" };
        const { probe, cliReads } = yield* fixture({
          sharedLogin: true,
          userId: () => signedInAs.user,
          cliLogin: () => signedIn(HOUR, signedInAs.refresh),
        });
        const first = yield* probe;
        expect((yield* probe).credentialFingerprint).toBe(first.credentialFingerprint);
        signedInAs = { refresh: "cli-refresh-b", user: "google-user-2" };
        const second = yield* probe;
        expect(cliReads.count).toBe(3);
        expect(second.unavailable).toBeUndefined();
        expect(second.credentialFingerprint).not.toBe(first.credentialFingerprint);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.effect("says so when the agy CLI is signed out, without any request", () =>
      Effect.gen(function* () {
        const { probe, requests } = yield* fixture({
          sharedLogin: true,
          cliLogin: () => ({ _tag: "missing" }),
        });
        const limits = yield* probe;
        expect(limits.unavailable?.reason).toBe("unsupported");
        expect(limits.unavailable?.message).toContain("not signed in");
        expect(requests).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.effect("says what to do when the keychain cannot be read, without any request", () =>
      Effect.gen(function* () {
        const { probe, requests } = yield* fixture({
          sharedLogin: true,
          cliLogin: () => ({ _tag: "unreadable" }),
        });
        const limits = yield* probe;
        expect(limits.unavailable?.reason).toBe("probeFailed");
        expect(limits.unavailable?.message).toContain("keychain");
        expect(limits.unavailable?.message).toContain("Separate sign-in");
        expect(requests).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );

    it.effect("does not use an expired keychain access token", () =>
      Effect.gen(function* () {
        const { probe, requests } = yield* fixture({
          sharedLogin: true,
          cliLogin: () => signedIn(30_000),
        });
        const limits = yield* probe;
        expect(limits.unavailable?.reason).toBe("probeFailed");
        expect(limits.unavailable?.message).toContain("Run agy");
        expect(requests).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    );
  });

  it.effect("reads the native CLI's stored sign-in when acp_token.json is absent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { probe, tokenPath } = yield* fixture({ missingToken: true });
      // The 1.5.x CLI never writes acp_token.json; without a keyring it stores this file instead.
      yield* fs.writeFileString(
        path.join(path.dirname(tokenPath), "antigravity-oauth-token"),
        JSON.stringify({
          token: {
            access_token: "access-token",
            token_type: "Bearer",
            refresh_token: "refresh-a",
            expiry: "2099-01-01T00:00:00Z",
            expires_in: 3600,
          },
          auth_method: "consumer",
          id_token_email: "someone@example.com",
        }),
      );
      const limits = yield* probe;
      expect(limits.unavailable?.message).not.toBe(
        "Sign in with Google to see Antigravity limits.",
      );
      expect(limits.unavailable?.reason).not.toBe("unsupported");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("reads a Gemini Enterprise keyring sign-in and reports when it has expired", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-09T12:00:00Z")));
      const keyringSecret = (expiry: string) =>
        JSON.stringify({ token: { access_token: "access-token", refresh_token: "r", expiry } });
      // Google account instances keep their own sign-in; the shared entry belongs to another app.
      const personal = yield* fixture({
        missingToken: true,
        keyringSecret: keyringSecret("2026-10-09T14:00:00Z"),
      });
      expect((yield* personal.probe).unavailable?.message).toBe(
        "Sign in with Google to see Antigravity limits.",
      );
      expect(personal.requests).toEqual([]);

      const signedIn = yield* fixture({
        authMethod: "oauth-business",
        missingToken: true,
        userId: "google-user-1",
        keyringSecret: keyringSecret("2026-10-09T14:00:00.123456789+01:00"),
      });
      const limits = yield* signedIn.probe;
      expect(limits.unavailable).toBeUndefined();
      expect(limits.windows).toHaveLength(4);
      expect(signedIn.requests.some((request) => request.url.endsWith("/token"))).toBe(false);

      const expired = yield* fixture({
        authMethod: "oauth-business",
        missingToken: true,
        keyringSecret: keyringSecret("2026-10-09T12:00:30Z"),
      });
      expect((yield* expired.probe).unavailable?.reason).toBe("probeFailed");
      expect(expired.requests).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect.runIf(HostProcess.Platform.defaultValue() === "win32")(
    "reads go-keyring's Windows credential target without changing it",
    (ctx) =>
      Effect.gen(function* () {
        // Never overwrite a real sign-in on a developer's machine.
        if (readWindowsCliCredential(HostProcess.Architecture.defaultValue())) return ctx.skip();
        yield* TestClock.setTime(
          DateTime.toEpochMillis(DateTime.makeUnsafe("2026-10-09T12:00:00Z")),
        );
        const { AsyncEntry } = yield* Effect.promise(() => import("@napi-rs/keyring"));
        // go-keyring writes the UTF-8 JSON at `<service>:<user>`.
        const target = AsyncEntry.withTarget("gemini:antigravity", "gemini", "antigravity");
        const stored = new TextEncoder().encode(
          JSON.stringify({
            token: { access_token: "access-token", expiry: "2026-10-09T14:00:00Z" },
          }),
        );
        yield* Effect.acquireRelease(
          Effect.promise(() => target.setSecret(stored)),
          () => Effect.promise(() => target.deleteCredential()),
        );
        const { probe } = yield* fixture({
          authMethod: "oauth-business",
          missingToken: true,
          nativeKeyring: true,
        });
        const limits = yield* probe;
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toHaveLength(4);
        expect(readWindowsCliCredential(HostProcess.Architecture.defaultValue())).toEqual(
          Buffer.from(stored),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it("decodes go-keyring's macOS encodings", () => {
    const value = '{"token":{}}';
    const bytes = (text: string) => new TextEncoder().encode(text);
    expect(decodeGoKeyringSecret(bytes(value))).toBe(value);
    expect(
      decodeGoKeyringSecret(bytes(`go-keyring-base64:${Buffer.from(value).toString("base64")}`)),
    ).toBe(value);
    expect(
      decodeGoKeyringSecret(bytes(`go-keyring-encoded:${Buffer.from(value).toString("hex")}`)),
    ).toBe(value);
  });

  // fork: a proxied instance reads its quota through that proxy, and never directly when the proxy is unusable.
  it.effect("sends every quota request through the instance's proxy dispatcher", () =>
    Effect.gen(function* () {
      const dispatcher = { close: () => Promise.resolve() } as unknown as Undici.Dispatcher;
      const { probe, requests } = yield* fixture({ proxyDispatcher: dispatcher });
      expect((yield* probe).windows.length).toBeGreaterThan(0);
      expect(requests.length).toBeGreaterThan(0);

      const unusable = yield* fixture({ proxyDispatcher: null });
      const limits = yield* unusable.probe;
      expect(limits.unavailable?.reason).toBe("probeFailed");
      expect(limits.unavailable?.message).toContain("network proxy");
      expect(unusable.requests).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("does not make network requests for API keys or missing sign-ins", () =>
    Effect.gen(function* () {
      for (const options of [{ authMethod: "gemini-api-key" as const }, { missingToken: true }]) {
        const { probe, requests } = yield* fixture(options);
        expect((yield* probe).unavailable?.reason).toBe("unsupported");
        expect(requests).toEqual([]);
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  // fork: the account's subscription tier, as Google names it, rides along with the reading.
  it.effect("reports the subscription tier Google names, the paid tier first", () =>
    Effect.gen(function* () {
      const paid = yield* fixture({
        readPlan: true,
        codeAssist: {
          currentTier: { id: "free-tier", name: "Gemini Code Assist for individuals" },
          paidTier: { id: "g1-pro-tier", name: "Google AI Pro" },
        },
      });
      expect((yield* paid.probe).plan).toBe("Pro");
      const free = yield* fixture({
        readPlan: true,
        codeAssist: {
          currentTier: { id: "free-tier", name: "Gemini Code Assist for individuals" },
        },
      });
      expect((yield* free.probe).plan).toBe("Free");
      const other = yield* fixture({
        readPlan: true,
        codeAssist: { paidTier: { id: "g1-plus-tier", name: "Google AI Plus" } },
      });
      expect((yield* other.probe).plan).toBe("Plus");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "shows no tier when Google names none or cannot be asked, and still reports the quota",
    () =>
      Effect.gen(function* () {
        const silent = yield* fixture({ readPlan: true });
        const read = yield* silent.probe;
        expect(read.plan).toBeUndefined();
        expect(read.windows.length).toBeGreaterThan(0);
        const failing = yield* fixture({
          readPlan: true,
          codeAssistStatus: 403,
          codeAssist: { error: { status: "PERMISSION_DENIED" } },
        });
        const failed = yield* failing.probe;
        expect(failed.plan).toBeUndefined();
        expect(failed.windows.length).toBeGreaterThan(0);
        expect(failed.unavailable).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "asks for the tier once per account, then again for another account or much later",
    () =>
      Effect.gen(function* () {
        let user = "account-a";
        const { probe, clear, requests, writeToken } = yield* fixture({
          readPlan: true,
          userId: () => user,
          codeAssist: { paidTier: { id: "g1-ultra-tier", name: "Google AI Ultra" } },
        });
        const asked = () => requests.filter(({ url }) => url.endsWith(":loadCodeAssist")).length;
        expect((yield* probe).plan).toBe("Ultra");
        yield* probe;
        yield* TestClock.adjust("30 minutes");
        yield* probe;
        expect(asked()).toBe(1);
        yield* TestClock.adjust("12 hours");
        yield* probe;
        expect(asked()).toBe(2);
        user = "account-b";
        yield* writeToken("refresh-b");
        yield* probe;
        expect(asked()).toBe(3);
        yield* clear;
        yield* probe;
        expect(asked()).toBe(4);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "asks the next host when the first names no tier, and stops at the first that does",
    () =>
      Effect.gen(function* () {
        const both = yield* fixture({
          readPlan: true,
          codeAssistByHost: {
            "daily-cloudcode-pa.googleapis.com": {},
            "cloudcode-pa.googleapis.com": { paidTier: { id: "g1-pro-tier" } },
          },
        });
        expect((yield* both.probe).plan).toBe("Pro");
        const hostsAsked = (requests: ReadonlyArray<{ url: string }>) =>
          requests
            .filter(({ url }) => url.endsWith(":loadCodeAssist"))
            .map(({ url }) => new URL(url).host);
        expect(hostsAsked(both.requests)).toEqual([
          "daily-cloudcode-pa.googleapis.com",
          "cloudcode-pa.googleapis.com",
        ]);
        const first = yield* fixture({
          readPlan: true,
          codeAssist: { paidTier: { id: "g1-ultra-tier" } },
        });
        yield* first.probe;
        expect(hostsAsked(first.requests)).toEqual(["daily-cloudcode-pa.googleapis.com"]);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("never falls back to the current tier once a paid tier is named", () =>
    Effect.gen(function* () {
      const { probe } = yield* fixture({
        readPlan: true,
        codeAssist: {
          currentTier: { id: "free-tier", name: "Antigravity" },
          paidTier: { name: "A paid plan whose name is far too long for a badge" },
        },
      });
      expect((yield* probe).plan).toBeUndefined();
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("sends no tier request unless the instance shows tiers", () =>
    Effect.gen(function* () {
      const { probe, requests } = yield* fixture({
        codeAssist: { paidTier: { id: "g1-pro-tier" } },
      });
      const limits = yield* probe;
      expect(limits.plan).toBeUndefined();
      expect(limits.planCheckedAt).toBeUndefined();
      expect(requests.some(({ url }) => url.endsWith(":loadCodeAssist"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("stamps when the tier was named, and skips the request for a tier named recently", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-28T12:00:00Z")));
      const named = yield* fixture({
        readPlan: true,
        codeAssist: { paidTier: { id: "g1-pro-tier" } },
      });
      const fresh = yield* named.probe;
      expect(fresh.planCheckedAt).toBe("2026-11-28T12:00:00.000Z");

      const checkedAt = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-28T06:00:00Z"));
      const recent = yield* fixture({
        readPlan: true,
        knownPlan: { plan: "Ultra", checkedAt },
        codeAssist: { paidTier: { id: "g1-pro-tier" } },
      });
      const kept = yield* recent.probe;
      // Six hours old: kept as it was, with its own time, and nothing asked.
      expect(kept.plan).toBe("Ultra");
      expect(kept.planCheckedAt).toBe("2026-11-28T06:00:00.000Z");
      expect(recent.requests.some(({ url }) => url.endsWith(":loadCodeAssist"))).toBe(false);

      const stale = yield* fixture({
        readPlan: true,
        knownPlan: {
          plan: "Ultra",
          checkedAt: DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-27T20:00:00Z")),
        },
        codeAssist: { paidTier: { id: "g1-pro-tier" } },
      });
      expect((yield* stale.probe).plan).toBe("Pro");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
