import * as NodeModule from "node:module";

import type {
  AntigravitySettings,
  ServerProviderUsageLimits, // fork:
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause"; // fork:
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber"; // fork:
import * as FileSystem from "effect/FileSystem";
import { identity } from "effect/Function"; // fork:
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError, // fork:
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import type * as Undici from "undici";

import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import { CLI_LOGIN_EXPIRY_MARGIN_MS, type AntigravityCliLoginRead } from "./antigravityCliLogin.ts"; // fork:
import { makeAntigravityProxyFetch } from "./antigravityNetworkProxy.ts"; // fork:
import {
  antigravityPlanOf,
  antigravityPlatformName,
  CodeAssistAnswer,
  PLAN_REFRESH_MS,
  PLAN_RETRY_MS,
} from "./antigravityPlan.ts"; // fork:

function antigravityUserAgent(platform: NodeJS.Platform, architecture: NodeJS.Architecture) {
  return `antigravity/hub/2.24.0 (aidev_client; os_type=${platform}; arch=${architecture}; cl=963137146)`;
}

// fork: why limits are unavailable while the sign-in is the agy CLI's.
const CLI_UNREADABLE =
  "Limits are not available while Antigravity uses your agy CLI sign-in on this system. Set Login source to Separate sign-in to see them.";
const CLI_SIGNED_OUT =
  "The agy CLI is not signed in. Sign in with agy, or set Login source to Separate sign-in to see Antigravity limits.";
const CLI_KEYCHAIN_DENIED =
  "Could not read the agy CLI sign-in from the system keychain. Allow access when asked, or set Login source to Separate sign-in to see limits.";
const CLI_EXPIRED =
  "The agy CLI sign-in is out of date. Run agy once to renew it, or set Login source to Separate sign-in to see limits.";

const DAILY_ENDPOINT = "https://daily-cloudcode-pa.googleapis.com";
const PROD_ENDPOINT = "https://cloudcode-pa.googleapis.com";
// The ACP runtime meters consumer tiers on the daily host and GCP-terms tiers on prod.
// The sign-in method stands in for the tier.
const ENDPOINTS = {
  "oauth-personal": [DAILY_ENDPOINT, PROD_ENDPOINT],
  "oauth-business": [PROD_ENDPOINT, DAILY_ENDPOINT],
};
const SUMMARY_WINDOW_MINS = new Map([
  ["5h", 5 * 60],
  ["weekly", 7 * 24 * 60],
]);
const MANUAL_REDIRECT: RequestInit = { redirect: "manual" };
// fork: a proxy that cannot be used must not let the probe go out directly.
const PROXY_UNUSABLE =
  "Limits are not available because the Antigravity network proxy cannot be used from the T3 server. Check the proxy address in the provider settings.";
// fork: the saved access token is stale and only a running agy renews it. Nothing was sent to Google.
const SIGN_IN_EXPIRED =
  "Antigravity's saved sign-in has expired. Start an Antigravity turn to renew it, then refresh limits.";
/** A reading with what only the server needs; the provider strips it before publishing. */
export type AntigravityUsageReading = ServerProviderUsageLimits & {
  readonly signInExpired?: true;
};
export const isAntigravityExpiredSignInReading = (reading: AntigravityUsageReading): boolean =>
  reading.signInExpired === true;
// fork: a failed limits read says why, with short labels only: never a token, project id or body text.
const NO_QUOTA = "Antigravity did not return usable quota information.";
const COULD_NOT_READ = "Could not read Antigravity limits. Refresh provider status to retry.";
const SHORT_CODE = /^[A-Za-z_]{3,48}$/;
interface Failure {
  readonly label: string;
  readonly status?: number;
}

// Google answers `{"error":{"status":"PERMISSION_DENIED"}}`; OAuth answers `{"error":"invalid_grant"}`.
const ErrorBody = Schema.Struct({
  error: Schema.Union([Schema.String, Schema.Struct({ status: Schema.optional(Schema.String) })]),
});
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);
const errorCode = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.map((body) => {
      const code = Option.map(decodeErrorBody(body), ({ error }) =>
        typeof error === "string" ? error : error.status,
      );
      return Option.isSome(code) && code.value !== undefined && SHORT_CODE.test(code.value)
        ? code.value
        : undefined;
    }),
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => undefined),
  );

