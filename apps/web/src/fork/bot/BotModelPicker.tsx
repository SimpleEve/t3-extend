// fork: reuse the chat model picker for the Bot profile and the first message.
import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { resolveBotDefaultModel } from "@t3tools/shared/forkBotModel";
import {
  createModelSelection,
  pickModelSelection,
  withImplicitFastModeDefault,
} from "@t3tools/shared/model";
import { useMessages } from "gt-react";

import {
  ComposerEffortColumn,
  ComposerModelOptionsFooter,
  describeComposerEffort,
} from "../../components/chat/ComposerModelEffort";
import type { TraitsSelectionInput } from "../../components/chat/TraitsPicker";
import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
} from "../../components/settings/settingsLayout";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { NO_PROVIDER_MODEL_SELECTION, providerInstanceEntriesFor } from "../../providerInstances";
import { getProviderModelCapabilities } from "../../providerModels";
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
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useEnvironmentProvidersIgnoringCheckedAt().get(environmentId) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const selection =
    value ??
    resolveBotDefaultModel(providers, botModel ?? null, settings.defaultModelSelection) ??
    NO_PROVIDER_MODEL_SELECTION;
  const active = entries.find((entry) => entry.instanceId === selection.instanceId);
  const traits: TraitsSelectionInput | null = active
    ? {
        provider: active.driverKind,
        instanceId: active.instanceId,
        models: active.models,
        model: selection.model,
        modelOptions: withImplicitFastModeDefault(
          getProviderModelCapabilities(active.models, selection.model, active.driverKind),
          selection.options,
        ),
        allowPromptInjectedEffort: false,
        onModelOptionsChange: (options) =>
          onChange(createModelSelection(active.instanceId, selection.model, options)),
      }
    : null;
  const effort = describeComposerEffort(traits, settings.effortDisplay, "sm", messages);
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
        triggerClassName={cn(
          "group/model-trigger data-popup-open:bg-accent data-popup-open:text-foreground",
          botModel === undefined && SETTINGS_PICKER_TRIGGER_CLASSNAME,
          "max-w-60 shrink",
        )}
        triggerSuffix={effort.suffix}
        triggerDetail={effort.detail}
        effortColumn={<ComposerEffortColumn traits={traits} />}
        footer={<ComposerModelOptionsFooter traits={traits} />}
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
