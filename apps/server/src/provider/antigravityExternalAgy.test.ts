import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ProviderDriverKind, type ProviderInstallState } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import {
  AntigravityInstallationError,
  type AntigravityExecutable,
} from "./AntigravityInstallation.ts";
import {
  makeAntigravityExternalAgy,
  type AntigravityInstallationReader,
} from "./antigravityExternalAgy.ts";

const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

const idle: ProviderInstallState = {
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

/** An installation whose manifest check marks itself done before it has the answer, as the real one. */
const fakeInstallation = (options: {
  readonly executable: () => AntigravityExecutable | null;
  readonly latest?: string | null;
  readonly manifest?: Effect.Effect<void>;
}) => {
  let checked = false;
  let version: string | null = null;
  let checks = 0;
  const installation: AntigravityInstallationReader = {
    resolve: () =>
      Effect.suspend(() => {
        const executable = options.executable();
        return executable === null
          ? Effect.fail(
              new AntigravityInstallationError({ operation: "resolve", detail: "missing" }),
            )
          : Effect.succeed(executable);
      }),
    checkForUpdate: Effect.suspend(() => {
      if (checked) return Effect.void;
      checked = true;
      checks++;
      return (options.manifest ?? Effect.void).pipe(
        Effect.andThen(
          Effect.sync(() => {
            version = options.latest === undefined ? "1.5.21" : options.latest;
          }),
        ),
      );
    }),
    state: Effect.sync(() => ({ ...idle, version })),
  };
  return { installation, checks: () => checks };
};

const harness = Effect.fn("AntigravityExternalAgyTest.harness")(function* (
  options: {
    readonly updateChecks?: boolean;
    readonly manifest?: Effect.Effect<void>;
    readonly read?: Effect.Effect<string | null>;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-external-test-" });
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, "external cli", { mode: 0o755 });
  const selected: { value: AntigravityExecutable | null } = {
    value: { executablePath, source: "override", version: null, managedVersionDirectory: null },
  };
  const fake = fakeInstallation({
    executable: () => selected.value,
    ...(options.manifest === undefined ? {} : { manifest: options.manifest }),
  });
  const reads: Array<string> = [];
  const reported: { value: string | null } = { value: "1.5.16" };
  const make = makeAntigravityExternalAgy({
    installation: fake.installation,
    binaryPath: executablePath,
    environment: {},
    updateChecksEnabled: Effect.succeed(options.updateChecks ?? true),
    readVersion: (executable) =>
      Effect.sync(() => {
        reads.push(executable.executablePath);
      }).pipe(Effect.andThen(options.read ?? Effect.sync(() => reported.value))),
  });
  return { agy: yield* make, make, fake, selected, reads, reported, executablePath, root };
});

describe("the version of an agy T3 did not install", () => {
  it.effect("is asked once per file, again after an upgrade in place or a retry", () =>
    Effect.gen(function* () {
      const { agy, make, selected, reads, reported, executablePath } = yield* harness();
      const fs = yield* FileSystem.FileSystem;
      const executable = selected.value!;
      // Without leave to start it, nothing is known.
      expect(yield* agy.version(executable, { launch: false })).toBeNull();
      expect(reads).toEqual([]);
      expect(yield* agy.version(executable, { launch: true })).toBe("1.5.16");
      // Another instance of the same server shares the answer.
      const other = yield* make;
      expect(yield* other.version(executable, { launch: true })).toBe("1.5.16");
      expect(reads).toHaveLength(1);
      // A session's own handshake replaces it, with no launch.
      yield* agy.rememberVersion(executable, "1.5.17");
      expect(yield* agy.version(executable, { launch: false })).toBe("1.5.17");

      // A file replaced in place is asked again.
      yield* fs.writeFileString(executablePath, "external cli, newer build", { mode: 0o755 });
      reported.value = null;
      expect(yield* agy.version(executable, { launch: true })).toBeNull();
      expect(reads).toHaveLength(2);
      // One that would not answer is left for an hour, unless a refresh asks again.
      reported.value = "1.5.18";
      expect(yield* agy.version(executable, { launch: true })).toBeNull();
      expect(reads).toHaveLength(2);
      expect(yield* agy.version(executable, { launch: true, retry: true })).toBe("1.5.18");
      reported.value = null;
      yield* fs.writeFileString(executablePath, "external cli, a third and longer build");
      expect(yield* agy.version(executable, { launch: true })).toBeNull();
      yield* TestClock.adjust("61 minutes");
      reported.value = "1.5.19";
      expect(yield* agy.version(executable, { launch: true })).toBe("1.5.19");
      expect(reads).toHaveLength(5);
      // A runtime T3 installed says its own.
      expect(
        yield* agy.version(
          { ...executable, source: "managed", version: "1.5.12" },
          { launch: true },
        ),
      ).toBe("1.5.12");
      expect(reads).toHaveLength(5);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("is waited for by every caller of the one handshake under way", () =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<string | null>();
      const { agy, selected, reads } = yield* harness({ read: Deferred.await(answer) });
      const calls = yield* Effect.forEach(
        [{ retry: false }, { retry: true }, { retry: false }],
        (question) => Effect.forkChild(agy.version(selected.value!, { launch: true, ...question })),
      );
      yield* Effect.yieldNow;
      yield* Deferred.succeed(answer, "1.5.16");
      expect(yield* Effect.forEach(calls, Fiber.join)).toEqual(["1.5.16", "1.5.16", "1.5.16"]);
      expect(reads).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("is not asked for an update notice, which only compares what is known", () =>
    Effect.gen(function* () {
      const { agy, selected, reads, executablePath } = yield* harness();
      expect(yield* agy.externalUpdate).toEqual({
        executablePath,
        source: "override",
        version: null,
        latestVersion: "1.5.21",
      });
      expect(reads).toEqual([]);
      yield* agy.version(selected.value!, { launch: true });
      expect(yield* agy.externalUpdate).toMatchObject({ version: "1.5.16" });
      // T3's own runtime is updated by T3, and a missing executable has nothing to update.
      selected.value = { ...selected.value!, source: "managed", version: "1.5.12" };
      expect(yield* agy.externalUpdate).toBeNull();
      selected.value = null;
      expect(yield* agy.externalUpdate).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("says nothing while update checks are off, though reading limits still asks", () =>
    Effect.gen(function* () {
      const { agy, fake, selected, reads } = yield* harness({ updateChecks: false });
      expect(yield* agy.externalUpdate).toBeNull();
      expect(fake.checks()).toBe(0);
      expect(yield* agy.version(selected.value!, { launch: true })).toBe("1.5.16");
      expect(reads).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.effect("waits for the manifest another check is already fetching", () =>
    Effect.gen(function* () {
      const fetched = yield* Deferred.make<void>();
      const { agy } = yield* harness({ manifest: Deferred.await(fetched) });
      const both = yield* Effect.forEach([1, 2], () => Effect.forkChild(agy.externalUpdate));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(fetched, undefined);
      const updates = yield* Effect.forEach(both, Fiber.join);
      expect(updates.map((update) => update?.latestVersion)).toEqual(["1.5.21", "1.5.21"]);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  // A script stands in for agy: it answers initialize and records the environment it was given.
  it.live.skipIf(windowsHost)(
    "comes from an initialize handshake in a private home, through the instance's proxy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-handshake-test-" });
        const executable = path.join(root, "agy");
        yield* fs.writeFileString(
          executable,
          [
            "#!/bin/sh",
            'env > "$0.env"',
            'printf "%s" "$*" > "$0.args"',
            "IFS= read -r line",
            `id=$(printf '%s' "$line" | sed -nE 's/.*"id":("[^"]*"|[0-9]+).*/\\1/p')`,
            `printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.16"},"agentCapabilities":{"loadSession":true},"authMethods":[]}}\\n' "$id"`,
            "while IFS= read -r _; do :; done",
            "",
          ].join("\n"),
          { mode: 0o755 },
        );
        const selected: AntigravityExecutable = {
          executablePath: executable,
          source: "override",
          version: null,
          managedVersionDirectory: null,
        };
        const agy = yield* makeAntigravityExternalAgy({
          installation: fakeInstallation({ executable: () => selected }).installation,
          binaryPath: executable,
          environment: {
            ...(yield* HostProcess.Environment),
            PATH: "/usr/bin:/bin",
            XDG_CONFIG_HOME: "/somewhere/real",
            SERVER_SECRET: "not for agy",
          },
          networkProxy: "http://127.0.0.1:7890",
          updateChecksEnabled: Effect.succeed(false),
        });
        expect(yield* agy.version(selected, { launch: true })).toBe("1.5.16");
        const seen = new Map(
          (yield* fs.readFileString(`${executable}.env`)).split("\n").map((line) => {
            const at = line.indexOf("=");
            return [line.slice(0, at), line.slice(at + 1)] as const;
          }),
        );
        expect(seen.get("AGY_CLI_DISABLE_AUTO_UPDATE")).toBe("true");
        expect(seen.get("HTTPS_PROXY")).toBe("http://127.0.0.1:7890/");
        expect(seen.get("HOME")).toBe(seen.get("GEMINI_HOME"));
        expect(seen.has("XDG_CONFIG_HOME")).toBe(false);
        expect(seen.has("SERVER_SECRET")).toBe(false);
        // The handshake only: no login, and the throwaway home is gone.
        expect(yield* fs.readFileString(`${executable}.args`)).toContain("acp");
        expect(yield* fs.readFileString(`${executable}.args`)).not.toContain("--login");
        expect(yield* fs.exists(seen.get("HOME")!)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
