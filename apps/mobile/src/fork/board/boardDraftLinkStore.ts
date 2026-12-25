// fork: attaches a project board task card to a mobile draft thread (never auto-sends; links & moves to Doing on send).
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  buildBoardTaskBriefMarkdown,
  formatAttachedBoardTaskMessage,
} from "@t3tools/client-runtime/fork/board/boardDraftBrief";
import { getUiLocale, translate } from "@t3tools/client-runtime/i18n";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { deriveLogicalProjectKeyFromSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  awaitAtomResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  FORK_BOT_PROJECT_ID_PREFIX,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  type EnvironmentId,
  type ForkBoardAcceptanceItem,
  type ForkBoardAttachment,
  type ForkBoardStage,
  type ForkBoardTask,
  type ForkBoardTaskKind,
  type ProjectId,
  type ScopedProjectRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import {
  createGeneratedComposerAttachment,
  removePersistedComposerAttachmentFile,
  type DraftComposerAttachment,
} from "../../lib/composerImages";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { assetEnvironment } from "../../state/assets";
import { useProjects } from "../../state/entities";
import { pendingThreadCreationOutcomesAtom } from "../../state/pending-thread-creation";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { environmentSession } from "../../state/session";
import type { QueuedBoardTaskLink } from "../../state/thread-outbox-model";
import { useSelectWorkspaceDetail } from "../../features/layout/workspace/useSelectWorkspaceDetail";
import { forkBoardCommands, useBoardEnvironments } from "./boardStore";

export { buildBoardTaskBriefMarkdown, formatAttachedBoardTaskMessage };

export interface MobileAttachedBoardTaskDraft {
  readonly requestId: string;
  readonly masterEnvironmentId: EnvironmentId;
  readonly taskId: string;
  readonly code: string;
  readonly title: string;
  readonly description: string;
  readonly taskKind: ForkBoardTaskKind | null;
  readonly rawInput: string;
  readonly confirmedScope: string;
  readonly constraints: string;
  readonly acceptance: ReadonlyArray<ForkBoardAcceptanceItem>;
  readonly attachments: ReadonlyArray<ForkBoardAttachment>;
  readonly stage: ForkBoardStage;
  readonly existingLinksCount: number;
  readonly projectLabel: string | null;
  readonly starterPrompt?: string;
}

const attachedByRequestIdAtom = Atom.make<Readonly<Record<string, MobileAttachedBoardTaskDraft>>>(
  {},
).pipe(Atom.keepAlive, Atom.withLabel("mobile-fork-board:draft-links"));

const hydratingByRequestIdAtom = Atom.make<Readonly<Record<string, boolean>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-fork-board:draft-hydrating"),
);

const handledCreationLinkMessageIds = new Set<string>();

function setDraftHydrating(requestId: string, hydrating: boolean): void {
  appAtomRegistry.update(hydratingByRequestIdAtom, (current) => {
    if (hydrating) {
      if (current[requestId] === true) return current;
      return { ...current, [requestId]: true };
    }
    if (!(requestId in current)) return current;
    const next = { ...current };
    delete next[requestId];
    return next;
  });
}

export function useIsHydratingBoardAttachments(requestId: string | null | undefined): boolean {
  return useAtomValue(hydratingByRequestIdAtom, (map) =>
    requestId ? map[requestId] === true : false,
  );
}

export function attachBoardTaskToDraft(attached: MobileAttachedBoardTaskDraft): void {
  appAtomRegistry.update(attachedByRequestIdAtom, (current) => ({
    ...current,
    [attached.requestId]: attached,
  }));
}

export function detachBoardTaskFromDraft(requestId: string): void {
  setDraftHydrating(requestId, false);
  appAtomRegistry.update(attachedByRequestIdAtom, (current) => {
    if (!(requestId in current)) return current;
    const next = { ...current };
    delete next[requestId];
    return next;
  });
}

export function getAttachedBoardTask(
  requestId: string | null | undefined,
): MobileAttachedBoardTaskDraft | null {
  if (!requestId) return null;
  return appAtomRegistry.get(attachedByRequestIdAtom)[requestId] ?? null;
}

export function useAttachedBoardTask(
  requestId: string | null | undefined,
): MobileAttachedBoardTaskDraft | null {
  return useAtomValue(attachedByRequestIdAtom, (map) =>
    requestId ? (map[requestId] ?? null) : null,
  );
}

