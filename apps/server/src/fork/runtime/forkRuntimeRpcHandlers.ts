// fork: thin WS RPC handler bindings for ForkRuntimeService.
import {
  FORK_RUNTIME_WS_METHODS,
  type ForkRuntimeCleanCachesInput,
  type ForkRuntimeCleanSafeInput,
  type ForkRuntimeDeleteBranchInput,
  type ForkRuntimeKillHeadlessBrowserInput,
  type ForkRuntimeRemoveWorktreeInput,
  type ForkRuntimeSetIdleBrowserReclaimInput,
  type ForkRuntimeSnapshotInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ForkRuntimeService from "./ForkRuntimeService.ts";

export const makeForkRuntimeRpcHandlers = Effect.fn("makeForkRuntimeRpcHandlers")(function* () {
  const runtime = yield* ForkRuntimeService.ForkRuntimeService;
  const M = FORK_RUNTIME_WS_METHODS;

  return {
    [M.snapshot]: (input: ForkRuntimeSnapshotInput) => runtime.snapshot(input),
    [M.removeWorktree]: (input: ForkRuntimeRemoveWorktreeInput) => runtime.removeWorktree(input),
    [M.deleteBranch]: (input: ForkRuntimeDeleteBranchInput) => runtime.deleteBranch(input),
    [M.killHeadlessBrowser]: (input: ForkRuntimeKillHeadlessBrowserInput) =>
      runtime.killHeadlessBrowser(input),
    [M.cleanOrphanBrowsers]: () => runtime.cleanOrphanBrowsers,
    [M.cleanCaches]: (input: ForkRuntimeCleanCachesInput) => runtime.cleanCaches(input),
    [M.cleanSafe]: (input: ForkRuntimeCleanSafeInput) => runtime.cleanSafe(input),
    [M.setIdleBrowserReclaim]: (input: ForkRuntimeSetIdleBrowserReclaimInput) =>
      runtime.setIdleBrowserReclaim(input),
  };
});
