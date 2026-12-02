import { describe, expect, it } from "vite-plus/test";

import { mergedAntigravityFields } from "./antigravityAccountLimits.ts";
import type { LimitAccount } from "../usageLimits.ts";

const side = (marks: Pick<LimitAccount, "exhaustedUntil" | "exhaustedGroups">) =>
  marks as LimitAccount;
const merged = (previous: LimitAccount, next: LimitAccount) =>
  mergedAntigravityFields(previous, next, next);

describe("mergedAntigravityFields exhaustion marks", () => {
  it("keeps the later mark of each group when both sides tell groups apart", () => {
    expect(
      merged(
        side({ exhaustedGroups: [{ group: "gemini", until: 100 }] }),
        side({
          exhaustedGroups: [
            { group: "gemini", until: 300 },
            { group: "3p", until: 200 },
          ],
        }),
      ),
    ).toMatchObject({
      exhaustedGroups: [
        { group: "gemini", until: 300 },
        { group: "3p", until: 200 },
      ],
      exhaustedUntil: 200,
    });
  });

  it("leaves the account as a whole marked when neither side tells groups apart", () => {
    expect(merged(side({ exhaustedUntil: 100 }), side({ exhaustedUntil: 400 }))).toMatchObject({
      exhaustedUntil: 400,
      exhaustedGroups: undefined,
    });
  });

  it("reads an older server's whole-account mark as every group when the other side names groups", () => {
    expect(
      merged(
        side({ exhaustedUntil: 500 }),
        side({ exhaustedGroups: [{ group: "3p", until: 200 }] }),
      ),
    ).toMatchObject({
      exhaustedGroups: [
        { group: "gemini", until: 500 },
        { group: "3p", until: 500 },
      ],
      exhaustedUntil: 500,
    });
  });

  it("is not marked as a whole while a group is still free", () => {
    expect(
      merged(
        side({ exhaustedGroups: [{ group: "3p", until: 200 }] }),
        side({ exhaustedGroups: [] }),
      ),
    ).toMatchObject({ exhaustedGroups: [{ group: "3p", until: 200 }], exhaustedUntil: undefined });
  });
});
