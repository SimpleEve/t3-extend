// fork: mobile image/file picker and upload lifecycle hook for board tasks, reusing composer primitives.
import {
  ChatAttachmentId,
  FORK_BOARD_MAX_ATTACHMENTS,
  type EnvironmentId,
  type ForkBoardAttachment,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useEffect, useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useT } from "../../hooks/useT";
import {
  releasePendingAttachmentUploads,
  uploadComposerAttachment,
} from "../../lib/attachmentUpload";
import {
  isComposerImageAttachment,
  pickComposerFiles,
  pickComposerMedia,
  removePersistedComposerAttachmentFile,
  type ComposerMediaSource,
  type DraftComposerAttachment,
} from "../../lib/composerImages";
import { useEnvironmentServerConfig } from "../../state/entities";
import { loadResizeImageAttachments } from "../../state/preferences";

export interface MobileBoardDraftAttachment {
  readonly localId: string;
  readonly draft: DraftComposerAttachment;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly previewUri?: string | undefined;
  readonly status: "uploading" | "ready" | "failed";
  readonly progress: number;
  readonly attachmentId?: ChatAttachmentId | undefined;
  readonly errorMessage?: string | undefined;
}

export function useMobileBoardAttachmentUploads(environmentId: EnvironmentId | null) {
  const t = useT();
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const [items, setItems] = useState<ReadonlyArray<MobileBoardDraftAttachment>>([]);
  const itemsRef = useRef(items);
  const envRef = useRef(environmentId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks latest upload entries for unmount cleanup and async callbacks
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks active environment for unmount cleanup
  useEffect(() => {
    envRef.current = environmentId;
  }, [environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up unsaved uploaded attachments and local temp files on unmount
  useEffect(
    () => () => {
      const envId = envRef.current;
      const uploadedIds: string[] = [];
      for (const item of itemsRef.current) {
        if (item.attachmentId !== undefined) uploadedIds.push(item.attachmentId);
        if (item.draft.fileUri) {
          void removePersistedComposerAttachmentFile(item.draft.fileUri);
        }
      }
      if (envId !== null && uploadedIds.length > 0) {
        void releasePendingAttachmentUploads(envId, uploadedIds).catch(() => undefined);
      }
    },
    [],
  );

  const startUpload = (entry: MobileBoardDraftAttachment) => {
    const envId = envRef.current;
    if (envId === null) return;
    void Effect.runPromise(
      uploadComposerAttachment(envId, entry.draft, (progress) => {
        setItems((prev) =>
          prev.map((item) =>
            item.localId === entry.localId && item.status === "uploading"
              ? { ...item, progress }
              : item,
          ),
        );
      }),
    )
      .then((attachmentId) => {
        setItems((prev) =>
          prev.map((item) =>
            item.localId === entry.localId
              ? {
                  ...item,
                  status: "ready",
                  progress: 1,
                  attachmentId: ChatAttachmentId.make(attachmentId),
                  errorMessage: undefined,
                }
              : item,
          ),
        );
      })
      .catch((error: unknown) => {
        setItems((prev) =>
          prev.map((item) =>
            item.localId === entry.localId
              ? {
                  ...item,
                  status: "failed",
                  errorMessage: error instanceof Error ? error.message : String(error),
                }
              : item,
          ),
        );
      });
  };

  const appendDrafts = (drafts: ReadonlyArray<DraftComposerAttachment>, existingSavedCount = 0) => {
    if (envRef.current === null || drafts.length === 0) return;
    const available = Math.max(
      0,
      FORK_BOARD_MAX_ATTACHMENTS - (itemsRef.current.length + existingSavedCount),
    );
    if (available === 0) {
      Dialog.alert(
        t("Attachments"),
        t("At most {count} attachments per task", { count: FORK_BOARD_MAX_ATTACHMENTS }),
      );
      return;
    }
    const accepted = drafts.slice(0, available);
    const rejected = drafts.slice(available);
    for (const item of rejected) {
      if (item.fileUri) void removePersistedComposerAttachmentFile(item.fileUri);
    }
    if (rejected.length > 0) {
      Dialog.alert(
        t("Attachments"),
        t("At most {count} attachments per task", { count: FORK_BOARD_MAX_ATTACHMENTS }),
      );
    }

    const nextEntries: Array<MobileBoardDraftAttachment> = accepted.map((draft) => {
      const isImage = isComposerImageAttachment(draft);
      return {
        localId: draft.id,
        draft,
        type: isImage ? "image" : "file",
        name: draft.name,
        mimeType: draft.mimeType,
        sizeBytes: draft.sizeBytes,
        previewUri: draft.type === "image" ? draft.previewUri : undefined,
        status: "uploading",
        progress: 0,
      };
    });
    setItems((prev) => [...prev, ...nextEntries]);
    for (const entry of nextEntries) {
      startUpload(entry);
    }
  };

  const pickMedia = async (source: ComposerMediaSource, existingSavedCount = 0) => {
    if (envRef.current === null) return;
    const result = await pickComposerMedia({
      existingCount: itemsRef.current.length + existingSavedCount,
      source,
      maxVideoBytes: serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes,
      resizeImages: await loadResizeImageAttachments(),
    });
    if (result.error) {
      Dialog.alert(t("Attachments"), result.error);
    }
    appendDrafts(result.attachments, existingSavedCount);
  };

  const pickFiles = async (existingSavedCount = 0) => {
    if (envRef.current === null) return;
    const maxBytes = serverConfig?.environment.capabilities.fileAttachments?.maxUploadBytes;
    if (maxBytes === undefined) {
      Dialog.alert(t("Attachments"), t("This server does not accept file attachments right now"));
      return;
    }
    const result = await pickComposerFiles({
      existingCount: itemsRef.current.length + existingSavedCount,
      maxBytes,
      resizeImages: await loadResizeImageAttachments(),
    });
    if (result.error) {
      Dialog.alert(t("Attachments"), result.error);
    }
    appendDrafts(result.files, existingSavedCount);
  };

  const retryItem = (localId: string) => {
    const target = itemsRef.current.find((item) => item.localId === localId);
    if (!target) return;
    setItems((prev) =>
      prev.map((item) =>
        item.localId === localId
          ? { ...item, status: "uploading", progress: 0, errorMessage: undefined }
          : item,
      ),
    );
    startUpload(target);
  };

  const removeItem = (localId: string) => {
    const target = itemsRef.current.find((item) => item.localId === localId);
    if (target) {
      if (target.draft.fileUri) {
        void removePersistedComposerAttachmentFile(target.draft.fileUri);
      }
      if (envRef.current !== null && target.attachmentId !== undefined) {
        void releasePendingAttachmentUploads(envRef.current, [target.attachmentId]).catch(
          () => undefined,
        );
      }
    }
    setItems((prev) => prev.filter((item) => item.localId !== localId));
  };

  const clearItems = (options?: { readonly keepUploadedOnServer?: boolean }) => {
    const envId = envRef.current;
    const toDelete: string[] = [];
    for (const item of itemsRef.current) {
      if (item.draft.fileUri) {
        void removePersistedComposerAttachmentFile(item.draft.fileUri);
      }
      if (!options?.keepUploadedOnServer && item.attachmentId !== undefined) {
        toDelete.push(item.attachmentId);
      }
    }
    if (envId !== null && toDelete.length > 0) {
      void releasePendingAttachmentUploads(envId, toDelete).catch(() => undefined);
    }
    setItems([]);
  };

  const toReadyAttachments = (): ReadonlyArray<ForkBoardAttachment> =>
    itemsRef.current.flatMap((entry): ReadonlyArray<ForkBoardAttachment> => {
      if (entry.status !== "ready" || entry.attachmentId === undefined) return [];
      return entry.type === "image"
        ? [
            {
              type: "image",
              id: entry.attachmentId,
              name: entry.name,
              mimeType: entry.mimeType,
              sizeBytes: entry.sizeBytes,
            },
          ]
        : [
            {
              type: "file",
              id: entry.attachmentId,
              name: entry.name,
              mimeType: entry.mimeType,
              sizeBytes: entry.sizeBytes,
            },
          ];
    });

  return {
    items,
    hasUploading: items.some((item) => item.status === "uploading"),
    hasFailed: items.some((item) => item.status === "failed"),
    pickMedia,
    pickFiles,
    retryItem,
    removeItem,
    clearItems,
    toReadyAttachments,
  };
}
