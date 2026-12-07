import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import {
  ANTIGRAVITY_USAGE_MIN_VERSION,
  ANTIGRAVITY_USAGE_REUSE_MS,
  antigravityTokenAccount,
  antigravityUsageVersionSupported,
  antigravityOutputNeedsSignIn,
  isAntigravityInconclusiveReading,
  makeAntigravityCurrentUsage,
  makeAntigravityUsageRunner,
  parseAntigravityUsage,
  type AntigravityUsageRun,
} from "./antigravityUsageRead.ts";

const MINUTE = 60_000;
const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

// What `agy --output-format json -p /usage` printed on a real account (agy 1.5.21); nothing here
// is personal. The `response` text is the same numbers rounded, and is never read.
const REAL_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response:
    "Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-08T14:25:20Z\nGemini Models\tFive Hour Limit Remaining\t100%\t2026-12-01T19:25:20Z\n",
  duration_seconds: 0,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  command: {
    name: "usage",
    data: {
      description: "Within each group, models share a weekly limit and a 5-hour limit.",
      groups: [
        {
          name: "Gemini Models",
          description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              description:
                "You have used some of your weekly limit, it will fully refresh in 6 days.",
              window: "weekly",
              remaining_fraction: 0.999257504940033,
              reset_time: "2026-12-08T14:25:20Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              description: "You have used some of your 5-hour limit.",
              window: "5h",
              remaining_fraction: 0.9970301389694214,
              reset_time: "2026-12-01T19:25:20Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              description: "You have used some of your weekly limit.",
              window: "weekly",
              remaining_fraction: 0.5,
              reset_time: "2026-12-08T04:00:24Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};
const REAL_JSON = JSON.stringify(REAL_OUTPUT);
const REQUESTED_AT = Date.parse("2026-12-01T15:00:00Z");

const output = (groups: ReadonlyArray<unknown>) =>
  JSON.stringify({ status: "SUCCESS", response: "ignored", command: { data: { groups } } });

describe("parsing what agy prints for /usage", () => {
  it("maps every bucket of a real answer to a window, from the numbers and not from the text", () => {
    const windows = parseAntigravityUsage(REAL_JSON, REQUESTED_AT)!;
    expect(windows.map((window) => window.id)).toEqual([
      "gemini-weekly",
      "gemini-5h",
      "3p-weekly",
      "3p-5h",
    ]);
    const byId = new Map(windows.map((window) => [window.id, window]));
    const weekly = byId.get("gemini-weekly")!;
    expect(weekly).toMatchObject({
      label: "Gemini · Weekly",
      kind: "weekly",
      windowDurationMins: 7 * 24 * 60,
      resetsAt: "2026-12-08T14:25:20.000Z",
    });
    // The text says 100%; the number is what counts.
    expect(weekly.usedPercent).toBeCloseTo((1 - 0.999257504940033) * 100, 10);
    expect(byId.get("gemini-5h")).toMatchObject({
      label: "Gemini · 5-hour",
      kind: "session",
      windowDurationMins: 300,
    });
    expect(byId.get("3p-weekly")).toMatchObject({
      label: "Claude & GPT (shared) · Weekly",
      usedPercent: 50,
    });
  });

  it("takes a reset time of 1970 for no reset time at all", () => {
    const windows = parseAntigravityUsage(REAL_JSON, REQUESTED_AT)!;
    const unused = windows.find((window) => window.id === "3p-5h")!;
    expect(unused.usedPercent).toBe(0);
    expect(unused).not.toHaveProperty("resetsAt");
    expect(windows.filter((window) => window.resetsAt === undefined).map((w) => w.id)).toEqual([
      "3p-5h",
    ]);
  });

  // Recorded from `agy usage --json` 1.5.22 (descriptions trimmed): the 5-hour Gemini window is
  // spent and says so only by its reset time, which is how a group counts as used up.
  it("reads the answer of `agy usage --json` 1.5.22, a spent window included", () => {
    const sample = JSON.stringify({
      conversation_id: "",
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
                  id: "gemini-weekly",
                  name: "Weekly Limit Remaining",
                  window: "weekly",
                  remaining_fraction: 0.4327886402606964,
                  reset_time: "2026-12-08T06:54:52Z",
                },
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 0,
                  reset_time: "2026-12-02T20:37:12Z",
                },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                {
                  id: "3p-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remaining_fraction: 1,
                  reset_time: "1970-01-01T00:00:00Z",
                },
              ],
            },
          ],
        },
      },
    });
    const windows = parseAntigravityUsage(sample, Date.parse("2026-12-02T15:00:00Z"))!;
    expect(windows.map((window) => [window.id, window.label, window.kind])).toEqual([
      ["gemini-weekly", "Gemini · Weekly", "weekly"],
      ["gemini-5h", "Gemini · 5-hour", "session"],
      ["3p-5h", "Claude & GPT (shared) · 5-hour", "session"],
    ]);
    expect(windows[0]!.usedPercent).toBeCloseTo((1 - 0.4327886402606964) * 100, 10);
    expect(windows[0]).toMatchObject({ resetsAt: "2026-12-08T06:54:52.000Z" });
    expect(windows[1]).toMatchObject({ usedPercent: 100, resetsAt: "2026-12-02T20:37:12.000Z" });
    expect(windows[2]).toMatchObject({ usedPercent: 0 });
    expect(windows[2]).not.toHaveProperty("resetsAt");
  });

  it("names Argon and Carbon buckets after their group, and an unknown bucket after its own name", () => {
    const windows = parseAntigravityUsage(
      output([
        {
          name: "Gemini 4 Argon",
          buckets: [
            {
              id: "gemini-argon-weekly",
              window: "weekly",
              remaining_fraction: 0.25,
              reset_time: "2026-12-08T14:25:20Z",
            },
          ],
        },
        {
          name: "Extras",
          buckets: [
            {
              id: "extra-monthly",
              name: "Monthly credits",
              remaining_fraction: 0.8,
              reset_time: "2026-12-30T00:00:00Z",
            },
          ],
        },
      ]),
      REQUESTED_AT,
    )!;
    expect(windows.map((window) => [window.id, window.label, window.kind])).toEqual([
      ["gemini-argon-weekly", "Gemini 4 Argon · Weekly", "weekly"],
      ["extra-monthly", "Extras · Monthly credits", "other"],
    ]);
  });

  it("treats a full window that resets one window from now as unused, with no reset time", () => {
    const windows = parseAntigravityUsage(
      output([
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 1,
              reset_time: DateTime.formatIso(DateTime.makeUnsafe(REQUESTED_AT + 5 * 60 * MINUTE)),
            },
          ],
        },
      ]),
      REQUESTED_AT,
    )!;
    expect(windows[0]).toMatchObject({ id: "gemini-5h", usedPercent: 0 });
    expect(windows[0]).not.toHaveProperty("resetsAt");
  });

  it("copes with missing or odd fields: a bucket with neither a share nor a reset is dropped", () => {
    const windows = parseAntigravityUsage(
      output([
        {
          name: "Gemini Models",
          buckets: [
            // The Go side leaves out a zero: only the reset time is there.
            { id: "gemini-5h", window: "5h", reset_time: "2026-12-01T19:25:20Z" },
            { id: "gemini-weekly", window: "weekly" },
            { id: "gemini-odd", window: "5h", remaining_fraction: "lots" },
          ],
        },
        { buckets: [{ id: "3p-5h", window: "5h", remaining_fraction: 2 }] },
        { name: "Empty" },
      ]),
      REQUESTED_AT,
    )!;
    // The one with a reset but no share is spent; a share of 2 is clamped; the rest say nothing.
    expect(windows.map((window) => [window.id, window.usedPercent])).toEqual([
      ["gemini-5h", 100],
      ["3p-5h", 0],
    ]);
  });

  it("keeps a spent window that names its reset but no share", () => {
    const windows = parseAntigravityUsage(
      output([
        {
          name: "Gemini Models",
          buckets: [{ id: "gemini-5h", window: "5h", reset_time: "2026-12-01T19:25:20Z" }],
        },
      ]),
      REQUESTED_AT,
    )!;
    expect(windows[0]).toMatchObject({ id: "gemini-5h", usedPercent: 100 });
  });

  it("rejects what is not a /usage answer, and reads an answer behind a warning line", () => {
    for (const text of [
      "",
      "not json",
      "{}",
      "[]",
      '{"command":{"data":{}}}',
      '{"command":{"data":{"groups":"nope"}}}',
      "Gemini Models\tWeekly Limit Remaining\t100%\t2026-12-08T14:25:20Z",
    ]) {
      expect(parseAntigravityUsage(text, REQUESTED_AT)).toBeUndefined();
    }
    expect(
      parseAntigravityUsage(`WARN settings.json not found\n${REAL_JSON}\n`, REQUESTED_AT),
    ).toHaveLength(4);
    // An answer with groups but no usable bucket is an answer, and an empty one.
    expect(parseAntigravityUsage(output([]), REQUESTED_AT)).toEqual([]);
  });
});

