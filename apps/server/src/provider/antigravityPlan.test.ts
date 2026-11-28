import { describe, expect, it } from "@effect/vitest";

import { antigravityPlanOf } from "./antigravityPlan.ts";

describe("antigravityPlanOf", () => {
  it("names the tiers Google has a plain word for", () => {
    expect(
      antigravityPlanOf({ currentTier: { id: "free-tier", name: "Gemini Code Assist" } }),
    ).toBe("Free");
    expect(antigravityPlanOf({ paidTier: { id: "g1-pro-tier", name: "Google AI Pro" } })).toBe(
      "Pro",
    );
    expect(antigravityPlanOf({ paidTier: { id: "g1-ultra-tier" } })).toBe("Ultra");
  });

  it("prefers the paid tier over the current one", () => {
    expect(
      antigravityPlanOf({
        currentTier: { id: "free-tier" },
        paidTier: { id: "g1-ultra-tier" },
      }),
    ).toBe("Ultra");
  });

  it("drops the brand from a tier it has no word for, and falls back to its id", () => {
    expect(antigravityPlanOf({ paidTier: { id: "g1-plus-tier", name: "Google AI Plus" } })).toBe(
      "Plus",
    );
    expect(antigravityPlanOf({ paidTier: { id: "g1-max-tier" } })).toBe("Max");
    expect(antigravityPlanOf({ currentTier: { id: "x-tier", name: "  Team Edition " } })).toBe(
      "Team Edition",
    );
  });

  it("says nothing when the answer names no usable tier", () => {
    expect(antigravityPlanOf({})).toBeUndefined();
    expect(antigravityPlanOf({ currentTier: {}, paidTier: { name: "   " } })).toBeUndefined();
    expect(
      antigravityPlanOf({
        currentTier: { name: "A tier whose name is far too long to be a badge" },
      }),
    ).toBeUndefined();
  });
});
