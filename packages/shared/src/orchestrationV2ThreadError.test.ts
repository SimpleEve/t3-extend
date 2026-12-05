import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadErrorSummary } from "./orchestrationV2ThreadError.ts";

const failure: OrchestrationV2ProviderFailure = {
  class: "usage_limit",
  message: "Every saved Antigravity account has used its quota. The first one resets Dec 3, 13:30.",
  code: null,
  retryable: true,
  i18n: { code: "allAccountsExhausted", params: { resetAt: "2026-12-03T05:30:00.000Z" } },
};

// fork: `lastError` is the failure's English; `lastErrorI18n` is the code a client says it by.
describe("threadErrorSummary", () => {
  it("passes the failure's notice on beside its English", () => {
    expect(threadErrorSummary(failure, null)).toMatchObject({
      lastError: failure.message,
      lastErrorI18n: failure.i18n,
    });
    expect(threadErrorSummary(failure, failure.message).lastErrorI18n).toEqual(failure.i18n);
  });

  it("sends none when the failure had none, so other providers' shells are unchanged", () => {
    const { i18n: _code, ...plain } = failure;
    expect(threadErrorSummary(plain, null)).not.toHaveProperty("lastErrorI18n");
  });

  it("sends none when the session's error is another sentence than the failure's", () => {
    const summary = threadErrorSummary(failure, "The connection dropped.");
    expect(summary.lastError).toBe("The connection dropped.");
    expect(summary).not.toHaveProperty("lastErrorI18n");
  });
});
