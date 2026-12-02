import { ANTIGRAVITY_AUTH_NOTICE_CODES, ANTIGRAVITY_TURN_NOTICE_CODES } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ANTIGRAVITY_NOTICE_ENGLISH,
  antigravityNotice,
  antigravityNoticeForEnglish,
} from "./antigravityNotices.ts";

describe("Antigravity notices", () => {
  it("has English for every code the contract lists", () => {
    for (const code of [...ANTIGRAVITY_TURN_NOTICE_CODES, ...ANTIGRAVITY_AUTH_NOTICE_CODES]) {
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
    // A sentence with a param in it is not matched by its template.
    expect(antigravityNoticeForEnglish("Antigravity exited unexpectedly after signal .")).toBe(
      undefined,
    );
  });
});