describe("which agy may be asked for /usage", () => {
  it("starts at 1.1.11, where /usage stops being a billed prompt", () => {
    expect(ANTIGRAVITY_USAGE_MIN_VERSION).toBe("1.1.11");
    for (const version of ["1.1.11", "1.1.12", "1.2.0", "1.5.21", "2.0.0", "1.5.12+runtime two"]) {
      expect(antigravityUsageVersionSupported(version)).toBe(true);
    }
    for (const version of ["1.1.10", "1.1.0", "1.0.9", "0.9.0", "unknown", "", null, undefined]) {
      expect(antigravityUsageVersionSupported(version)).toBe(false);
    }
  });
});

describe("telling sign-ins apart", () => {
  it("keeps an account the same across renewals, by e-mail or else by refresh token", () => {
    const base = { token: { access_token: "a", refresh_token: "r" } };
    const renewed = { token: { access_token: "b", refresh_token: "r" } };
    expect(antigravityTokenAccount(JSON.stringify({ ...base, id_token_email: " A@X.com " }))).toBe(
      antigravityTokenAccount(JSON.stringify({ ...renewed, id_token_email: "a@x.com" })),
    );
    expect(antigravityTokenAccount(JSON.stringify(base))).toBe(
      antigravityTokenAccount(JSON.stringify(renewed)),
    );
    expect(antigravityTokenAccount(JSON.stringify({ id_token_email: "a@x.com" }))).not.toBe(
      antigravityTokenAccount(JSON.stringify({ id_token_email: "b@x.com" })),
    );
    expect(antigravityTokenAccount("not json")).toBeUndefined();
    expect(antigravityTokenAccount("{}")).toBeUndefined();
  });
});

