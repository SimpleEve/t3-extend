// fork: inline approval and user-input cards rendered directly inside mobile BoardTaskDetailScreen.
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import type { BoardLinkedThreadView } from "@t3tools/client-runtime/fork/board/boardProjection";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { questionAnswerModel } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Notice } from "../../components/ui/Notice";
import { PendingApprovalCard } from "../../features/threads/PendingApprovalCard";
import { useT } from "../../hooks/useT";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreads,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export function BoardInlinePendingActions(props: {
  readonly linkedThread: BoardLinkedThreadView;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const t = useT();
  const { environmentId, threadId, thread } = props.linkedThread;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

  useAtomMount(environmentThreads.stateAtom(environmentId, threadId));
  const pending = useAtomValue(
    environmentThreadDetails.pendingRequestsAtom({ environmentId, threadId }),
  );

  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });

  const [respondingApprovalId, setRespondingApprovalId] = useState<RuntimeRequestId | null>(null);
  const [respondingUserInputId, setRespondingUserInputId] = useState<RuntimeRequestId | null>(null);
  const [draftsByRequest, setDraftsByRequest] = useState<
    Record<string, Record<string, PendingUserInputDraftAnswer>>
  >({});

  if (pending === null) {
    return (
      <View className="flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-grouped-card p-3.5">
        <AppActivityIndicator colorClassName="accent-icon-muted" />
        <Text className="text-xs text-foreground-muted">{t("Loading thread details…")}</Text>
      </View>
    );
  }

  const hasApprovals = pending.approvals.length > 0;
  const hasInputs = pending.userInputs.length > 0;

  if (!hasApprovals && !hasInputs) {
    if (props.linkedThread.hasPendingSubagentRequest) {
      return (
        <View className="gap-2">
          <Notice
            icon="exclamationmark.triangle"
            message={t("Waiting on a subagent or background task. Open the thread to respond.")}
          />
          <Button
            size="compact"
            label={t("Open thread")}
            onPress={() => props.onOpenThread(environmentId, threadId)}
          />
        </View>
      );
    }
    return null;
  }

  const handleApproval = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => {
    if (!canOperate) return;
    setRespondingApprovalId(requestId);
    const result = await respondToApproval({
      environmentId,
      input: { threadId, requestId, decision },
    });
    setRespondingApprovalId(null);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        t("Pending human action"),
        failure instanceof Error ? failure.message : String(failure),
      );
    }
    return result;
  };

  return (
    <View className="gap-3">
      {pending.approvals.map((approval) => (
        <PendingApprovalCard
          key={approval.requestId}
          environmentId={environmentId}
          canOperateThread={canOperate}
          approval={approval}
          respondingApprovalId={respondingApprovalId}
          onRespond={handleApproval}
        />
      ))}

      {pending.userInputs.map((request) => {
        const draftMap = draftsByRequest[request.requestId] ?? {};
        const answers = buildPendingUserInputAnswers(request.questions, draftMap);
        const busy = respondingUserInputId === request.requestId;
        const live = request.responseCapability !== "not_resumable";

        const submit = async () => {
          if (!canOperate || !live || !answers || busy) return;
          setRespondingUserInputId(request.requestId);
          const result = await respondToUserInput({
            environmentId,
            input: {
              threadId,
              requestId: request.requestId,
              answers,
              ...questionAnswerModel(request, thread?.modelSelection ?? undefined, undefined),
            },
          });
          setRespondingUserInputId(null);
          if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
            const failure = squashAtomCommandFailure(result);
            Dialog.alert(
              t("Waiting for your answer"),
              failure instanceof Error ? failure.message : String(failure),
            );
          }
        };

        return (
          <View
            key={request.requestId}
            className="gap-3 rounded-2xl border border-warning/40 bg-grouped-card p-4"
          >
            <View className="flex-row items-center justify-between gap-2">
              <Text className="font-t3-bold text-xs uppercase text-warning-foreground">
                {t("Waiting for your answer")}
              </Text>
              <Button
                size="compact"
                tone="text"
                label={t("Open thread")}
                onPress={() => props.onOpenThread(environmentId, threadId)}
              />
            </View>

            {request.questions.map((question) => {
              const draft = draftMap[question.id];
              return (
                <View key={question.id} className="gap-2">
                  <Text className="text-sm font-t3-medium text-foreground">
                    {question.question}
                  </Text>
                  {question.options && question.options.length > 0 ? (
                    <ListSection>
                      {question.options.map((option, index) => {
                        const selected = isPendingUserInputOptionSelected(
                          question,
                          draft,
                          option.label,
                        );
                        return (
                          <ListChoiceRow
                            key={option.label}
                            label={option.label}
                            description={option.description}
                            selected={selected}
                            separated={index > 0}
                            disabled={!canOperate || !live || busy}
                            onPress={() =>
                              setDraftsByRequest((prev) => ({
                                ...prev,
                                [request.requestId]: {
                                  ...prev[request.requestId],
                                  [question.id]: togglePendingUserInputOptionSelection(
                                    question,
                                    prev[request.requestId]?.[question.id],
                                    option.label,
                                  ),
                                },
                              }))
                            }
                          />
                        );
                      })}
                    </ListSection>
                  ) : null}
                  {question.allowCustomAnswer !== false ? (
                    <AppTextInput
                      editable={canOperate && live && !busy}
                      value={draft?.customAnswer ?? ""}
                      onChangeText={(text) =>
                        setDraftsByRequest((prev) => ({
                          ...prev,
                          [request.requestId]: {
                            ...prev[request.requestId],
                            [question.id]: setPendingUserInputCustomAnswer(
                              question,
                              prev[request.requestId]?.[question.id],
                              text,
                            ),
                          },
                        }))
                      }
                      placeholder={t("Type your answer…")}
                      className="min-h-11 rounded-xl px-3 py-2 text-sm"
                    />
                  ) : null}
                </View>
              );
            })}

            {!live ? (
              <Notice
                message={t("Provider process is no longer live. Open the thread to continue.")}
              />
            ) : (
              <Button
                size="compact"
                tone="primary"
                label={t("Send")}
                disabled={!canOperate || !answers || busy}
                loading={busy}
                onPress={() => void submit()}
              />
            )}
          </View>
        );
      })}
    </View>
  );
}
