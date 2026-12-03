import {
  ANTIGRAVITY_AUTH_NOTICE_CODES,
  ANTIGRAVITY_PROVIDER_NOTICE_CODES,
  ANTIGRAVITY_TURN_NOTICE_CODES,
} from "@t3tools/contracts";
import { antigravityNoticeText } from "@t3tools/shared/fork/antigravityNoticeCopy";
import { describe, expect, it } from "vite-plus/test";

import {
  ANTIGRAVITY_NOTICE_ENGLISH,
  antigravityNotice,
  antigravityNoticeForEnglish,
} from "./antigravityNotices.ts";

describe("Antigravity notices", () => {
  it("has English for every code the contract lists", () => {
    for (const code of [
      ...ANTIGRAVITY_TURN_NOTICE_CODES,
      ...ANTIGRAVITY_AUTH_NOTICE_CODES,
      ...ANTIGRAVITY_PROVIDER_NOTICE_CODES,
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
  };
  const codes = [
    ...ANTIGRAVITY_TURN_NOTICE_CODES,
    ...ANTIGRAVITY_AUTH_NOTICE_CODES,
    ...ANTIGRAVITY_PROVIDER_NOTICE_CODES,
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
});
