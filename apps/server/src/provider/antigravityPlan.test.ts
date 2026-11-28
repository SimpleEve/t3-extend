import { describe, expect, it } from "@effect/vitest";

import { antigravityPlanOf, antigravityPlatformName } from "./antigravityPlan.ts";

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

  it("never reads the current tier of an account that names a paid one", () => {
    // A paid account reports `free-tier` as its current tier; showing Free for it would be wrong.
    expect(
      antigravityPlanOf({
        currentTier: { id: "free-tier", name: "Antigravity" },
        paidTier: { name: "A paid plan whose name is far too long for a badge" },
      }),
    ).toBeUndefined();
    expect(
      antigravityPlanOf({
        currentTier: { id: "free-tier" },
        paidTier: { id: "g1-max-tier", name: "A paid plan whose name is far too long for a badge" },
      }),
    ).toBe("Max");
    // An empty paid tier names nothing, so the current one stands.
    expect(antigravityPlanOf({ currentTier: { id: "free-tier" }, paidTier: {} })).toBe("Free");
  });

  it("names the platform the way agy's own enum does", () => {
    expect(antigravityPlatformName("darwin", "arm64")).toBe("DARWIN_ARM64");
    expect(antigravityPlatformName("darwin", "x64")).toBe("DARWIN_AMD64");
    expect(antigravityPlatformName("linux", "x64")).toBe("LINUX_AMD64");
    expect(antigravityPlatformName("linux", "arm64")).toBe("LINUX_ARM64");
    expect(antigravityPlatformName("win32", "x64")).toBe("WINDOWS_AMD64");
    expect(antigravityPlatformName("win32", "arm64")).toBe("PLATFORM_UNSPECIFIED");
    expect(antigravityPlatformName("freebsd", "x64")).toBe("PLATFORM_UNSPECIFIED");
  });
});
