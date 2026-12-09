// fork: renaming a device on the user's own server (Settings → Your server). The registry takes the
// name and the computer's own environment name follows, so it reads the same everywhere.
import { DeviceKeysError, type DeviceListEntry, type EnvironmentId } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { describeDevicesError, limitDeviceName, systemNameSource } from "~/fork/deviceKeysLogic";
import { deviceSystemName, devicesCommands, refreshDevicesStatus } from "~/fork/deviceKeysStore";
import { useT } from "~/hooks/useT";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Spinner } from "../components/ui/spinner";

const isDeviceKeysError = Schema.is(DeviceKeysError);

export function RenameDialog({
  environmentId,
  registryOrigin,
  device,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  /** The registry this computer joined; another computer's address must sit under it. */
  readonly registryOrigin: string | null;
  readonly device: DeviceListEntry | null;
  readonly onClose: () => void;
}) {
  // The last device stays while the dialog fades out, so the form does not empty first.
  const [shown, setShown] = useState<DeviceListEntry | null>(device);
  if (device !== null && shown !== device) setShown(device);
  const target = device ?? shown;
  return (
    <Dialog
      open={device !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        {target === null ? null : (
          <RenameForm
            key={target.id}
            environmentId={environmentId}
            registryOrigin={registryOrigin}
            device={target}
            onClose={onClose}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function RenameForm({
  environmentId,
  registryOrigin,
  device,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly registryOrigin: string | null;
  readonly device: DeviceListEntry;
  readonly onClose: () => void;
}) {
  const t = useT();
  const rename = useAtomCommand(devicesCommands.renameEverywhere, { reportFailure: false });
  const resetName = useAtomCommand(devicesCommands.resetName, { reportFailure: false });
  const readSystemName = useAtomCommand(deviceSystemName, { reportFailure: false });
  const [name, setName] = useState(device.name);
  const [pending, setPending] = useState<"save" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Another computer takes the new name when it next syncs; the dialog says so before it closes.
  const [notice, setNotice] = useState<string | null>(null);
  const source = systemNameSource(
    device,
    registryOrigin === null ? null : { origin: registryOrigin, registryId: null },
  );
  const trimmed = name.trim();
  const canSave = pending === null && notice === null && trimmed !== "" && trimmed !== device.name;

  const failWith = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const cause = squashAtomCommandFailure(result);
    setError(
      isDeviceKeysError(cause)
        ? describeDevicesError(t, cause)
        : t("Something went wrong. Try again."),
    );
  };

  const save = async (next: string, as: "save" | "reset") => {
    setPending(as);
    setError(null);
    const result = await rename({ environmentId, input: { deviceId: device.id, name: next } });
    setPending(null);
    if (result._tag === "Success") {
      refreshDevicesStatus(environmentId);
      if (result.value.environment === "pending") {
        setNotice(t("Saved. That computer shows the new name once it syncs with your server."));
        return;
      }
      onClose();
      return;
    }
    failWith(result);
  };

  const reset = async () => {
    if (source.kind === "unavailable") return;
    if (source.kind === "self") {
      // This computer's server knows its machine name, and clears its own environment name too.
      setPending("reset");
      setError(null);
      const result = await resetName({ environmentId, input: { deviceId: device.id } });
      setPending(null);
      if (result._tag === "Success") {
        refreshDevicesStatus(environmentId);
        onClose();
        return;
      }
      failWith(result);
      return;
    }
    setPending("reset");
    setError(null);
    const read = await readSystemName({ environmentId, input: source.httpBaseUrl });
    const systemName = read._tag === "Success" ? read.value : null;
    if (systemName === null) {
      setPending(null);
      setError(t("Could not read this computer's system name. Is it online?"));
      return;
    }
    await save(systemName, "reset");
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("Rename {name}", { name: device.name })}</DialogTitle>
        <DialogDescription>{t("Every device on your server sees the new name.")}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col gap-2">
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">{t("Name")}</span>
            <Input
              size="sm"
              autoFocus
              value={name}
              disabled={pending !== null}
              onChange={(event) => {
                setName(limitDeviceName(event.target.value));
                setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && canSave) void save(trimmed, "save");
              }}
            />
          </label>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button
              size="xs"
              variant="outline"
              disabled={pending !== null || source.kind === "unavailable"}
              onClick={() => void reset()}
            >
              {pending === "reset" ? <Spinner size="sm" /> : null}
              {t("Reset to system name")}
            </Button>
            {source.kind !== "unavailable" ? null : (
              <span className="text-xs text-muted-foreground">
                {source.reason === "phone"
                  ? t("A phone has no system name to go back to.")
                  : t("This computer's address is not known yet.")}
              </span>
            )}
          </div>
          {error === null ? null : <p className="text-xs text-destructive">{error}</p>}
          {notice === null ? null : <p className="text-xs text-muted-foreground">{notice}</p>}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" disabled={pending !== null} onClick={onClose}>
          {notice === null ? t("Cancel") : t("Close")}
        </Button>
        <Button disabled={!canSave} onClick={() => void save(trimmed, "save")}>
          {pending === "save" ? <Spinner size="sm" /> : null}
          {t("Save")}
        </Button>
      </DialogFooter>
    </>
  );
}
