import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AntigravitySettings } from "./settings.ts";

const decode = Schema.decodeUnknownSync(AntigravitySettings);

// fork: Antigravity limits come from agy's own /usage, read for other accounts only on request, so the
// setting that once let a timer do it is gone. Instances saved before that still carry its value.
describe("Antigravity settings", () => {
  it("ignores the removed background account check, whatever it was saved as", () => {
    for (const saved of [true, false, "yes", null]) {
      const settings = decode({ readUsageLimits: true, backgroundAccountCheck: saved });
      expect(settings.readUsageLimits).toBe(true);
      expect(settings).not.toHaveProperty("backgroundAccountCheck");
    }
  });

  it("defaults every setting without it, and still reads quota only when asked to", () => {
    const settings = decode({});
    expect(settings.readUsageLimits).toBe(false);
    expect(Object.keys(settings)).not.toContain("backgroundAccountCheck");
  });
});
