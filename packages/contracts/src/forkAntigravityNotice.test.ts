import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  ANTIGRAVITY_AUTH_NOTICE_CODES,
  ANTIGRAVITY_INSTALL_NOTICE_CODES,
  ANTIGRAVITY_PROVIDER_NOTICE_CODES,
  ANTIGRAVITY_SETUP_NOTICE_CODES,
  ANTIGRAVITY_TURN_NOTICE_CODES,
  LocalizedNotice,
} from "./forkAntigravityNotice.ts";
import { OrchestrationV2ProviderFailure } from "./orchestrationV2.ts";
import { ProviderAuthState, ProviderInstallState, ProviderSetupError } from "./providerSetup.ts";

const decodeFailure = Schema.decodeUnknownSync(OrchestrationV2ProviderFailure);
const decodeState = Schema.decodeUnknownSync(ProviderAuthState);
const decodeInstall = Schema.decodeUnknownSync(ProviderInstallState);
const installState = {
  driver: "antigravity",
  operationId: null,
  phase: "downloading",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
};
const decodeNotice = Schema.decodeUnknownSync(LocalizedNotice);

const failure = {
  class: "usage_limit",
  message: "s•••@example.com used its Antigravity quota. Switched to t•••@example.com.",
  code: null,
  retryable: true,
};
const authState = {
  instanceId: "antigravity",
  phase: "cancelled",
  flowId: null,
  authorizationUrl: null,
  expiresAt: null,
  message: "Google sign-in was cancelled.",
};
const notice = { code: "accountSwitched", params: { from: "s•••@example.com", group: "gemini" } };

// fork: the structured notice rides beside the English `message`; neither side may need the other.
describe("localized notices on the wire", () => {
  it("decodes a provider failure without the field, as every other provider sends it", () => {
    const decoded = decodeFailure(failure);
    expect(decoded.message).toBe(failure.message);
    expect(decoded).not.toHaveProperty("i18n");
  });

  it("decodes a provider failure that carries a notice, keeping the English message", () => {
    const decoded = decodeFailure({ ...failure, i18n: notice });
    expect(decoded.i18n).toEqual(notice);
    expect(decoded.message).toBe(failure.message);
  });

  it("decodes an auth state with and without the field", () => {
    expect(decodeState(authState)).not.toHaveProperty("i18n");
    expect(decodeState({ ...authState, i18n: { code: "authCancelled" } }).i18n).toEqual({
      code: "authCancelled",
    });
  });

  it("accepts a code this build does not know, so a newer server never fails the state", () => {
    expect(decodeFailure({ ...failure, i18n: { code: "somethingNewer" } }).i18n?.code).toBe(
      "somethingNewer",
    );
  });

  it("rejects a notice whose params are not strings", () => {
    expect(() => decodeFailure({ ...failure, i18n: { code: "x", params: { n: 1 } } })).toThrow();
    expect(() => decodeNotice({ code: "" })).toThrow();
  });

  it("keeps every code unique and short enough to decode", () => {
    const codes = [
      ...ANTIGRAVITY_TURN_NOTICE_CODES,
      ...ANTIGRAVITY_AUTH_NOTICE_CODES,
      ...ANTIGRAVITY_INSTALL_NOTICE_CODES,
      ...ANTIGRAVITY_PROVIDER_NOTICE_CODES,
      ...ANTIGRAVITY_SETUP_NOTICE_CODES,
    ];
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(decodeNotice({ code }).code).toBe(code);
  });

  it("is dropped by a client that predates the field, which then shows the English", () => {
    const before = Schema.Struct({
      class: Schema.String,
      message: Schema.String,
      code: Schema.NullOr(Schema.String),
      retryable: Schema.NullOr(Schema.Boolean),
    });
    const decoded = Schema.decodeUnknownSync(before)({ ...failure, i18n: notice });
    expect(decoded).toEqual(failure);
  });

  it("decodes an install state with and without a notice", () => {
    const wire = { ...installState, message: "Downloading Google's official Antigravity runtime." };
    expect(decodeInstall(wire)).not.toHaveProperty("i18n");
    expect(decodeInstall({ ...wire, i18n: { code: "installDownloading" } }).i18n).toEqual({
      code: "installDownloading",
    });
    expect(decodeInstall({ ...wire, i18n: { code: "installDownloading" } }).message).toBe(
      wire.message,
    );
  });

  it("decodes a setup error with and without a notice, keeping its English as the message", () => {
    const wire = {
      _tag: "ProviderSetupError",
      instanceId: "antigravity",
      operation: "respond",
      detail: "Paste the code.",
    };
    const decodeError = Schema.decodeUnknownSync(ProviderSetupError);
    expect(decodeError(wire)).not.toHaveProperty("i18n");
    expect(decodeError({ ...wire, i18n: { code: "setupPasteCode" } }).i18n).toEqual({
      code: "setupPasteCode",
    });
    expect(decodeError({ ...wire, i18n: { code: "setupPasteCode" } }).message).toBe(wire.detail);
  });
});
