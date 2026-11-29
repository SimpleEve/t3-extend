// fork: renaming a device on the user's own server (Settings → Your server). A name only lives in
// the registry, so every device sees the new one at its next sync.
import { DeviceKeysError, type DeviceListEntry, type EnvironmentId } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { describeDevicesError, systemNameSource } from "~/fork/deviceKeysLogic";
import { deviceSystemName, devicesCommands, refreshDevicesStatus } from "~/fork/deviceKeysStore";
import { useT } from "~/hooks/useT";
import { usePrimaryEnvironment } from "~/state/environments";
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

/** The registry keeps names to 1–40 characters. */
const MAX_NAME_LENGTH = 40;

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
  const rename = useAtomCommand(devicesCommands.rename, { reportFailure: false });
  const readSystemName = useAtomCommand(deviceSystemName, { reportFailure: false });
  // This computer's own server is already connected, so it names itself without a request.
  const ownSystemName = usePrimaryEnvironment()?.serverConfig?.environment.label ?? null;
  const [name, setName] = useState(device.name);
  const [pending, setPending] = useState<"save" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const source = systemNameSource(
    device,
    registryOrigin === null ? null : { origin: registryOrigin, registryId: null },
  );
  const trimmed = name.trim();
  const canSave = pending === null && trimmed !== "" && trimmed !== device.name;

  const save = async (next: string, as: "save" | "reset") => {
    setPending(as);
    setError(null);
    const result = await rename({ environmentId, input: { deviceId: device.id, name: next } });
    setPending(null);
    if (result._tag === "Success") {
      refreshDevicesStatus(environmentId);
      onClose();
      return;
    }
    const cause = squashAtomCommandFailure(result);
    setError(
      isDeviceKeysError(cause)
        ? describeDevicesError(t, cause)
        : t("Something went wrong. Try again."),
    );
  };

  const reset = async () => {
    if (source.kind === "unavailable") return;
    setPending("reset");
    setError(null);
    let systemName: string | null = null;
    if (source.kind === "self") {
      systemName = ownSystemName;
    } else {
      const read = await readSystemName({ environmentId, input: source.httpBaseUrl });
      systemName = read._tag === "Success" ? read.value : null;
    }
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
              maxLength={MAX_NAME_LENGTH}
              disabled={pending !== null}
              onChange={(event) => {
                setName(event.target.value);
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
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" disabled={pending !== null} onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button disabled={!canSave} onClick={() => void save(trimmed, "save")}>
          {pending === "save" ? <Spinner size="sm" /> : null}
          {t("Save")}
        </Button>
      </DialogFooter>
    </>
  );
}
