import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  FORK_THEME_BACKGROUND_WS_METHODS,
  ThemeBackgroundUploadResult,
  type EnvironmentThemeId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { readPreparedConnection } from "../../state/session";
import {
  checkBackgroundFile,
  refusalOfStatus,
  type BackgroundRefusal,
} from "./backgroundUpload.logic";

// fork: sends a picture chosen in the studio to the environment that publishes themes.

export const themeBackgroundUpload = {
  createUploadUrl: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-command:theme-backgrounds:create-upload-url",
    tag: FORK_THEME_BACKGROUND_WS_METHODS.createUploadUrl,
  }),
  adoptPublished: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-command:theme-backgrounds:adopt-published",
    tag: FORK_THEME_BACKGROUND_WS_METHODS.adoptPublished,
  }),
};

/** Has the server keep the picture published beside a theme as a stored background; no bytes travel. */
export async function adoptPublishedThemeBackground(
  themeId: string,
): Promise<{ readonly ok: true; readonly hash: string } | { readonly ok: false }> {
  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (environmentId === null) return { ok: false };
  const adopted = await runAtomCommand(
    appAtomRegistry,
    themeBackgroundUpload.adoptPublished,
    { environmentId, input: { themeId: themeId as EnvironmentThemeId } },
    { reportFailure: false },
  );
  return adopted._tag === "Success" ? { ok: true, hash: adopted.value.hash } : { ok: false };
}

const decodeUploadResult = Schema.decodeUnknownOption(ThemeBackgroundUploadResult);

export type BackgroundUploadOutcome =
  | { readonly ok: true; readonly hash: string }
  | { readonly ok: false; readonly reason: BackgroundRefusal };

export async function uploadThemeBackground(file: File): Promise<BackgroundUploadOutcome> {
  const refusal = checkBackgroundFile(file);
  if (refusal !== null) return { ok: false, reason: refusal };

  const environmentId = appAtomRegistry.get(localEnvironmentIdAtom);
  if (environmentId === null) return { ok: false, reason: "failed" };
  const minted = await runAtomCommand(
    appAtomRegistry,
    themeBackgroundUpload.createUploadUrl,
    { environmentId, input: { sizeBytes: file.size } },
    { reportFailure: false },
  );
  if (minted._tag !== "Success") return { ok: false, reason: "failed" };
  const connection = readPreparedConnection(environmentId);
  const url = connection ? resolveAssetUrl(connection.httpBaseUrl, minted.value.relativeUrl) : null;
  if (url === null) return { ok: false, reason: "failed" };

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!response.ok) {
      return { ok: false, reason: refusalOfStatus(response.status) };
    }
    const result = decodeUploadResult(await response.json());
    return result._tag === "Some"
      ? { ok: true, hash: result.value.hash }
      : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
