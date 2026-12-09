// fork: one name per computer. Whichever side a person changed since the two last matched wins
// (`lastAligned`); when both changed and differ, the registry's name wins. See FORK.md.
import { DeviceKeysError } from "@t3tools/contracts";
import { normalizeDeviceName } from "@t3tools/shared/forkDeviceKeys/subdomain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as DeviceDirectory from "./DeviceDirectory.ts";
import * as DeviceIdentity from "./DeviceIdentity.ts";
import * as RegistryClient from "./RegistryClient.ts";

const ALIGNED_NAME_SECRET = "fork-device-aligned-name";

const StoredAlignedName = Schema.Struct({ v: Schema.Literal(1), name: Schema.String });
const decodeAligned = Schema.decodeUnknownOption(Schema.fromJsonString(StoredAlignedName));
const encodeAligned = Schema.encodeSync(Schema.fromJsonString(StoredAlignedName));

export interface DeviceNameSyncService {
  /** Lines the two names up once: whichever changed since they last matched wins. */
  readonly align: Effect.Effect<void, DeviceKeysError>;
  /**
   * Makes the computer's own `environmentName` the given name, or the machine's name when null,
   * and remembers it as the aligned name. Used right after the registry took a rename.
   */
  readonly adoptRegistryName: (name: string | null) => Effect.Effect<void, DeviceKeysError>;
  /** What an empty `environmentName` shows: this computer's machine name, or null when unknown. */
  readonly machineName: Effect.Effect<string | null>;
}

export class DeviceNameSync extends Context.Service<DeviceNameSync, DeviceNameSyncService>()(
  "t3/fork/deviceKeys/DeviceNameSync",
) {}

/** Runs one alignment now. For tests and for the moments a person has just changed a name. */
export const alignNow = Effect.flatMap(DeviceNameSync, (service) => service.align);

const storage = new DeviceKeysError({
  reason: "storage",
  message: "The device name could not be saved on this computer.",
});

const rejectedBy = (error: RegistryClient.RegistryClientError): DeviceKeysError =>
  error.kind === "unreachable"
    ? new DeviceKeysError({
        reason: "registry_unreachable",
        message: "The server could not be reached.",
      })
    : new DeviceKeysError({
        reason: "registry_rejected",
        message: "The server did not accept the request.",
        ...(error.code === undefined ? {} : { registryCode: error.code }),
      });

