// fork: shared RPC subscriptions, queries, and commands for Master Bot and Project Board.
import { FORK_BOARD_WS_METHODS, ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../../state/runtime.ts";

const serial = {
  mode: "serial" as const,
  key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
};

export function createForkBoardRpc<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const boardSnapshotAtom = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:fork-board:subscribe",
    tag: FORK_BOARD_WS_METHODS.boardSubscribe,
    idleTtlMs: 60_000,
  });

  const botStateAtom = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:fork-bot:state",
    tag: FORK_BOARD_WS_METHODS.botGetState,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
  });

  const commands = {
    updateBotProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-bot:update-profile",
      tag: FORK_BOARD_WS_METHODS.botUpdateProfile,
      concurrency: serial,
    }),
    newBotTopic: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-bot:new-topic",
      tag: FORK_BOARD_WS_METHODS.botNewTopic,
      concurrency: serial,
    }),
    createTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:create-task",
      tag: FORK_BOARD_WS_METHODS.boardCreateTask,
      concurrency: serial,
    }),
    batchCreateTasks: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:batch-create-tasks",
      tag: FORK_BOARD_WS_METHODS.boardBatchCreateTasks,
      concurrency: serial,
    }),
    quickCapture: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:quick-capture",
      tag: FORK_BOARD_WS_METHODS.boardQuickCapture,
      concurrency: serial,
    }),
    retryEnrichment: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:retry-enrichment",
      tag: FORK_BOARD_WS_METHODS.boardRetryEnrichment,
      concurrency: serial,
    }),
    extractFromThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:extract-from-thread",
      tag: FORK_BOARD_WS_METHODS.boardExtractFromThread,
      concurrency: serial,
    }),
    updateIntakeSettings: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:update-intake-settings",
      tag: FORK_BOARD_WS_METHODS.boardUpdateIntakeSettings,
      concurrency: serial,
    }),
    updateTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:update-task",
      tag: FORK_BOARD_WS_METHODS.boardUpdateTask,
      concurrency: serial,
    }),
    moveStage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:move-stage",
      tag: FORK_BOARD_WS_METHODS.boardMoveStage,
      concurrency: serial,
    }),
    archiveTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:archive-task",
      tag: FORK_BOARD_WS_METHODS.boardArchiveTask,
      concurrency: serial,
    }),
    restoreTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:restore-task",
      tag: FORK_BOARD_WS_METHODS.boardRestoreTask,
      concurrency: serial,
    }),
    deleteTask: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:delete-task",
      tag: FORK_BOARD_WS_METHODS.boardDeleteTask,
      concurrency: serial,
    }),
    linkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:link-thread",
      tag: FORK_BOARD_WS_METHODS.boardLinkThread,
      concurrency: serial,
    }),
    unlinkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:unlink-thread",
      tag: FORK_BOARD_WS_METHODS.boardUnlinkThread,
      concurrency: serial,
    }),
    promoteThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:promote-thread",
      tag: FORK_BOARD_WS_METHODS.boardPromoteThread,
      concurrency: serial,
    }),
    setManualNeedsYou: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:set-manual-needs-you",
      tag: FORK_BOARD_WS_METHODS.boardSetManualNeedsYou,
      concurrency: serial,
    }),
    launchThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:fork-board:launch-thread",
      tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
      concurrency: serial,
    }),
  };

  return { boardSnapshotAtom, botStateAtom, commands } as const;
}
