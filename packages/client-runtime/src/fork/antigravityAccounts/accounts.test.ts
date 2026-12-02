import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";

import {
  antigravityAccountLowest,
  antigravityAccountRows,
  antigravityRowsInOrder,
  formatAntigravityReset,
  maskAntigravityAccountEmail,
  moveAntigravityAccount,
  pendingAntigravityArrangement,
} from "./accounts.ts";

const antigravity = ProviderDriverKind.make("antigravity");
const accounts = [
  { id: "a", email: "a@example.com", current: true },
  { id: "b", current: false, exhaustedUntil: "2026-11-21T20:00:00.000Z" },
];

it("lists the accounts in the order they take over in, the one in use marked where it is", () => {
  const rows = antigravityAccountRows({
    driver: antigravity,
    auth: {
      status: "authenticated",
      accounts: [
        { id: "a", email: "a@example.com", current: false },
        { id: "b", email: "b@example.com", current: true },
        { id: "c", email: "c@example.com", current: false },
      ],
    },
  });
  expect(rows.map((row) => [row.id, row.position, row.current])).toEqual([
    ["a", 1, false],
    ["b", 2, true],
    ["c", 3, false],
  ]);
});

it("marks an account whose sign-in agy refused, and no other", () => {
  const rows = antigravityAccountRows({
    driver: antigravity,
    auth: {
      status: "unknown",
      accounts: [
        {
          id: "a",
          email: "a@example.com",
          current: true,
          usageProbeFailure: { at: "2026-12-02T00:00:00.000Z", reason: "expired" },
        },
        {
          id: "b",
          email: "b@example.com",
          current: false,
          usageProbeFailure: { at: "2026-12-02T00:00:00.000Z", reason: "timeout" },
        },
        { id: "c", email: "c@example.com", current: false, plan: "Pro" },
      ],
    },
  });
  expect(rows.map((row) => row.signInRequired)).toEqual([true, false, false]);
  // The tier is listed on the account whatever else the instance reads.
  expect(rows.map((row) => row.plan)).toEqual([null, null, "Pro"]);
});