export const make = Effect.fn("DeviceNameSync.make")(function* (options: {
  readonly machineName: Effect.Effect<string | null>;
}) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  const directory = yield* DeviceDirectory.DeviceDirectory;
  const identity = yield* DeviceIdentity.DeviceIdentity;
  const registry = yield* RegistryClient.RegistryClient;
  const lock = yield* Semaphore.make(1);

  const readAligned = secrets.get(ALIGNED_NAME_SECRET).pipe(
    Effect.map((bytes) =>
      Option.flatMap(bytes, (value) => decodeAligned(new TextDecoder().decode(value))).pipe(
        Option.map((stored) => stored.name),
      ),
    ),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const writeAligned = (name: string) =>
    secrets
      .set(ALIGNED_NAME_SECRET, new TextEncoder().encode(encodeAligned({ v: 1, name })))
      .pipe(Effect.mapError(() => storage));

  /** The name this computer shows for itself: its own setting, else the machine's. */
  const ownName = Effect.gen(function* () {
    const set = (yield* settings.getSettings).environmentName.trim();
    return set === "" ? yield* options.machineName : set;
  }).pipe(Effect.mapError(() => storage));

  const setOwn = (name: string | null) =>
    settings.updateSettings({ environmentName: name ?? "" }).pipe(
      Effect.asVoid,
      Effect.mapError(() => storage),
    );

  /** The target of a signed registry call, or none when this computer has not joined. */
  const target = Effect.gen(function* () {
    const { membership } = yield* directory.state;
    const key = yield* identity.peek.pipe(Effect.mapError(() => storage));
    if (Option.isNone(membership) || Option.isNone(key)) return Option.none();
    return Option.some({
      origin: membership.value.registryOrigin,
      registryId: membership.value.registryId,
      deviceId: membership.value.deviceId,
      privateKey: key.value.privateKey,
    });
  });

  const registryNameOf = (deviceId: string) =>
    directory.state.pipe(
      Effect.map((state) =>
        Option.flatMap(state.list, (list) =>
          Option.fromNullishOr(list.devices.find((device) => device.id === deviceId)?.name),
        ),
      ),
    );

  const alignLocked = Effect.gen(function* () {
    const known = yield* target;
    if (Option.isNone(known)) return;
    const self = known.value;
    const listed = yield* registryNameOf(self.deviceId);
    if (Option.isNone(listed)) return;
    const aligned = yield* readAligned;
    const own = yield* ownName;
    // The environment name is empty and the machine's own name could not be read: there is no
    // name to align, so nothing is written here or pushed to the registry.
    if (own === null) return;
    const machine = yield* options.machineName;
    const registryName = listed.value;

    const registryChanged = Option.isNone(aligned) || registryName !== aligned.value;
    const ownChanged = Option.isNone(aligned) || own !== aligned.value;

    if (registryName === own) {
      if (Option.isNone(aligned) || aligned.value !== own) yield* writeAligned(own);
      return;
    }
    if (Option.isNone(aligned)) {
      // First time: the registry's name is the group's name for this computer.
      yield* setOwn(registryName === machine ? null : registryName);
      yield* writeAligned(registryName);
      return;
    }
    if (registryChanged) {
      // Your server's name wins, also when the computer's own name changed as well.
      yield* setOwn(registryName === machine ? null : registryName);
      yield* writeAligned(registryName);
      return;
    }
    if (ownChanged) {
      const normalized = normalizeDeviceName(own);
      if (normalized === null) {
        // A name the registry would not take: put the computer's own name back.
        yield* setOwn(aligned.value === machine ? null : aligned.value);
        return;
      }
      const renamed = yield* registry
        .renameDevice(self, self.deviceId, normalized)
        .pipe(Effect.result);
      if (renamed._tag === "Failure") {
        if (renamed.failure.kind === "rejected" && renamed.failure.code === "name_taken") {
          // Another device has the name: the computer goes back to the one the group knows.
          yield* setOwn(aligned.value === machine ? null : aligned.value);
        }
        return yield* rejectedBy(renamed.failure);
      }
      yield* writeAligned(normalized);
      yield* directory.sync.pipe(Effect.ignore);
    }
  });

  const adoptRegistryName: DeviceNameSyncService["adoptRegistryName"] = (name) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const machine = yield* options.machineName;
        yield* setOwn(name === null || (machine !== null && name === machine) ? null : name);
        const alignedName = name ?? machine;
        if (alignedName !== null) yield* writeAligned(alignedName);
      }),
    );

  return DeviceNameSync.of({
    align: lock.withPermits(1)(alignLocked),
    adoptRegistryName,
    machineName: options.machineName,
  });
});

export const layer = (options: { readonly machineName: Effect.Effect<string | null> }) =>
  Layer.effect(DeviceNameSync, make(options));

/** Follows settings changes and the registry list; see `layerWatcher` in layer.ts for the loop. */
export const watch = Effect.gen(function* () {
  const names = yield* DeviceNameSync;
  const settings = yield* ServerSettings.ServerSettingsService;
  const directory = yield* DeviceDirectory.DeviceDirectory;
  yield* Stream.merge(
    settings.streamChanges.pipe(Stream.map((value) => value.environmentName)),
    directory.changes.pipe(Stream.map(() => "")),
  ).pipe(
    Stream.debounce("500 millis"),
    Stream.runForEach(() =>
      names.align.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not line up the computer's name with your server.", {
            reason: error.reason,
            code: error.registryCode,
          }),
        ),
      ),
    ),
  );
});
