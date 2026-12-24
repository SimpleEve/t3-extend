// fork: one profile editor for Settings and the Bot topic header.
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ForkBotUpdateProfileInput } from "@t3tools/contracts";
import { useState } from "react";

import { SettingsPageContainer, SettingsSection } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { useT } from "../../hooks/useT";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  forkBoardCommands,
  refreshForkBotState,
  useBoardEnvironments,
  useBoardUiStore,
  useCanOperateBoard,
  useForkBotState,
  useMasterBoardEnvironmentId,
} from "../board/boardStore";
import { BotModelPicker } from "./BotModelPicker";

export function BotSettingsPage() {
  const t = useT();
  const environmentId = useMasterBoardEnvironmentId();
  const setMasterEnvironmentId = useBoardUiStore((state) => state.setMasterEnvironmentId);

  return (
    <SettingsPageContainer>
      <SettingsSection id="bot-settings" title={t("Bot settings")}>
        <BotProfileEditor
          key={environmentId}
          environmentId={environmentId}
          onSelectMasterHost={setMasterEnvironmentId}
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

export function BotSettingsDialog({
  open,
  onSelectMasterHost,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onSelectMasterHost: (environmentId: EnvironmentId) => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const environmentId = useMasterBoardEnvironmentId();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("Bot settings")}</DialogTitle>
        </DialogHeader>
        <BotProfileEditor
          key={environmentId}
          environmentId={environmentId}
          onSelectMasterHost={onSelectMasterHost}
          onClose={() => onOpenChange(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}

function BotProfileEditor({
  environmentId,
  onSelectMasterHost,
  onClose,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly onSelectMasterHost: (environmentId: EnvironmentId) => void;
  readonly onClose?: () => void;
}) {
  const t = useT();
  const environments = useBoardEnvironments();
  const host = environments.find((env) => env.environmentId === environmentId);
  const canOperate = useCanOperateBoard();
  const { state, loading } = useForkBotState(environmentId);
  const bot = state?.bot;
  const updateProfile = useAtomCommand(forkBoardCommands.updateBotProfile, {
    reportFailure: false,
  });
  const [edits, setEdits] = useState<ForkBotUpdateProfileInput>({});
  const [saving, setSaving] = useState(false);
  const name = edits.name ?? bot?.name ?? "";
  const model =
    edits.modelSelection === undefined ? (bot?.modelSelection ?? null) : edits.modelSelection;
  const editable = !!host?.connected && canOperate && !!bot;
  const dirty = Object.keys(edits).length > 0;

  const handleSave = async () => {
    if (!editable || !bot || environmentId === null || saving || !name.trim()) return;
    setSaving(true);
    const result = await updateProfile({
      environmentId,
      input: {
        botId: bot.id,
        ...edits,
        ...(edits.name !== undefined ? { name: name.trim() } : {}),
        ...(edits.description !== undefined ? { description: edits.description.trim() } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      refreshForkBotState(environmentId);
      setEdits({});
      toastManager.add({ type: "success", title: t("Profile saved") });
      onClose?.();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: failure instanceof Error ? failure.message : String(failure),
      });
    }
  };

  const fields = (
    <div className="flex flex-col gap-4">
      {environments.length > 1 ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{t("Master host")}</span>
          <Select
            value={environmentId}
            disabled={saving}
            onValueChange={(value) => {
              if (value) onSelectMasterHost(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={t("Master host")}>
              <SelectValue>{host?.label}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {environments.map((env) => (
                <SelectItem key={env.environmentId} value={env.environmentId}>
                  {env.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      ) : null}

      {!host?.connected || environmentId === null ? (
        <p className="text-sm text-muted-foreground">{t("Host offline")}</p>
      ) : !canOperate ? (
        <p className="text-sm text-muted-foreground">
          {t("Board is read-only on this connection.")}
        </p>
      ) : loading ? (
        <Spinner size="sm" />
      ) : !bot ? (
        <p className="text-sm text-muted-foreground">{t("Could not load Bot settings")}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-40 flex-1 flex-col gap-1">
              <span className="text-sm font-medium">{t("Default model")}</span>
              <span className="text-xs text-muted-foreground">
                {model === null
                  ? t("New Bot topics use the host default model.")
                  : t("Only applies to new Bot topics.")}
              </span>
            </div>
            <BotModelPicker
              environmentId={environmentId}
              value={model}
              onChange={(modelSelection) => setEdits({ ...edits, modelSelection })}
              disabled={saving}
            />
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">{t("Bot name")}</span>
            <Input
              value={name}
              disabled={saving}
              maxLength={80}
              onChange={(event) => setEdits({ ...edits, name: event.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {t("Bot description")}
            </span>
            <Input
              value={edits.description ?? bot.description}
              disabled={saving}
              maxLength={400}
              onChange={(event) => setEdits({ ...edits, description: event.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              {t("Coordinator rules")}
            </span>
            <Textarea
              rows={10}
              value={edits.systemPrompt ?? bot.systemPrompt}
              disabled={saving}
              maxLength={12000}
              onChange={(event) => setEdits({ ...edits, systemPrompt: event.target.value })}
            />
          </label>
        </>
      )}
    </div>
  );
  const actions = (
    <>
      {onClose || dirty ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={onClose ?? (() => setEdits({}))}
        >
          {t("Cancel")}
        </Button>
      ) : null}
      {editable ? (
        <Button
          size="sm"
          disabled={saving || !dirty || !name.trim()}
          onClick={() => void handleSave()}
        >
          {t("Save changes")}
        </Button>
      ) : null}
    </>
  );
  return onClose ? (
    <>
      <DialogPanel>{fields}</DialogPanel>
      <DialogFooter>{actions}</DialogFooter>
    </>
  ) : (
    <div className="space-y-5 p-4">
      {fields}
      {editable ? <div className="flex justify-end gap-2">{actions}</div> : null}
    </div>
  );
}