it("moves an account within the list and nowhere past its ends", () => {
  expect(moveAntigravityAccount(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  expect(moveAntigravityAccount(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
  const ids = ["a", "b", "c"];
  expect(moveAntigravityAccount(ids, "a", -1)).toBe(ids);
  expect(moveAntigravityAccount(ids, "c", 5)).toBe(ids);
  expect(moveAntigravityAccount(ids, "x", 1)).toBe(ids);
});

it("shows the arrangement only while the published order is the one it was made from", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const arranged = { from: ["a", "b", "c"], ids: ["c", "a", "b"] };
  expect(antigravityRowsInOrder(rows, arranged).map((row) => row.id)).toEqual(["c", "a", "b"]);
  expect(antigravityRowsInOrder(rows, null)).toBe(rows);
  // The server published another order: its answer wins.
  const published = [{ id: "c" }, { id: "a" }, { id: "b" }];
  expect(antigravityRowsInOrder(published, arranged)).toBe(published);
});

it("drops the arrangement once the server moves on, so the old order shows when it returns", () => {
  const order = (...ids: string[]) => ids.map((id) => ({ id }));
  let arranged: Parameters<typeof pendingAntigravityArrangement>[1] = {
    from: ["a", "b", "c"],
    ids: ["b", "a", "c"],
  };
  // What a screen does with each published order: keep what is still waiting, then show it.
  const publish = (...ids: string[]) => {
    const rows = order(...ids);
    arranged = pendingAntigravityArrangement(rows, arranged);
    return antigravityRowsInOrder(rows, arranged).map((row) => row.id);
  };
  // Not answered yet, then answered, then put back by another device.
  expect(publish("a", "b", "c")).toEqual(["b", "a", "c"]);
  expect(publish("b", "a", "c")).toEqual(["b", "a", "c"]);
  expect(arranged).toBeNull();
  expect(publish("a", "b", "c")).toEqual(["a", "b", "c"]);
});

describe("Antigravity account rows", () => {
  it("names each account's tier from the account itself, and none for one without", () => {
    const rows = antigravityAccountRows({
      driver: antigravity,
      auth: {
        status: "authenticated",
        accounts: [
          { id: "a", email: "a@example.com", current: true, plan: "Pro" },
          { id: "b", email: "b@example.com", current: false, plan: "Ultra" },
          { id: "c", email: "c@example.com", current: false },
        ],
      },
    });
    expect(rows.map((row) => [row.id, row.plan])).toEqual([
      ["a", "Pro"],
      ["b", "Ultra"],
      ["c", null],
    ]);
  });

  it("lists a separate sign-in's accounts in order, with the position for an account without an email", () => {
    const rows = antigravityAccountRows({
      driver: antigravity,
      auth: { status: "authenticated", accounts },
    });
    expect(rows).toEqual([
      {
        id: "a",
        email: "a@example.com",
        current: true,
        exhausted: [],
        usageLimits: null,
        plan: null,
        signInRequired: false,
        position: 1,
      },
      {
        id: "b",
        email: null,
        current: false,
        // A server that tells no groups apart marks the account as a whole.
        exhausted: [{ group: null, until: "2026-11-21T20:00:00.000Z" }],
        usageLimits: null,
        plan: null,
        signInRequired: false,
        position: 2,
      },
    ]);
  });

  it("lists nothing for other providers or an instance with no saved account", () => {
    expect(
      antigravityAccountRows({
        driver: ProviderDriverKind.make("codex"),
        auth: { status: "authenticated", accounts },
      }),
    ).toEqual([]);
    expect(
      antigravityAccountRows({ driver: antigravity, auth: { status: "authenticated" } }),
    ).toEqual([]);
  });

  it("formats a reset time and leaves text that is not a time alone", () => {
    expect(formatAntigravityReset("2026-11-21T20:00:00.000Z", "en")).toMatch(/Nov 2[12]/);
    expect(formatAntigravityReset("soon", "en")).toBe("soon");
  });

  it("masks the local part of an email and keeps the domain", () => {
    expect(maskAntigravityAccountEmail("someone@example.com")).toBe("s•••@example.com");
    expect(maskAntigravityAccountEmail("not-an-email")).toBe("•••");
  });

  it("names the lowest window of a remembered reading, counting a window past its reset as full", () => {
    const now = Date.parse("2026-11-21T12:00:00.000Z");
    const window = (id: string, usedPercent: number, resetsAt?: string) => ({
      id,
      kind: "session" as const,
      label: id,
      usedPercent,
      ...(resetsAt ? { resetsAt } : {}),
    });
    const limits = (windows: ReturnType<typeof window>[]) => ({
      checkedAt: "2026-11-21T09:00:00.000Z",
      windows,
    });
    expect(
      antigravityAccountLowest(
        limits([window("a", 30, "2026-11-21T15:00:00.000Z"), window("b", 80)]),
        now,
      ),
    ).toEqual({ remaining: 20, readAgoMs: 3 * 3_600_000 });
    expect(
      antigravityAccountLowest(limits([window("a", 95, "2026-11-21T10:00:00.000Z")]), now)
        ?.remaining,
    ).toBe(100);
    expect(antigravityAccountLowest(limits([]), now)).toBeNull();
    expect(antigravityAccountLowest(null, now)).toBeNull();
  });
});

it("lists an account's spent groups, and looks for what is left only in the others", () => {
  const exhausted = [{ group: "3p" as const, until: "2026-12-08T00:00:00.000Z" }];
  const [row] = antigravityAccountRows({
    driver: antigravity,
    auth: {
      status: "authenticated",
      accounts: [{ id: "a", current: true, exhaustedGroups: exhausted, exhaustedUntil: undefined }],
    },
  });
  expect(row?.exhausted).toEqual(exhausted);
  const limits = {
    checkedAt: "2026-12-02T00:00:00.000Z",
    windows: [
      { id: "gemini-5h", label: "Gemini · 5-hour", kind: "session" as const, usedPercent: 20 },
      {
        id: "3p-weekly",
        label: "Claude & GPT (shared) · Weekly",
        kind: "weekly" as const,
        usedPercent: 100,
      },
    ],
  };
  const now = Date.parse("2026-12-02T00:00:00.000Z");
  expect(antigravityAccountLowest(limits, now)?.remaining).toBe(0);
  expect(antigravityAccountLowest(limits, now, row?.exhausted)).toEqual({
    remaining: 80,
    readAgoMs: 0,
    group: "gemini",
  });
  expect(
    antigravityAccountLowest(limits, now, [{ group: null, until: exhausted[0]!.until }]),
  ).toBeNull();
});

describe("quota marks that have run out", () => {
  const spentGroups = [
    { group: "gemini" as const, until: "2026-12-02T10:00:00.000Z" },
    { group: "3p" as const, until: "2026-12-08T00:00:00.000Z" },
  ];
  const rowsAt = (now: number, account: object) =>
    antigravityAccountRows(
      {
        driver: antigravity,
        auth: { status: "authenticated", accounts: [{ id: "a", current: true, ...account }] },
      },
      now,
    );

  it("drops a group's mark once its time has passed, and keeps the others", () => {
    const account = { exhaustedGroups: spentGroups };
    expect(rowsAt(Date.parse("2026-12-02T09:59:59.000Z"), account)[0]?.exhausted).toEqual(
      spentGroups,
    );
    expect(rowsAt(Date.parse("2026-12-02T10:00:00.000Z"), account)[0]?.exhausted).toEqual([
      spentGroups[1],
    ]);
    expect(rowsAt(Date.parse("2026-12-09T00:00:00.000Z"), account)[0]?.exhausted).toEqual([]);
  });

  it("looks for what is left in the group whose mark has passed again", () => {
    const limits = {
      checkedAt: "2026-12-02T00:00:00.000Z",
      windows: [
        { id: "gemini-5h", label: "Gemini · 5-hour", kind: "session" as const, usedPercent: 100 },
        {
          id: "3p-5h",
          label: "Claude & GPT (shared) · 5-hour",
          kind: "session" as const,
          usedPercent: 10,
        },
      ],
    };
    const now = Date.parse("2026-12-02T10:30:00.000Z");
    const [row] = rowsAt(now, {
      exhaustedGroups: [spentGroups[0]!, { ...spentGroups[1]!, until: "2026-12-02T09:00:00.000Z" }],
    });
    expect(row?.exhausted).toEqual([]);
    expect(antigravityAccountLowest(limits, now, row?.exhausted)?.group).toBeUndefined();
  });

  it("reads an older server's whole-account mark the same way", () => {
    const account = { exhaustedUntil: "2026-12-02T10:00:00.000Z" };
    expect(rowsAt(Date.parse("2026-12-02T09:00:00.000Z"), account)[0]?.exhausted).toEqual([
      { group: null, until: "2026-12-02T10:00:00.000Z" },
    ]);
    expect(rowsAt(Date.parse("2026-12-02T10:00:01.000Z"), account)[0]?.exhausted).toEqual([]);
  });

  it("prefers the groups a server names to its whole-account mark, even an empty list", () => {
    expect(
      rowsAt(0, { exhaustedGroups: [], exhaustedUntil: "2026-12-02T10:00:00.000Z" })[0]?.exhausted,
    ).toEqual([]);
  });

  it("drops no mark when no time is given", () => {
    expect(
      rowsAt(Number.NEGATIVE_INFINITY, { exhaustedGroups: spentGroups })[0]?.exhausted,
    ).toEqual(spentGroups);
  });
});