const describeFailure = Effect.fnUntraced(function* (error: unknown) {
  if (Cause.isTimeoutError(error)) return { label: "timeout" } satisfies Failure;
  if (Schema.isSchemaError(error)) return { label: "unexpected response" } satisfies Failure;
  if (HttpClientError.isHttpClientError(error)) {
    const { reason } = error;
    switch (reason._tag) {
      case "StatusCodeError": {
        const status = reason.response.status;
        if (status >= 300 && status < 400) return { label: `redirect HTTP ${status}`, status };
        const code = yield* errorCode(reason.response);
        return { label: `HTTP ${status}${code ? ` ${code}` : ""}`, status };
      }
      case "TransportError":
        return { label: "network error" } satisfies Failure;
      case "DecodeError":
      case "EmptyBodyError":
        return { label: "response is not JSON" } satisfies Failure;
      default:
        return { label: reason._tag } satisfies Failure;
    }
  }
  const tag =
    typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
  return { label: typeof tag === "string" ? tag : "error" } satisfies Failure;
});

const TokenFile = Schema.Struct({
  client_id: Schema.NonEmptyString,
  client_secret: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  project_id: Schema.optional(Schema.String),
});
// The 1.5.x CLI never writes acp_token.json: it keeps its sign-in in the OS keyring, or in
// antigravity-oauth-token without one or when T3 bypasses the keyring. It stores no OAuth client, so T3 cannot refresh it.
const CliToken = Schema.Struct({
  token: Schema.Struct({
    access_token: Schema.NonEmptyString,
    refresh_token: Schema.optional(Schema.String),
    expiry: Schema.optional(Schema.String),
  }),
});
const TokenResponse = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.Number.check(Schema.isGreaterThan(0)),
});
const UserInfo = Schema.Struct({ id: Schema.NonEmptyString });
const Quota = Schema.Struct({
  remainingFraction: Schema.optional(Schema.Number),
  resetTime: Schema.optional(Schema.String),
});
const Bucket = Schema.Struct({
  ...Quota.fields,
  bucketId: Schema.NonEmptyString,
  window: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  disabled: Schema.optional(Schema.Boolean),
});
const Summary = Schema.Struct({
  groups: Schema.optional(
    Schema.Array(
      Schema.Struct({
        displayName: Schema.optional(Schema.String),
        buckets: Schema.optional(Schema.Array(Bucket)),
      }),
    ),
  ),
  buckets: Schema.optional(Schema.Array(Bucket)),
});
const Models = Schema.Struct({
  models: Schema.Record(
    Schema.String,
    Schema.Struct({
      modelProvider: Schema.optional(Schema.String),
      quotaInfo: Schema.optional(Quota),
      weeklyQuotaInfo: Schema.optional(Quota),
    }),
  ),
});

const decodeTokenFile = Schema.decodeEffect(Schema.fromJsonString(TokenFile));
const decodeCliToken = Schema.decodeEffect(Schema.fromJsonString(CliToken));
const decodeTokenResponse = Schema.decodeUnknownEffect(TokenResponse);
const decodeUserInfo = Schema.decodeUnknownEffect(UserInfo);
const decodeSummary = Schema.decodeUnknownEffect(Summary);
const decodeCodeAssist = Schema.decodeUnknownEffect(CodeAssistAnswer); // fork:
const decodeModels = Schema.decodeUnknownEffect(Models);

function iso(value: string | undefined): string | undefined {
  const parsed = value ? DateTime.make(value) : Option.none();
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : undefined;
}

