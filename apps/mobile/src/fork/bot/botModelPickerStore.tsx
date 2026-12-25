// fork: shared native model picker route & label helper for Mobile Master Bot surfaces.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ModelSelection, ServerConfig } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import { AppText as Text } from "../../components/ui/AppText";
import { SettingsScreen } from "../../features/settings/components/SettingsScreen";
import { ThreadSettingsPickerScreen } from "../../features/threads/ThreadSettingsSheet";
import { useT } from "../../hooks/useT";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";

export interface BotModelPickerSession {
  readonly environmentId: EnvironmentId;
  readonly selectedModel: ModelSelection | null;
  readonly onChange: (next: ModelSelection) => void;
}

const botModelPickerSessionAtom = Atom.make<BotModelPickerSession | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-fork-bot:model-picker-session"),
);

export function openBotModelPicker(session: BotModelPickerSession): void {
  appAtomRegistry.set(botModelPickerSessionAtom, session);
}

export function formatBotModelSelectionLabel(
  selection: ModelSelection | null,
  serverConfig: ServerConfig | null,
  fallback: string,
): string {
  if (selection === null) return fallback;
  const provider =
    serverConfig?.providers.find((entry) => entry.instanceId === selection.instanceId) ?? null;
  const model = provider?.models.find((entry) => entry.slug === selection.model) ?? null;
  const providerLabel = provider?.displayName ?? selection.instanceId;
  const modelLabel = model?.name || selection.model;
  return `${providerLabel} · ${modelLabel}`;
}

export function BotModelPickerScreen() {
  const t = useT();
  const navigation = useNavigation();
  const session = useAtomValue(botModelPickerSessionAtom);
  const config = useEnvironmentServerConfig(session?.environmentId ?? null);
  const selectedModel = session?.selectedModel ?? null;

  const models = useMemo(
    () => buildModelOptions(config, selectedModel, undefined, null),
    [config, selectedModel],
  );
  const providerGroups = useMemo(() => groupByProvider(models), [models]);

  if (session === null) {
    return (
      <SettingsScreen title={t("Select a model")}>
        <Text className="p-5 text-base text-foreground-muted">{t("Select a model")}</Text>
      </SettingsScreen>
    );
  }

  return (
    <ThreadSettingsPickerScreen
      environmentId={session.environmentId}
      projectId={null}
      cwd={null}
      providerGroups={providerGroups}
      selectedModel={selectedModel}
      prompt=""
      onPromptChange={() => undefined}
      onSelectModel={(option) => {
        const next = option.selection;
        appAtomRegistry.set(botModelPickerSessionAtom, { ...session, selectedModel: next });
        session.onChange(next);
      }}
      onUpdateOptionSelections={(options) => {
        if (!selectedModel) return;
        const next: ModelSelection = { ...selectedModel, options };
        appAtomRegistry.set(botModelPickerSessionAtom, { ...session, selectedModel: next });
        session.onChange(next);
      }}
      runtimeMode="auto"
      onUpdateRuntimeMode={() => undefined}
      onClose={() => navigation.goBack()}
    />
  );
}
