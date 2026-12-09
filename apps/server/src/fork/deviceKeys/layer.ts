import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveServerEnvironmentLabel } from "../../environment/ServerEnvironmentLabel.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { forkParked } from "../../serverActivation.ts";
import * as DeviceDirectory from "./DeviceDirectory.ts";
import * as DeviceIdentity from "./DeviceIdentity.ts";
import * as DeviceKeysService from "./DeviceKeysService.ts";
import * as DeviceNameSync from "./DeviceNameSync.ts";
import * as RegistryClient from "./RegistryClient.ts";
import * as TunnelListener from "./TunnelListener.ts";

/** The machine's own name, the one an empty `environmentName` falls back to. */
const layerNameSync = Layer.effect(
  DeviceNameSync.DeviceNameSync,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      | FileSystem.FileSystem
      | ChildProcessSpawner.ChildProcessSpawner
      | typeof HostProcess.Environment.Identifier
      | typeof HostProcess.Platform.Identifier
      | typeof HostProcess.Hostname.Identifier
    >();
    const machineName = resolveServerEnvironmentLabel({ cwdBaseName: "" }).pipe(
      Effect.provide(ProcessRunner.layer),
      Effect.provide(context),
      // Unknown, not a made-up name: an empty `environmentName` then leaves the registry alone.
      Effect.orElseSucceed(() => null),
    );
    return yield* DeviceNameSync.make({ machineName });
  }),
);

/** The services the CLI needs: no sync loop and no listener. */
export const layerServices = DeviceKeysService.layer.pipe(
  Layer.provideMerge(DeviceDirectory.layer),
  Layer.provideMerge(Layer.mergeAll(DeviceIdentity.layer, RegistryClient.layer)),
);

/** Everything the server runs: the services, the 60-second sync, and the tunnel origin the listener asks for. */
export const layer = Layer.mergeAll(
  Layer.effect(
    TunnelListener.TunnelOrigin,
    DeviceDirectory.DeviceDirectory.pipe(
      Effect.map((directory) =>
        TunnelListener.TunnelOrigin.of({ current: directory.tunnelOrigin }),
      ),
    ),
  ),
  Layer.effectDiscard(
    DeviceDirectory.DeviceDirectory.pipe(
      Effect.flatMap((directory) => forkParked(directory.syncLoop)),
    ),
  ),
  // One name per computer: follows the settings and the device list (DeviceNameSync.ts).
  Layer.effectDiscard(forkParked(DeviceNameSync.watch)),
).pipe(Layer.provideMerge(layerNameSync), Layer.provideMerge(layerServices));