function quotaWindow(
  id: string,
  label: string,
  quota: typeof Quota.Type,
  kind: ServerProviderUsageWindow["kind"] = "other",
  windowDurationMins?: number,
): ServerProviderUsageWindow | undefined {
  const resetsAt = iso(quota.resetTime);
  const hasFraction =
    quota.remainingFraction !== undefined && Number.isFinite(quota.remainingFraction);
  // fork: proto3 JSON leaves out a zero, so a window that names its reset but no remaining share is
  // spent. Dropping it would let a partial reading look like quota is back.
  if (!hasFraction && resetsAt === undefined) return undefined;
  return {
    id,
    label,
    kind,
    usedPercent: hasFraction ? (1 - Math.max(0, Math.min(1, quota.remainingFraction!))) * 100 : 100,
    ...(resetsAt ? { resetsAt } : {}),
    ...(windowDurationMins === undefined ? {} : { windowDurationMins }),
  };
}

function summaryResetTime(
  bucket: typeof Bucket.Type,
  windowDurationMins: number | undefined,
  requestedAt: number,
): string | undefined {
  // Untouched summary buckets report a rolling full-window reset.
  const untouched =
    bucket.remainingFraction === 1 &&
    bucket.description === undefined &&
    windowDurationMins !== undefined &&
    Math.abs(Date.parse(bucket.resetTime ?? "") - requestedAt - windowDurationMins * 60_000) <=
      60_000;
  return untouched ? undefined : bucket.resetTime;
}

const sha256 = Effect.fnUntraced(function* (text: string) {
  const digest = yield* (yield* Digest.Digest).digest(
    Digest.sha256,
    new TextEncoder().encode(text),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
});

/** go-keyring stores UTF-8, which it prefixes and encodes on macOS. */
export function decodeGoKeyringSecret(secret: ArrayLike<number>): string {
  // The binding resolves a plain number array at runtime despite its Uint8Array type.
  const text = new TextDecoder().decode(Uint8Array.from(secret));
  if (text.startsWith("go-keyring-base64:")) {
    return Buffer.from(text.slice("go-keyring-base64:".length), "base64").toString("utf8");
  }
  if (text.startsWith("go-keyring-encoded:")) {
    return Buffer.from(text.slice("go-keyring-encoded:".length), "hex").toString("utf8");
  }
  return text;
}

class AntigravityKeyringError extends Schema.TaggedError<AntigravityKeyringError>()(
  "AntigravityKeyringError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read the Antigravity sign-in from the system keyring.";
  }
}

// A single-executable server resolves packages on disk only through `require`.
const requireExternal = NodeModule.createRequire(import.meta.url);

/**
 * go-keyring's Windows target is `gemini:antigravity`; @napi-rs/keyring reads `antigravity.gemini`,
 * and its `withTarget` overwrites the target with an empty secret before reading.
 */
export function readWindowsCliCredential(
  architecture: NodeJS.Architecture,
): Uint8Array | undefined {
  // CREDENTIALW offsets and the pointers below are 64-bit.
  if (architecture !== "x64" && architecture !== "arm64") {
    throw new Error(`no credential access on ${architecture}`);
  }
  const { DataType, load, open } = requireExternal("ffi-rs") as typeof import("ffi-rs");
  open({ library: "t3-advapi32", path: "advapi32.dll" });
  open({ library: "t3-kernel32", path: "kernel32.dll" });
  const copy = (into: Buffer, from: bigint) =>
    load({
      library: "t3-kernel32",
      funcName: "RtlMoveMemory",
      retType: DataType.Void,
      paramsType: [DataType.U8Array, DataType.BigInt, DataType.BigInt],
      paramsValue: [into, from, BigInt(into.length)],
    });
  const out = Buffer.alloc(8);
  const read = load({
    library: "t3-advapi32",
    funcName: "CredReadW",
    retType: DataType.I32,
    // CRED_TYPE_GENERIC
    paramsType: [DataType.WString, DataType.U32, DataType.U32, DataType.U8Array],
    paramsValue: ["gemini:antigravity", 1, 0, out],
    errno: true as const,
  });
  if (read.value === 0) {
    // ERROR_NOT_FOUND
    if (read.errnoCode === 1168) return undefined;
    throw new Error(`CredReadW failed with Windows error ${read.errnoCode}`);
  }
  const credential = out.readBigUInt64LE();
  try {
    // CredentialBlobSize is a DWORD at 32 and CredentialBlob a pointer at 40.
    const header = Buffer.alloc(48);
    copy(header, credential);
    const size = header.readUInt32LE(32);
    if (size === 0) return undefined;
    const blob = Buffer.alloc(size);
    copy(blob, header.readBigUInt64LE(40));
    return blob;
  } finally {
    load({
      library: "t3-advapi32",
      funcName: "CredFree",
      retType: DataType.Void,
      paramsType: [DataType.BigInt],
      paramsValue: [credential],
    });
  }
}

