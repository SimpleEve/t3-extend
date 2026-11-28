import { describe, expect, it } from "vite-plus/test";

import { describePetIssue } from "./petIssueText.ts";

const t = (source: string, params: Record<string, string | number> = {}) =>
  source.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? ""));

describe("describePetIssue", () => {
  it("tells a wrong Codex sheet which grid it needs and what it got", () => {
    const text = describePetIssue(
      { code: "codex-atlas-size", path: "spritesheet.webp", detail: "1536x1920" },
      t,
    );
    expect(text).toContain("8 columns");
    expect(text).toContain("9 or 11 rows");
    expect(text).toContain("1536x1920");
    expect(text).toContain("(spritesheet.webp)");
  });

  it("keeps the generic wording for a sheet that disagrees with pet.json", () => {
    expect(describePetIssue({ code: "atlas-size-mismatch", path: "s.webp" }, t)).toContain(
      "does not match the sizes in pet.json",
    );
  });
});