// A stand-in for `agy`: prints /usage the way agy 1.5.21 does, from the sign-in file in the HOME it
// was given, and logs what it was asked and the environment it was given.
const FAKE_AGY = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const home = process.env.HOME;
const tokenFile = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
const log = (entry) => fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(entry) + "\\n");
log({
  argv: process.argv.slice(2),
  home,
  cwd: process.cwd(),
  pid: process.pid,
  geminiHome: process.env.GEMINI_HOME,
  fileStorage: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
  autoUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
  proxy: process.env.HTTPS_PROXY,
  noProxy: process.env.NO_PROXY,
  environmentKeys: Object.keys(process.env),
  token: fs.readFileSync(tokenFile, "utf8"),
  tokenMode: (fs.statSync(tokenFile).mode & 0o777).toString(8),
});
const mode = process.env.FAKE_AGY_MODE;
// What agy prints in print mode when it cannot use the stored sign-in, then waits.
const SIGN_IN_PROMPT =
  "Authentication required. Please visit the URL to log in:\\n  https://accounts.google.com/o/oauth2/auth\\nWaiting for authentication (timeout 60s)...\\n";
if (mode === "sign-in" || mode === "sign-in-stderr") {
  (mode === "sign-in" ? process.stdout : process.stderr).write(SIGN_IN_PROMPT);
  setInterval(() => {}, 1000);
} else if (mode === "revoked") {
  process.stderr.write('oauth2: "invalid_grant" "Token has been expired or revoked."\\n');
  process.exit(1);
} else if (mode === "offline") {
  process.stderr.write("Post https://example.invalid/token: dial tcp: lookup example.invalid: no such host\\n");
  process.stdout.write(SIGN_IN_PROMPT);
  process.exit(1);
} else if (mode === "sign-in-then-offline") {
  // The prompt first, on stdout; the network error that explains it only afterwards, on stderr.
  process.stdout.write(SIGN_IN_PROMPT);
  setTimeout(() => {
    process.stderr.write("Post https://example.invalid/token: dial tcp: lookup example.invalid: no such host\\n");
    process.exit(1);
  }, 150);
} else if (mode === "no-usage-subcommand" && process.argv[2] === "usage") {
  // What an agy without the usage subcommand says to it.
  process.stderr.write('error: unexpected argument "usage" found\\n');
  process.exit(2);
} else if (mode === "hang") {
  setInterval(() => {}, 1000);
} else if (mode === "fail") {
  process.exit(1);
} else {
  if (mode === "renew" || mode === "renew-then-garbage") {
    const token = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
    token.token.access_token = "renewed-access";
    fs.writeFileSync(tokenFile, JSON.stringify(token));
  }
  process.stdout.write(
    mode === "garbage" || mode === "renew-then-garbage" ? "this is not json" : process.env.FAKE_AGY_OUTPUT,
  );
}
`;

const tokenOf = (email: string, accessToken = `access-${email}`) =>
  JSON.stringify({
    token: {
      access_token: accessToken,
      refresh_token: `refresh-${email}`,
      expiry: "2099-01-01T00:00:00Z",
    },
    id_token_email: email,
  });

interface AgyLogEntry {
  readonly argv: ReadonlyArray<string>;
  readonly home: string;
  readonly cwd: string;
  readonly pid: number;
  readonly geminiHome: string;
  readonly fileStorage?: string;
  readonly autoUpdate?: string;
  readonly proxy?: string;
  readonly noProxy?: string;
  readonly environmentKeys: ReadonlyArray<string>;
  readonly token: string;
  readonly tokenMode: string;
}

const runnerHarness = Effect.fn("AntigravityUsageReadTest.runnerHarness")(function* (
  options: {
    readonly mode?:
      | "hang"
      | "fail"
      | "garbage"
      | "renew"
      | "renew-then-garbage"
      | "sign-in"
      | "sign-in-stderr"
      | "sign-in-then-offline"
      | "revoked"
      | "offline"
      | "no-usage-subcommand";
    /** The version the installation knows for the executable, as it does for a managed one. */
    readonly version?: string | null;
    /** What an executable that has no version of its own says when it is asked. */
    readonly asked?: string | null;
    readonly networkProxy?: string;
    readonly timeout?: Duration.Duration;
    readonly environment?: NodeJS.ProcessEnv;
    readonly fileSystem?: (fs: FileSystem.FileSystem) => FileSystem.FileSystem;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const agy = path.join(root, "agy");
  const log = path.join(root, "agy.log");
  const tempRoot = path.join(root, "tmp");
  yield* fs.writeFileString(agy, FAKE_AGY, { mode: 0o755 });
  yield* fs.chmod(agy, 0o755);
  // The runner's environment is an allow list, so the fake learns its log and mode another way.
  yield* fs.writeFileString(
    agy,
    FAKE_AGY.replaceAll("process.env.FAKE_AGY_LOG", JSON.stringify(log))
      .replaceAll("process.env.FAKE_AGY_OUTPUT", JSON.stringify(REAL_JSON))
      .replaceAll("process.env.FAKE_AGY_MODE", JSON.stringify(options.mode ?? "answer")),
  );
  // Hands the test agy's own process (not the browser helper) as soon as it has been started.
  const base = yield* ChildProcessSpawner.ChildProcessSpawner;
  const agyStarted = yield* Deferred.make<ChildProcessSpawner.ChildProcessHandle>();
  const spawner = ChildProcessSpawner.make((command) =>
    base
      .spawn(command)
      .pipe(
        Effect.tap((handle) =>
          command._tag === "StandardCommand" && command.command === agy
            ? Deferred.succeed(agyStarted, handle)
            : Effect.void,
        ),
      ),
  );
  const realHome = (yield* HostProcess.Environment).HOME;
  const versionQuestions: Array<{ readonly launch: boolean; readonly retry?: boolean }> = [];
  const run = yield* makeAntigravityUsageRunner({
    acquireExecutable: Effect.succeed({
      executablePath: agy,
      source: "override",
      managedVersionDirectory: null,
      version: options.version === undefined ? "1.5.21" : options.version,
    }),
    versionOf: (executable, question) =>
      Effect.sync(() => {
        versionQuestions.push(question);
        return executable.version ?? options.asked ?? null;
      }),
    baseEnv: { ...(yield* HostProcess.Environment), ...options.environment },
    auth: {
      authMethod: "oauth-personal",
      apiKey: "",
      gcpProject: "",
      gcpLocation: "",
      ...(options.networkProxy === undefined ? {} : { networkProxy: options.networkProxy }),
    },
    tempRoot,
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(FileSystem.FileSystem, options.fileSystem?.(fs) ?? fs),
  );
  const runs = Effect.gen(function* () {
    if (!(yield* fs.exists(log))) return [] as ReadonlyArray<AgyLogEntry>;
    return (yield* fs.readFileString(log))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AgyLogEntry);
  });
  const leftovers = fs
    .readDirectory(tempRoot)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  return { run, runs, leftovers, agyStarted, realHome, tempRoot, root, versionQuestions };
});

describe("running agy for /usage", () => {
  it.live(
    "runs `agy --output-format json -p /usage` in a private home holding only the sign-in",
    () =>
      Effect.gen(function* () {
        const { run, runs, leftovers, realHome } = yield* runnerHarness();
        const sign = tokenOf("a@example.com");
        const result = yield* run(sign);
        expect(result._tag).toBe("Read");
        const [entry, ...more] = yield* runs;
        expect(more).toEqual([]);
        // `-p` takes the prompt after it, so it is last.
        expect(entry!.argv).toEqual(["--output-format", "json", "-p", "/usage"]);
        expect(entry!.token).toBe(sign);
        expect(entry!.tokenMode).toBe("600");
        expect(entry!.home).not.toBe(realHome);
        expect(entry!.cwd.endsWith(entry!.home.split("/").pop()!)).toBe(true);
        expect(entry!.geminiHome).toBe(`${entry!.home}/.gemini`);
        // The environment every agy gets, on top of the allow list.
        expect(entry!.fileStorage).toBe("1");
        expect(entry!.autoUpdate).toBe("true");
        expect(entry!.proxy).toBeUndefined();
        // Gone when it is over.
        expect(yield* leftovers).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live(
    "reads the windows, with a fingerprint of the account that does not change on renewal",
    () =>
      Effect.gen(function* () {
        const { run } = yield* runnerHarness();
        const first = yield* run(tokenOf("a@example.com"));
        const renewed = yield* run(tokenOf("a@example.com", "another-access-token"));
        const other = yield* run(tokenOf("b@example.com"));
        if (first._tag !== "Read" || renewed._tag !== "Read" || other._tag !== "Read") {
          return expect.fail("every run reads");
        }
        expect(first.limits.windows).toHaveLength(4);
        expect(first.limits.unavailable).toBeUndefined();
        expect(first.limits.credentialFingerprint).toBeDefined();
        expect(renewed.limits.credentialFingerprint).toBe(first.limits.credentialFingerprint);
        expect(other.limits.credentialFingerprint).not.toBe(first.limits.credentialFingerprint);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("asks agy 1.5.22 and newer with `agy usage --json`, and older ones in print mode", () =>
    Effect.gen(function* () {
      const newer = yield* runnerHarness({ version: "1.5.22" });
      const older = yield* runnerHarness({ version: "1.5.21" });
      const fromNewer = yield* newer.run(tokenOf("a@example.com"));
      const fromOlder = yield* older.run(tokenOf("a@example.com"));
      expect((yield* newer.runs).map((entry) => entry.argv)).toEqual([["usage", "--json"]]);
      expect((yield* older.runs).map((entry) => entry.argv)).toEqual([
        ["--output-format", "json", "-p", "/usage"],
      ]);
      // The same answer reads to the same windows either way.
      if (fromNewer._tag !== "Read" || fromOlder._tag !== "Read") {
        return expect.fail("both runs read");
      }
      expect(fromNewer.limits.windows).toHaveLength(4);
      expect(fromNewer.limits.windows).toEqual(fromOlder.limits.windows);
      // The private home is the same either way.
      expect(yield* newer.leftovers).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("falls back to print mode when an agy of a newer version has no `usage` subcommand", () =>
    Effect.gen(function* () {
      const { run, runs } = yield* runnerHarness({
        version: "1.5.22",
        mode: "no-usage-subcommand",
      });
      const result = yield* run(tokenOf("a@example.com"));
      expect(result._tag).toBe("Read");
      expect((yield* runs).map((entry) => entry.argv)).toEqual([
        ["usage", "--json"],
        ["--output-format", "json", "-p", "/usage"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("puts the instance's proxy in agy's environment", () =>
    Effect.gen(function* () {
      const { run, runs } = yield* runnerHarness({ networkProxy: "http://127.0.0.1:7890" });
      yield* run(tokenOf("a@example.com"));
      expect((yield* runs)[0]).toMatchObject({
        proxy: "http://127.0.0.1:7890/",
        noProxy: "localhost,127.0.0.1,::1",
      });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("hands agy only an allow list of the server's variables, never the XDG directories", () =>
    Effect.gen(function* () {
      const { run, runs } = yield* runnerHarness({
        environment: {
          XDG_CONFIG_HOME: "/somewhere/real",
          XDG_DATA_HOME: "/somewhere/real",
          XDG_CACHE_HOME: "/somewhere/real",
          XDG_STATE_HOME: "/somewhere/real",
          SERVER_SECRET: "not for agy",
          LANG: "zh_CN.UTF-8",
          SSL_CERT_FILE: "/etc/ssl/own.pem",
          https_proxy: "http://machine-proxy:3128",
        },
      });
      expect((yield* run(tokenOf("a@example.com")))._tag).toBe("Read");
      const keys = (yield* runs)[0]!.environmentKeys.filter(
        (key) => key !== "__CF_USER_TEXT_ENCODING",
      );
      expect(keys.filter((key) => key.startsWith("XDG_"))).toEqual([]);
      expect(keys).not.toContain("SERVER_SECRET");
      expect(keys).not.toContain("USER");
      const allowed =
        /^(PATH|LANG|LANGUAGE|LC_\w+|TZ|SSL_CERT_FILE|SSL_CERT_DIR|NIX_SSL_CERT_FILE|(HTTPS?|ALL|NO)_PROXY|(https?|all|no)_proxy|HOME|USERPROFILE|GEMINI_HOME|AGY_ACP_FORCE_FILE_STORAGE|AGY_CLI_FORCE_FILE_TOKEN_STORAGE|AGY_CLI_DISABLE_AUTO_UPDATE|SSH_CONNECTION|BROWSER|PYTHONUNBUFFERED|ELECTRON_RUN_AS_NODE|TMPDIR)$/;
      expect(keys.filter((key) => !allowed.test(key))).toEqual([]);
      expect(keys).toEqual(
        expect.arrayContaining(["PATH", "LANG", "SSL_CERT_FILE", "https_proxy"]),
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("returns the sign-in as agy left it, so a renewal is not lost", () =>
    Effect.gen(function* () {
      const renewing = yield* runnerHarness({ mode: "renew" });
      const sign = tokenOf("a@example.com");
      const result = yield* renewing.run(sign);
      if (result._tag !== "Read") return expect.fail("read");
      expect(JSON.parse(result.token).token.access_token).toBe("renewed-access");
      expect(JSON.parse(result.token).id_token_email).toBe("a@example.com");

      // A renewal is kept even when the read itself came to nothing.
      const failing = yield* runnerHarness({ mode: "renew-then-garbage" });
      const lost = yield* failing.run(sign);
      expect(lost).toMatchObject({ _tag: "Renewed", reason: "failed" });
      if (lost._tag === "Renewed") {
        expect(JSON.parse(lost.token).token.access_token).toBe("renewed-access");
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  describe("however the run ends, the private home is deleted", () => {
    it.live.each([
      { mode: "fail", ending: "exits with an error" },
      { mode: "garbage", ending: "prints something else" },
    ] as const)("after agy $ending", ({ mode }) =>
      Effect.gen(function* () {
        const { run, runs, leftovers } = yield* runnerHarness({ mode });
        const result = yield* run(tokenOf("a@example.com"));
        expect(result).toMatchObject({ _tag: "Failed", reason: "failed" });
        expect((yield* runs).length).toBe(1);
        expect(yield* leftovers).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("even when the directory will not go: the sign-in is removed on its own", () =>
      Effect.gen(function* () {
        const { run, leftovers, tempRoot } = yield* runnerHarness({
          fileSystem: (fs) =>
            FileSystem.FileSystem.of({
              ...fs,
              // As Windows refuses while a process still holds a file in the home.
              remove: (target, options) =>
                /[\\/]usage-[^\\/]*$/.test(target)
                  ? Effect.fail(
                      PlatformError.systemError({
                        _tag: "PermissionDenied",
                        module: "FileSystem",
                        method: "remove",
                      }),
                    )
                  : fs.remove(target, options),
            }),
        });
        expect((yield* run(tokenOf("a@example.com")))._tag).toBe("Read");
        const fs = yield* FileSystem.FileSystem;
        const [home] = yield* leftovers;
        expect(
          yield* fs.exists(`${tempRoot}/${home}/.gemini/antigravity-cli/antigravity-oauth-token`),
        ).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("after a timeout, which also stops agy", () =>
      Effect.gen(function* () {
        const { run, leftovers, agyStarted } = yield* runnerHarness({
          mode: "hang",
          timeout: Duration.millis(300),
        });
        const result = yield* run(tokenOf("a@example.com"));
        expect(result).toMatchObject({ _tag: "Failed", reason: "timeout" });
        expect(yield* (yield* Deferred.await(agyStarted)).isRunning).toBe(false);
        expect(yield* leftovers).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("after the read is interrupted, which also stops agy", () =>
      Effect.gen(function* () {
        const { run, leftovers, agyStarted } = yield* runnerHarness({ mode: "hang" });
        const fiber = yield* Effect.forkChild(run(tokenOf("a@example.com")));
        const handle = yield* Deferred.await(agyStarted);
        expect(yield* handle.isRunning).toBe(true);
        yield* Fiber.interrupt(fiber);
        expect(yield* handle.isRunning).toBe(false);
        expect(yield* leftovers).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  describe("an agy that would bill /usage as a prompt never sees a sign-in", () => {
    it.live("when it is older than 1.1.11", () =>
      Effect.gen(function* () {
        const { run, runs, leftovers } = yield* runnerHarness({ version: "1.1.10" });
        expect(yield* run(tokenOf("a@example.com"))).toEqual({
          _tag: "Failed",
          reason: "unavailable",
          notice: "antigravityNeedsNewerAgy",
        });
        expect(yield* runs).toEqual([]);
        expect(yield* leftovers).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("unless an agy without a version of its own says a new enough one when asked", () =>
      Effect.gen(function* () {
        const unknown = yield* runnerHarness({ version: null });
        expect(yield* unknown.run(tokenOf("a@example.com"))).toEqual({
          _tag: "Failed",
          reason: "unavailable",
          notice: "antigravityVersionUnknown",
        });
        expect(yield* unknown.runs).toEqual([]);
        expect(yield* unknown.leftovers).toEqual([]);

        const learned = yield* runnerHarness({ version: null, asked: "1.5.21" });
        expect((yield* learned.run(tokenOf("a@example.com")))._tag).toBe("Read");
        // The read may start agy to ask; only a refresh asks again one that would not answer.
        expect(learned.versionQuestions).toEqual([{ launch: true, retry: false }]);
        yield* learned.run(tokenOf("a@example.com"), { retryVersion: true });
        expect(learned.versionQuestions[1]).toEqual({ launch: true, retry: true });
        const old = yield* runnerHarness({ version: null, asked: "1.1.0" });
        expect((yield* old.run(tokenOf("a@example.com")))._tag).toBe("Failed");
        expect(yield* old.runs).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("when the executable cannot be found", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const run = yield* makeAntigravityUsageRunner({
          acquireExecutable: Effect.fail({ detail: "no agy" }),
          versionOf: () => Effect.succeed("1.5.21"),
          baseEnv: {},
          auth: { authMethod: "oauth-personal", apiKey: "", gcpProject: "", gcpLocation: "" },
          tempRoot: `${root}/tmp`,
        });
        expect(yield* run(tokenOf("a@example.com"))).toEqual({
          _tag: "Failed",
          reason: "unavailable",
        });
        expect(yield* fs.exists(`${root}/tmp`)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );
  });

  describe("a sign-in that no longer works", () => {
    it.live.each([
      { mode: "sign-in", ending: "asks to sign in and waits, on stdout" },
      { mode: "sign-in-stderr", ending: "asks to sign in and waits, on stderr" },
      { mode: "revoked", ending: "reports Google's invalid_grant" },
    ] as const)("is told apart when agy $ending", ({ mode }) =>
      Effect.gen(function* () {
        // Far longer than the test may take: the prompt itself ends the read.
        const { run, leftovers, agyStarted } = yield* runnerHarness({
          mode,
          timeout: Duration.minutes(5),
        });
        expect(yield* run(tokenOf("a@example.com"))).toEqual({
          _tag: "Failed",
          reason: "expired",
          notice: "antigravitySignInRequired",
        });
        expect(yield* (yield* Deferred.await(agyStarted)).isRunning).toBe(false);
        expect(yield* leftovers).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("is not claimed when the network is what kept agy from signing in", () =>
      Effect.gen(function* () {
        const { run } = yield* runnerHarness({ mode: "offline" });
        expect(yield* run(tokenOf("a@example.com"))).toMatchObject({
          _tag: "Failed",
          reason: "failed",
        });
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("is not claimed when the network error comes after the prompt", () =>
      Effect.gen(function* () {
        const { run } = yield* runnerHarness({ mode: "sign-in-then-offline" });
        expect(yield* run(tokenOf("a@example.com"))).toMatchObject({
          _tag: "Failed",
          reason: "failed",
        });
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it("reads Google's refusal as a dead sign-in even beside network noise", () => {
      expect(antigravityOutputNeedsSignIn('dial tcp: refused\noauth2: "invalid_grant"')).toBe(true);
      expect(antigravityOutputNeedsSignIn("authentication failed: context deadline exceeded")).toBe(
        false,
      );
      expect(antigravityOutputNeedsSignIn(REAL_JSON)).toBe(false);
    });
  });
});

describe("reading the account in use", () => {
  const reading = (usedPercent: number) =>
    ({
      checkedAt: "2026-12-01T15:00:00.000Z",
      windows: [{ id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", usedPercent }],
    }) as const;

  const harness = Effect.fn("AntigravityUsageReadTest.currentHarness")(function* (
    options: {
      readonly sharedLogin?: boolean;
      readonly signedIn?: string | null;
      readonly outcome?: (count: number, token: string) => AntigravityUsageRun | "rewrite";
    } = {},
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const profile = yield* fs.makeTempDirectoryScoped();
    const signInPath = path.join(profile, "antigravity-acp", "antigravity-oauth-token");
    yield* fs.makeDirectory(path.dirname(signInPath), { recursive: true });
    const signedIn = options.signedIn === undefined ? tokenOf("a@example.com") : options.signedIn;
    if (signedIn !== null) yield* fs.writeFileString(signInPath, signedIn);
    const runs: Array<string> = [];
    const usage = yield* makeAntigravityCurrentUsage({
      profileDirectory: profile,
      authMethod: "oauth-personal",
      sharedLogin: options.sharedLogin ?? false,
      run: (token) =>
        Effect.gen(function* () {
          runs.push(token);
          const outcome = options.outcome?.(runs.length, token) ?? {
            _tag: "Read" as const,
            token,
            limits: reading(runs.length),
          };
          if (outcome === "rewrite") {
            // The agent running meanwhile renewed the sign-in itself.
            yield* fs
              .writeFileString(signInPath, tokenOf("a@example.com", "renewed-by-session"))
              .pipe(Effect.orDie);
            return {
              _tag: "Read",
              token: tokenOf("a@example.com", "renewed-by-us"),
              limits: reading(1),
            };
          }
          return outcome;
        }),
    });
    return { usage, runs, signInPath, read: fs.readFileString(signInPath) };
  });

  it.effect("starts agy once and answers from that for ten minutes, unless forced", () =>
    Effect.gen(function* () {
      const { usage, runs } = yield* harness();
      const first = yield* usage.probe({ force: false });
      expect(first.windows[0]?.usedPercent).toBe(1);
      expect(yield* usage.probe({ force: false })).toBe(first);
      yield* TestClock.adjust(ANTIGRAVITY_USAGE_REUSE_MS - 1);
      expect(yield* usage.probe({ force: false })).toBe(first);
      expect(runs).toHaveLength(1);
      // A manual refresh reads again whatever is remembered, and that reading is the new one.
      const forced = yield* usage.probe({ force: true });
      expect(forced.windows[0]?.usedPercent).toBe(2);
      expect(runs).toHaveLength(2);
      expect(yield* usage.probe({ force: false })).toBe(forced);
      yield* TestClock.adjust(ANTIGRAVITY_USAGE_REUSE_MS);
      expect((yield* usage.probe({ force: false })).windows[0]?.usedPercent).toBe(3);
      expect(runs).toHaveLength(3);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("forgets what it read when told to, and when another account is in use", () =>
    Effect.gen(function* () {
      const { usage, runs, signInPath } = yield* harness();
      const fs = yield* FileSystem.FileSystem;
      yield* usage.probe({ force: false });
      yield* usage.clear;
      yield* usage.probe({ force: false });
      expect(runs).toHaveLength(2);
      yield* fs.writeFileString(signInPath, tokenOf("b@example.com"));
      yield* usage.probe({ force: false });
      expect(runs).toHaveLength(3);
      expect(antigravityTokenAccount(runs[2]!)).toBe(
        antigravityTokenAccount(tokenOf("b@example.com")),
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect(
    "reuses a failed reading as long as a good one, and one that never reached agy not at all",
    () =>
      Effect.gen(function* () {
        const { usage, runs } = yield* harness({
          outcome: (count) =>
            count === 1
              ? { _tag: "Failed", reason: "failed", notice: "antigravityReadFailed" }
              : count === 2
                ? { _tag: "Failed", reason: "unavailable", notice: "antigravityNeedsNewerAgy" }
                : { _tag: "Failed", reason: "failed" },
        });
        const failed = yield* usage.probe({ force: false });
        expect(failed.unavailable).toEqual({
          reason: "probeFailed",
          code: "antigravityReadFailed",
          message: "Could not read Antigravity limits. Refresh to try again.",
        });
        // Nothing was asked of the account: the health check neither signs it in nor out.
        expect(isAntigravityInconclusiveReading(failed)).toBe(true);
        yield* TestClock.adjust(ANTIGRAVITY_USAGE_REUSE_MS - 1);
        expect(yield* usage.probe({ force: false })).toBe(failed);
        expect(runs).toHaveLength(1);
        yield* TestClock.adjust(1);
        const never = yield* usage.probe({ force: false });
        expect(never.unavailable?.code).toBe("antigravityNeedsNewerAgy");
        yield* usage.probe({ force: false });
        expect(runs).toHaveLength(3);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("clears the numbers of a sign-in agy says is dead, and says to sign in again", () =>
    Effect.gen(function* () {
      const { usage } = yield* harness({
        outcome: () => ({ _tag: "Failed", reason: "expired", notice: "antigravitySignInRequired" }),
      });
      const reading = yield* usage.probe({ force: false });
      expect(reading).toMatchObject({
        windows: [],
        signInRequired: true,
        unavailable: { reason: "unsupported", code: "antigravitySignInRequired" },
      });
      expect(isAntigravityInconclusiveReading(reading)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("says why there is nothing to read, without starting agy", () =>
    Effect.gen(function* () {
      const shared = yield* harness({ sharedLogin: true });
      const sharedReading = yield* shared.usage.probe({ force: true });
      expect(sharedReading.unavailable).toMatchObject({
        reason: "unsupported",
        code: "antigravityCliLoginUnreadable",
      });
      expect(sharedReading.unavailable?.message).toContain("agy CLI");

      const signedOut = yield* harness({ signedIn: null });
      const signedOutReading = yield* signedOut.usage.probe({ force: true });
      expect(signedOutReading.unavailable).toMatchObject({
        reason: "unsupported",
        code: "antigravitySignedOut",
        message: "Sign in with Google to see Antigravity limits.",
      });
      expect(shared.runs).toEqual([]);
      expect(signedOut.runs).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("keeps a renewed sign-in only while the file still holds what was copied", () =>
    Effect.gen(function* () {
      const sign = tokenOf("a@example.com");
      const renewed = tokenOf("a@example.com", "renewed-by-agy");
      const plain = yield* harness({
        signedIn: sign,
        outcome: () => ({ _tag: "Read", token: renewed, limits: reading(5) }),
      });
      yield* plain.usage.probe({ force: false });
      expect(yield* plain.read).toBe(renewed);

      // A running agent renewed it meanwhile: its newer one stays.
      const raced = yield* harness({ signedIn: sign, outcome: () => "rewrite" });
      yield* raced.usage.probe({ force: false });
      expect(JSON.parse(yield* raced.read).token.access_token).toBe("renewed-by-session");

      // A failed read that renewed the sign-in still keeps the renewal.
      const failedButRenewed = yield* harness({
        signedIn: sign,
        outcome: () => ({ _tag: "Renewed", token: renewed, reason: "failed" }),
      });
      yield* failedButRenewed.usage.probe({ force: false });
      expect(yield* failedButRenewed.read).toBe(renewed);

      const failed = yield* harness({
        signedIn: sign,
        outcome: () => ({ _tag: "Failed", reason: "failed" }),
      });
      yield* failed.usage.probe({ force: false });
      expect(yield* failed.read).toBe(sign);

      // Whatever else agy left in its copy never replaces the sign-in in use.
      for (const token of [tokenOf("b@example.com", "renewed-by-agy"), "{}", "half a file"]) {
        const other = yield* harness({
          signedIn: sign,
          outcome: () => ({ _tag: "Read", token, limits: reading(5) }),
        });
        yield* other.usage.probe({ force: false });
        expect(yield* other.read).toBe(sign);
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});

describe("what T3 sends to Google for limits", () => {
  it.effect("is nothing: no module of the Antigravity provider names a Google quota endpoint", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* path.fromFileUrl(new URL(".", import.meta.url));
      const sources = (yield* fs.readDirectory(directory)).filter(
        (name) => /^antigravity.*\.ts$/iu.test(name) && !name.endsWith(".test.ts"),
      );
      expect(sources).toContain("antigravityUsageRead.ts");
      const endpoints =
        /cloudcode-pa|retrieveUserQuota|loadCodeAssist|fetchAvailableModels|antigravity\/hub|oauth2\.googleapis\.com|oauth2\/v2\/userinfo/u;
      // The installation does fetch Google's release manifest; reading limits never uses HTTP.
      const noHttp = new Set(["antigravityUsageRead.ts", "antigravityAccountRefresh.ts"]);
      const offenders: Array<string> = [];
      for (const name of sources) {
        const text = yield* fs.readFileString(path.join(directory, name));
        if (endpoints.test(text) || (noHttp.has(name) && /HttpClient|fetch\(/u.test(text))) {
          offenders.push(name);
        }
      }
      expect(offenders).toEqual([]);
    }).pipe(Effect.provide(layer)),
  );
});
