import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import type { MFunctionType } from "gt-i18n/types";
import { describe, expect, it } from "vite-plus/test";

import { antigravityQuotaGroupLabel, limitsNotice, usageWindowLabel } from "./usageLimitsCopy.ts";

// Marks every message it is asked to translate, so a test sees which text went through it. A message
// with a context carries it after a colon, which a real resolver reads and this one drops.
const marked = ((message: string) =>
  `«${message.replace(/:ey[\w=-]+$/u, "")}»`) as unknown as MFunctionType;

const limits = (unavailable: ServerProviderUsageLimits["unavailable"]) =>
  ({
    checkedAt: "2026-12-02T00:00:00.000Z",
    windows: [],
    unavailable,
  }) as ServerProviderUsageLimits;

describe("usageWindowLabel", () => {
  it("passes the window names the server builds through the UI language", () => {
    expect(usageWindowLabel("5-hour", marked)).toBe("«5-hour»");
    expect(usageWindowLabel("Weekly", marked)).toBe("«Weekly»");
    expect(usageWindowLabel("Claude & GPT (shared)", marked)).toBe("«Claude & GPT (shared)»");
  });

  it("translates each part of a family label and leaves a model family as it was sent", () => {
    expect(usageWindowLabel("Claude & GPT (shared) · 5-hour", marked)).toBe(
      "«Claude & GPT (shared)» · «5-hour»",
    );
    expect(usageWindowLabel("Gemini · Weekly", marked)).toBe("Gemini · «Weekly»");
  });

  it("shows a name it does not know exactly as sent, and English without a resolver", () => {
    expect(usageWindowLabel("Gemini Pro", marked)).toBe("Gemini Pro");
    expect(usageWindowLabel("Weekly")).toBe("Weekly");
  });
});

describe("antigravityQuotaGroupLabel", () => {
  it("names the Claude & GPT group through the resolver and keeps Gemini as the product name", () => {
    expect(antigravityQuotaGroupLabel("3p", marked)).toBe("«Claude & GPT»");
    expect(antigravityQuotaGroupLabel("gemini", marked)).toBe("Gemini");
    expect(antigravityQuotaGroupLabel("3p")).toBe("Claude & GPT");
  });
});

describe("limitsNotice for Antigravity", () => {
  it("translates a reason the server names by code instead of its English message", () => {
    expect(
      limitsNotice(
        limits({ reason: "probeFailed", code: "antigravityVersionUnknown", message: "English" }),
        marked,
      ),
    ).toMatch(/^«Could not confirm which version this agy is/);
    expect(
      limitsNotice(
        limits({ reason: "unsupported", code: "antigravitySignInRequired", message: "English" }),
        marked,
      ),
    ).toBe("«This Antigravity sign-in no longer works. Sign in to the account again.»");
  });

  it("falls back to the server's message for a code this client does not know", () => {
    expect(
      limitsNotice(
        limits({ reason: "probeFailed", code: "someNewCode", message: "English" }),
        marked,
      ),
    ).toBe("English");
    expect(limitsNotice(limits({ reason: "probeFailed", message: "English" }), marked)).toBe(
      "English",
    );
  });
});