export async function hydrateBoardTaskAttachmentsIntoDraft(input: {
  readonly requestId: string;
  readonly masterEnvironmentId: EnvironmentId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ForkBoardAttachment>;
  readonly maxBytes?: number;
  readonly isStillActive: () => boolean;
  readonly appendAttachments: (attachments: ReadonlyArray<DraftComposerAttachment>) => number;
}): Promise<void> {
  if (input.attachments.length === 0) return;
  const cleanupLoaded = async (items: ReadonlyArray<DraftComposerAttachment>) => {
    for (const item of items) {
      if (item.fileUri) {
        await removePersistedComposerAttachmentFile(item.fileUri).catch(() => undefined);
      }
    }
  };
  setDraftHydrating(input.requestId, true);
  const loaded: Array<DraftComposerAttachment> = [];
  let failedCount = 0;
  try {
    const prepared = appAtomRegistry.get(
      environmentSession.preparedConnectionValueAtom(input.masterEnvironmentId),
    );
    if (Option.isNone(prepared)) {
      failedCount = input.attachments.length;
    } else {
      const maxBytes = input.maxBytes ?? PROVIDER_SEND_TURN_MAX_FILE_BYTES;
      for (const attachment of input.attachments) {
        if (!input.isStillActive()) {
          await cleanupLoaded(loaded);
          return;
        }
        const minted = await Effect.runPromise(
          awaitAtomResult(
            appAtomRegistry,
            assetEnvironment.createUrl({
              environmentId: input.masterEnvironmentId,
              input: {
                resource: {
                  _tag: "attachment",
                  attachmentId: attachment.id,
                  fileName: attachment.name,
                  mimeType: attachment.mimeType,
                },
              },
            }),
          ).pipe(Effect.option),
        );
        if (Option.isNone(minted)) {
          failedCount += 1;
          continue;
        }
        const absoluteUrl = resolveAssetUrl(prepared.value.httpBaseUrl, minted.value.relativeUrl);
        if (absoluteUrl === null) {
          failedCount += 1;
          continue;
        }
        const response = await fetch(absoluteUrl).catch(() => null);
        if (!response || !response.ok) {
          failedCount += 1;
          continue;
        }
        const buffer = await response.arrayBuffer().catch(() => null);
        if (!buffer || buffer.byteLength === 0) {
          failedCount += 1;
          continue;
        }
        const generated = await createGeneratedComposerAttachment({
          name: attachment.name,
          contents: new Uint8Array(buffer),
          mimeType:
            attachment.mimeType ||
            (attachment.type === "image" ? "image/png" : "application/octet-stream"),
          maxBytes,
        }).catch(() => null);
        if (generated === null) {
          failedCount += 1;
          continue;
        }
        const sameHostRef =
          input.masterEnvironmentId === input.targetEnvironmentId
            ? {
                uploadedAttachmentId: attachment.id,
                uploadEnvironmentId: input.targetEnvironmentId,
              }
            : {};
        if (attachment.type === "image") {
          loaded.push({
            type: "image",
            id: generated.id,
            name: generated.name,
            mimeType: generated.mimeType,
            sizeBytes: generated.sizeBytes,
            previewUri: generated.fileUri,
            fileUri: generated.fileUri,
            ...sameHostRef,
          });
        } else {
          loaded.push({
            ...generated,
            ...sameHostRef,
          });
        }
      }
    }
    if (!input.isStillActive()) {
      await cleanupLoaded(loaded);
      return;
    }
    if (loaded.length > 0) {
      input.appendAttachments(loaded);
    }
    if (failedCount > 0) {
      const locale = getUiLocale();
      Dialog.alert(translate(locale, "Attachments"), translate(locale, "Upload failed"));
    }
  } finally {
    setDraftHydrating(input.requestId, false);
  }
}

