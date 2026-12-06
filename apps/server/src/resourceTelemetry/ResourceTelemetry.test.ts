import type {
  DesktopHostTelemetrySnapshot,
  ResourceMonitorProcessSample,
  ResourceMonitorSnapshotEvent,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Duration from "effect/Duration";

import * as DesktopTelemetryReceiver from "./DesktopTelemetryReceiver.ts";
import * as NativeTelemetryClient from "./NativeTelemetryClient.ts";
import * as ResourceAttribution from "./ResourceAttribution.ts";
import * as ResourceTelemetry from "./ResourceTelemetry.ts";

// ResourceTelemetry classifies process.pid as the server, so fixture PIDs are
// offsets from it. Fixed PIDs collide whenever the test worker is assigned one.
const SERVER_PID = process.pid;
const CODEX_PID = SERVER_PID + 1;
const ELECTRON_PID = SERVER_PID + 3;
const MONITOR_PID = SERVER_PID + 4;

function processSample(
  input: Partial<ResourceMonitorProcessSample> &
    Pick<ResourceMonitorProcessSample, "pid" | "ppid" | "startTimeMs">,
): ResourceMonitorProcessSample {
  return {
    runTimeMs: 1_000,
    name: `process-${input.pid}`,
    command: `process-${input.pid}`,
    status: "Running",
    cpuPercent: 0,
    cpuTimeMs: 0,
    residentBytes: 1_024,
    virtualBytes: 2_048,
    ioReadBytes: 0,
    ioWriteBytes: 0,
    ioSemantics: "storage",
    ...input,
  };
}

function nativeSnapshot(input: {
  readonly sequence: number;
  readonly sampledAtUnixMs: number;
  readonly childCpuTimeMs: number;
  readonly childWriteBytes: number;
  readonly externalProcesses?: ResourceMonitorSnapshotEvent["externalProcesses"];
}): ResourceMonitorSnapshotEvent {
  const processes = [
    processSample({
      pid: SERVER_PID,
      ppid: 1,
      startTimeMs: 100,
      cpuTimeMs: input.sequence * 10,
    }),
    processSample({
      pid: CODEX_PID,
      ppid: SERVER_PID,
      startTimeMs: 200,
      name: "codex",
      command: "codex app-server",
      cpuTimeMs: input.childCpuTimeMs,
      ioWriteBytes: input.childWriteBytes,
    }),
    processSample({
      pid: ELECTRON_PID,
      ppid: 1,
      startTimeMs: 300,
      name: "electron",
      command: "electron",
      cpuTimeMs: input.sequence * 20,
    }),
    processSample({
      pid: MONITOR_PID,
      ppid: SERVER_PID,
      startTimeMs: 400,
      name: "t3-resource-monitor",
      command: "t3-resource-monitor",
      cpuTimeMs: input.sequence * 5,
    }),
  ];
  return {
    version: 3,
    type: "snapshot",
    sequence: input.sequence,
    sampledAtUnixMs: input.sampledAtUnixMs,
    collectionDurationMicros: 300,
    scannedProcessCount: 80,
    retainedProcessCount: processes.length,
    inaccessibleProcessCount: 1,
    ...(input.externalProcesses === undefined
      ? {}
      : { externalProcesses: input.externalProcesses }),
    processes,
  };
}

function nativeGeneration(
  snapshot: ResourceMonitorSnapshotEvent,
  generation: number,
): NativeTelemetryClient.NativeTelemetrySnapshot {
  return { generation, snapshot };
}

function desktopSnapshot(sampledAtUnixMs: number): DesktopHostTelemetrySnapshot {
  const sampledAt = DateTime.makeUnsafe(sampledAtUnixMs);
  return {
    version: 1,
    type: "desktopTelemetry",
    sequence: 1,
    sampledAtUnixMs,
    electronPid: ELECTRON_PID,
    power: {
      source: "electron-main",
      idle: "false",
      idleSeconds: 2,
      locked: "false",
      suspended: false,
      onBattery: "true",
      lowPowerMode: "unknown",
      thermalState: "fair",
      stale: false,
      updatedAt: sampledAt,
    },
    speedLimitPercent: Option.some(90),
    electronProcesses: [
      {
        pid: ELECTRON_PID,
        creationTimeMs: 300,
        type: "Browser",
        name: "electron",
        cpuPercent: 2,
        cumulativeCpuSeconds: 0.02,
        idleWakeupsPerSecond: 3,
        workingSetBytes: 4_096,
        peakWorkingSetBytes: 8_192,
      },
    ],
  };
}

describe("ResourceTelemetry", () => {
  it.effect("rejects buffered snapshots from an earlier sidecar generation", () =>
    Effect.gen(function* () {
      const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
      const stale = nativeSnapshot({
        sequence: 100,
        sampledAtUnixMs: startedAt + 1_000,
        childCpuTimeMs: 100,
        childWriteBytes: 1_000,
      });
      const current = nativeSnapshot({
        sequence: 1,
        sampledAtUnixMs: startedAt + 2_000,
        childCpuTimeMs: 200,
        childWriteBytes: 2_000,
      });
      const nativeSnapshots =
        yield* PubSub.unbounded<NativeTelemetryClient.NativeTelemetrySnapshot>();
      const layerNative = NativeTelemetryClient.layerTest({
        snapshots: Stream.fromPubSub(nativeSnapshots),
        sampleNow: Effect.never,
        health: Effect.succeed({
          status: "healthy",
          hello: Option.none(),
          lastSampleAt: Option.none(),
          lastError: Option.none(),
          restartCount: 1,
          sampleIntervalMs: 1_000,
        }),
      });
      const layerTelemetry = ResourceTelemetry.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerNative,
            DesktopTelemetryReceiver.layerTest(),
            ResourceAttribution.layer,
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
        const subscription = yield* telemetry.subscribe;
        const nextSnapshot = yield* Stream.runHead(subscription.changes).pipe(Effect.forkChild);

        yield* PubSub.publish(nativeSnapshots, nativeGeneration(stale, 0));
        yield* Effect.yieldNow;
        expect((yield* telemetry.latest).health.scannedProcessCount).toBe(0);

        yield* PubSub.publish(nativeSnapshots, nativeGeneration(current, 1));
        const received = yield* Fiber.join(nextSnapshot);

        expect(Option.isSome(received)).toBe(true);
        expect(DateTime.toEpochMillis(Option.getOrThrow(received).readAt)).toBe(
          current.sampledAtUnixMs,
        );
      }).pipe(Effect.provide(layerTelemetry));
    }),
  );
  it.effect("a background subscription reads the slow stream and leaves desktop demand alone", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const demands: boolean[] = [];
        const liveOpened = yield* Deferred.make<void>();
        const backgroundOpened = yield* Deferred.make<void>();
        const opened = (signal: Deferred.Deferred<void>) =>
          Stream.unwrap(Deferred.succeed(signal, undefined).pipe(Effect.as(Stream.never)));
        const layerNative = NativeTelemetryClient.layerTest({
          snapshots: opened(liveOpened),
          backgroundSnapshots: opened(backgroundOpened),
          sampleNow: Effect.never,
          health: Effect.succeed({
            status: "healthy",
            hello: Option.none(),
            lastSampleAt: Option.none(),
            lastError: Option.none(),
            restartCount: 0,
            sampleIntervalMs: 15_000,
          }),
        });
        const layerDesktop = DesktopTelemetryReceiver.layerTest({
          setDiagnosticsDemand: (enabled) => Effect.sync(() => void demands.push(enabled)),
        });
        const layerAttribution = Layer.succeed(
          ResourceAttribution.ResourceAttribution,
          ResourceAttribution.ResourceAttribution.of({
            record: () => Effect.void,
            snapshot: DateTime.now.pipe(Effect.map((readAt) => ({ readAt, entries: [] }))),
          }),
        );
        const layerTelemetry = ResourceTelemetry.layer.pipe(
          Layer.provide(Layer.mergeAll(layerNative, layerDesktop, layerAttribution)),
        );

        yield* Effect.gen(function* () {
          const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* telemetry.subscribeBackground;
              yield* Deferred.await(backgroundOpened);
              expect(demands).toEqual([]);
            }),
          );
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* telemetry.subscribe;
              yield* Deferred.await(liveOpened);
              expect(demands).toEqual([true]);
            }),
          );
          expect(demands).toEqual([true, false]);
        }).pipe(Effect.provide(layerTelemetry));
      }),
    ),
  );

  it.effect(
    "a background subscriber that comes back within the interval does not sample again",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
          const sampleCalls = yield* Ref.make(0);
          const sample = nativeSnapshot({
            sequence: 1,
            sampledAtUnixMs: startedAt,
            childCpuTimeMs: 100,
            childWriteBytes: 1_000,
          });
          const layerNative = NativeTelemetryClient.layerTest({
            backgroundSnapshots: Stream.never,
            sampleNow: Ref.update(sampleCalls, (count) => count + 1).pipe(
              Effect.as(nativeGeneration(sample, 0)),
            ),
            backgroundSampleIntervalMs: Effect.succeed(15_000),
            health: Effect.succeed({
              status: "healthy",
              hello: Option.none(),
              lastSampleAt: Option.none(),
              lastError: Option.none(),
              restartCount: 0,
              sampleIntervalMs: 15_000,
            }),
          });
          const layerTelemetry = ResourceTelemetry.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                layerNative,
                DesktopTelemetryReceiver.layerTest(),
                ResourceAttribution.layer,
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
            // The forked sample runs on the first yield after the subscription is acquired.
            const subscribeInBackground = Effect.scoped(
              telemetry.subscribeBackground.pipe(Effect.andThen(Effect.yieldNow)),
            );

            yield* subscribeInBackground;
            expect(yield* Ref.get(sampleCalls)).toBe(1);

            yield* TestClock.adjust(Duration.seconds(5));
            yield* subscribeInBackground;
            expect(yield* Ref.get(sampleCalls)).toBe(1);

            yield* TestClock.adjust(Duration.seconds(10));
            yield* subscribeInBackground;
            expect(yield* Ref.get(sampleCalls)).toBe(2);
          }).pipe(Effect.provide(layerTelemetry));
        }),
      ),
  );

  it.effect("a fresh desktop snapshot does not stand in for the first native sample", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const startedAt = DateTime.toEpochMillis(yield* DateTime.now);
        const sampleCalls = yield* Ref.make(0);
        const layerNative = NativeTelemetryClient.layerTest({
          backgroundSnapshots: Stream.never,
          sampleNow: Ref.update(sampleCalls, (count) => count + 1).pipe(
            Effect.andThen(Effect.never),
          ),
          health: Effect.succeed({
            status: "healthy",
            hello: Option.none(),
            lastSampleAt: Option.none(),
            lastError: Option.none(),
            restartCount: 0,
            sampleIntervalMs: 15_000,
          }),
        });
        // Electron's own processes are already in, as they are while the desktop app is open.
        const layerDesktop = DesktopTelemetryReceiver.layerTest({
          latest: Effect.succeedSome(desktopSnapshot(startedAt)),
        });
        const layerTelemetry = ResourceTelemetry.layer.pipe(
          Layer.provide(Layer.mergeAll(layerNative, layerDesktop, ResourceAttribution.layer)),
        );

        yield* Effect.gen(function* () {
          const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
          expect((yield* telemetry.latest).processes.length).toBeGreaterThan(0);
          yield* Effect.scoped(telemetry.subscribeBackground.pipe(Effect.andThen(Effect.yieldNow)));
          expect(yield* Ref.get(sampleCalls)).toBe(1);
        }).pipe(Effect.provide(layerTelemetry));
      }),
    ),
  );
});
