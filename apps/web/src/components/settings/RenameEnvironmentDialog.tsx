import {
  AuthSettingsWriteScope,
  DeviceKeysError,
  ENVIRONMENT_NAME_MAX_LENGTH,
  type EnvironmentId,
  type ServerConfig,
} from "@t3tools/contracts";
import { managedDeviceEnvironment } from "@t3tools/client-runtime/fork/deviceKeys/DeviceKeyAuthorization"; // fork:
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useRef, useState } from "react";
import { T, useGT } from "gt-react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useT } from "~/hooks/useT"; // fork:
import {
  describeDevicesError,
  limitDeviceName,
  DEVICE_NAME_MAX_CHARACTERS,
} from "~/fork/deviceKeysLogic"; // fork:
import { devicesCommands, devicesStatus, refreshDevicesStatus } from "~/fork/deviceKeysStore"; // fork:
import { useAtomCommand } from "~/state/use-atom-command"; // fork:
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments"; // fork:
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

const isDeviceKeysError = Schema.is(DeviceKeysError);

interface RenameEnvironmentTarget {
  readonly environmentId: EnvironmentId;
  /** The name the server reports, which every device shows. */
  readonly label: string;
  /** Null while this device is not connected to the environment. */
  readonly serverConfig: Pick<ServerConfig, "environment"> | null;
}

// The popup unmounts when closed, so each open starts from the current name.
function RenameEnvironmentForm({
  target,
  onSaveStart,
}: {
  readonly target: RenameEnvironmentTarget;
  readonly onSaveStart: () => () => void;
}) {
  const gt = useGT();
  const { environmentId, serverConfig } = target;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // fork: a computer from your server takes its name through your server, so a refusal is seen here.
  const t = useT();
  const entry = useEnvironment(environmentId)?.entry;
  const hosted = entry === undefined ? null : managedDeviceEnvironment(entry);
  const primaryId = usePrimaryEnvironmentId();
  const status = Option.getOrNull(
    AsyncResult.value(
      useAtomValue(devicesStatus({ environmentId: primaryId ?? environmentId, input: {} })),
    ),
  );
  const renameEverywhere = useAtomCommand(devicesCommands.renameEverywhere, {
    reportFailure: false,
  });
  const resetName = useAtomCommand(devicesCommands.resetName, { reportFailure: false });
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const blocked =
    serverConfig === null
      ? gt`Connect to this environment to rename it.`
      : serverConfig.environment.capabilities.environmentName !== true
        ? gt`Update T3 Extend on this environment to rename it.`
        : !canWriteSettings
          ? gt`Your session on this environment cannot change its settings.`
          : null;
  // Follows the live name until edited, so a rename from another device is not undone here.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? target.label;
  const [saving, setSaving] = useState(false);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const trimmed = name.trim();
  // The registry takes at most 40 characters; a hosted computer's name always reaches it.
  const maxLength = hosted === null ? ENVIRONMENT_NAME_MAX_LENGTH : DEVICE_NAME_MAX_CHARACTERS;
  const canSave =
    !saving &&
    blocked === null &&
    notice === null &&
    trimmed !== target.label &&
    trimmed.length <= maxLength;

  /** Renames through your server when this is one of its computers; null means "not that". */
  const saveViaServer = async (): Promise<"saved" | "pending" | "fallback" | "failed"> => {
    const joined = status !== null && status.state === "joined" ? status : null;
    if (primaryId === null || joined === null) return "fallback";
    const deviceId =
      hosted !== null ? hosted.deviceId : environmentId === primaryId ? joined.deviceId : null;
    if (deviceId === null) return "fallback";
    // Only this server's own computer can go back to its system name from here.
    if (trimmed === "" && hosted !== null) return "fallback";
    const result =
      trimmed === ""
        ? await resetName({ environmentId: primaryId, input: { deviceId } })
        : await renameEverywhere({ environmentId: primaryId, input: { deviceId, name: trimmed } });
    if (result._tag === "Success") {
      refreshDevicesStatus(primaryId);
      return result.value.environment === "pending" ? "pending" : "saved";
    }
    const cause = squashAtomCommandFailure(result);
    if (
      isDeviceKeysError(cause) &&
      (cause.reason === "not_joined" || cause.reason === "not_local_owner")
    ) {
      return "fallback";
    }
    setError(
      isDeviceKeysError(cause)
        ? describeDevicesError(t, cause)
        : t("Something went wrong. Try again."),
    );
    return "failed";
  };

  const save = async () => {
    if (!canSave) return;
    const onDone = onSaveStart();
    setSaving(true);
    setError(null);
    if (hosted !== null || environmentId === primaryId) {
      const outcome = await saveViaServer();
      if (outcome === "saved") {
        setSaving(false);
        return onDone();
      }
      if (outcome === "pending") {
        setSaving(false);
        setNotice(t("Saved. That computer shows the new name once it syncs with your server."));
        return;
      }
      if (outcome === "failed") {
        setSaving(false);
        return;
      }
    }
    // An empty name gives the environment its machine's name. A failure shows its own toast.
    const saved = await new Promise<boolean>((resolve) =>
      updateSettings(
        { environmentName: trimmed },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
    setSaving(false);
    if (saved) onDone();
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Rename environment</T>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-1.5">
          <Label htmlFor="environment-label">
            <T>Name</T>
          </Label>
          <Input
            id="environment-label"
            value={name}
            onChange={(event) => {
              const next =
                hosted === null ? event.target.value : limitDeviceName(event.target.value);
              setDraft(next === target.label ? null : next);
              setNotice(null);
              setError(null);
            }}
            placeholder={gt`Machine name`}
            maxLength={maxLength}
            disabled={saving || blocked !== null}
            autoFocus
          />
          {blocked !== null ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}
          {hosted !== null && blocked === null ? (
            <p className="text-sm text-muted-foreground">
              {t("Your server and every device that uses it will show the new name.")}
            </p>
          ) : null}
          {error !== null ? <p className="text-sm text-destructive">{error}</p> : null}
          {notice !== null ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={!canSave}>
          {saving ? gt`Saving…` : gt`Save`}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Renames an environment on its server, so every device shows the new name. */
export function RenameEnvironmentDialog({
  open,
  onOpenChange,
  target,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: RenameEnvironmentTarget;
}) {
  const openingRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    openingRef.current += 1;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <RenameEnvironmentForm
          target={target}
          onSaveStart={() => {
            const opening = openingRef.current;
            return () => {
              if (openingRef.current === opening) handleOpenChange(false);
            };
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}
