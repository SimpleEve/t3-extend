import { describe, expect, it } from "@effect/vitest";

import { antigravityPlanOfSessionMeta } from "./antigravityPlan.ts";

const meta = (tier: unknown) => ({ antigravity: { tier } });

describe("antigravityPlanOfSessionMeta", () => {
  it("names the tiers Google has a plain word for", () => {
    // Shape seen in agy 1.5.21's `session/new` answer.
    expect(
      antigravityPlanOfSessionMeta(
        meta({
          name: "Google AI Pro",
          id: "g1-pro-tier",
          upgradeUri: "https://antigravity.google/g1-upgrade",
        }),
      ),
    ).toBe("Pro");
    expect(
      antigravityPlanOfSessionMeta(meta({ id: "free-tier", name: "Gemini Code Assist" })),
    ).toBe("Free");
    expect(antigravityPlanOfSessionMeta(meta({ id: "g1-ultra-tier" }))).toBe("Ultra");
  });

  it("drops the brand from a tier it has no word for, and falls back to its id", () => {
    expect(antigravityPlanOfSessionMeta(meta({ id: "g1-plus-tier", name: "Google AI Plus" }))).toBe(
      "Plus",
    );
    expect(antigravityPlanOfSessionMeta(meta({ id: "g1-max-tier" }))).toBe("Max");
    expect(antigravityPlanOfSessionMeta(meta({ id: "x-tier", name: "  Team Edition " }))).toBe(
      "Team Edition",
    );
  });

  it("says nothing when the answer names no usable tier", () => {
    expect(antigravityPlanOfSessionMeta(undefined)).toBeUndefined();
    expect(antigravityPlanOfSessionMeta(null)).toBeUndefined();
    expect(antigravityPlanOfSessionMeta({})).toBeUndefined();
    expect(antigravityPlanOfSessionMeta({ antigravity: {} })).toBeUndefined();
    // `initialize` only says tiers exist: `tier: true`.
    expect(antigravityPlanOfSessionMeta(meta(true))).toBeUndefined();
    expect(antigravityPlanOfSessionMeta(meta({}))).toBeUndefined();
    expect(antigravityPlanOfSessionMeta(meta({ name: "   " }))).toBeUndefined();
    expect(
      antigravityPlanOfSessionMeta(
        meta({ name: "A tier whose name is far too long to be a badge" }),
      ),
    ).toBeUndefined();
  });
});
