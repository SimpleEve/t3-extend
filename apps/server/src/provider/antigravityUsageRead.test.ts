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
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import {
  ANTIGRAVITY_USAGE_MIN_VERSION,
  ANTIGRAVITY_USAGE_REUSE_MS,
  antigravityTokenAccount,
  antigravityUsageVersionSupported,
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
  token: fs.readFileSync(tokenFile, "utf8"),
  tokenMode: (fs.statSync(tokenFile).mode & 0o777).toString(8),
});
const mode = process.env.FAKE_AGY_MODE;
if (mode === "hang") {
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
  readonly token: string;
  readonly tokenMode: string;
}

const runnerHarness = Effect.fn("AntigravityUsageReadTest.runnerHarness")(function* (
  options: {
    readonly mode?: "hang" | "fail" | "garbage" | "renew" | "renew-then-garbage";
    readonly version?: string | null;
    readonly knownVersion?: string | null;
    readonly networkProxy?: string;
    readonly timeout?: Duration.Duration;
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
  const run = yield* makeAntigravityUsageRunner({
    acquireExecutable: Effect.succeed({
      executablePath: agy,
      version: options.version === undefined ? "1.5.21" : options.version,
    }),
    knownVersion: Effect.succeed(options.knownVersion ?? null),
    baseEnv: {
      ...(yield* HostProcess.Environment),
      FAKE_AGY_LOG: log,
      FAKE_AGY_OUTPUT: REAL_JSON,
      ...(options.mode === undefined ? {} : { FAKE_AGY_MODE: options.mode }),
    },
    auth: {
      authMethod: "oauth-personal",
      apiKey: "",
      gcpProject: "",
      gcpLocation: "",
      ...(options.networkProxy === undefined ? {} : { networkProxy: options.networkProxy }),
    },
    userHome: path.join(root, "user-home"),
    tempRoot,
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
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
  return { run, runs, leftovers, agyStarted, realHome, tempRoot, root };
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
        // The same environment as any agy T3 starts.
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
    it.live("when it says it is older than 1.1.11", () =>
      Effect.gen(function* () {
        const { run, runs, leftovers } = yield* runnerHarness({ version: "1.1.10" });
        const result = yield* run(tokenOf("a@example.com"));
        expect(result).toMatchObject({ _tag: "Failed", reason: "unavailable" });
        expect(result._tag === "Failed" && result.message).toContain("1.1.11");
        expect(yield* runs).toEqual([]);
        expect(yield* leftovers).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(layer)),
    );

    it.live("when it has not said what it is, unless the instance learned it from a session", () =>
      Effect.gen(function* () {
        const unknown = yield* runnerHarness({ version: null });
        const refused = yield* unknown.run(tokenOf("a@example.com"));
        expect(refused).toMatchObject({ _tag: "Failed", reason: "unavailable" });
        expect(yield* unknown.runs).toEqual([]);
        expect(yield* unknown.leftovers).toEqual([]);

        const learned = yield* runnerHarness({ version: null, knownVersion: "1.5.21" });
        expect((yield* learned.run(tokenOf("a@example.com")))._tag).toBe("Read");
        const old = yield* runnerHarness({ version: null, knownVersion: "1.1.0" });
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
          baseEnv: {},
          auth: { authMethod: "oauth-personal", apiKey: "", gcpProject: "", gcpLocation: "" },
          userHome: root,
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
    "keeps a failed reading for five minutes only, and one that never reached agy not at all",
    () =>
      Effect.gen(function* () {
        const { usage, runs } = yield* harness({
          outcome: (count) =>
            count === 1
              ? { _tag: "Failed", reason: "failed", message: "Could not read Antigravity limits." }
              : count === 2
                ? { _tag: "Failed", reason: "unavailable", message: "needs a newer agy" }
                : { _tag: "Failed", reason: "failed" },
        });
        const failed = yield* usage.probe({ force: false });
        expect(failed.unavailable).toEqual({
          reason: "probeFailed",
          message: "Could not read Antigravity limits.",
        });
        // Nothing was asked of the account: the health check neither signs it in nor out.
        expect(isAntigravityInconclusiveReading(failed)).toBe(true);
        expect(yield* usage.probe({ force: false })).toBe(failed);
        yield* TestClock.adjust(5 * MINUTE - 1);
        expect(yield* usage.probe({ force: false })).toBe(failed);
        expect(runs).toHaveLength(1);
        yield* TestClock.adjust(1);
        const never = yield* usage.probe({ force: false });
        expect(never.unavailable?.message).toBe("needs a newer agy");
        yield* usage.probe({ force: false });
        expect(runs).toHaveLength(3);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("says why there is nothing to read, without starting agy", () =>
    Effect.gen(function* () {
      const shared = yield* harness({ sharedLogin: true });
      const sharedReading = yield* shared.usage.probe({ force: true });
      expect(sharedReading.unavailable).toMatchObject({ reason: "unsupported" });
      expect(sharedReading.unavailable?.message).toContain("agy CLI");

      const signedOut = yield* harness({ signedIn: null });
      const signedOutReading = yield* signedOut.usage.probe({ force: true });
      expect(signedOutReading.unavailable).toMatchObject({
        reason: "unsupported",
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
