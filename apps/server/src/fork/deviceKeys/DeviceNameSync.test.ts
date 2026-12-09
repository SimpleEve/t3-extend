// One name per computer: the registry's device name and the computer's own `environmentName` setting
// follow each other (FORK.md, "同一台电脑的两个名字").
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../../serverSettings.ts";
import * as DeviceDirectory from "./DeviceDirectory.ts";
import * as DeviceIdentity from "./DeviceIdentity.ts";
import * as DeviceKeysService from "./DeviceKeysService.ts";
import * as DeviceNameSync from "./DeviceNameSync.ts";
import { NOW_MS, joinThisComputer, layerMemoryWithNames } from "./deviceHarness.testkit.ts";
import { FakeRegistry, layerFakeRegistry } from "./registryFake.testkit.ts";

/** The machine's own name, which an empty `environmentName` falls back to. */
const MACHINE_NAME = "Studio-MacBook";

// One settings layer, so the sync and the test read and write the same settings.
// The test settings do not announce changes, which the watcher listens for: this one does.
const settingsLayer = Layer.effect(
  ServerSettings.ServerSettingsService,
  Effect.gen(function* () {
    const real = yield* ServerSettings.ServerSettingsService;
    const changes = yield* PubSub.unbounded<
      ServerSettings.ServerSettingsService["Service"] extends {
        getSettings: Effect.Effect<infer S, never | unknown>;
      }
        ? S
        : never
    >();
    return ServerSettings.ServerSettingsService.of({
      ...real,
      updateSettings: (patch) =>
        real.updateSettings(patch).pipe(Effect.tap((next) => PubSub.publish(changes, next))),
      streamChanges: Stream.fromPubSub(changes),
      subscribeChanges: Effect.succeed(Stream.fromPubSub(changes)),
    });
  }),
).pipe(Layer.provide(ServerSettings.layerTest()));
const layer = layerMemoryWithNames(
  layerFakeRegistry,
  DeviceNameSync.layer({ machineName: Effect.succeed(MACHINE_NAME) }).pipe(
    Layer.provide(settingsLayer),
  ),
).pipe(Layer.provideMerge(settingsLayer));

// The machine-name probe failed on this computer: there is no machine name to fall back to.
const layerUnknownMachineName = layerMemoryWithNames(
  layerFakeRegistry,
  DeviceNameSync.layer({ machineName: Effect.succeed(null) }).pipe(Layer.provide(settingsLayer)),
).pipe(Layer.provideMerge(settingsLayer));

const start = Effect.gen(function* () {
  yield* TestClock.setTime(NOW_MS);
  return {
    fake: yield* FakeRegistry,
    service: yield* DeviceKeysService.DeviceKeysService,
    names: yield* DeviceNameSync.DeviceNameSync,
    settings: yield* ServerSettings.ServerSettingsService,
    directory: yield* DeviceDirectory.DeviceDirectory,
    identity: yield* DeviceIdentity.DeviceIdentity,
  };
});

const environmentName = (settings: ServerSettings.ServerSettingsService["Service"]) =>
  settings.getSettings.pipe(Effect.map((value) => value.environmentName));

const registryNameOfSelf = Effect.gen(function* () {
  const fake = yield* FakeRegistry;
  const identity = yield* DeviceIdentity.DeviceIdentity;
  const key = Option.getOrThrow(yield* identity.peek);
  return fake.state.devices.find((device) => device.id === key.id)?.name;
});

