// fork: zero-side-effect new Master Bot topic screen reusing the native ThreadComposer & ThreadScreenHost.
import { useAtom } from "@effect/atom-react";
import {
  botTopicDraftAtom,
  emptyBotTopicDraft,
} from "@t3tools/client-runtime/fork/board/botTopicDraft";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { resolveBotDefaultModel } from "@t3tools/shared/forkBotModel";
import { StackActions, useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Platform, View } from "react-native";

import type { ComposerEditorHandle } from "../../components/ComposerEditor";
import { ComposerInlineControl } from "../../components/ComposerToolbar";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SymbolView } from "../../components/ui/AppSymbol";
import { connectionTone } from "../../features/connection/connectionTone";
import { runtimeConnectionErrorText } from "../../features/connection/environmentStatusText";
import { draftThreadShell } from "../../features/threads/draft-thread-shell";
import {
  ThreadScreenBinding,
  ThreadScreenFallback,
  ThreadScreenHost,
} from "../../features/threads/ThreadScreenHost";
import { useT } from "../../hooks/useT";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";
import { NativeScrollEdgeEffectsContext } from "../../native/NativeScrollViewMarker";
import { useEnvironmentServerConfig } from "../../state/entities";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import {
  useRemoteConnections,
  useRemoteEnvironmentRuntime,
} from "../../state/use-remote-environment-registry";
import { openBotModelPicker } from "./botModelPickerStore";
import { useMobileBotTopics } from "./useBotTopics";

const SHORT_DRAFT_VIEWPORT_HEIGHT = 360;

export function BotNewTopicScreen() {
  return (
    <ThreadScreenHost>
      <BotNewTopicController />
    </ThreadScreenHost>
  );
}

