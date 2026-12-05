import {
  ANTIGRAVITY_AUTH_NOTICE_CODES,
  ANTIGRAVITY_INSTALL_NOTICE_CODES,
  ANTIGRAVITY_PROVIDER_NOTICE_CODES,
  ANTIGRAVITY_SETUP_NOTICE_CODES,
  ANTIGRAVITY_TURN_NOTICE_CODES,
  type LocalizedNotice,
  ProviderInstanceId,
  ProviderSetupError,
} from "@t3tools/contracts";
import { nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import { antigravityNoticeText } from "@t3tools/shared/fork/antigravityNoticeCopy";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { it as itEffect } from "@effect/vitest";
import { describe, expect, it } from "vite-plus/test";

import {
  ANTIGRAVITY_NOTICE_ENGLISH,
  antigravityNotice,
  antigravityNoticeForEnglish,
  withSetupNotice,
  withSetupNotices,
} from "./antigravityNotices.ts";
import type { ProviderAuthController } from "./ProviderAuthService.ts";

describe("Antigravity notices", () => {
  it("has English for every code the contract lists", () => {
    for (const code of [
      ...ANTIGRAVITY_TURN_NOTICE_CODES,
      ...ANTIGRAVITY_AUTH_NOTICE_CODES,
      ...ANTIGRAVITY_INSTALL_NOTICE_CODES,
      ...ANTIGRAVITY_PROVIDER_NOTICE_CODES,
      ...ANTIGRAVITY_SETUP_NOTICE_CODES,
    ]) {
      expect(ANTIGRAVITY_NOTICE_ENGLISH[code], code).toBeTypeOf("function");
    }
  });

  it("sends the code with params that are present, and none that are empty", () => {
    expect(antigravityNotice("authExitedCode", { code: "3" })).toEqual({
      message: "Antigravity exited unexpectedly with code 3. Start sign-in again.",
      i18n: { code: "authExitedCode", params: { code: "3" } },
    });
    expect(antigravityNotice("accountAlreadySwitched", { to: "" })).toEqual({
      message:
        "This Antigravity instance had already switched to another account after a usage limit. Continued this turn on it.",
      i18n: { code: "accountAlreadySwitched" },
    });
  });

  it("finds the code of a sentence written earlier, and none for any other text", () => {
    expect(antigravityNoticeForEnglish("Google sign-in expired. Start sign-in again.")).toEqual({
      code: "authExpired",
    });
    expect(antigravityNoticeForEnglish("Could not start Antigravity sign-in.")).toEqual({
      code: "authStartFailed",
    });
    expect(antigravityNoticeForEnglish("Something a runtime said.")).toBeUndefined();
    // A sentence with a param in it is not matched by its template without one.
    expect(antigravityNoticeForEnglish("Antigravity exited unexpectedly after signal .")).toBe(
      undefined,
    );
  });

  it("reads the params back out of a sentence that carries them", () => {
    for (const [code, given] of [
      ["providerHealthCheckTimeout", { seconds: "30" }],
      ["providerConnectWith", { label: "Gemini API key" }],
      ["providerAuthUncheckedConnectWith", { label: "Agent Platform" }],
      ["authExitedSignal", { signal: "SIGKILL" }],
    ] as const) {
      const sent = antigravityNotice(code, given);
      expect(antigravityNoticeForEnglish(sent.message)).toEqual(sent.i18n);
    }
  });

  // The clients' wording and the server's English are two copies of one sentence.
  const params = {
    from: "a•••@example.com",
    to: "b•••@example.com",
    resetAt: "2026-12-03T05:30:00.000Z",
    signal: "SIGILL",
    code: "3",
    seconds: "30",
    label: "Gemini API key",
    version: "1.5.12",
    release: "1.5.16",
    path: "/opt/agy/agy",
    MiB: "500",
    platformArch: "linux-arm64",
  };
  const codes = [
    ...ANTIGRAVITY_TURN_NOTICE_CODES,
    ...ANTIGRAVITY_AUTH_NOTICE_CODES,
    ...ANTIGRAVITY_INSTALL_NOTICE_CODES,
    ...ANTIGRAVITY_PROVIDER_NOTICE_CODES,
    ...ANTIGRAVITY_SETUP_NOTICE_CODES,
  ];

  it.each(codes)("reads %s the same in English from the client copy and the server", (code) => {
    for (const group of [undefined, "gemini", "3p"]) {
      const sent = antigravityNotice(code, {
        ...params,
        ...(group === undefined ? {} : { group }),
      });
      expect(antigravityNoticeText(sent.i18n, "FALLBACK", { locale: "en" })).toBe(sent.message);
    }
  });

  it("says another account when the server had no email to show", () => {
    const sent = antigravityNotice("accountSwitched", { resetAt: params.resetAt });
    expect(sent.message).toContain("another account used its Antigravity quota");
    expect(antigravityNoticeText(sent.i18n, "FALLBACK", { locale: "en" })).toBe(sent.message);
  });

  it("finds again every setup sentence, with the params it carries", () => {
    for (const code of ANTIGRAVITY_SETUP_NOTICE_CODES) {
      const sent = antigravityNotice(code, params);
      const found = antigravityNoticeForEnglish(sent.message);
      expect(found?.code, code).toBe(code);
    }
    expect(
      antigravityNoticeForEnglish(antigravityNotice("runtimeEditorsOnlyCustom", params).message)
        ?.params,
    ).toEqual({ version: "1.5.12", path: "/opt/agy/agy", release: "1.5.16" });
  });

  it("agrees with the sentence a shared helper writes for a missing Node.js", () => {
    expect(antigravityNotice("driverNodeRequired").message).toBe(
      nodeRuntimeUnavailableMessage("Antigravity sign-in"),
    );
  });

  describe("a setup error on its way out", () => {
    const instanceId = ProviderInstanceId.make("antigravity");
    const failing = (detail: string, i18n?: LocalizedNotice) =>
      new ProviderSetupError({
        instanceId,
        operation: "respond",
        detail,
        ...(i18n ? { i18n } : {}),
      });

    it("carries the code of a sentence this file wrote, and no other", () => {
      expect(withSetupNotice(failing("Unknown Antigravity account.")).i18n).toEqual({
        code: "accountUnknown",
      });
      expect(withSetupNotice(failing("Something a runtime said.")).i18n).toBeUndefined();
      const own = failing("Unknown Antigravity account.", { code: "chosenElsewhere" });
      expect(withSetupNotice(own)).toBe(own);
      const other = new Error("not a setup error");
      expect(withSetupNotice(other)).toBe(other);
    });

    itEffect.effect(
      "is coded by every effect of the controller, and the controller's other members stay",
      () =>
        Effect.gen(function* () {
          const controller: ProviderAuthController = {
            credentialBinding: { owner: "provider", key: "agy" },
            start: () => Effect.fail(failing("Antigravity setup is already in progress.")),
            complete: () => Effect.fail(failing("The sign-in response URL is too long.")),
            cancel: () => Effect.fail(failing("An English sentence of a runtime.")),
            respond: () =>
              Effect.fail(
                failing("Paste the code from the Antigravity page, or that page's full URL."),
              ),
            logout: () => Effect.fail(failing("Antigravity sign-out timed out.")),
            subscribe: () => {
              throw new Error("not used");
            },
          };
          const wrapped = withSetupNotices(controller);
          expect(wrapped.credentialBinding).toEqual(controller.credentialBinding);
          expect(wrapped.selectMethod).toBeUndefined();
          const codeOf = (effect: Effect.Effect<unknown, ProviderSetupError>) =>
            Effect.gen(function* () {
              const exit = yield* Effect.exit(effect);
              if (!Exit.isFailure(exit)) throw new Error("expected a failure");
              const error = Exit.findErrorOption(exit);
              return error._tag === "Some" ? error.value.i18n?.code : "no error";
            });
          expect(yield* codeOf(wrapped.start("owner"))).toBe("setupInProgress");
          expect(yield* codeOf(wrapped.complete("owner", { flowId: "f", callbackUrl: "u" }))).toBe(
            "callbackTooLong",
          );
          expect(yield* codeOf(wrapped.cancel("owner", "f"))).toBeUndefined();
          expect(yield* codeOf(wrapped.respond!("owner", {} as never))).toBe("setupPasteCode");
          expect(yield* codeOf(wrapped.logout(Effect.void))).toBe("setupSignOutTimedOut");
        }),
    );
  });
});
