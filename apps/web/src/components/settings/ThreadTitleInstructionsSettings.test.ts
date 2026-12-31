import {
  MAX_THREAD_TITLE_AUTO_REGENERATE_INTERVAL,
  MIN_THREAD_TITLE_AUTO_REGENERATE_INTERVAL,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { clampAutoRegenerateInterval } from "./ThreadTitleInstructionsSettings";

describe("clampAutoRegenerateInterval", () => {
  it("returns null for blank input", () => {
    expect(clampAutoRegenerateInterval("", 10)).toBeNull();
    expect(clampAutoRegenerateInterval("   ", 10)).toBeNull();
  });

  it("falls back when input is not a finite number", () => {
    expect(clampAutoRegenerateInterval("abc", 10)).toBe(10);
    expect(clampAutoRegenerateInterval("NaN", 12)).toBe(12);
  });

  it("rounds and clamps values into the supported range", () => {
    expect(clampAutoRegenerateInterval("1", 10)).toBe(MIN_THREAD_TITLE_AUTO_REGENERATE_INTERVAL);
    expect(clampAutoRegenerateInterval("0", 10)).toBe(MIN_THREAD_TITLE_AUTO_REGENERATE_INTERVAL);
    expect(clampAutoRegenerateInterval("10.4", 10)).toBe(10);
    expect(clampAutoRegenerateInterval("10.6", 10)).toBe(11);
    expect(clampAutoRegenerateInterval("999", 10)).toBe(MAX_THREAD_TITLE_AUTO_REGENERATE_INTERVAL);
  });
});
