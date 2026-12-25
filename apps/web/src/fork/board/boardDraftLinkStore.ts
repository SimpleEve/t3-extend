// fork: attaches a project board task card to a native draft chat (never auto-sends; links & moves to Doing on send).
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  awaitAtomResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  FORK_BOT_PROJECT_ID_PREFIX,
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
import { create } from "zustand";

import {
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type DraftId,
} from "../../composerDraftStore";
import { readComposerImageBytes } from "../../components/chat/composerAttachmentFiles";
import { toastManager } from "../../components/ui/toast";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useClientSettings } from "../../hooks/useSettings";
import { startAttachmentUpload } from "../../lib/attachmentUploadQueue";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { assetEnvironment } from "../../state/assets";
import { useProjects } from "../../state/entities";
import { readPreparedConnection } from "../../state/session";
import { openNewThreadAsPicked } from "../chatTabsNewThread";
import { forkBoardCommands, useBoardEnvironments } from "./boardStore";

export interface AttachedBoardTaskDraft {
  readonly draftId: DraftId;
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
}

interface BoardDraftLinkStoreState {
  readonly attachedByDraftId: Readonly<Record<string, AttachedBoardTaskDraft>>;
  readonly attachTask: (attached: AttachedBoardTaskDraft) => void;
  readonly detachTask: (draftId: DraftId) => void;
}

export const useBoardDraftLinkStore = create<BoardDraftLinkStoreState>()((set) => ({
  attachedByDraftId: {},
  attachTask: (attached) =>
    set((state) => ({
      attachedByDraftId: {
        ...state.attachedByDraftId,
        [attached.draftId]: attached,
      },
    })),
  detachTask: (draftId) =>
    set((state) => {
      if (!(draftId in state.attachedByDraftId)) return state;
      const next = { ...state.attachedByDraftId };
      delete next[draftId];
      return { attachedByDraftId: next };
    }),
}));

export function getAttachedBoardTask(draftId: DraftId | null): AttachedBoardTaskDraft | null {
  if (draftId === null) return null;
  return useBoardDraftLinkStore.getState().attachedByDraftId[draftId] ?? null;
}

import {
  buildBoardTaskBriefMarkdown,
  formatAttachedBoardTaskMessage,
} from "@t3tools/client-runtime/fork/board/boardDraftBrief";
export { buildBoardTaskBriefMarkdown, formatAttachedBoardTaskMessage };