// Loaded lazily: a native binding that fails to load must not take the provider down.
const readCliKeyringSecret = (platform: NodeJS.Platform, architecture: NodeJS.Architecture) =>
  Effect.tryPromise({
    try: async () => {
      const secret =
        platform === "win32"
          ? readWindowsCliCredential(architecture)
          : await new (
              requireExternal("@napi-rs/keyring") as typeof import("@napi-rs/keyring")
            ).AsyncEntry("gemini", "antigravity").getSecret();
      return secret ? decodeGoKeyringSecret(secret) : undefined;
    },
    catch: (cause) => new AntigravityKeyringError({ cause }),
  });

/** Keys an account by its Google ID, which matches across machines and hubs; refresh tokens do not. */
const antigravityAccountFingerprint = (userInfo: unknown) =>
  decodeUserInfo(userInfo).pipe(Effect.flatMap((info) => sha256(`google-account\0${info.id}`)));

/** Windows from a `retrieveUserQuotaSummary` answer requested at `requestedAt`. */
const antigravitySummaryWindows = (response: unknown, requestedAt: number) =>
  decodeSummary(response).pipe(Effect.map((summary) => summaryWindows(summary, requestedAt)));

function summaryWindows(summary: typeof Summary.Type, requestedAt: number) {
  const windows = new Map<string, ServerProviderUsageWindow>();
  const groups = summary.groups?.some((group) => group.buckets?.length)
    ? summary.groups
    : [{ buckets: summary.buckets }];
  for (const group of groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled) continue;
      // Argon and Carbon are metered separately from the default Gemini buckets.
      const family = bucket.bucketId.startsWith("gemini-argon-")
        ? group.displayName?.trim() || "Gemini Argon"
        : bucket.bucketId.startsWith("gemini-carbon-")
          ? group.displayName?.trim() || "Gemini Carbon"
          : bucket.bucketId.startsWith("gemini-")
            ? "Gemini"
            : bucket.bucketId.startsWith("3p-")
              ? "Claude & GPT (shared)"
              : group.displayName?.trim() || bucket.bucketId;
      const weekly = bucket.window === "weekly";
      const session = bucket.window === "5h";
      const windowDurationMins = SUMMARY_WINDOW_MINS.get(bucket.window ?? "");
      const window = quotaWindow(
        bucket.bucketId,
        `${family} · ${weekly ? "Weekly" : session ? "5-hour" : bucket.displayName?.trim() || "Quota"}`,
        { ...bucket, resetTime: summaryResetTime(bucket, windowDurationMins, requestedAt) },
        weekly ? "weekly" : session ? "session" : "other",
        windowDurationMins,
      );
      if (window) windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

/** Older accounts expose model quotas without a window length. Do not invent a reset cadence. */
function modelWindows(models: typeof Models.Type) {
  const windows = new Map<string, ServerProviderUsageWindow>();
  for (const [modelId, model] of Object.entries(models.models)) {
    const family =
      model.modelProvider === "MODEL_PROVIDER_GOOGLE" || modelId.startsWith("gemini-")
        ? "Gemini"
        : model.modelProvider === "MODEL_PROVIDER_ANTHROPIC" || modelId.startsWith("claude-")
          ? "Claude"
          : model.modelProvider === "MODEL_PROVIDER_OPENAI" || modelId.startsWith("gpt-")
            ? "GPT"
            : undefined;
    if (!family) continue;
    for (const [suffix, quota] of [
      ["quota", model.quotaInfo],
      ["weekly", model.weeklyQuotaInfo],
    ] as const) {
      if (!quota) continue;
      const window = quotaWindow(
        `${family.toLowerCase()}-${suffix}`,
        `${family} · ${suffix === "weekly" ? "Weekly" : "Reported quota"}`,
        quota,
        suffix === "weekly" ? "weekly" : "other",
        suffix === "weekly" ? 7 * 24 * 60 : undefined,
      );
      if (!window) continue;
      const previous = windows.get(window.id);
      if (!previous || window.usedPercent > previous.usedPercent) windows.set(window.id, window);
    }
  }
  return [...windows.values()];
}

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly readKeyringSecret?: Effect.Effect<string | undefined, AntigravityKeyringError>;
  // fork: the sign-in is the agy CLI's, kept in the system keyring rather than a profile token file.
  readonly sharedLogin?: boolean;
  // fork: reads the agy CLI sign-in where this platform keeps it. Without it, limits stay unavailable.
  readonly readCliLogin?: Effect.Effect<AntigravityCliLoginRead> | undefined;
  // fork: the instance's proxy. `undefined` goes out directly; `null` is a proxy this server cannot use.
  readonly proxyDispatcher?: Undici.Dispatcher | null | undefined;
  // fork: also ask which subscription tier the account has. Only an instance that keeps saved accounts
  // shows it, so every other one never sends the request.
  readonly readPlan?: boolean;
  // fork: a tier an earlier reading of this account found, so a new probe object need not ask again.
  readonly knownPlan?: { readonly plan: string; readonly checkedAt: number } | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const crypto = yield* Digest.Digest;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const tokenPath = path.join(input.profileDirectory, "antigravity-acp", "acp_token.json");
  const cliTokenPath = path.join(
    input.profileDirectory,
    "antigravity-acp",
    "antigravity-oauth-token",
  );
  const readKeyringSecret = input.readKeyringSecret ?? readCliKeyringSecret(platform, architecture);
  let cached:
    | { fingerprint: string; account: string; accessToken: string; expiresAt: number }
    | undefined;
  let generation = 0;
  const planByAccount = new Map<string, { plan: string | undefined; readAt: number }>(); // fork:
  // fork: the account of the agy CLI sign-in last seen, keyed by its tokens, so userinfo is asked once.
  let cachedCliAccount: { fingerprint: string; account: string } | undefined;

  // fork: a proxied instance fetches with the undici that built its dispatcher, not the runtime's.
  const proxyFetch = input.proxyDispatcher
    ? makeAntigravityProxyFetch(input.proxyDispatcher)
    : undefined;
  const request = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, MANUAL_REDIRECT),
      proxyFetch ? Effect.provideService(FetchHttpClient.Fetch, proxyFetch) : identity, // fork:
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.timeout("10 seconds"),
    );
  // fork: the subscription tier, from the hosts in order until one names it; no tier is no label.
  // Google only answers with a tier to an Antigravity User-Agent, so the metadata names that client too.
  const readPlan = Effect.fnUntraced(function* (args: {
    readonly accessToken: string;
    readonly account: string;
    readonly projectId: string | undefined;
    readonly endpoints: ReadonlyArray<string>;
    readonly startedGeneration: number;
  }) {
    const now = yield* Clock.currentTimeMillis;
    const known =
      planByAccount.get(args.account) ??
      (input.knownPlan === undefined
        ? undefined
        : { plan: input.knownPlan.plan, readAt: input.knownPlan.checkedAt });
    if (
      known !== undefined &&
      now - known.readAt < (known.plan === undefined ? PLAN_RETRY_MS : PLAN_REFRESH_MS)
    ) {
      return known;
    }
    const body = {
      ...(args.projectId ? { cloudaicompanionProject: args.projectId } : {}),
      metadata: {
        ideType: "ANTIGRAVITY",
        platform: antigravityPlatformName(platform, architecture),
        pluginType: "GEMINI",
      },
    };
    const plan = yield* Effect.gen(function* () {
      for (const endpoint of args.endpoints) {
        const found = yield* request(
          HttpClientRequest.post(`${endpoint}/v1internal:loadCodeAssist`).pipe(
            HttpClientRequest.setHeaders({
              Authorization: `Bearer ${args.accessToken}`,
              "User-Agent": antigravityUserAgent(platform, architecture),
            }),
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        ).pipe(
          Effect.flatMap(decodeCodeAssist),
          Effect.map(antigravityPlanOf),
          Effect.timeout("3 seconds"),
          Effect.orElseSucceed((): string | undefined => undefined),
        );
        if (found !== undefined) return found;
      }
      return undefined;
    }).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed((): string | undefined => undefined),
    );
    const result = { plan, readAt: now };
    if (generation === args.startedGeneration) planByAccount.set(args.account, result);
    return result;
  });
  const read = Effect.gen(function* () {
    const startedGeneration = generation;
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    if (input.proxyDispatcher === null) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: PROXY_UNUSABLE,
      }); // fork:
    }
    const now = yield* Clock.currentTimeMillis;
    let accessToken: string;
    let account: string;
    let projectId: string | undefined;
    let loginPath = "separate sign-in token file"; // fork:
    // fork: a shared login has no token of its own. A leftover file may belong to another account.
    if (input.sharedLogin) {
      loginPath = "agy CLI sign-in"; // fork:
      cached = undefined;
      if (!input.readCliLogin) {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
          message: CLI_UNREADABLE,
        });
      }
      // Asked on every run: the shared read is cheap, and it notices agy signing in to another account.
      const outcome = yield* input.readCliLogin;
      if (outcome._tag === "missing") {
        cachedCliAccount = undefined;
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
          message: CLI_SIGNED_OUT,
        });
      }
      if (outcome._tag === "unreadable") {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: CLI_KEYCHAIN_DENIED,
        });
      }
      const login = outcome.login;
      // The access token is the agy CLI's own and only it renews it; this never writes it back.
      if (login.expiresAt <= now + CLI_LOGIN_EXPIRY_MARGIN_MS) {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: CLI_EXPIRED,
        });
      }
      const fingerprint = yield* sha256(`agy-cli\0${login.refreshToken ?? login.accessToken}`);
      accessToken = login.accessToken;
      account =
        cachedCliAccount?.fingerprint === fingerprint
          ? cachedCliAccount.account
          : yield* request(
              HttpClientRequest.get("https://www.googleapis.com/oauth2/v2/userinfo").pipe(
                HttpClientRequest.setHeaders({ Authorization: `Bearer ${login.accessToken}` }),
              ),
            ).pipe(
              Effect.flatMap(antigravityAccountFingerprint),
              Effect.orElseSucceed(() => fingerprint),
            );
      if (generation === startedGeneration) cachedCliAccount = { fingerprint, account };
    } else if (!(yield* fs.exists(tokenPath))) {
      loginPath = "1.5.x CLI token file"; // fork:
      cached = undefined;
      // Google account instances bypass the keyring, whose one entry every profile shares.
      const stored = (yield* fs.exists(cliTokenPath))
        ? yield* fs.readFileString(cliTokenPath)
        : input.authMethod === "oauth-business"
          ? yield* readKeyringSecret
          : undefined;
      if (stored === undefined) {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
          message: "Sign in with Google to see Antigravity limits.",
        });
      }
      const { token } = yield* decodeCliToken(stored);
      if (!(Date.parse(token.expiry ?? "") > now + 60_000)) {
        // fork: marked, so the provider need not read the message to know what happened.
        const expired: AntigravityUsageReading = {
          ...makeUnavailableUsageLimits({
            checkedAt,
            reason: "probeFailed",
            message: SIGN_IN_EXPIRED,
          }),
          signInExpired: true,
        };
        return expired;
      }
      accessToken = token.access_token;
      account = yield* request(
        HttpClientRequest.get("https://www.googleapis.com/oauth2/v2/userinfo").pipe(
          HttpClientRequest.setHeaders({ Authorization: `Bearer ${accessToken}` }),
        ),
      ).pipe(
        Effect.flatMap(antigravityAccountFingerprint),
        Effect.catch(() => sha256(`antigravity-cli\0${token.refresh_token || accessToken}`)),
      );
    } else {
      const token = yield* fs.readFileString(tokenPath).pipe(Effect.flatMap(decodeTokenFile));
      projectId = token.project_id;
      const fingerprint = yield* sha256(
        `${token.client_id}\0${token.refresh_token}\0${token.project_id ?? ""}`,
      );
      if (cached?.fingerprint !== fingerprint || cached.expiresAt <= now + 60_000) {
        cached = undefined;
        const refreshed = yield* request(
          HttpClientRequest.post("https://oauth2.googleapis.com/token").pipe(
            HttpClientRequest.bodyUrlParams({
              client_id: token.client_id,
              client_secret: token.client_secret,
              refresh_token: token.refresh_token,
              grant_type: "refresh_token",
            }),
          ),
        ).pipe(Effect.flatMap(decodeTokenResponse));
        accessToken = refreshed.access_token;
        // Use Google account IDs to merge accounts across environments; refresh tokens differ per machine.
        account = yield* request(
          HttpClientRequest.get("https://www.googleapis.com/oauth2/v2/userinfo").pipe(
            HttpClientRequest.setHeaders({ Authorization: `Bearer ${accessToken}` }),
          ),
        ).pipe(
          Effect.flatMap(antigravityAccountFingerprint),
          Effect.orElseSucceed(() => fingerprint),
        );
        if (generation === startedGeneration) {
          cached = {
            fingerprint,
            account,
            accessToken,
            expiresAt: now + refreshed.expires_in * 1000,
          };
        }
      } else {
        accessToken = cached.accessToken;
        account = cached.account;
      }
    }
    const endpoints = ENDPOINTS[input.authMethod];
    // fork: asked alongside the quota, so it adds no wait of its own and a slow answer is cut off.
    const planRead = input.readPlan
      ? yield* Effect.forkChild(
          readPlan({ accessToken, account, projectId, endpoints, startedGeneration }),
        )
      : undefined;
    // Merge endpoints because quota groups differ; the metered host's reading of a bucket wins.
    const fetchWindows = Effect.fn("AntigravityUsageProbe.fetchWindows")(function* <E>(
      operation: string,
      parse: (
        response: unknown,
        requestedAt: number,
      ) => Effect.Effect<ServerProviderUsageWindow[], E>,
    ) {
      const responses = yield* Effect.forEach(
        endpoints,
        (endpoint) =>
          Effect.gen(function* () {
            // Capture each request after auth, so refresh latency does not widen the tolerance.
            const requestedAt = yield* Clock.currentTimeMillis;
            const host = endpoint === DAILY_ENDPOINT ? "daily" : "prod"; // fork:
            return yield* request(
              HttpClientRequest.post(`${endpoint}/v1internal:${operation}`).pipe(
                HttpClientRequest.setHeaders({
                  Authorization: `Bearer ${accessToken}`,
                  "User-Agent": antigravityUserAgent(platform, architecture),
                }),
                HttpClientRequest.bodyJsonUnsafe(projectId ? { project: projectId } : {}),
              ),
            ).pipe(
              Effect.flatMap((response) => parse(response, requestedAt)),
              // fork: keep why an endpoint gave nothing, for the diagnosis below.
              Effect.map((windows) => ({
                host,
                windows,
                failure: windows.length ? undefined : ({ label: "no usable quota" } as Failure),
              })),
              Effect.catch((error) =>
                describeFailure(error).pipe(
                  Effect.map((failure) => ({
                    host,
                    windows: [] as ServerProviderUsageWindow[],
                    failure: failure as Failure | undefined,
                  })),
                ),
              ),
            );
          }),
        { concurrency: "unbounded" },
      );
      const windows = new Map<string, ServerProviderUsageWindow>();
      for (const window of responses.flatMap((response) => response.windows)) {
        if (!windows.has(window.id)) windows.set(window.id, window);
      }
      const failures = responses.flatMap(({ host, failure }) =>
        failure ? [{ host, ...failure }] : [],
      ); // fork:
      return { operation, windows: [...windows.values()], failures }; // fork:
    });
    const summary = yield* fetchWindows("retrieveUserQuotaSummary", antigravitySummaryWindows);
    const fallback = summary.windows.length
      ? undefined
      : yield* fetchWindows("fetchAvailableModels", (response) =>
          decodeModels(response).pipe(Effect.map(modelWindows)),
        );
    const windows = (fallback ?? summary).windows;
    if (windows.length === 0) {
      // fork: the sign-in route and whether a project went out are what tell a rejected request apart.
      const attempts = [summary, fallback].flatMap((attempt) => (attempt ? [attempt] : []));
      yield* Effect.forEach(
        attempts.flatMap(({ operation, failures }) =>
          failures.map((failure) => ({ operation, ...failure })),
        ),
        ({ operation, host, label, status }) =>
          Effect.logWarning("Antigravity quota request gave no usable windows.").pipe(
            Effect.annotateLogs({
              operation,
              endpoint: host,
              outcome: label,
              ...(status === undefined ? {} : { status }),
              login: loginPath,
              project: projectId ? "yes" : "no",
            }),
          ),
        { discard: true },
      );
      const details = attempts
        .map(
          ({ operation, failures }) =>
            `${operation}: ${failures.map(({ host, label }) => `${host} ${label}`).join(", ")}`,
        )
        .join("; ");
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: `${NO_QUOTA} (login: ${loginPath}; project: ${projectId ? "yes" : "no"}; ${details})`,
      });
    }
    const planOutcome = planRead === undefined ? undefined : yield* Fiber.join(planRead);
    return {
      ...makeUsageLimits({ checkedAt, windows }),
      credentialFingerprint: account,
      ...(planOutcome?.plan === undefined
        ? {}
        : {
            plan: planOutcome.plan,
            planCheckedAt: DateTime.formatIso(DateTime.makeUnsafe(planOutcome.readAt)),
          }),
    };
  });
  const probe = read.pipe(
    Effect.provideService(Digest.Digest, crypto),
    Effect.timeout("30 seconds"),
    Effect.catch((error) =>
      Effect.gen(function* () {
        // fork: only the classification is logged; a decode error's text can quote the token file.
        const failure = yield* describeFailure(error);
        yield* Effect.logWarning("Could not read Antigravity limits.").pipe(
          Effect.annotateLogs({
            outcome: failure.label,
            ...(failure.status === undefined ? {} : { status: failure.status }),
          }),
        );
        return makeUnavailableUsageLimits({
          checkedAt: DateTime.formatIso(yield* DateTime.now),
          reason: "probeFailed",
          message: `${COULD_NOT_READ} (${failure.label})`,
        });
      }),
    ),
  );
  return {
    probe,
    clear: Effect.sync(() => {
      cached = undefined;
      planByAccount.clear(); // fork:
      generation++;
    }),
  };
});