async function linkBoardTaskAfterThreadCreation(input: {
  readonly link: QueuedBoardTaskLink;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): Promise<void> {
  const linkResult = await runAtomCommand(
    appAtomRegistry,
    forkBoardCommands.linkThread,
    {
      environmentId: input.link.masterEnvironmentId,
      input: {
        taskId: input.link.taskId,
        environmentId: input.environmentId,
        threadId: input.threadId,
        role: input.link.role,
      },
    },
    { label: "mobile-fork-board:link-on-draft-delivered", reportFailure: false },
  );
  if (linkResult._tag !== "Success") {
    if (!isAtomCommandInterrupted(linkResult)) {
      const failure = squashAtomCommandFailure(linkResult);
      Dialog.alert(input.link.code, failure instanceof Error ? failure.message : String(failure));
    }
    return;
  }
  // Check the fresh server stage so completed or archived tasks are never reopened by stale drafts.
  if (linkResult.value.stage === "todo" || linkResult.value.stage === "idea") {
    await runAtomCommand(
      appAtomRegistry,
      forkBoardCommands.moveStage,
      {
        environmentId: input.link.masterEnvironmentId,
        input: { taskId: input.link.taskId, stage: "doing" },
      },
      { label: "mobile-fork-board:move-doing-on-draft-delivered", reportFailure: false },
    );
  }
}

// Link board tasks only after outbox thread creation succeeds on the server.
appAtomRegistry.subscribe(
  pendingThreadCreationOutcomesAtom,
  (outcomes) => {
    for (const outcome of Object.values(outcomes)) {
      if (outcome.kind !== "delivered") continue;
      const link = outcome.message.creation?.boardTaskLink;
      if (!link) continue;
      if (handledCreationLinkMessageIds.has(outcome.message.messageId)) continue;
      handledCreationLinkMessageIds.add(outcome.message.messageId);
      void linkBoardTaskAfterThreadCreation({
        link,
        environmentId: outcome.message.environmentId,
        threadId: outcome.message.threadId,
      });
    }
  },
  { immediate: true },
);

export type OpenMobileBoardTaskChatOutcome =
  | { readonly opened: true; readonly requestId: string }
  | { readonly opened: false; readonly reason: "missing_project" };

export function useOpenBoardTaskChat() {
  const rawProjects = useProjects();
  const environments = useBoardEnvironments();
  const groupingSettings = useMobileProjectGroupingSettings();
  const selectDetail = useSelectWorkspaceDetail();

  const resolveProjectRefForTask = (
    task: Pick<ForkBoardTask, "projectKey" | "preferredEnvironmentId">,
    masterEnvironmentId: EnvironmentId | null,
    override?: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  ): ScopedProjectRef | null => {
    if (override) {
      return scopeProjectRef(override.environmentId, override.projectId);
    }
    if (!task.projectKey) return null;
    const connectedIds = new Set(
      environments.filter((env) => env.connected).map((env) => env.environmentId),
    );
    const candidates = rawProjects.filter((project) => {
      if (project.id.startsWith(FORK_BOT_PROJECT_ID_PREFIX)) return false;
      const logicalKey = deriveLogicalProjectKeyFromSettings(project, groupingSettings);
      return logicalKey === task.projectKey || project.id === task.projectKey;
    });
    if (candidates.length === 0) return null;
    const score = (project: (typeof candidates)[number]): number => {
      const isConnected = connectedIds.has(project.environmentId) ? 10 : 0;
      const matchesPreferred =
        task.preferredEnvironmentId !== null &&
        project.environmentId === task.preferredEnvironmentId
          ? 5
          : 0;
      const matchesMaster =
        masterEnvironmentId !== null && project.environmentId === masterEnvironmentId ? 2 : 0;
      return isConnected + matchesPreferred + matchesMaster;
    };
    const best = [...candidates].sort((left, right) => score(right) - score(left))[0];
    return best ? scopeProjectRef(best.environmentId, best.id) : null;
  };

  const openTaskChat = (input: {
    readonly task: ForkBoardTask;
    readonly masterEnvironmentId: EnvironmentId;
    readonly override?: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };
    readonly starterPrompt?: string;
  }): OpenMobileBoardTaskChatOutcome => {
    const projectRef = resolveProjectRefForTask(
      input.task,
      input.masterEnvironmentId,
      input.override,
    );
    if (projectRef === null) {
      return { opened: false, reason: "missing_project" };
    }
    const requestId = uuidv4();
    attachBoardTaskToDraft({
      requestId,
      masterEnvironmentId: input.masterEnvironmentId,
      taskId: input.task.id,
      code: input.task.code,
      title: input.task.title,
      description: input.task.description,
      taskKind: input.task.taskKind ?? null,
      rawInput: input.task.rawInput,
      confirmedScope: input.task.confirmedScope,
      constraints: input.task.constraints,
      acceptance: input.task.acceptance,
      attachments: input.task.attachments ?? [],
      stage: input.task.stage,
      existingLinksCount: input.task.links.length,
      projectLabel: input.task.projectLabel,
      ...(input.starterPrompt !== undefined ? { starterPrompt: input.starterPrompt } : {}),
    });
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          requestId,
          environmentId: String(projectRef.environmentId),
          projectId: String(projectRef.projectId),
        },
      },
    });
    return { opened: true, requestId };
  };

  return { openTaskChat, resolveProjectRefForTask };
}
