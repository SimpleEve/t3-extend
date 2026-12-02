import { describe, expect, it } from "@effect/vitest";
import type { MFunctionType } from "gt-i18n/types";

import { translatorFor } from "../../i18n/index.ts";
import type { AntigravityAccountRow } from "./accounts.ts";
import { antigravityAccountStatusLine } from "./statusLine.ts";

const now = Date.parse("2026-12-02T12:00:00.000Z");
const t = translatorFor("en");
// Marks every message that went through the UI-language resolver.
const m = ((message: string) =>
  `«${message.replace(/:ey[\w=-]+$/u, "")}»`) as unknown as MFunctionType;
const line = (row: Partial<AntigravityAccountRow>) =>
  antigravityAccountStatusLine(
    {
      id: "a",
      email: "a@example.com",
      current: false,
      exhausted: [],
      usageLimits: null,
      plan: null,
      signInRequired: false,
      position: 1,
      ...row,
    },
    now,
    { t, m, locale: "en" },
  );
const reading = (checkedAt: string, geminiUsed: number, thirdPartyUsed: number) => ({
  checkedAt,
  windows: [
    {
      id: "gemini-5h",
      label: "Gemini · 5-hour",
      kind: "session" as const,
      usedPercent: geminiUsed,
    },
    {
      id: "3p-5h",
      label: "Claude & GPT (shared) · 5-hour",
      kind: "session" as const,
      usedPercent: thirdPartyUsed,
    },
  ],
});

describe("antigravityAccountStatusLine", () => {
  it("says nothing for the account in use while all of its quota works and there is no reading", () => {
    expect(line({ current: true })).toBeNull();
    expect(line({})).toBe("Saved");
  });

  it("dates the reading of an account not in use, and the account in use only once the reading stalls", () => {
    const old = reading("2026-12-02T09:00:00.000Z", 20, 40);
    expect(line({ usageLimits: old })).toBe("Saved · 60% left · «read «3h 0m» ago»");
    expect(line({ current: true, usageLimits: reading("2026-12-02T11:55:00.000Z", 20, 40) })).toBe(
      "60% left",
    );
    expect(line({ current: true, usageLimits: old })).toBe("60% left · «read «3h 0m» ago»");
  });

  it("names the group that is spent in the UI language and counts what is left of the other", () => {
    expect(
      line({
        exhausted: [{ group: "3p", until: "2026-12-08T00:00:00.000Z" }],
        usageLimits: reading("2026-12-02T09:00:00.000Z", 20, 100),
      }),
    ).toMatch(/^«Claude & GPT» out of quota until .* · Gemini 80% left · «read «3h 0m» ago»$/u);
  });

  it("puts a dead sign-in first, keeps the spent groups, and shows no percentage", () => {
    const text = line({
      signInRequired: true,
      exhausted: [{ group: "gemini", until: "2026-12-08T00:00:00.000Z" }],
      usageLimits: reading("2026-12-02T09:00:00.000Z", 20, 40),
    });
    expect(text).toMatch(/^Sign-in needed · Gemini out of quota until /u);
    expect(text).not.toContain("% left");
    expect(line({ signInRequired: true, current: true })).toBe("Sign-in needed");
  });

  it("marks the account as a whole when the server does not tell the groups apart", () => {
    expect(line({ exhausted: [{ group: null, until: "2026-12-08T00:00:00.000Z" }] })).toMatch(
      /^Out of quota until /u,
    );
  });
});
