// fork: reuse the chat model picker for the Bot profile and the first message.
import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { resolveBotDefaultModel } from "@t3tools/shared/forkBotModel";
import { pickModelSelection } from "@t3tools/shared/model";

import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
} from "../../components/settings/settingsLayout";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useT } from "../../hooks/useT";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { NO_PROVIDER_MODEL_SELECTION, providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";

export function BotModelPicker({
  environmentId,
  botModel,
  value,
  onChange,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  /** Omitted in the profile editor, where clearing the value follows the host. */
  readonly botModel?: ModelSelection | null;
  readonly value: ModelSelection | null;
  readonly onChange: (selection: ModelSelection | null) => void;
  readonly disabled: boolean;
}) {
  const t = useT();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const selection =
    value ??
    resolveBotDefaultModel(providers, botModel ?? null, settings.defaultModelSelection) ??
    NO_PROVIDER_MODEL_SELECTION;
  const resetLabel =
    botModel === undefined ? t("Use host default model") : t("Use Bot default model");

  return (
    <div className="flex min-w-0 items-center gap-1">
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={selection.instanceId}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          selection.instanceId,
          selection.model,
        )}
        {...(botModel === undefined
          ? { triggerClassName: SETTINGS_PICKER_TRIGGER_CLASSNAME + " max-w-60 shrink" }
          : {})}
        disabled={disabled}
        onInstanceModelChange={(instanceId, model) =>
          onChange(pickModelSelection(selection, instanceId, model))
        }
      />
      {value !== null ? (
        <SettingResetButton
          ariaLabel={resetLabel}
          tooltip={resetLabel}
          disabled={disabled}
          onClick={() => onChange(null)}
        />
      ) : null}
    </div>
  );
}
