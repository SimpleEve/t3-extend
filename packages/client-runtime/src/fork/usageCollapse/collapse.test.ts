import { describe, expect, it } from "@effect/vitest";
import type { LimitPool, LimitPoolMember } from "@t3tools/shared/usageLimits";

import {
  MAX_COLLAPSED_USAGE_KEYS,
  accountRowsUsageSummary,
  poolUsageSummary,
  sanitizeCollapsedUsageKeys,
  tightestUsage,
  toggleCollapsedUsageKey,
  usageProviderCollapseKey,
  usageSectionCollapseKey,
  usageTone,
} from "./collapse.ts";

const member = (label: string, usedPercent: number) =>
  ({ window: { id: label, kind: "session", label, usedPercent } }) as unknown as LimitPoolMember;

describe("usage fold keys", () => {
  it("names a provider block and a machine group apart", () => {
    expect(usageProviderCollapseKey("antigravity")).toBe("provider:antigravity");
    expect(usageSectionCollapseKey("antigravity", "env-a\0env-b")).toBe(
      "section:antigravity:env-a,env-b",
    );
    expect(usageSectionCollapseKey("antigravity", "env-a")).not.toBe(
      usageProviderCollapseKey("antigravity"),
    );
  });

  it("toggles a key in and out of the list", () => {
    expect(toggleCollapsedUsageKey([], "a")).toEqual(["a"]);
    expect(toggleCollapsedUsageKey(["a", "b"], "a")).toEqual(["b"]);
  });

  it("keeps the newest folds when the list grows past its cap", () => {
    const many = Array.from({ length: MAX_COLLAPSED_USAGE_KEYS }, (_, index) => `k${index}`);
    const next = toggleCollapsedUsageKey(many, "new");
    expect(next).toHaveLength(MAX_COLLAPSED_USAGE_KEYS);
    expect(next.at(-1)).toBe("new");
    expect(next).not.toContain("k0");
  });

  it("reads anything but a list of strings as no folds", () => {
    expect(sanitizeCollapsedUsageKeys(["a", 3, null, "b"])).toEqual(["a", "b"]);
    expect(sanitizeCollapsedUsageKeys("a")).toEqual([]);
    expect(sanitizeCollapsedUsageKeys(undefined)).toEqual([]);
  });
});

describe("folded summaries", () => {
  it("names the tightest window", () => {
    expect(
      tightestUsage([
        { label: "Gemini · 5-hour", remaining: 57 },
        { label: "Claude · Weekly", remaining: 12 },
        { label: "Gemini · Weekly", remaining: 40 },
      ]),
    ).toEqual({ remaining: 12, label: "Claude · Weekly" });
    expect(tightestUsage([])).toBeNull();
  });

  it("summarises a pool by its own windows, Gemini first for Antigravity", () => {
    const pool = {
      driver: "antigravity",
      accounts: [],
      windows: [
        { id: "3p-5h", kind: "session", label: "Claude · 5-hour", remainingPercent: 48 },
        { id: "gemini-5h", kind: "session", label: "Gemini · 5-hour", remainingPercent: 57 },
      ],
    } as unknown as LimitPool;
    expect(poolUsageSummary(pool)).toEqual({ remaining: 48, label: "Claude · 5-hour" });
    expect(poolUsageSummary({ ...pool, windows: [] })).toBeNull();
  });

  it("summarises a machine group by its accounts' own readings, skipping missing windows", () => {
    const summary = accountRowsUsageSummary([
      { cells: [member("5-hour", 22), null] },
      { cells: [member("5-hour", 61), member("Weekly", 90)] },
    ]);
    expect(summary).toEqual({ remaining: 10, label: "Weekly" });
    expect(accountRowsUsageSummary([{ cells: [null] }])).toBeNull();
  });

  it("calls a tenth or less left low and a quarter or less a warning", () => {
    expect([100, 26, 25, 11, 10, 0].map(usageTone)).toEqual([
      "ok",
      "ok",
      "warning",
      "warning",
      "low",
      "low",
    ]);
  });
});