describe("one name per computer", () => {
  it.effect("renaming this computer in your server also sets its own environment name", () =>
    Effect.gen(function* () {
      const { service, settings } = yield* start;
      const joined = yield* joinThisComputer("Studio");
      yield* service.renameEverywhere(joined.deviceId ?? "", "Studio Mac");
      // No alignment pass in between: the one call already made the two names one.
      assert.equal(yield* environmentName(settings), "Studio Mac");
      assert.equal(yield* registryNameOfSelf, "Studio Mac");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("naming the environment on the computer renames it in your server", () =>
    Effect.gen(function* () {
      const { settings } = yield* start;
      yield* joinThisComputer("Studio");
      yield* DeviceNameSync.alignNow;
      yield* settings.updateSettings({ environmentName: "Desk Mac" });
      yield* DeviceNameSync.alignNow;
      assert.equal(yield* registryNameOfSelf, "Desk Mac");
      assert.equal(yield* environmentName(settings), "Desk Mac");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("tells which side is told to wait when the other computer cannot be reached", () =>
    Effect.gen(function* () {
      const { fake, service } = yield* start;
      yield* joinThisComputer("Studio");
      const other = fake.addDevice({ kind: "computer", name: "Laptop", environmentId: "env-lap" });
      yield* service.refresh;
      const result = yield* service.renameEverywhere(other.id, "Work laptop");
      // The registry has the name at once; the laptop's own setting follows when it syncs.
      assert.equal(result.name, "Work laptop");
      assert.equal(result.environment, "pending");
      assert.equal(
        fake.state.devices.find((device) => device.id === other.id)?.name,
        "Work laptop",
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("sets the computer's own name now when it is this one", () =>
    Effect.gen(function* () {
      const { service } = yield* start;
      const joined = yield* joinThisComputer("Studio");
      const result = yield* service.renameEverywhere(joined.deviceId ?? "", "Studio Mac");
      assert.equal(result.name, "Studio Mac");
      assert.equal(result.environment, "synced");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("when both changed while apart, your server's name wins", () =>
    Effect.gen(function* () {
      const { fake, settings, identity, directory } = yield* start;
      yield* joinThisComputer("Studio");
      yield* DeviceNameSync.alignNow;
      const key = Option.getOrThrow(yield* identity.peek);
      // Someone renamed it in your server while a person typed another name on the computer.
      const index = fake.state.devices.findIndex((device) => device.id === key.id);
      const device = fake.state.devices[index]!;
      fake.state.devices[index] = { ...device, name: "From the server" };
      fake.state.rev += 1;
      yield* settings.updateSettings({ environmentName: "From the computer" });
      // The 60-second sync brings the registry's name over, then the two names are lined up.
      yield* directory.sync;
      yield* DeviceNameSync.alignNow;
      assert.equal(yield* registryNameOfSelf, "From the server");
      assert.equal(yield* environmentName(settings), "From the server");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("a computer that was offline lines up with your server on its first sync after", () =>
    Effect.gen(function* () {
      const { fake, settings, identity, directory } = yield* start;
      yield* joinThisComputer("Studio");
      yield* DeviceNameSync.alignNow;
      const key = Option.getOrThrow(yield* identity.peek);
      fake.state.reachable = false;
      yield* directory.sync.pipe(Effect.ignore);
      const index = fake.state.devices.findIndex((device) => device.id === key.id);
      fake.state.devices[index] = { ...fake.state.devices[index]!, name: "Renamed meanwhile" };
      assert.equal(yield* environmentName(settings), "Studio");
      fake.state.reachable = true;
      yield* directory.sync;
      yield* DeviceNameSync.alignNow;
      assert.equal(yield* environmentName(settings), "Renamed meanwhile");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves a name another device already has to the person, not to a retry", () =>
    Effect.gen(function* () {
      const { fake, settings } = yield* start;
      yield* joinThisComputer("Studio");
      yield* DeviceNameSync.alignNow;
      fake.state.rejectWith = "name_taken";
      yield* settings.updateSettings({ environmentName: "Laptop" });
      const outcome = yield* DeviceNameSync.alignNow.pipe(Effect.flip);
      assert.equal(outcome.registryCode, "name_taken");
      // The computer's own name is put back, so the two stay one name.
      assert.equal(yield* environmentName(settings), "Studio");
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "puts back a computer name the registry would not take, such as one over 40 characters",
    () =>
      Effect.gen(function* () {
        const { fake, settings } = yield* start;
        yield* joinThisComputer("Studio");
        yield* DeviceNameSync.alignNow;
        yield* settings.updateSettings({ environmentName: "x".repeat(41) });
        yield* DeviceNameSync.alignNow;
        assert.equal(yield* environmentName(settings), "Studio");
        assert.equal(fake.callsTo("renameDevice"), 0);
      }).pipe(Effect.provide(layer)),
  );

  it.effect("resetting to the system name gives the registry the machine's name", () =>
    Effect.gen(function* () {
      const { service, settings } = yield* start;
      const joined = yield* joinThisComputer("Studio");
      yield* service.renameEverywhere(joined.deviceId ?? "", "Studio Mac");
      assert.equal(yield* environmentName(settings), "Studio Mac");
      yield* service.resetToSystemName(joined.deviceId ?? "");
      assert.equal(yield* environmentName(settings), "");
      assert.equal(yield* registryNameOfSelf, MACHINE_NAME);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("the watcher lines names up by itself after a settings change", () =>
    Effect.gen(function* () {
      const { settings } = yield* start;
      yield* joinThisComputer("Studio");
      yield* DeviceNameSync.alignNow;
      yield* Effect.forkScoped(DeviceNameSync.watch);
      yield* TestClock.adjust("1 second");
      yield* settings.updateSettings({ environmentName: "Watched Mac" });
      yield* TestClock.adjust("2 seconds");
      assert.equal(yield* registryNameOfSelf, "Watched Mac");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("leaves both names alone when the machine's own name could not be read", () =>
    Effect.gen(function* () {
      const { fake, settings } = yield* start;
      yield* joinThisComputer("Studio");
      yield* DeviceNameSync.alignNow;
      // Clearing the environment name falls back to the machine's name, which is unknown here.
      yield* settings.updateSettings({ environmentName: "" });
      yield* DeviceNameSync.alignNow;
      assert.equal(yield* environmentName(settings), "");
      assert.equal(yield* registryNameOfSelf, "Studio");
      assert.equal(fake.callsTo("renameDevice"), 0);
    }).pipe(Effect.provide(layerUnknownMachineName)),
  );

  it.effect("does nothing for a computer that has not joined a server", () =>
    Effect.gen(function* () {
      const { settings } = yield* start;
      yield* settings.updateSettings({ environmentName: "Desk Mac" });
      yield* DeviceNameSync.alignNow;
      assert.equal(yield* environmentName(settings), "Desk Mac");
    }).pipe(Effect.provide(layer)),
  );
});
