// fork: Master Bot settings screen shared by Settings -> Agents -> Bot and Bot tab menu.
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ModelSelection } from "@t3tools/contracts";
import { resolveBotDefaultModel } from "@t3tools/shared/forkBotModel";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../../features/settings/components/SettingsScreen";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/cn";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  forkBoardCommands,
  refreshForkBotState,
  useBoardEnvironments,
  useBoardPreferences,
  useCanOperateBoard,
  useForkBotState,
  useMasterBoardEnvironmentId,
} from "../board/boardStore";
import { formatBotModelSelectionLabel, openBotModelPicker } from "./botModelPickerStore";

export function BotSettingsScreen() {
  const t = useT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();

  const masterEnvironmentId = useMasterBoardEnvironmentId();
  const environments = useBoardEnvironments();
  const canOperate = useCanOperateBoard();
  const { setMasterEnvironmentId } = useBoardPreferences();
  const { state: botState, loading } = useForkBotState(masterEnvironmentId);
  const serverConfig = useEnvironmentServerConfig(masterEnvironmentId);
  const updateBotProfile = useAtomCommand(forkBoardCommands.updateBotProfile, {
    reportFailure: false,
  });

  const bot = botState?.bot ?? null;
  const syncKey = bot ? `${masterEnvironmentId ?? ""}:${bot.id}:${bot.updatedAt}` : "empty";
  const [syncedKey, setSyncedKey] = useState(syncKey);
  const [name, setName] = useState(bot?.name ?? "");
  const [description, setDescription] = useState(bot?.description ?? "");
  const [systemPrompt, setSystemPrompt] = useState(bot?.systemPrompt ?? "");
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    bot?.modelSelection ?? null,
  );
  const [saving, setSaving] = useState(false);

  if (syncKey !== syncedKey) {
    setSyncedKey(syncKey);
    if (bot) {
      setName(bot.name);
      setDescription(bot.description);
      setSystemPrompt(bot.systemPrompt);
      setModelSelection(bot.modelSelection ?? null);
    }
  }

  const hostDefaultModel = resolveBotDefaultModel(
    serverConfig?.providers ?? [],
    null,
    serverConfig?.settings.defaultModelSelection ?? null,
  );
  const modelLabel =
    modelSelection !== null
      ? formatBotModelSelectionLabel(modelSelection, serverConfig, t("Select a model"))
      : hostDefaultModel !== null
        ? `${t("Use host default model")} (${formatBotModelSelectionLabel(hostDefaultModel, serverConfig, "")})`
        : t("Use host default model");

  const handleOpenModelPicker = () => {
    if (masterEnvironmentId === null || !canOperate) return;
    openBotModelPicker({
      environmentId: masterEnvironmentId,
      selectedModel: modelSelection ?? hostDefaultModel,
      onChange: (next) => setModelSelection(next),
    });
    navigation.dispatch(StackActions.push("BotModelPicker"));
  };

  const handleSave = async () => {
    if (masterEnvironmentId === null || !canOperate || saving) return;
    setSaving(true);
    const result = await updateBotProfile({
      environmentId: masterEnvironmentId,
      input: {
        ...(bot ? { botId: bot.id } : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
        description,
        systemPrompt,
        modelSelection,
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      refreshForkBotState(masterEnvironmentId);
      Dialog.alert(t("Bot settings"), t("Profile saved"));
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(t("Bot settings"), failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <SettingsScreen title={t("Bot settings")}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 28 }}
      >
        {environments.length > 1 ? (
          <SettingsSection title={t("Master host")}>
            {environments.map((env, index) => (
              <ListChoiceRow
                key={env.environmentId}
                leading={
                  <View
                    className={cn(
                      "size-2.5 rounded-full",
                      env.connected ? "bg-emerald-500" : "bg-foreground-muted/40",
                    )}
                  />
                }
                label={env.label}
                selected={env.environmentId === masterEnvironmentId}
                separated={index > 0}
                onPress={() => setMasterEnvironmentId(env.environmentId)}
              />
            ))}
          </SettingsSection>
        ) : null}

        {masterEnvironmentId === null ? (
          <EmptyState
            variant="plain"
            title={t("Host offline")}
            detail={t("Could not load Bot settings")}
          />
        ) : loading && bot === null ? (
          <Text className="px-1 text-sm text-foreground-muted">{t("Loading…")}</Text>
        ) : (
          <>
            <SettingsSection title={t("Default model")}>
              <ListRow
                label={modelLabel}
                description={
                  modelSelection === null
                    ? t("New Bot topics use the host default model.")
                    : t("Only applies to new Bot topics.")
                }
                disabled={!canOperate}
                onPress={handleOpenModelPicker}
              />
              {modelSelection !== null && canOperate ? (
                <View className="border-t border-border-subtle">
                  <ListActionRow
                    label={t("Use host default model")}
                    onPress={() => setModelSelection(null)}
                  />
                </View>
              ) : null}
            </SettingsSection>

            <SettingsSection title={t("Bot")}>
              <View className="gap-1.5 px-4 py-3">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {t("Bot name")}
                </Text>
                <AppTextInput
                  value={name}
                  onChangeText={setName}
                  editable={canOperate}
                  placeholder={t("Bot")}
                />
              </View>

              <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {t("Bot description")}
                </Text>
                <AppTextInput
                  value={description}
                  onChangeText={setDescription}
                  editable={canOperate}
                  multiline
                  placeholder={t(
                    "Bot coordinates requirements, board cards, scheduled check-ins, and dispatches execution threads to your hosts.",
                  )}
                  textAlignVertical="top"
                  className="min-h-20 text-sm"
                />
              </View>

              <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {t("Coordinator rules")}
                </Text>
                <AppTextInput
                  value={systemPrompt}
                  onChangeText={setSystemPrompt}
                  editable={canOperate}
                  multiline
                  textAlignVertical="top"
                  className="min-h-32 text-sm"
                />
              </View>
            </SettingsSection>

            {canOperate ? (
              <Button
                label={t("Save")}
                tone="primary"
                fullWidth
                loading={saving}
                onPress={() => void handleSave()}
              />
            ) : (
              <Notice
                icon="exclamationmark.triangle"
                message={t("Board is read-only on this connection.")}
              />
            )}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