function BotNewTopicController() {
  const t = useT();
  const m = useMessages();
  const navigation = useNavigation();
  const [creationMetadata] = useState(makeTurnCommandMetadata);
  const promptInputRef = useRef<ComposerEditorHandle>(null);

  const {
    masterEnvironmentId,
    masterEnv,
    canOperate,
    bot,
    botDisplayName,
    sendingDraft,
    sendDraftMessage,
  } = useMobileBotTopics({ loadArchived: false });

  const serverConfig = useEnvironmentServerConfig(masterEnvironmentId);
  const environmentRuntime = useRemoteEnvironmentRuntime(masterEnvironmentId);
  const { onReconnectEnvironment } = useRemoteConnections();
  const connectionState = environmentRuntime?.connectionState ?? "offline";
  const [draft, setDraft] = useAtom(botTopicDraftAtom(masterEnvironmentId));

  const draftKey =
    masterEnvironmentId === null ? null : `fork-bot:new-topic:${masterEnvironmentId}`;

  const resolvedBotModel = resolveBotDefaultModel(
    serverConfig?.providers ?? [],
    bot?.modelSelection ?? null,
    serverConfig?.settings.defaultModelSelection ?? null,
  );
  const effectiveModel = draft.modelSelection ?? resolvedBotModel;

  const header = (
    <AppBar
      title={t("New topic")}
      subtitle={masterEnv ? `${botDisplayName} · ${masterEnv.label}` : botDisplayName}
      onBack={() => navigation.goBack()}
      hideBottomBorder
    />
  );

  if (masterEnvironmentId === null || draftKey === null || effectiveModel === null) {
    return (
      <ThreadScreenFallback header={header}>
        <View className="flex-1 justify-center px-6">
          <EmptyState
            variant="plain"
            title={masterEnvironmentId === null ? t("Host offline") : t("Select a model")}
            detail={
              masterEnvironmentId === null
                ? t("Could not load Bot settings")
                : t("Bot workspace is not ready yet")
            }
          />
        </View>
      </ThreadScreenFallback>
    );
  }

  const handleOpenModelPicker = () => {
    openBotModelPicker({
      environmentId: masterEnvironmentId,
      selectedModel: effectiveModel,
      onChange: (modelSelection) => setDraft((current) => ({ ...current, modelSelection })),
    });
    navigation.dispatch(StackActions.push("BotModelPicker"));
  };

  const handleSend = async (): Promise<MessageId | null> => {
    if (!canOperate || sendingDraft) return null;
    const text = getComposerDraftSnapshot(draftKey).text.trim();
    if (text.length === 0) return null;
    const launchedId = await sendDraftMessage(text, effectiveModel);
    if (launchedId === null) return null;
    promptInputRef.current?.blur();
    clearComposerDraftContent(draftKey, {
      clearModelSelection: true,
      clearWorkspaceSelection: true,
    });
    setDraft(emptyBotTopicDraft);
    navigation.dispatch(
      StackActions.replace("BotTopic", {
        environmentId: String(masterEnvironmentId),
        threadId: String(launchedId),
      }),
    );
    return MessageId.make(creationMetadata.messageId);
  };

  const hero = (
    <View className="items-center gap-3 px-6">
      <View className="size-12 items-center justify-center rounded-full bg-primary/12">
        <SymbolView name="fork.bot" size={24} tintColorClassName="accent-primary" />
      </View>
      <Text className="text-center text-2xl font-t3-medium tracking-tight text-foreground">
        {t("Start a conversation with Bot")}
      </Text>
      <Text className="max-w-[300px] text-center text-sm leading-5 text-foreground-muted">
        {bot?.description?.trim() ||
          t(
            "Bot coordinates requirements, board cards, scheduled check-ins, and dispatches execution threads to your hosts.",
          )}
      </Text>
    </View>
  );

  const heroViewport = (headerInset: number, bottomInset: number, viewportHeight: number) =>
    viewportHeight < SHORT_DRAFT_VIEWPORT_HEIGHT ? null : (
      <NativeScrollEdgeEffectsContext
        value={{ top: "hidden", bottom: "hidden", left: "hidden", right: "hidden" }}
      >
        <View
          collapsable={false}
          style={{
            position: "absolute",
            top: headerInset,
            bottom: bottomInset,
            left: 0,
            right: 0,
            overflow: "hidden",
          }}
        >
          <ScrollView
            alwaysBounceVertical={false}
            className="flex-1"
            contentInsetAdjustmentBehavior="never"
            contentContainerClassName="grow items-center"
            contentContainerStyle={{ paddingVertical: 24 }}
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            style={{ flex: 1 }}
          >
            <View style={{ flexGrow: 1 }} />
            {hero}
            <View style={{ flexGrow: 2 }} />
          </ScrollView>
        </View>
      </NativeScrollEdgeEffectsContext>
    );

  const draftControls = () =>
    draft.modelSelection !== null ? (
      <View className="flex-row items-center px-2 pb-1">
        <ComposerInlineControl
          accessibilityLabel={t("Use Bot default model")}
          disabled={sendingDraft}
          icon="arrow.uturn.backward"
          label={t("Use Bot default model")}
          showChevron={false}
          onPress={() => setDraft((current) => ({ ...current, modelSelection: null }))}
        />
      </View>
    ) : null;

  const thread = draftThreadShell(
    {
      environmentId: masterEnvironmentId,
      projectId: bot?.projectId ?? ProjectId.make("project:fork-bot:pending"),
      threadId: ThreadId.make(creationMetadata.threadId),
      modelSelection: effectiveModel,
      runtimeMode: "auto",
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      branch: null,
      worktreePath: null,
      createdAt: creationMetadata.createdAt,
    },
    m,
  );

  return (
    <ThreadScreenBinding
      environmentId={masterEnvironmentId}
      header={header}
      draftMode={{
        content: heroViewport,
        controls: draftControls,
        editorRef: promptInputRef,
        sendBlockedReason: sendingDraft ? t("Loading…") : null,
        interactionLocked: sendingDraft,
        placeholder: t("Ask Bot anything…"),
        hideAttachments: true,
        onOpenModelPicker: handleOpenModelPicker,
      }}
      canOperateThread={canOperate}
      selectedThread={thread}
      selectedThreadDetailRef={null}
      contentPresentation={{ kind: "ready" }}
      screenTone={connectionTone(
        connectionState,
        environmentRuntime?.connectionAwaitingApproval === true,
        m,
      )}
      connectionError={
        environmentRuntime ? runtimeConnectionErrorText(environmentRuntime, m) : null
      }
      environmentLabel={masterEnv?.label ?? null}
      feedbackSubmissions={[]}
      onDismissFeedback={() => {}}
      selectedThreadFeed={[]}
      activityRun={null}
      activeWorkStartedAt={null}
      isCompacting={false}
      creationState={null}
      activePendingApproval={null}
      activePendingApprovals={[]}
      respondingApprovalId={null}
      activePendingUserInput={null}
      activePendingUserInputDrafts={{}}
      activePendingUserInputAnswers={null}
      respondingUserInputId={null}
      connectionStateLabel={connectionState}
      activeThreadBusy={false}
      canStopThread={false}
      queuedRunEdit={null}
      composerDraftKey={draftKey}
      followUpBehavior="queue"
      canSteerActiveTurn={false}
      isSavingQueuedEdit={false}
      onCancelQueuedRunEdit={() => {}}
      onRemoveQueuedEditAttachment={() => {}}
      projectWorkspaceRoot={null}
      threadCwd={null}
      selectedThreadQueueCount={0}
      queuedMessages={[]}
      dispatchingMessageId={null}
      serverConfig={serverConfig}
      usesAutomaticContentInsets
      onOpenConnectionEditor={() => navigation.navigate("Connections")}
      onChangeDraftMessage={(text) => setComposerDraftText(draftKey, text)}
      onPickDraftMedia={async () => {}}
      onPickDraftFiles={async () => {}}
      onNativePasteImages={async () => false}
      onNativePasteText={async () => false}
      onRemoveDraftImage={() => {}}
      onStopThread={() => {}}
      onResumeQueue={null}
      onSendMessage={handleSend}
      offersSideChat={false}
      onSendCommand={async () => null}
      onReconnectEnvironment={() => onReconnectEnvironment(masterEnvironmentId)}
      canSwitchThreadProvider
      onRespondToApproval={async () => {}}
      onSelectUserInputOption={() => {}}
      onChangeUserInputCustomAnswer={() => {}}
      onSubmitUserInput={async () => {}}
      onDismissUserInput={async () => {}}
    />
  );
}