export async function linkAttachedBoardTaskOnSend(input: {
  readonly attached: AttachedBoardTaskDraft;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): Promise<void> {
  useBoardDraftLinkStore.getState().detachTask(input.attached.draftId);
  const linkResult = await runAtomCommand(
    appAtomRegistry,
    forkBoardCommands.linkThread,
    {
      environmentId: input.attached.masterEnvironmentId,
      input: {
        taskId: input.attached.taskId,
        environmentId: input.environmentId,
        threadId: input.threadId,
        role: input.attached.existingLinksCount === 0 ? "primary" : "subtask",
      },
    },
    { label: "fork-board:link-on-draft-send", reportFailure: false },
  );
  if (linkResult._tag !== "Success") {
    if (!isAtomCommandInterrupted(linkResult)) {
      const failure = squashAtomCommandFailure(linkResult);
      toastManager.add({
        type: "warning",
        title: failure instanceof Error ? failure.message : String(failure),
      });
    }
    return;
  }
  if (input.attached.stage === "todo" || input.attached.stage === "idea") {
    const stageResult = await runAtomCommand(
      appAtomRegistry,
      forkBoardCommands.moveStage,
      {
        environmentId: input.attached.masterEnvironmentId,
        input: { taskId: input.attached.taskId, stage: "doing" },
      },
      { label: "fork-board:move-doing-on-draft-send", reportFailure: false },
    );
    if (stageResult._tag !== "Success" && !isAtomCommandInterrupted(stageResult)) {
      const failure = squashAtomCommandFailure(stageResult);
      toastManager.add({
        type: "warning",
        title: failure instanceof Error ? failure.message : String(failure),
      });
    }
  }
}

async function hydrateBoardTaskAttachmentsIntoDraft(input: {
  readonly draftId: DraftId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly masterEnvironmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ForkBoardAttachment>;
}): Promise<void> {
  if (input.attachments.length === 0) return;
  const connection = readPreparedConnection(input.masterEnvironmentId);
  if (connection === null) return;
  const loadedImages: Array<ComposerImageAttachment> = [];
  const loadedFiles: Array<ComposerFileAttachment> = [];
  for (const attachment of input.attachments) {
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
    if (Option.isNone(minted)) continue;
    const absoluteUrl = resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl);
    if (absoluteUrl === null) continue;
    const response = await fetch(absoluteUrl).catch(() => null);
    if (!response || !response.ok) continue;
    const blob = await response.blob().catch(() => null);
    if (!blob || blob.size === 0) continue;

    if (attachment.type === "image") {
      const mimeType = attachment.mimeType || blob.type || "image/png";
      const file = new File([blob], attachment.name, { type: mimeType });
      await readComposerImageBytes(file);
      loadedImages.push({
        type: "image",
        id: `board-draft-${attachment.id}`,
        name: attachment.name,
        mimeType,
        sizeBytes: file.size,
        previewUrl: URL.createObjectURL(file),
        file,
      });
    } else {
      const mimeType = attachment.mimeType || blob.type || "application/octet-stream";
      const file = new File([blob], attachment.name, { type: mimeType });
      loadedFiles.push({
        type: "file",
        id: `board-draft-${attachment.id}`,
        name: attachment.name,
        mimeType,
        sizeBytes: file.size,
        file,
      });
    }
  }
  const store = useComposerDraftStore.getState();
  if (loadedImages.length > 0) {
    const addedImageIds = store.addImages(input.draftId, loadedImages);
    const addedImageSet = new Set(addedImageIds);
    for (const image of loadedImages) {
      if (!addedImageSet.has(image.id)) {
        URL.revokeObjectURL(image.previewUrl);
        continue;
      }
      startAttachmentUpload({
        environmentId: input.targetEnvironmentId,
        image,
        draftTarget: input.draftId,
      });
    }
  }
  if (loadedFiles.length > 0) {
    const { committedIds } = store.addFiles(input.draftId, loadedFiles);
    const committedSet = new Set(committedIds);
    for (const fileAttachment of loadedFiles) {
      if (!committedSet.has(fileAttachment.id)) continue;
      startAttachmentUpload({
        environmentId: input.targetEnvironmentId,
        image: fileAttachment,
        draftTarget: input.draftId,
      });
    }
  }
}

export type OpenBoardTaskChatOutcome =
  | { readonly opened: true; readonly draftId: DraftId }
  | { readonly opened: false; readonly reason: "missing_project" | "failed" };

export function useOpenBoardTaskChat() {
  const openNewThread = useNewThreadHandler();
  const rawProjects = useProjects();
  const environments = useBoardEnvironments();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);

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
    const best = candidates.toSorted((left, right) => score(right) - score(left))[0];
    return best ? scopeProjectRef(best.environmentId, best.id) : null;
  };

  const openTaskChat = async (input: {
    readonly task: ForkBoardTask;
    readonly masterEnvironmentId: EnvironmentId;
    readonly override?: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };
    readonly starterPrompt?: string;
  }): Promise<OpenBoardTaskChatOutcome> => {
    const projectRef = resolveProjectRefForTask(
      input.task,
      input.masterEnvironmentId,
      input.override,
    );
    if (projectRef === null) {
      return { opened: false, reason: "missing_project" };
    }
    const opened = await openNewThreadAsPicked(() =>
      openNewThread(projectRef, {
        ...(input.starterPrompt !== undefined ? { prompt: input.starterPrompt } : {}),
        explicitMachine: input.override !== undefined || input.task.preferredEnvironmentId !== null,
      }),
    );
    if (opened === null) {
      return { opened: false, reason: "failed" };
    }
    const attachments = input.task.attachments ?? [];
    useBoardDraftLinkStore.getState().attachTask({
      draftId: opened.draftId,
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
      attachments,
      stage: input.task.stage,
      existingLinksCount: input.task.links.length,
      projectLabel: input.task.projectLabel,
    });
    if (attachments.length > 0) {
      void hydrateBoardTaskAttachmentsIntoDraft({
        draftId: opened.draftId,
        targetEnvironmentId: projectRef.environmentId,
        masterEnvironmentId: input.masterEnvironmentId,
        attachments,
      });
    }
    return { opened: true, draftId: opened.draftId };
  };

  return { openTaskChat, resolveProjectRefForTask };
}
