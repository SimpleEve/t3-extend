import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type UsageLimitSourceAccount,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type LimitAccount,
  displayLimitWindows,
  cursorUsageWindowDetails,
  collectProviderUsageLimits,
  sameUsageLimitCommandCoverage,
  withUsageLimitsCommands,
  collectLimitAccounts,
  collectExternalUsageLinks,
  collectLimitPools,
  elapsedShare,
  exhaustedUsageWindow,
  paceOf,
  paceRemainingPercent,
  usesChatGptSharing,
  resolveNewThreadModelSelection,
} from "./usageLimits.ts";
import { collectLimitNotices } from "./usageLimitsCopy.ts";

const now = Date.parse("2026-09-03T12:00:00.000Z");

const window = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-03T11:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("new thread model fallback", () => {
  const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" };
  const fallback = { instanceId: ProviderInstanceId.make("claude"), model: "claude-fable-5-1" };
  const limited = provider({
    usageLimits: {
      checkedAt: "2026-09-03T11:00:00.000Z",
      windows: [{ ...window, usedPercent: 100 }],
    },
  });
  const available = provider({
    instanceId: fallback.instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
  });

  const defaults = {
    defaultSelection: selection,
    fallbackSelection: fallback,
    providers: [limited, available],
    now,
  };
  it.each([
    ["exhausted default", {}, fallback],
    ["explicit selection", { explicitSelection: selection }, selection],
    ["missing default", { defaultSelection: null }, null],
    ["no fallback", { fallbackSelection: null }, selection],
    ["expired window", { now: Date.parse("2026-09-04T00:00:00Z") }, selection],
    [
      "environment disabled",
      {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [fallback.instanceId]: { driver: available.driver, enabled: false, config: {} },
          },
        },
      },
      selection,
    ],
  ] as const)("resolves %s", (_name, overrides, expected) => {
    expect(resolveNewThreadModelSelection({ ...defaults, ...overrides }).selection).toEqual(
      expected,
    );
  });
  it.each([
    { enabled: false },
    { installed: false },
    { auth: { status: "unauthenticated" as const } },
    { availability: "unavailable" as const },
    { usageLimits: limited.usageLimits },
  ])("rejects an unusable fallback: %j", (overrides) => {
    expect(
      resolveNewThreadModelSelection({
        ...defaults,
        providers: [limited, { ...available, ...overrides }],
      }).selection,
    ).toEqual(selection);
  });
  it.each([undefined, "invalid"])("treats an unknown reset as exhausted: %s", (resetsAt) => {
    expect(
      exhaustedUsageWindow(
        provider({
          usageLimits: {
            checkedAt: limited.checkedAt,
            windows: [{ ...window, usedPercent: 100, resetsAt }],
          },
        }),
        now,
      ),
    ).toBeDefined();
  });
  it.each([
    ["cursor", ["autoPercentUsed"], "claude-opus-5-5", false, undefined, undefined],
    ["cursor", ["autoPercentUsed"], "composer-2.5", false, undefined, undefined],
    ["cursor", ["autoPercentUsed", "apiPercentUsed"], "composer-2.5", true, undefined, undefined],
    ["antigravity", ["gemini-weekly"], "claude-opus-5-5", false, undefined, undefined],
    ["antigravity", ["3p-weekly"], "claude-opus-5-5", true, undefined, undefined],
    ["antigravity", ["gemini-weekly"], "antigravity-default", true, undefined, undefined],
    ["codex", ["individual"], "gpt-5.5", true, undefined, undefined],
    ["opencode", ["go_weekly"], "opencode/big-pickle", false, undefined, undefined],
    ["opencode", ["go_weekly"], "opencode-go/big-pickle", true, undefined, undefined],
    ["opencode", ["budget_model"], "opencode/other", false, ["opencode/limited"], undefined],
    ["opencode", ["budget_model"], "opencode/limited", true, ["opencode/limited"], undefined],
    [
      "opencode",
      ["budget_set"],
      "other/model",
      false,
      ["opencode/limited", "opencode/second"],
      undefined,
    ],
    [
      "opencode",
      ["budget_set"],
      "opencode/second",
      true,
      ["opencode/limited", "opencode/second"],
      undefined,
    ],
    ["opencode", ["budget_empty"], "opencode/other", false, [], undefined],
    [
      "opencode",
      ["budget_all"],
      "anthropic/claude",
      false,
      undefined,
      ["opencode", "console-custom"],
    ],
    [
      "opencode",
      ["budget_all"],
      "opencode-go/model",
      false,
      undefined,
      ["opencode", "console-custom"],
    ],
    ["opencode", ["budget_all"], "opencode/model", true, undefined, ["opencode", "console-custom"]],
    [
      "opencode",
      ["budget_all"],
      "console-custom/model",
      true,
      undefined,
      ["opencode", "console-custom"],
    ],
    ["opencode", ["budget_all"], "opencode/model", false, undefined, []],
  ] as const)(
    "matches %s pools %s to %s",
    (driver, ids, model, usesFallback, modelIds, providerIds) => {
      const defaultSelection = { ...selection, model };
      expect(
        resolveNewThreadModelSelection({
          ...defaults,
          defaultSelection,
          providers: [
            provider({
              driver: ProviderDriverKind.make(driver),
              usageLimits: {
                checkedAt: limited.checkedAt,
                windows: ids.map((id) => ({
                  ...window,
                  id,
                  usedPercent: 100,
                  ...(modelIds === undefined ? {} : { modelIds }),
                  ...(providerIds === undefined ? {} : { providerIds }),
                })),
              },
            }),
            available,
          ],
        }).selection,
      ).toEqual(usesFallback ? fallback : defaultSelection);
    },
  );
});

describe("pace", () => {
  it("places the clock three fifths through a five-hour window with two hours left", () => {
    expect(elapsedShare(window, now)).toBeCloseTo(0.6);
    expect(paceRemainingPercent(window, now)).toBe(40);
    expect(paceOf(window, now)).toBe("under");
    expect(paceOf({ ...window, usedPercent: 62 }, now)).toBe("on");
    expect(paceOf({ ...window, usedPercent: 80 }, now)).toBe("ahead");
  });
});

describe("pools", () => {
  const checkedAt = "2026-09-03T11:00:00.000Z";
  const weekly = {
    id: "seven_day",
    kind: "weekly",
    label: "Weekly",
    windowDurationMins: 7 * 24 * 60,
    resetsAt: "2026-09-06T12:00:00.000Z",
  } as const;
  const claude = ProviderDriverKind.make("claudeAgent");
  const source = {
    id: UsageLimitSourceId.make("hub"),
    kind: "cliproxy" as const,
    label: "hub",
    checkedAt,
  };
  const laptop = { entry: { target: { label: "Laptop" } } };

  it("merges one account reported natively on two environments and by a hub into one entry", () => {
    const native = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claude"),
      auth: { status: "authenticated", email: "Same@example.com" },
      usageLimits: { checkedAt, windows: [{ ...window, usedPercent: 40 }] },
    });
    const input = new Map([
      [EnvironmentId.make("env-a"), { ...laptop, serverConfig: { providers: [native] } }],
      [
        EnvironmentId.make("env-b"),
        {
          entry: { target: { label: "Desktop" } },
          serverConfig: {
            providers: [
              {
                ...native,
                usageLimits: {
                  checkedAt: "2026-09-03T11:30:00.000Z",
                  windows: [{ ...window, usedPercent: 55 }],
                },
              },
            ],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "claude-same@example.com.json",
                    driver: claude,
                    email: "same@example.com",
                    plan: "Claude Subscription",
                    usageLimits: { checkedAt, windows: [{ ...window, usedPercent: 10 }] },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const accounts = collectLimitAccounts(input);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      key: "env-a:claude",
      sourceLabel: null,
      redeem: { environmentId: "env-b", input: { instanceId: "claude" } },
      environments: [
        { environmentId: "env-a", label: "Laptop" },
        { environmentId: "env-b", label: "Desktop" },
      ],
    });
    expect(accounts[0]?.limits.windows[0]?.usedPercent).toBe(55);
  });

  it("uses the freshest reported plan even when the newest quota has no plan", () => {
    const snapshot = (label: string | undefined, checkedAt: string, usedPercent: number) =>
      provider({
        driver: claude,
        auth: { status: "authenticated", email: "same@example.com", label },
        usageLimits: { checkedAt, windows: [{ ...window, usedPercent }] },
      });
    const stale = snapshot("Claude Team Subscription", checkedAt, 40);
    const fresh = snapshot("Claude Max Subscription", "2026-09-03T11:30:00.000Z", 7);
    const newest = snapshot(undefined, "2026-09-03T12:00:00.000Z", 5);
    for (const [reports, plan, usedPercent] of [
      [[stale, fresh], "Claude Max Subscription", 7],
      [[stale, newest], "Claude Team Subscription", 5],
      [[stale, fresh, newest], "Claude Max Subscription", 5],
    ] as const) {
      for (const order of reports.length === 2
        ? [reports, reports.toReversed()]
        : [
            [stale, fresh, newest],
            [stale, newest, fresh],
            [fresh, stale, newest],
            [fresh, newest, stale],
            [newest, stale, fresh],
            [newest, fresh, stale],
          ]) {
        const accounts = collectLimitAccounts(
          new Map(
            order.map((entry, index) => [
              EnvironmentId.make(`env-${index}`),
              { ...laptop, serverConfig: { providers: [entry] } },
            ]),
          ),
        );
        expect(accounts).toHaveLength(1);
        expect(accounts[0]?.plan).toBe(plan);
        expect(accounts[0]?.limits.windows[0]?.usedPercent).toBe(usedPercent);
      }
    }
  });

  it("merges OpenCode Go limits from machines with the same API key", () => {
    const go = provider({
      driver: ProviderDriverKind.make("opencode"),
      instanceId: ProviderInstanceId.make("opencode"),
      auth: { status: "authenticated" },
      usageLimits: {
        checkedAt,
        credentialFingerprint: "shared-go-key",
        windows: [{ ...window, id: "go_rolling", usedPercent: 3 }],
      },
    });
    const input = new Map([
      [EnvironmentId.make("env-a"), { ...laptop, serverConfig: { providers: [go] } }],
      [
        EnvironmentId.make("env-b"),
        {
          entry: { target: { label: "Desktop" } },
          serverConfig: {
            providers: [
              {
                ...go,
                usageLimits: {
                  ...go.usageLimits!,
                  checkedAt: "2026-09-03T11:30:00.000Z",
                  windows: [{ ...window, id: "go_rolling", usedPercent: 4 }],
                },
              },
            ],
          },
        },
      ],
    ]);
    const accounts = collectLimitAccounts(input);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.environments).toEqual([
      { environmentId: "env-a", label: "Laptop" },
      { environmentId: "env-b", label: "Desktop" },
    ]);
    expect(collectLimitPools(accounts, now)[0]?.windows[0]?.members).toHaveLength(1);
    expect(accounts[0]?.limits.windows[0]?.usedPercent).toBe(4);

    const differentKey = {
      ...go,
      usageLimits: { ...go.usageLimits!, credentialFingerprint: "other-go-key" },
    };
    input.set(EnvironmentId.make("env-b"), {
      entry: { target: { label: "Desktop" } },
      serverConfig: { providers: [differentKey] },
    });
    expect(collectLimitAccounts(input)).toHaveLength(2);

    input.set(EnvironmentId.make("env-a"), {
      ...laptop,
      serverConfig: {
        providers: [{ ...go, auth: { status: "authenticated", email: "same@example.com" } }],
      },
    });
    input.set(EnvironmentId.make("env-b"), {
      entry: { target: { label: "Desktop" } },
      serverConfig: {
        providers: [
          { ...differentKey, auth: { status: "authenticated", email: "SAME@example.com" } },
        ],
      },
    });
    expect(collectLimitAccounts(input)).toHaveLength(1);
  });

  it("merges a local Antigravity login with its hub account by Google account fingerprint", () => {
    const antigravity = ProviderDriverKind.make("antigravity");
    const local = provider({
      driver: antigravity,
      instanceId: ProviderInstanceId.make("antigravity"),
      auth: { status: "authenticated" },
      usageLimits: {
        checkedAt,
        credentialFingerprint: "google-key",
        windows: [{ ...window, id: "gemini-weekly", usedPercent: 20 }],
      },
    });
    const hubAccount = {
      id: "antigravity-g@example.com.json",
      driver: antigravity,
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        credentialFingerprint: "google-key",
        windows: [{ ...window, id: "gemini-weekly", usedPercent: 30 }],
      },
    };
    const accounts = collectLimitAccounts(
      new Map([
        [
          EnvironmentId.make("env-a"),
          {
            ...laptop,
            serverConfig: {
              providers: [local],
              usageLimitSources: [{ ...source, accounts: [hubAccount] }],
            },
          },
        ],
      ]),
    );
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.limits.windows[0]?.usedPercent).toBe(30);
  });

  it("takes windows from a fresher hub read but credits and redeem from the native instance", () => {
    const native = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claude"),
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: {
        checkedAt,
        windows: [{ ...window, usedPercent: 40 }],
        resetCredits: { availableCount: 2 },
      },
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [native],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "claude-same@example.com.json",
                    driver: claude,
                    email: "same@example.com",
                    usageLimits: {
                      checkedAt: "2026-09-03T11:30:00.000Z",
                      windows: [{ ...window, usedPercent: 55 }],
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const [account] = collectLimitAccounts(input);
    expect(account?.limits.windows[0]?.usedPercent).toBe(55);
    expect(account?.limits.resetCredits?.availableCount).toBe(2);
    expect(account?.redeem).toEqual({ environmentId: "env-a", input: { instanceId: "claude" } });
    expect(account?.environments).toEqual([{ environmentId: "env-a", label: "Laptop" }]);
  });

  it("redeems through the hub when it holds a credit, even with a fresher native read", () => {
    const native = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claude"),
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [{ ...window, usedPercent: 40 }],
        resetCredits: { availableCount: 3, nextCreditId: "native-credit" },
      },
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [native],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "claude-same@example.com.json",
                    driver: claude,
                    email: "same@example.com",
                    usageLimits: {
                      checkedAt,
                      windows: [{ ...window, usedPercent: 55 }],
                      resetCredits: { availableCount: 2, nextCreditId: "hub-credit" },
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const [account] = collectLimitAccounts(input);
    expect(account?.redeem).toEqual({
      environmentId: "env-a",
      input: { sourceId: "hub", accountId: "claude-same@example.com.json", creditId: "hub-credit" },
    });
    expect(account?.limits.resetCredits?.availableCount).toBe(3);
  });

  it("redeems on the environment whose snapshot supplied the credits on show", () => {
    const stale = provider({
      auth: { status: "authenticated", email: "same@example.com" },
      usageLimits: {
        checkedAt,
        windows: [window],
        resetCredits: { availableCount: 0 },
      },
    });
    const fresh = {
      ...stale,
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [window],
        resetCredits: { availableCount: 2 },
      },
    };
    const input = new Map([
      [EnvironmentId.make("env-a"), { ...laptop, serverConfig: { providers: [stale] } }],
      [
        EnvironmentId.make("env-b"),
        { entry: { target: { label: "Desktop" } }, serverConfig: { providers: [fresh] } },
      ],
    ]);
    const [account] = collectLimitAccounts(input);
    expect(account?.limits.resetCredits?.availableCount).toBe(2);
    expect(account?.redeem).toEqual({ environmentId: "env-b", input: { instanceId: "codex" } });
  });

  it("keeps distinct hub accounts redeemable through their own source", () => {
    const hubAccounts = ["first", "second"].map((id) => ({
      id,
      driver: ProviderDriverKind.make("codex"),
      email: `${id}@example.com`,
      usageLimits: {
        checkedAt,
        windows: [window],
        resetCredits: { availableCount: 2, nextCreditId: `${id}-credit` },
      },
    }));
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [{ ...source, accounts: hubAccounts }],
          },
        },
      ],
    ]);
    expect(collectLimitAccounts(input).map((account) => account.redeem)).toEqual(
      hubAccounts.map((account) => ({
        environmentId: "env-a",
        input: { sourceId: "hub", accountId: account.id, creditId: `${account.id}-credit` },
      })),
    );
  });

  it("does not give old credits the timestamp of a newer window-only read", () => {
    const snapshots = [
      { checkedAt, windows: [window], resetCredits: { availableCount: 2 } },
      { checkedAt: "2026-09-03T12:00:00.000Z", windows: [window] },
      {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [window],
        resetCredits: { availableCount: 1 },
      },
    ];
    const input = new Map(
      snapshots.map((usageLimits, i) => [
        EnvironmentId.make(`env-${i}`),
        {
          ...laptop,
          serverConfig: {
            providers: [
              provider({
                auth: { status: "authenticated", email: "same@example.com" },
                usageLimits,
              }),
            ],
          },
        },
      ]),
    );
    const [account] = collectLimitAccounts(input);
    expect(account?.limits.checkedAt).toBe("2026-09-03T12:00:00.000Z");
    expect(account?.limits.resetCredits?.availableCount).toBe(1);
    expect(account?.redeem?.environmentId).toBe("env-2");
  });

  it("keeps one email in two workspaces apart while merging each workspace's duplicates", () => {
    const login = (instanceId: string, workspaceId: string, usedPercent: number) =>
      provider({
        instanceId: ProviderInstanceId.make(instanceId),
        auth: { status: "authenticated", email: "same@example.com", workspaceId },
        usageLimits: { checkedAt, windows: [{ ...weekly, usedPercent }] },
      });
    const hubAccount = (id: string, workspaceId?: string) => ({
      id,
      driver: ProviderDriverKind.make("codex"),
      email: "same@example.com",
      ...(workspaceId ? { workspaceId } : {}),
      usageLimits: { checkedAt, windows: [{ ...weekly, usedPercent: 50 }] },
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [login("business", "ws-business", 8), login("personal", "ws-plus", 26)],
            usageLimitSources: [
              { ...source, accounts: [hubAccount("plus.json", "ws-plus"), hubAccount("x.json")] },
            ],
          },
        },
      ],
      [
        EnvironmentId.make("env-b"),
        {
          entry: { target: { label: "Desktop" } },
          serverConfig: { providers: [login("personal", "ws-plus", 26)] },
        },
      ],
    ]);
    const accounts = collectLimitAccounts(input);
    expect(accounts.map((account) => account.key)).toEqual([
      "env-a:business",
      "env-a:personal",
      "env-a:hub:x.json",
    ]);
    expect(accounts[0]?.limits.windows[0]?.usedPercent).toBe(8);
    const withoutEmail = (id: string, workspaceId: string) => {
      const { email: _email, ...account } = hubAccount(id, workspaceId);
      return account;
    };
    const sameFile = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [{ ...source, accounts: [withoutEmail("a.json", "ws-1")] }],
          },
        },
      ],
      [
        EnvironmentId.make("env-b"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [{ ...source, accounts: [withoutEmail("a.json", "ws-2")] }],
          },
        },
      ],
    ]);
    expect(collectLimitAccounts(sameFile).map((account) => account.key)).toEqual([
      "env-a:hub:a.json:ws-1",
      "env-b:hub:a.json:ws-2",
    ]);
    expect(accounts[1]?.environments.map((environment) => environment.label)).toEqual([
      "Laptop",
      "Desktop",
    ]);
  });

  it("joins a report without a workspace to the only workspace signed in with its email", () => {
    const native = provider({
      driver: claude,
      auth: { status: "authenticated", email: "same@example.com", workspaceId: "org-a" },
      usageLimits: { checkedAt, windows: [window] },
    });
    const hubAccount = {
      id: "claude.json",
      driver: claude,
      email: "same@example.com",
      usageLimits: { checkedAt, windows: [window] },
    };
    const withOther = (other: ServerProvider) =>
      new Map([
        [
          EnvironmentId.make("env-a"),
          {
            ...laptop,
            serverConfig: {
              providers: [native, other],
              usageLimitSources: [{ ...source, accounts: [hubAccount] }],
            },
          },
        ],
      ]);
    const unrelated = provider({ instanceId: ProviderInstanceId.make("codex-2") });
    expect(collectLimitAccounts(withOther(unrelated)).map((account) => account.key)).toEqual([
      "env-a:codex",
    ]);
    const unreadable = provider({
      ...native,
      instanceId: ProviderInstanceId.make("team"),
      auth: { ...native.auth, workspaceId: "org-b" },
      usageLimits: { checkedAt, windows: [], unavailable: { reason: "probeFailed" } },
    });
    expect(collectLimitAccounts(withOther(unreadable)).map((account) => account.key)).toEqual([
      "env-a:codex",
      "env-a:hub:claude.json",
    ]);
  });

  it.each([
    [
      "one remote hub under environment-local ids",
      "http://hub:8317",
      "laptop-hub",
      "http://hub:8317",
      1,
    ],
    ["two remote hubs under one id", "http://hub:8317", "hub", "http://hub-8317", 2],
    [
      "two remote hubs under paths of one origin",
      "https://proxy.example/team-a",
      "hub-b",
      "https://proxy.example/team-b",
      2,
    ],
    [
      "a shared IPv6 tailnet hub",
      "http://[fd7a:115c:a1e0::1]:8317",
      "hub",
      "http://[fd7a:115c:a1e0::1]:8317",
      1,
    ],
    [
      "each machine's own localhost hub",
      "http://localhost:8317",
      "hub",
      "http://localhost:8317",
      2,
    ],
    ["each machine's own IPv6 loopback hub", "http://[::1]:8317", "hub", "http://[::1]:8317", 2],
    [
      "each machine's own localhost subdomain hub",
      "http://hub.localhost:8317",
      "hub",
      "http://hub.localhost:8317",
      2,
    ],
    [
      "each machine's own trailing-dot localhost subdomain hub",
      "http://hub.localhost.:8317",
      "hub",
      "http://hub.localhost.:8317",
      2,
    ],
    [
      "each machine's own mapped IPv4 loopback hub",
      "http://[::ffff:7f00:1]:8317",
      "hub",
      "http://[::ffff:7f00:1]:8317",
      2,
    ],
    ["each machine's own wildcard hub", "http://0.0.0.0:8317", "hub", "http://0.0.0.0:8317", 2],
    ["hubs that report no endpoint", undefined, "hub", undefined, 2],
  ] as const)(
    "keeps email-less hub identity across environments: %s",
    (_, firstEndpoint, secondId, secondEndpoint, count) => {
      const seat = {
        id: "claude-team-seat.json",
        driver: claude,
        usageLimits: { checkedAt, windows: [window] },
      };
      const hubAt = (id: string, endpoint: string | undefined) => ({
        ...source,
        id: UsageLimitSourceId.make(id),
        ...(endpoint ? { origin: new URL(endpoint).origin, endpoint } : {}),
        accounts: [seat],
      });
      const input = new Map([
        [
          EnvironmentId.make("env-a"),
          {
            ...laptop,
            serverConfig: { providers: [], usageLimitSources: [hubAt("hub", firstEndpoint)] },
          },
        ],
        [
          EnvironmentId.make("env-b"),
          {
            entry: { target: { label: "Desktop" } },
            serverConfig: { providers: [], usageLimitSources: [hubAt(secondId, secondEndpoint)] },
          },
        ],
      ]);
      const accounts = collectLimitAccounts(input);
      expect(accounts).toHaveLength(count);
      expect(accounts[0]?.displayName).toBe("claude-team-seat");
    },
  );

  it("keeps public keys apart for different logins in one hub file", () => {
    const hubAt = (id: string, email: string, usedPercent: number) => ({
      ...source,
      id: UsageLimitSourceId.make(id),
      origin: "https://hub.test",
      endpoint: "https://hub.test",
      accounts: [
        {
          id: "seat.json",
          driver: claude,
          email,
          usageLimits: { checkedAt, windows: [{ ...window, usedPercent }] },
        },
      ],
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [hubAt("first", "old@example.com", 10)],
          },
        },
      ],
      [
        EnvironmentId.make("env-b"),
        {
          entry: { target: { label: "Desktop" } },
          serverConfig: {
            providers: [],
            usageLimitSources: [hubAt("second", "new@example.com", 80)],
          },
        },
      ],
    ]);
    const accounts = collectLimitAccounts(input);
    expect(accounts.map((account) => account.key)).toEqual([
      "env-a:first:seat.json",
      "env-b:second:seat.json",
    ]);
    const columns = collectLimitPools(accounts, Date.parse(checkedAt))[0]?.windows[0]?.columns;
    expect(columns?.map((column) => [column.account.email, column.window?.usedPercent])).toEqual([
      ["new@example.com", 80],
      ["old@example.com", 10],
    ]);
  });

  it("labels a default-named instance merged with a hub account by e-mail, keeping a chosen name", () => {
    const native = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claudeAgent"),
      displayName: "Claude",
      auth: { status: "authenticated", email: "a@example.com" },
      usageLimits: { checkedAt, windows: [window] },
    });
    const named = provider({
      driver: claude,
      instanceId: ProviderInstanceId.make("claude-work"),
      displayName: "Work",
      auth: { status: "authenticated", email: "b@example.com" },
      usageLimits: { checkedAt, windows: [window] },
    });
    const hubAccount = (email: string) => ({
      id: `claude-${email}.json`,
      driver: claude,
      email,
      usageLimits: { checkedAt, windows: [window] },
    });
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [native, named],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  hubAccount("a@example.com"),
                  hubAccount("b@example.com"),
                  hubAccount("c@example.com"),
                ],
              },
            ],
          },
        },
      ],
    ]);
    expect(
      collectLimitAccounts(input).map(({ displayName, email }) => ({ displayName, email })),
    ).toEqual([
      { displayName: null, email: "a@example.com" },
      { displayName: "Work", email: "b@example.com" },
      { displayName: null, email: "c@example.com" },
    ]);
  });

  it("pools Codex windows by kind, whichever slot reported them", () => {
    const codexAccount = (id: string, slots: readonly string[]) => ({
      id,
      driver: ProviderDriverKind.make("codex"),
      usageLimits: {
        checkedAt,
        windows: slots.map((slot) => ({ ...weekly, id: slot, usedPercent: 50 })),
      },
    });
    const pooled = (accounts: ReturnType<typeof codexAccount>[]) =>
      collectLimitPools(
        collectLimitAccounts(
          new Map([
            [
              EnvironmentId.make("env-a"),
              {
                ...laptop,
                serverConfig: { providers: [], usageLimitSources: [{ ...source, accounts }] },
              },
            ],
          ]),
        ),
        now,
      )[0]?.windows ?? [];
    for (const order of [
      [codexAccount("business", ["primary"]), codexAccount("plus", ["secondary"])],
      [codexAccount("plus", ["secondary"]), codexAccount("business", ["primary"])],
    ]) {
      const windows = pooled(order);
      expect(windows.map((window) => window.id)).toEqual(["weekly"]);
      expect(windows[0]?.members).toHaveLength(2);
    }
    expect(
      pooled([codexAccount("a", ["secondary"]), codexAccount("b", ["primary", "secondary"])]).map(
        (window) => window.id,
      ),
    ).toEqual(["weekly", "weekly:secondary"]);
  });

  it("weights pooled Codex quota and resets by each account's plan capacity", () => {
    const [pool] = collectLimitPools(
      collectLimitAccounts(
        new Map([
          [
            EnvironmentId.make("env-a"),
            {
              ...laptop,
              serverConfig: {
                providers: [],
                usageLimitSources: [
                  {
                    ...source,
                    accounts: [
                      ["pro", "ChatGPT Pro 200 Subscription", 100],
                      ["plus", "ChatGPT Plus Subscription", 0],
                    ].map(([id, plan, usedPercent]) => ({
                      id: String(id),
                      email: `${id}@example.com`,
                      driver: ProviderDriverKind.make("codex"),
                      plan: String(plan),
                      usageLimits: {
                        checkedAt,
                        windows: [{ ...weekly, id: "secondary", usedPercent: Number(usedPercent) }],
                      },
                    })),
                  },
                ],
              },
            },
          ],
        ]),
      ),
      now,
    );
    const [pooledWeekly] = pool?.windows ?? [];
    // Pro 20x holds 20 of the pool's 21 capacity parts.
    expect(pooledWeekly?.remainingPercent).toBe(5);
    expect(
      pooledWeekly?.resets.map(({ member, restoresPercent }) => [
        member.account.email,
        restoresPercent,
      ]),
    ).toContainEqual(["pro@example.com", 95]);
  });

  it("pools windows by id across accounts and orders resets by when they land", () => {
    const input = new Map([
      [
        EnvironmentId.make("env-a"),
        {
          ...laptop,
          serverConfig: {
            providers: [],
            usageLimitSources: [
              {
                ...source,
                accounts: [
                  {
                    id: "a",
                    driver: claude,
                    usageLimits: {
                      checkedAt,
                      windows: [
                        { ...window, usedPercent: 80, resetsAt: "2026-09-03T13:00:00.000Z" },
                        { ...weekly, usedPercent: 20 },
                      ],
                    },
                  },
                  {
                    id: "b",
                    driver: claude,
                    usageLimits: {
                      checkedAt,
                      windows: [{ ...window, usedPercent: 40 }],
                    },
                  },
                  {
                    id: "c",
                    driver: ProviderDriverKind.make("codex"),
                    usageLimits: { checkedAt, windows: [{ ...weekly, usedPercent: 50 }] },
                  },
                  {
                    id: "unsupported",
                    driver: claude,
                    usageLimits: {
                      checkedAt,
                      windows: [],
                      unavailable: { reason: "unsupported" as const },
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    const pools = collectLimitPools(collectLimitAccounts(input), now);
    expect(pools.map((pool) => [pool.driver, pool.accounts.length])).toEqual([
      ["claudeAgent", 2],
      ["codex", 1],
    ]);
    const [session, week] = pools[0]!.windows;
    const untimed = collectLimitPools(
      collectLimitAccounts(input).map((account) =>
        account.key === "env-a:hub:b"
          ? {
              ...account,
              limits: {
                ...account.limits,
                windows: account.limits.windows.map((w) => ({ ...w, resetsAt: undefined })),
              },
            }
          : account,
      ),
      now,
    );
    expect(untimed[0]?.windows[0]?.pace).toBe("on");
    expect(session).toMatchObject({
      id: "five_hour",
      remainingPercent: 40,
      usedPercent: 60,
      pace: "under",
    });
    expect(
      session?.resets.map((reset) => [reset.member.account.key, reset.restoresPercent]),
    ).toEqual([
      ["env-a:hub:a", 40],
      ["env-a:hub:b", 20],
    ]);
    expect(week).toMatchObject({ id: "seven_day", remainingPercent: 80, members: [{}] });
    // Codex reports `primary` for both its five-hour and (on Go) monthly window.
    const mixed = collectLimitPools(
      [
        ...collectLimitAccounts(input),
        {
          key: "go",
          driver: claude,
          displayName: "Go",
          email: undefined,
          plan: undefined,
          accentColor: undefined,
          environments: [],
          sourceLabel: null,
          redeem: null,
          limits: {
            checkedAt,
            windows: [
              {
                id: "five_hour",
                kind: "monthly",
                label: "Monthly",
                usedPercent: 82,
                windowDurationMins: 30 * 24 * 60,
                resetsAt: "2026-09-14T12:00:00.000Z",
              },
            ],
          },
        },
      ],
      now,
    );
    expect(mixed[0]?.windows.map((window) => [window.kind, window.members.length])).toEqual([
      ["session", 2],
      ["weekly", 1],
      ["monthly", 1],
    ]);
    expect(session?.members.map((member) => member.account.key)).toEqual([
      "env-a:hub:a",
      "env-a:hub:b",
    ]);
    expect(pools[0]?.accounts.map((account) => account.key)).toEqual([
      "env-a:hub:a",
      "env-a:hub:b",
    ]);

    // Changing reset order must preserve the rounded percentages for the same readings.
    for (const { readings, used, left } of [
      { readings: [94, 94.3, 97.9, 99.8], used: 97, left: 4 },
      { readings: [70, 87, 85.50000000000001, 1e-30, 1e-30], used: 49, left: 51 },
    ]) {
      const resetTimes = readings.map((_, index) => `2026-09-03T1${3 + index}:00:00.000Z`);
      for (const order of [resetTimes, [...resetTimes].reverse()]) {
        const [pooled] = collectLimitPools(
          readings.map((usedPercent, index) => ({
            key: `pooled-${index}`,
            driver: claude,
            displayName: `Pooled ${index}`,
            email: undefined,
            plan: undefined,
            accentColor: undefined,
            environments: [],
            sourceLabel: null,
            redeem: null,
            limits: { checkedAt, windows: [{ ...window, usedPercent, resetsAt: order[index] }] },
          })),
          now,
        );
        expect(pooled?.windows[0]).toMatchObject({ usedPercent: used, remainingPercent: left });
      }
    }
  });
});

describe("pooled account columns", () => {
  const weekly = {
    ...window,
    id: "seven_day",
    kind: "weekly",
    label: "Weekly",
    windowDurationMins: 7 * 24 * 60,
  } as const;
  const account = (key: string, windows: LimitAccount["limits"]["windows"]): LimitAccount => ({
    key,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: key,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    sourceLabel: "Hub",
    redeem: null,
    limits: { checkedAt: "2026-09-03T11:00:00.000Z", windows },
  });
  const keys = (pool: ReturnType<typeof collectLimitPools>[number]) =>
    pool.windows.map((row) =>
      row.columns.map((member) => (member.window ? member.account.key : null)),
    );

  it.each([
    {
      reports: [
        [14, 14],
        [14, 14],
      ],
      ids: ["autoPercentUsed"],
      remaining: [86],
      label: null,
    },
    {
      reports: [
        [14, 14],
        [80, 70],
      ],
      ids: ["totalPercentUsed", "autoPercentUsed"],
      remaining: [53, 58],
      label: "Cursor Models",
    },
    {
      reports: [[undefined, 14]],
      ids: ["autoPercentUsed"],
      remaining: [86],
      label: "Cursor Models",
    },
    { reports: [[14, undefined]], ids: ["totalPercentUsed"], remaining: [86], label: null },
  ])("preserves Cursor totals and scope for $reports", ({ reports, ids, remaining, label }) => {
    const accounts = reports.map(([total, auto], index) => ({
      ...account(String(index), [
        ...(total === undefined ? [] : [{ ...weekly, id: "totalPercentUsed", usedPercent: total }]),
        ...(auto === undefined ? [] : [{ ...weekly, id: "autoPercentUsed", usedPercent: auto }]),
      ]),
      driver: ProviderDriverKind.make("cursor"),
    }));
    const pool = collectLimitPools(accounts, now)[0]!;
    const visible = displayLimitWindows(pool);
    expect(visible.map((window) => window.id)).toEqual(ids);
    expect(visible.map((window) => window.remainingPercent)).toEqual(remaining);
    expect(cursorUsageWindowDetails(ids.at(-1)!, pool)?.label).toBe(label);
  });

  // regression: #20349 sessions stay visible while the weekly quota is exhausted
  it.each([
    ["claudeAgent", "13:00", 40, "14:00", 100],
    ["codex", "14:00", 100, "14:00", 100],
    ["claudeAgent", "15:00", 100, "15:00", 100],
    ["codex", "15:00", 40, "14:00", 60],
  ] as const)(
    "%s session resetting at %s with %i percent spent becomes usable at %s with %i percent restored",
    (driver, sessionReset, usedPercent, usableAt, restoresPercent) => {
      const at = (time: string) => `2026-09-03T${time}:00.000Z`;
      const a = {
        ...account("a", [
          {
            ...window,
            id: driver === "codex" ? "primary" : window.id,
            usedPercent,
            resetsAt: at(sessionReset),
          },
          {
            ...weekly,
            id: driver === "codex" ? "secondary" : weekly.id,
            usedPercent: 100,
            resetsAt: at("14:00"),
          },
        ]),
        driver: ProviderDriverKind.make(driver),
      };
      const [session] = collectLimitPools([a], now)[0]!.windows;
      expect.soft(session?.remainingPercent).toBe(0);
      expect(session?.resets[0]).toMatchObject({
        at: Date.parse(at(usableAt)),
        restoresPercent,
      });
    },
  );

  it("excludes weekly-blocked sessions from the pool without changing snapshots or model allowances", () => {
    const blocked = account("blocked", [
      window,
      { ...weekly, usedPercent: 100 },
      { ...weekly, id: "seven_day_fable", usedPercent: 20 },
    ]);
    const accounts = [
      blocked,
      account("available", [
        { ...window, usedPercent: 20 },
        { ...weekly, usedPercent: 99 },
        { ...weekly, id: "seven_day_fable", usedPercent: 40 },
      ]),
      { ...blocked, key: "cursor", driver: ProviderDriverKind.make("cursor") },
    ];
    const snapshot = structuredClone(accounts);
    const [claude, cursor] = collectLimitPools(accounts, now);
    expect.soft(claude?.windows.map((row) => row.remainingPercent)).toEqual([40, 1, 70]);
    expect.soft(cursor?.windows.map((row) => row.remainingPercent)).toEqual([60, 0, 80]);
    expect(accounts).toEqual(snapshot);
  });

  it("keeps session columns across rows with opposite reset and usage orders", () => {
    const accounts = [
      account("a", [
        { ...weekly, usedPercent: 80, resetsAt: "2026-09-05T12:00:00.000Z" },
        { ...window, usedPercent: 10, resetsAt: "2026-09-03T15:00:00.000Z" },
      ]),
      account("b", [
        { ...weekly, usedPercent: 20, resetsAt: "2026-09-06T12:00:00.000Z" },
        { ...window, usedPercent: 90, resetsAt: "2026-09-03T13:00:00.000Z" },
      ]),
    ];
    const [pool] = collectLimitPools(accounts, now);
    expect(pool!.accounts.map((account) => account.key)).toEqual(["b", "a"]);
    expect(keys(pool!)).toEqual([
      ["b", "a"],
      ["b", "a"],
    ]);
    expect(pool!.windows[1]!.resets.map((reset) => reset.member.account.key)).toEqual(["a", "b"]);
    expect(pool!.windows[1]!.remainingPercent).toBe(50);
    expect(keys(collectLimitPools(accounts.toReversed(), now)[0]!)).toEqual(keys(pool!));
  });

  it.each([undefined, "invalid", "2026-09-03T11:30:00.000Z"])(
    "keeps blocked sessions empty without predicting a refill from a missing or stale clock (%s)",
    (resetsAt) => {
      const [pool] = collectLimitPools(
        [
          account("session-clock", [
            { ...window, resetsAt },
            { ...weekly, usedPercent: 100 },
          ]),
          account("weekly-clock", [window, { ...weekly, usedPercent: 100, resetsAt }]),
        ],
        now,
      );
      expect(pool!.windows[0]).toMatchObject({ remainingPercent: 0, pace: null, resets: [] });
      expect(pool!.windows[0]!.columns.map((column) => column.window?.resetsAt)).toEqual([
        undefined,
        undefined,
      ]);
    },
  );

  it("orders by usable session refill and clears suppression after a fresh weekly reading", () => {
    const blocked = account("blocked", [
      { ...window, resetsAt: "2026-09-03T13:00:00.000Z" },
      { ...weekly, usedPercent: 100, resetsAt: "2026-09-03T15:00:00.000Z" },
    ]);
    const available = account("available", [window]);
    const [before] = collectLimitPools([blocked, available], now);
    expect(before!.accounts.map((account) => account.key)).toEqual(["available", "blocked"]);
    expect(before!.windows[0]!.remainingPercent).toBe(30);
    const refreshed = {
      ...blocked,
      limits: {
        checkedAt: "2026-09-03T12:00:00.000Z",
        windows: [blocked.limits.windows[0]!, { ...weekly, usedPercent: 10 }],
      },
    };
    const [after] = collectLimitPools([refreshed, available], now);
    expect(after!.accounts.map((account) => account.key)).toEqual(["blocked", "available"]);
    expect(after!.windows[0]!.remainingPercent).toBe(60);
    expect(after!.windows[0]!.resets[0]).toMatchObject({
      at: Date.parse("2026-09-03T13:00:00.000Z"),
      restoresPercent: 20,
    });
  });

  it("preserves gaps without counting missing windows toward pooled quota", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [window]),
        account("b", [
          { ...window, resetsAt: "2026-09-03T15:00:00.000Z" },
          { ...weekly, usedPercent: 80 },
        ]),
        account("c", [weekly]),
      ],
      now,
    );
    expect(keys(pool!)).toEqual([
      ["a", "b", null],
      [null, "b", "c"],
    ]);
    expect(pool!.windows[1]!.members.map((member) => member.account.key)).toEqual(["b", "c"]);
    expect(pool!.windows[1]!.remainingPercent).toBe(40);
    expect(pool!.windows[1]!.resets.map((reset) => reset.restoresPercent)).toEqual([40, 20]);
  });

  it("falls back to weekly resets when no account reports a session", () => {
    const [pool] = collectLimitPools(
      [
        account("a", [{ ...weekly, resetsAt: "2026-09-06T12:00:00.000Z" }]),
        account("b", [{ ...weekly, resetsAt: "2026-09-05T12:00:00.000Z" }]),
      ],
      now,
    );
    expect(keys(pool!)).toEqual([["b", "a"]]);
  });
});

describe("/usage-limits", () => {
  const limits = { checkedAt: "2026-09-03T11:00:00.000Z", windows: [window] };
  const selected = provider({
    usageLimits: limits,
    auth: { status: "authenticated", email: "same@example.com" },
  });
  const sources = [
    {
      id: UsageLimitSourceId.make("hub"),
      kind: "cliproxy" as const,
      label: "Accounts",
      origin: "http://hub:8317",
      checkedAt: limits.checkedAt,
      accounts: [
        {
          id: "duplicate",
          driver: selected.driver,
          email: "SAME@example.com",
          usageLimits: limits,
        },
        { id: "oss", driver: selected.driver, plan: "Codex OSS", usageLimits: limits },
        { id: "other-provider", driver: ProviderDriverKind.make("claude"), usageLimits: limits },
      ],
    },
  ];

  it("uses hub credit balances and redemption targets in the composer, including native duplicates", () => {
    const hubs = sources.map((source) => ({
      ...source,
      accounts: source.accounts.map((account) => ({
        ...account,
        usageLimits: {
          ...account.usageLimits,
          resetCredits: { availableCount: 2, nextCreditId: `${account.id}-credit` },
        },
      })),
    }));
    const report = collectProviderUsageLimits(selected.instanceId, [selected], hubs, now);
    expect(report?.accounts[0]?.limits.resetCredits?.availableCount).toBe(2);
    expect(report?.accounts[0]?.resetCreditInput).toEqual({
      sourceId: "hub",
      accountId: "duplicate",
      creditId: "duplicate-credit",
    });
    expect(report?.accounts.find((account) => account.id === "hub:oss")?.resetCreditInput).toEqual({
      sourceId: "hub",
      accountId: "oss",
      creditId: "oss-credit",
    });
  });

  it("gives a hub credit to no native row when its email is signed in to two workspaces", () => {
    const workspaces = ["ws-a", "ws-b"].map((workspaceId) =>
      provider({
        instanceId: ProviderInstanceId.make(workspaceId),
        usageLimits: limits,
        auth: { status: "authenticated", email: "same@example.com", workspaceId },
      }),
    );
    const hub = [
      {
        ...sources[0]!,
        accounts: [
          {
            id: "duplicate",
            driver: selected.driver,
            email: "same@example.com",
            usageLimits: { ...limits, resetCredits: { availableCount: 2, nextCreditId: "c" } },
          },
        ],
      },
    ];
    const report = collectProviderUsageLimits(workspaces[0]!.instanceId, workspaces, hub, now);
    expect(report?.accounts.map((account) => account.resetCreditInput)).toEqual([
      { instanceId: "ws-a" },
      { instanceId: "ws-b" },
      { sourceId: "hub", accountId: "duplicate", creditId: "c" },
    ]);
  });

  it("redeems a native duplicate through the hub even when the native snapshot is fresher", () => {
    const fresher = provider({
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [window],
        resetCredits: { availableCount: 3, nextCreditId: "native-credit" },
      },
      auth: { status: "authenticated", email: "same@example.com" },
    });
    const stale = [
      {
        id: UsageLimitSourceId.make("hub"),
        kind: "cliproxy" as const,
        label: "Accounts",
        checkedAt: limits.checkedAt,
        accounts: [
          {
            id: "duplicate",
            driver: fresher.driver,
            email: "SAME@example.com",
            usageLimits: {
              ...limits,
              resetCredits: { availableCount: 2, nextCreditId: "hub-credit" },
            },
          },
        ],
      },
    ];
    const report = collectProviderUsageLimits(fresher.instanceId, [fresher], stale, now);
    expect(report?.accounts[0]?.resetCreditInput).toEqual({
      sourceId: "hub",
      accountId: "duplicate",
      creditId: "hub-credit",
    });
    expect(report?.accounts[0]?.limits.resetCredits?.availableCount).toBe(3);
  });

  it("labels hub rows by account id without .json", () => {
    const hub = [
      {
        ...sources[0]!,
        label: "CLIProxyAPI",
        accounts: [
          {
            id: "claude-b@example.com.json",
            driver: selected.driver,
            email: "b@example.com",
            usageLimits: limits,
          },
          { id: "team-seat.json", driver: selected.driver, usageLimits: limits },
        ],
      },
    ];
    const report = collectProviderUsageLimits(selected.instanceId, [selected], hub, now);
    expect(
      report?.accounts.filter((account) => account.sourceLabel).map((account) => account.label),
    ).toEqual(["CLIProxyAPI · claude-b@example.com", "CLIProxyAPI · team-seat"]);
  });

  it("keeps unidentified custom instances separate, filtering by driver", () => {
    const report = collectProviderUsageLimits(
      selected.instanceId,
      [
        selected,
        provider({
          instanceId: ProviderInstanceId.make("codex-work"),
          displayName: "Work",
          usageLimits: { ...limits, resetCredits: { availableCount: 2 } },
        }),
        provider({
          driver: ProviderDriverKind.make("claude"),
          instanceId: ProviderInstanceId.make("claude"),
          usageLimits: limits,
        }),
      ],
      sources,
      now,
    );
    expect(report?.createdAt).toBe("2026-09-03T12:00:00.000Z");
    expect(report?.accounts.map((account) => account.id)).toEqual([
      "codex",
      "codex-work",
      "hub:oss",
    ]);
    expect(report?.accounts[0]).toMatchObject({
      instanceId: selected.instanceId,
      email: selected.auth.email,
    });
    expect(report?.accounts[1]).toMatchObject({
      displayName: "Work",
      limits: { resetCredits: { availableCount: 2 } },
    });
    expect(report?.accounts[2]).toMatchObject({
      label: "Accounts · oss",
      sourceLabel: "CLI Proxy",
      plan: "Codex OSS",
    });
    expect(report?.notices).toEqual([]);
  });

  it("shows a proxied instance the hub accounts its model routes to, of any driver", () => {
    const routed = [
      {
        ...sources[0]!,
        accounts: sources[0]!.accounts.map((account) =>
          account.id === "oss" ? { ...account, models: ["gpt-5.6-sol"] } : account,
        ),
      },
    ];
    const proxy = provider({
      instanceId: ProviderInstanceId.make("claudex"),
      driver: ProviderDriverKind.make("claudeAgent"),
      auth: { status: "authenticated", type: "customEndpoint", endpoint: "http://hub:8317" },
    });
    // regression: #30778 a local login the hub does not route to is not this thread's account
    const unrelated = provider({
      instanceId: ProviderInstanceId.make("codex-personal"),
      usageLimits: limits,
      auth: { status: "authenticated", email: "personal@example.com" },
    });
    const ids = (instance: ServerProvider, model: string | null) =>
      collectProviderUsageLimits(
        instance.instanceId,
        [selected, proxy, unrelated],
        routed,
        now,
        model,
      )?.accounts.map((account) => account.id);
    expect(ids(proxy, "gpt-5.6-sol[1m]")).toEqual(["codex", "hub:oss"]);
    // regression: #30778 another hub's model list does not decide this hub's routing
    const other = {
      ...routed[0]!,
      id: UsageLimitSourceId.make("other"),
      origin: "http://other:8317",
      accounts: [
        {
          id: "x",
          driver: ProviderDriverKind.make("grok"),
          models: ["gpt-5.6-sol"],
          usageLimits: limits,
        },
      ],
    };
    expect(
      collectProviderUsageLimits(
        proxy.instanceId,
        [selected, proxy],
        [other, ...routed],
        now,
        "gpt-5.6-sol",
      )?.accounts.map((account) => account.id),
    ).toEqual(["codex", "hub:oss"]);
    // regression: #30778 a custom endpoint other than the hub does not follow the hub's routing
    const elsewhere = { ...proxy, auth: { ...proxy.auth, endpoint: "http://other:8317" } };
    expect(
      collectProviderUsageLimits(
        proxy.instanceId,
        [selected, elsewhere],
        routed,
        now,
        "gpt-5.6-sol",
      ),
    ).toBeNull();
    expect(ids(selected, "gpt-5.6-sol")).toEqual(["codex", "codex-personal", "hub:oss"]);
  });

  it("keeps the freshest usable native duplicate and the freshest native credits in either order", () => {
    const failed = provider({
      auth: selected.auth,
      usageLimits: {
        ...limits,
        checkedAt: "2026-09-03T11:40:00.000Z",
        unavailable: { reason: "probeFailed" },
      },
    });
    const credited = provider({
      instanceId: ProviderInstanceId.make("codex-credit"),
      auth: selected.auth,
      usageLimits: {
        checkedAt: "2026-09-03T11:20:00.000Z",
        windows: [{ ...window, usedPercent: 50 }],
        resetCredits: { availableCount: 2 },
      },
    });
    const staleCredit = provider({
      ...credited,
      instanceId: ProviderInstanceId.make("codex-stale-credit"),
      usageLimits: { ...limits, resetCredits: { availableCount: 3 } },
    });
    const freshest = provider({
      instanceId: ProviderInstanceId.make("codex-fresh"),
      auth: selected.auth,
      usageLimits: {
        checkedAt: "2026-09-03T11:30:00.000Z",
        windows: [{ ...window, usedPercent: 55 }],
      },
    });
    const duplicates = [failed, staleCredit, credited, freshest];
    for (const providers of [duplicates, duplicates.toReversed()]) {
      const report = collectProviderUsageLimits(failed.instanceId, providers, sources, now);
      expect(report?.accounts.map((account) => account.id)).toEqual(["codex-fresh", "hub:oss"]);
      expect(report?.accounts[0]).toMatchObject({
        limits: {
          checkedAt: "2026-09-03T11:30:00.000Z",
          windows: [{ usedPercent: 55 }],
          resetCredits: { availableCount: 2 },
        },
        resetCreditInput: { instanceId: "codex-credit" },
      });
      expect(report?.accounts[0]?.limits.unavailable).toBeUndefined();
    }
  });

  it("merges native workspace duplicates only while the workspace evidence is unambiguous", () => {
    const known = provider({
      ...selected,
      instanceId: ProviderInstanceId.make("workspace-a"),
      auth: { ...selected.auth, workspaceId: "ws-a" },
    });
    const fresh = provider({
      ...known,
      instanceId: ProviderInstanceId.make("workspace-a-fresh"),
      usageLimits: { ...limits, checkedAt: "2026-09-03T11:30:00.000Z" },
    });
    const natives = [known, fresh, selected];
    expect(
      collectProviderUsageLimits(selected.instanceId, natives, [], now)?.accounts.map(
        (account) => account.id,
      ),
    ).toEqual(["workspace-a-fresh"]);

    const unreadable = provider({
      instanceId: ProviderInstanceId.make("workspace-b"),
      auth: { ...selected.auth, workspaceId: "ws-b" },
    });
    expect(
      collectProviderUsageLimits(
        selected.instanceId,
        [...natives, unreadable],
        [],
        now,
      )?.accounts.map((account) => account.id),
    ).toEqual(["workspace-a-fresh", "codex"]);
    expect(
      collectProviderUsageLimits(
        selected.instanceId,
        [...natives, { ...unreadable, usageLimits: limits }],
        [],
        now,
      )?.accounts.map((account) => account.id),
    ).toEqual(["workspace-a-fresh", "codex", "workspace-b"]);
  });

  it("supports a source-only provider and keeps duplicates when the native probe failed", () => {
    expect(
      collectProviderUsageLimits(selected.instanceId, [provider({})], sources, now)?.accounts.map(
        (account) => account.id,
      ),
    ).toEqual(["hub:duplicate", "hub:oss"]);
    const failed = provider({ usageLimits: { ...limits, unavailable: { reason: "probeFailed" } } });
    expect(
      collectProviderUsageLimits(selected.instanceId, [failed], sources, now)?.accounts.map(
        (account) => account.id,
      ),
    ).toEqual(["codex", "hub:duplicate", "hub:oss"]);
    expect(collectProviderUsageLimits(selected.instanceId, [provider({})], [], now)).toBeNull();
    expect(
      collectProviderUsageLimits(
        selected.instanceId,
        [provider({ enabled: false, usageLimits: limits })],
        [],
        now,
      ),
    ).toBeNull();
  });

  it("surfaces source errors only for sources that carry the selected driver", () => {
    const failing = { ...sources[0]!, error: "token expired" };
    expect(
      collectProviderUsageLimits(selected.instanceId, [selected], [failing], now)?.notices,
    ).toEqual(["Accounts: token expired"]);
    const claudeOnly = { ...failing, accounts: failing.accounts.slice(2) };
    expect(
      collectProviderUsageLimits(selected.instanceId, [selected], [claudeOnly], now)?.notices,
    ).toEqual([]);
    const unreadable = { ...failing, accounts: [] };
    expect(
      collectProviderUsageLimits(selected.instanceId, [selected], [unreadable], now)?.notices,
    ).toEqual(["Accounts: token expired"]);
    const sourceOnly = collectProviderUsageLimits(
      selected.instanceId,
      [provider({})],
      [unreadable],
      now,
    );
    expect(sourceOnly?.accounts).toEqual([]);
    expect(sourceOnly?.notices).toEqual(["Accounts: token expired"]);
  });

  it("advertises global and workspace commands only for providers present in Limits", () => {
    const withWorkspace = provider({
      workspaceSnapshots: [
        { cwd: "/tmp/project", checkedAt: limits.checkedAt, slashCommands: [], skills: [] },
      ],
    });
    const [supported] = withUsageLimitsCommands([withWorkspace], sources);
    expect(supported?.slashCommands.map((command) => command.name)).toEqual(["usage-limits"]);
    expect(
      supported?.workspaceSnapshots?.[0]?.slashCommands.map((command) => command.name),
    ).toEqual(["usage-limits"]);
    expect(withUsageLimitsCommands([withWorkspace], [])[0]?.slashCommands).toEqual([]);
    const ownCommand = provider({
      slashCommands: [{ name: "usage-limits", description: "Provider's own" }],
    });
    expect(withUsageLimitsCommands([ownCommand], [])[0]?.slashCommands).toEqual([
      { name: "usage-limits", description: "Provider's own" },
    ]);
    const unreadable = { ...sources[0]!, accounts: [], error: "token expired" };
    expect(
      withUsageLimitsCommands([withWorkspace], [unreadable])[0]?.slashCommands.map(
        (command) => command.name,
      ),
    ).toEqual(["usage-limits"]);
    expect(
      withUsageLimitsCommands([selected], [])[0]?.slashCommands.map((command) => command.name),
    ).toEqual(["usage-limits"]);
    const unrelated = provider({ driver: ProviderDriverKind.make("claudeAgent") });
    const disabled = provider({ ...unrelated, enabled: false, usageLimits: limits });
    const mixed = withUsageLimitsCommands([selected, withWorkspace, unrelated, disabled], []);
    expect(mixed.map((entry) => entry.slashCommands.map((command) => command.name))).toEqual([
      ["usage-limits"],
      ["usage-limits"],
      [],
      [],
    ]);
    expect(mixed[2]).toBe(unrelated);
    expect(mixed[3]).toBe(disabled);
  });
});

describe("sameUsageLimitCommandCoverage", () => {
  const codexAccount = {
    id: "a",
    driver: ProviderDriverKind.make("codex"),
    usageLimits: { checkedAt: "2026-09-03T11:00:00.000Z", windows: [] },
  };
  const base = {
    id: UsageLimitSourceId.make("hub"),
    kind: "cliproxy" as const,
    label: "Accounts",
    checkedAt: "2026-09-03T11:00:00.000Z",
  };
  it("ignores quota movement but not the drivers offered the command", () => {
    const withCodex = [{ ...base, accounts: [codexAccount] }];
    const withCodexLater = [
      {
        ...base,
        accounts: [
          {
            ...codexAccount,
            usageLimits: { ...codexAccount.usageLimits, checkedAt: "2026-09-03T12:00:00.000Z" },
          },
        ],
      },
    ];
    expect(sameUsageLimitCommandCoverage(withCodex, withCodexLater)).toBe(true);
    expect(sameUsageLimitCommandCoverage(withCodex, [{ ...base, accounts: [] }])).toBe(false);
  });
  it("treats a failed read as a change in coverage, in both directions", () => {
    const empty = [{ ...base, accounts: [] }];
    const failed = [{ ...base, accounts: [], error: "token expired" }];
    expect(sameUsageLimitCommandCoverage(empty, failed)).toBe(false);
    expect(sameUsageLimitCommandCoverage(failed, empty)).toBe(false);
    expect(
      sameUsageLimitCommandCoverage(failed, [{ ...base, accounts: [], error: "still down" }]),
    ).toBe(true);
  });
});

describe("external usage settings", () => {
  it("deduplicates destinations across accounts and environments without inventing quota pools", () => {
    const managed = provider({
      usageLimits: {
        checkedAt: "2026-09-03T11:00:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported", message: "Track usage in ChatGPT." },
        externalUsage: { label: "ChatGPT usage", url: "https://chatgpt.com/#settings/Usage" },
      },
    });
    const presentations = new Map([
      [
        EnvironmentId.make("a"),
        {
          entry: { target: { label: "A" } },
          serverConfig: {
            providers: [managed, { ...managed, instanceId: ProviderInstanceId.make("personal") }],
          },
        },
      ],
      [
        EnvironmentId.make("b"),
        { entry: { target: { label: "B" } }, serverConfig: { providers: [managed] } },
      ],
    ]);
    expect(collectExternalUsageLinks(presentations)).toEqual([
      {
        ...managed.usageLimits!.externalUsage,
        message: "Track usage in ChatGPT.",
        accounts: [`${managed.instanceId} on A`, "personal on A", `${managed.instanceId} on B`],
      },
    ]);
    expect(collectLimitAccounts(presentations)).toEqual([]);
    expect(collectLimitNotices(presentations)).toEqual([]);
  });

  it("shows a notice once when environments with one label report the same failure", () => {
    const failing = provider({
      usageLimits: {
        checkedAt: "2026-09-03T11:00:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    });
    const host = { entry: { target: { label: "Host" } }, serverConfig: { providers: [failing] } };
    const presentations = new Map([
      [EnvironmentId.make("a"), host],
      [EnvironmentId.make("b"), host],
      [EnvironmentId.make("c"), host],
    ]);
    expect(collectLimitNotices(presentations)).toEqual(["Host · codex: Could not read limits."]);
  });

  it("shows the reason an account's limits are unsupported, but not a bare unsupported", () => {
    const unsupported = (message?: string) =>
      provider({
        usageLimits: {
          checkedAt: "2026-09-03T11:00:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported", ...(message ? { message } : {}) },
        },
      });
    const notices = (limited: ServerProvider) =>
      collectLimitNotices(
        new Map([
          [
            EnvironmentId.make("a"),
            { entry: { target: { label: "Host" } }, serverConfig: { providers: [limited] } },
          ],
        ]),
      );
    expect(notices(unsupported("Sign in with Google to see Antigravity limits."))).toEqual([
      "codex: Sign in with Google to see Antigravity limits.",
    ]);
    expect(notices(unsupported())).toEqual([]);
  });

  it("names a hub account whose read failed unless another environment read it", () => {
    const checkedAt = "2026-09-03T11:00:00.000Z";
    const account = {
      id: "claude-tg@example.com.json",
      driver: ProviderDriverKind.make("claudeAgent"),
      email: "tg@example.com",
    };
    const failed = {
      ...account,
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: {
          reason: "probeFailed" as const,
          message: "The provider refused the hub request (HTTP 429).",
        },
      },
    };
    const read = {
      ...account,
      usageLimits: { checkedAt, windows: [{ ...window, usedPercent: 10 }] },
    };
    const hub = (accounts: readonly UsageLimitSourceAccount[]) => ({
      providers: [],
      usageLimitSources: [
        {
          id: UsageLimitSourceId.make("hub"),
          kind: "cliproxy" as const,
          label: "hub",
          checkedAt,
          accounts,
        },
      ],
    });
    const desktop = { entry: { target: { label: "Desktop" } }, serverConfig: hub([failed]) };
    expect(collectLimitNotices(new Map([[EnvironmentId.make("a"), desktop]]))).toEqual([
      "hub · tg@example.com: The provider refused the hub request (HTTP 429).",
    ]);
    expect(
      collectLimitNotices(
        new Map([
          [EnvironmentId.make("a"), desktop],
          [
            EnvironmentId.make("b"),
            { entry: { target: { label: "WSL" } }, serverConfig: hub([read]) },
          ],
        ]),
      ),
    ).toEqual([]);
    // The row resolves an omitted workspace to the only one known, so the notice must too.
    expect(
      collectLimitNotices(
        new Map([
          [EnvironmentId.make("a"), desktop],
          [
            EnvironmentId.make("b"),
            {
              entry: { target: { label: "WSL" } },
              serverConfig: hub([{ ...read, workspaceId: "ws-1" }]),
            },
          ],
        ]),
      ),
    ).toEqual([]);
    // Without an email, same-named auth files on two environment-local hubs are different accounts.
    const { email: _failedEmail, ...anonymousFailed } = failed;
    const { email: _readEmail, ...anonymousRead } = read;
    expect(
      collectLimitNotices(
        new Map([
          [EnvironmentId.make("a"), { ...desktop, serverConfig: hub([anonymousFailed]) }],
          [
            EnvironmentId.make("b"),
            { entry: { target: { label: "WSL" } }, serverConfig: hub([anonymousRead]) },
          ],
        ]),
      ),
    ).toEqual([
      "Desktop · hub · claude-tg@example.com: The provider refused the hub request (HTTP 429).",
    ]);
  });
});

describe("ChatGPT sharing presentation", () => {
  it("requires verified sharing metadata rather than the Codex driver or login type", () => {
    const codex = provider({ auth: { status: "authenticated", type: "chatgpt" } });
    expect(usesChatGptSharing(codex)).toBe(false);
    expect(
      usesChatGptSharing({ ...codex, auth: { ...codex.auth, subscriptionSharing: true } }),
    ).toBe(true);
    expect(
      usesChatGptSharing({
        ...codex,
        auth: { status: "unauthenticated", subscriptionSharing: true },
      }),
    ).toBe(false);
  });
});

describe("Antigravity instances with several accounts", () => {
  const antigravity = ProviderDriverKind.make("antigravity");
  const environmentId = EnvironmentId.make("env-a");
  const reading = (
    checkedAt: string,
    usedPercent: number,
    resetsAt = "2026-09-03T14:00:00.000Z",
    credentialFingerprint?: string,
  ) => ({
    checkedAt,
    ...(credentialFingerprint ? { credentialFingerprint } : {}),
    windows: [
      {
        id: "gemini-5h",
        kind: "session" as const,
        label: "Gemini · 5-hour",
        usedPercent,
        windowDurationMins: 300,
        resetsAt,
      },
    ],
  });
  const live = reading("2026-09-03T11:59:00.000Z", 40);
  const instance = (
    accounts: NonNullable<ServerProvider["auth"]["accounts"]>,
    usageLimits: ServerProvider["usageLimits"] = live,
  ) =>
    provider({
      driver: antigravity,
      instanceId: ProviderInstanceId.make("antigravity"),
      auth: { status: "authenticated", accounts },
      usageLimits,
    });
  const presentations = (providers: ServerProvider[]) =>
    new Map([
      [environmentId, { entry: { target: { label: "Laptop" } }, serverConfig: { providers } }],
    ]);
  const accountsOf = (providers: ServerProvider[]) =>
    collectLimitAccounts(presentations(providers));

  it("lists every saved account once, the current one from the live reading", () => {
    const accounts = accountsOf([
      instance([
        {
          id: "aaaaaaaaaaaaaaaa",
          email: "a@example.com",
          current: false,
          usageLimits: reading("2026-09-03T09:00:00.000Z", 70),
        },
        {
          id: "bbbbbbbbbbbbbbbb",
          email: "B@example.com",
          current: true,
          usageLimits: reading("2026-09-03T08:00:00.000Z", 5),
        },
        { id: "cccccccccccccccc", email: "c@example.com", current: false },
      ]),
    ]);
    // The account never read is still listed, with nothing to show; every entry is distinct.
    expect(accounts.map((account) => account.email)).toEqual([
      "a@example.com",
      "B@example.com",
      "c@example.com",
    ]);
    expect(new Set(accounts.map((account) => account.key)).size).toBe(3);
    expect(accounts.find((account) => account.email === "c@example.com")?.limits.windows).toEqual(
      [],
    );
    expect(accounts.map((account) => account.current)).toEqual([false, true, false]);
    const current = accounts.find((account) => account.email === "B@example.com");
    expect(current?.snapshot).toBeUndefined();
    expect(current?.limits.windows[0]?.usedPercent).toBe(40);
    const remembered = accounts.find((account) => account.email === "a@example.com");
    expect(remembered?.snapshot).toBe(true);
    expect(remembered?.limits.checkedAt).toBe("2026-09-03T09:00:00.000Z");
    expect(remembered?.environments).toEqual([{ environmentId, label: "Laptop" }]);
  });

  it("does not count the current account again through the instance's own reading", () => {
    const accounts = accountsOf([
      instance([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true },
        {
          id: "bbbbbbbbbbbbbbbb",
          email: "b@example.com",
          current: false,
          usageLimits: reading("2026-09-03T09:00:00.000Z", 70),
        },
      ]),
    ]);
    expect(accounts).toHaveLength(2);
    expect(accounts.filter((account) => account.snapshot !== true)).toHaveLength(1);
  });

  const withoutLiveReading = (accounts: NonNullable<ServerProvider["auth"]["accounts"]>) => {
    const { usageLimits: _live, ...bare } = instance(accounts);
    return bare;
  };

  it("lists nothing for an instance that reads no quota, whatever it knows of its accounts", () => {
    // Quota reading off: the instance has no reading, and its accounts carry no reading, no refresh and no
    // read failure. The exhaustion marks alone are not limits.
    const exhaustedUntil = "2026-09-03T14:00:00.000Z";
    expect(
      accountsOf([
        withoutLiveReading([
          { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true, exhaustedUntil },
          { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false },
        ]),
      ]),
    ).toEqual([]);
  });

  it("lists accounts that can be read on request even before anything was read", () => {
    const accounts = accountsOf([
      withoutLiveReading([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true },
        { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false, refreshable: true },
      ]),
    ]);
    expect(accounts.map((account) => account.email)).toEqual(["a@example.com", "b@example.com"]);
    expect(accounts.find((account) => account.email === "b@example.com")?.refresh).toBeDefined();
  });

  it("offers a refresh on the account in use too, when the server says it can be read on request", () => {
    const accounts = accountsOf([
      withoutLiveReading([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true, refreshable: true },
        { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false, refreshable: true },
      ]),
    ]);
    const refreshOf = (email: string) =>
      accounts.find((account) => account.email === email)?.refresh;
    expect(refreshOf("a@example.com")).toEqual({
      environmentId,
      instanceId: "antigravity",
      accountId: "aaaaaaaaaaaaaaaa",
    });
    expect(refreshOf("b@example.com")?.accountId).toBe("bbbbbbbbbbbbbbbb");
  });

  it("offers no refresh on the account in use when the server does not say it can be read", () => {
    const accounts = accountsOf([
      instance([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true },
        { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false, refreshable: true },
      ]),
    ]);
    expect(accounts.find((account) => account.email === "a@example.com")?.refresh).toBeUndefined();
    expect(accounts.find((account) => account.email === "b@example.com")?.refresh).toBeDefined();
  });

  it("carries each account's subscription tier, and none for an account Google named no tier for", () => {
    const accounts = accountsOf([
      instance([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true, plan: "Pro" },
        {
          id: "bbbbbbbbbbbbbbbb",
          email: "b@example.com",
          current: false,
          plan: "Ultra",
          usageLimits: reading("2026-09-03T09:00:00.000Z", 70),
        },
        {
          id: "cccccccccccccccc",
          email: "c@example.com",
          current: false,
          usageLimits: reading("2026-09-03T09:00:00.000Z", 20),
        },
      ]),
    ]);
    const tierOf = (email: string) => accounts.find((account) => account.email === email)?.tier;
    expect(tierOf("a@example.com")).toBe("Pro");
    expect(tierOf("b@example.com")).toBe("Ultra");
    expect(tierOf("c@example.com")).toBeUndefined();
    // The plan row of the popover follows the tier; without one it is the sign-in's own label.
    expect(accounts.find((account) => account.email === "a@example.com")?.plan).toBe("Pro");
  });

  it("does not borrow a tier from the live reading, which may belong to another account", () => {
    const accounts = accountsOf([
      instance([{ id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true }], {
        ...live,
        plan: "Plus",
      }),
    ]);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.tier).toBeUndefined();
  });

  it("keeps one entry for an instance with a single account", () => {
    const accounts = accountsOf([
      instance([{ id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true }]),
    ]);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.key).toBe("env-a:antigravity");
    expect(accounts[0]?.email).toBe("a@example.com");
  });

  it("shows a lone account's remembered reading when the live one cannot be read", () => {
    const accounts = accountsOf([
      instance(
        [
          {
            id: "aaaaaaaaaaaaaaaa",
            email: "a@example.com",
            current: true,
            usageLimits: reading("2026-09-03T10:00:00.000Z", 25),
          },
        ],
        {
          checkedAt: "2026-09-03T11:59:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed" },
        },
      ),
    ]);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      key: "env-a:antigravity",
      email: "a@example.com",
      snapshot: true,
      current: true,
    });
    expect(accounts[0]?.limits.windows[0]?.usedPercent).toBe(25);
  });

  it("falls back to the remembered reading when the live one cannot be read", () => {
    const accounts = accountsOf([
      instance(
        [
          {
            id: "aaaaaaaaaaaaaaaa",
            email: "a@example.com",
            current: true,
            usageLimits: reading("2026-09-03T10:00:00.000Z", 25),
          },
          { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false },
        ],
        {
          checkedAt: "2026-09-03T11:59:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed" },
        },
      ),
    ]);
    const current = accounts.find((account) => account.email === "a@example.com");
    expect(current).toMatchObject({ snapshot: true, current: true });
    expect(current?.limits.windows[0]?.usedPercent).toBe(25);
  });

  it("merges an account seen on two environments by e-mail, keeping the live reading's flag", () => {
    const remembered = instance([
      {
        id: "aaaaaaaaaaaaaaaa",
        email: "a@example.com",
        current: false,
        usageLimits: reading("2026-09-03T08:00:00.000Z", 70),
      },
      { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: true },
    ]);
    const liveElsewhere = instance(
      [
        { id: "dddddddddddddddd", email: "A@example.com", current: true },
        { id: "eeeeeeeeeeeeeeee", email: "e@example.com", current: false },
      ],
      reading("2026-09-03T11:30:00.000Z", 10),
    );
    const accounts = collectLimitAccounts(
      new Map([
        [
          environmentId,
          { entry: { target: { label: "Laptop" } }, serverConfig: { providers: [remembered] } },
        ],
        [
          EnvironmentId.make("env-b"),
          { entry: { target: { label: "Desktop" } }, serverConfig: { providers: [liveElsewhere] } },
        ],
      ]),
    );
    const merged = accounts.find((account) => account.email?.toLowerCase() === "a@example.com");
    // The account on both machines is one entry next to b and the never-read e.
    expect(accounts).toHaveLength(3);
    expect(merged?.limits.windows[0]?.usedPercent).toBe(10);
    expect(merged?.snapshot).toBeUndefined();
    expect(merged?.environments).toHaveLength(2);
  });

  it("reads a remembered window whose reset has passed as refilled, and a live one as it is", () => {
    const accounts = accountsOf([
      instance(
        [
          {
            id: "aaaaaaaaaaaaaaaa",
            email: "a@example.com",
            current: false,
            usageLimits: reading("2026-09-03T05:00:00.000Z", 90, "2026-09-03T10:00:00.000Z"),
          },
          { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: true },
        ],
        reading("2026-09-03T11:59:00.000Z", 90, "2026-09-03T11:00:00.000Z"),
      ),
    ]);
    const [pool] = collectLimitPools(accounts, now);
    const members = pool!.windows[0]!.members;
    const byEmail = (email: string) => members.find((member) => member.account.email === email)!;
    expect(byEmail("a@example.com").window).toMatchObject({ usedPercent: 0 });
    expect(byEmail("a@example.com").window.resetsAt).toBeUndefined();
    expect(byEmail("b@example.com").window.usedPercent).toBe(90);
    // The report itself is not rewritten.
    expect(
      accounts.find((account) => account.email === "a@example.com")?.limits.windows[0],
    ).toMatchObject({
      usedPercent: 90,
    });
  });

  it("shows an account that is out of quota as empty until it comes back", () => {
    const accounts = accountsOf([
      instance([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true },
        {
          id: "bbbbbbbbbbbbbbbb",
          email: "b@example.com",
          current: false,
          exhaustedUntil: "2026-09-03T15:00:00.000Z",
          usageLimits: reading("2026-09-03T08:00:00.000Z", 20, "2026-09-03T13:00:00.000Z"),
        },
      ]),
    ]);
    const [pool] = collectLimitPools(accounts, now);
    const spent = pool!.windows[0]!.members.find(
      (member) => member.account.email === "b@example.com",
    )!;
    expect(spent.window.usedPercent).toBe(100);
    expect(spent.window.resetsAt).toBe("2026-09-03T15:00:00.000Z");
    // Once the recorded time passes it is an ordinary remembered reading again.
    const [later] = collectLimitPools(accounts, Date.parse("2026-09-03T15:00:01.000Z"));
    expect(
      later!.windows[0]!.members.find((member) => member.account.email === "b@example.com")!.window
        .usedPercent,
    ).toBe(0);
  });

  it("keeps each window's own reset when the remembered reading shows which quota ran out", () => {
    const window = (
      id: string,
      kind: "session" | "weekly",
      usedPercent: number,
      resetsAt?: string,
    ) => ({ id, kind, label: id, usedPercent, ...(resetsAt ? { resetsAt } : {}) });
    const spentAccount = (
      id: string,
      email: string,
      exhaustedUntil: string,
      windows: ReturnType<typeof window>[],
    ) => ({
      id,
      email,
      current: false,
      exhaustedUntil,
      usageLimits: { checkedAt: "2026-09-03T11:00:00.000Z", windows },
    });
    const accounts = accountsOf([
      instance([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true },
        spentAccount("bbbbbbbbbbbbbbbb", "weekly@example.com", "2026-09-08T04:29:01.000Z", [
          window("gemini-5h", "session", 0),
          window("gemini-weekly", "weekly", 100, "2026-09-08T04:29:01.000Z"),
          window("3p-5h", "session", 0),
        ]),
        spentAccount("cccccccccccccccc", "session@example.com", "2026-09-03T15:06:51.000Z", [
          window("gemini-5h", "session", 100, "2026-09-03T15:06:51.000Z"),
          window("gemini-weekly", "weekly", 52, "2026-09-09T15:23:38.000Z"),
          window("3p-5h", "session", 0),
        ]),
      ]),
    ]);
    const [pool] = collectLimitPools(accounts, now);
    const shown = (id: string, email: string) =>
      pool!.windows
        .find((candidate) => candidate.id === id)!
        .members.find((member) => member.account.email === email)!.window;

    expect(shown("gemini-5h", "weekly@example.com")).toMatchObject({ usedPercent: 0 });
    expect(shown("gemini-5h", "weekly@example.com").resetsAt).toBeUndefined();
    expect(shown("gemini-weekly", "weekly@example.com")).toMatchObject({
      usedPercent: 100,
      resetsAt: "2026-09-08T04:29:01.000Z",
    });
    expect(shown("gemini-5h", "session@example.com")).toMatchObject({
      usedPercent: 100,
      resetsAt: "2026-09-03T15:06:51.000Z",
    });
    expect(shown("gemini-weekly", "session@example.com")).toMatchObject({
      usedPercent: 52,
      resetsAt: "2026-09-09T15:23:38.000Z",
    });
    for (const email of ["weekly@example.com", "session@example.com"]) {
      expect(shown("3p-5h", email).usedPercent).toBe(0);
    }
  });

  it("empties only the windows of a spent quota group, keeping the later mark of each", () => {
    const reading = {
      checkedAt: "2026-09-03T08:00:00.000Z",
      windows: ["gemini-5h", "3p-5h"].map((id) => ({
        id,
        kind: "session" as const,
        label: id,
        usedPercent: 20,
      })),
    };
    const saved = (
      id: string,
      exhaustedGroups: ReadonlyArray<{ group: "gemini" | "3p"; until: string }>,
    ) =>
      instance([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true },
        { id, email: "b@example.com", current: false, exhaustedGroups, usageLimits: reading },
      ]);
    const spent = accountsOf([
      saved("bbbbbbbbbbbbbbbb", [{ group: "3p", until: "2026-09-08T00:00:00.000Z" }]),
    ]);
    const [pool] = collectLimitPools(spent, now);
    const used = Object.fromEntries(
      pool!.windows.map((window) => [
        window.id,
        window.members.find((member) => member.account.email === "b@example.com")!.window
          .usedPercent,
      ]),
    );
    expect(used).toEqual({ "gemini-5h": 20, "3p-5h": 100 });

    const merged = onEnvironments(
      ["env-a", [saved("bbbbbbbbbbbbbbbb", [{ group: "3p", until: "2026-09-08T00:00:00.000Z" }])]],
      [
        "env-b",
        [saved("cccccccccccccccc", [{ group: "gemini", until: "2026-09-03T15:00:00.000Z" }])],
      ],
    ).find((account) => account.email === "b@example.com")!;
    expect(merged.exhaustedGroups).toEqual([
      { group: "gemini", until: Date.parse("2026-09-03T15:00:00.000Z") },
      { group: "3p", until: Date.parse("2026-09-08T00:00:00.000Z") },
    ]);
    // Both groups spent: the account as a whole is, until the first one is back.
    expect(merged.exhaustedUntil).toBe(Date.parse("2026-09-03T15:00:00.000Z"));
  });

  // An instance as the server reports it: any id, optional saved accounts, optional live reading.
  const agy = (
    instanceId: string,
    options: {
      readonly accounts?: NonNullable<ServerProvider["auth"]["accounts"]>;
      readonly usageLimits?: ServerProvider["usageLimits"];
    },
  ) =>
    provider({
      driver: antigravity,
      instanceId: ProviderInstanceId.make(instanceId),
      auth: {
        status: "authenticated",
        ...(options.accounts ? { accounts: options.accounts } : {}),
      },
      ...(options.usageLimits ? { usageLimits: options.usageLimits } : {}),
    });
  const onEnvironments = (...entries: ReadonlyArray<readonly [string, ServerProvider[]]>) =>
    collectLimitAccounts(
      new Map(
        entries.map(([id, providers]) => [
          EnvironmentId.make(id),
          { entry: { target: { label: id } }, serverConfig: { providers } },
        ]),
      ),
    );
  const unreadableLive = {
    checkedAt: "2026-09-03T11:59:00.000Z",
    windows: [],
    unavailable: { reason: "probeFailed" as const },
  };
  const memberOf = (accounts: ReturnType<typeof onEnvironments>, email: string) =>
    collectLimitPools(accounts, now)[0]!.windows[0]!.members.find(
      (member) => member.account.email?.toLowerCase() === email,
    )!;

  it("counts an account once when a plain instance on the same environment runs on it too", () => {
    const pool = agy("agy-pool", {
      accounts: [
        {
          id: "aaaaaaaaaaaaaaaa",
          email: "a@example.com",
          current: true,
          usageLimits: reading("2026-09-03T11:59:00.000Z", 40, undefined, "fp-a"),
        },
        {
          id: "bbbbbbbbbbbbbbbb",
          email: "b@example.com",
          current: false,
          usageLimits: reading("2026-09-03T09:00:00.000Z", 70, undefined, "fp-b"),
        },
      ],
      usageLimits: reading("2026-09-03T11:59:00.000Z", 40, undefined, "fp-a"),
    });
    const plain = agy("antigravity", {
      usageLimits: reading("2026-09-03T11:30:00.000Z", 45, undefined, "fp-a"),
    });
    const accounts = onEnvironments(["env-a", [pool, plain]]);
    expect(accounts.map((account) => account.email)).toEqual(["a@example.com", "b@example.com"]);
    expect(collectLimitPools(accounts, now)[0]!.windows[0]!.members).toHaveLength(2);
  });

  it("counts an account once when a lone-account instance on another environment runs on it", () => {
    const pool = agy("agy-pool", {
      accounts: [
        {
          id: "aaaaaaaaaaaaaaaa",
          email: "a@example.com",
          current: true,
          usageLimits: reading("2026-09-03T11:59:00.000Z", 40, undefined, "fp-a"),
        },
        {
          id: "bbbbbbbbbbbbbbbb",
          email: "b@example.com",
          current: false,
          usageLimits: reading("2026-09-03T09:00:00.000Z", 70, undefined, "fp-b"),
        },
      ],
      usageLimits: reading("2026-09-03T11:59:00.000Z", 40, undefined, "fp-a"),
    });
    const lone = agy("antigravity", {
      accounts: [
        {
          id: "dddddddddddddddd",
          email: "A@example.com",
          current: true,
          usageLimits: reading("2026-09-03T10:00:00.000Z", 25, undefined, "fp-a"),
        },
      ],
      usageLimits: {
        checkedAt: "2026-09-03T11:59:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed" },
      },
    });
    const accounts = onEnvironments(["env-a", [pool]], ["env-b", [lone]]);
    expect(accounts).toHaveLength(2);
    const merged = accounts.find((account) => account.email?.toLowerCase() === "a@example.com");
    expect(merged?.environments.map((environment) => environment.label)).toEqual([
      "env-a",
      "env-b",
    ]);
  });

  it("merges a fingerprint-only plain instance into the pool account that has its fingerprint", () => {
    const pool = agy("agy-pool", {
      accounts: [
        {
          id: "aaaaaaaaaaaaaaaa",
          email: "a@example.com",
          current: false,
          usageLimits: reading("2026-09-03T09:00:00.000Z", 70, undefined, "fp-a"),
        },
        { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: true },
      ],
    });
    const cli = agy("antigravity", {
      usageLimits: reading("2026-09-03T11:30:00.000Z", 45, undefined, "fp-a"),
    });
    const accounts = onEnvironments(["env-a", [pool]], ["env-b", [cli]]);
    expect(accounts.map((account) => account.email)).toEqual(["a@example.com", "b@example.com"]);
    expect(memberOf(accounts, "a@example.com").window.usedPercent).toBe(45);
  });

  it("reads the current account's live reading as it is, even when an exhaustion mark is set", () => {
    const accounts = accountsOf([
      instance(
        [
          {
            id: "aaaaaaaaaaaaaaaa",
            email: "a@example.com",
            current: true,
            exhaustedUntil: "2026-09-03T17:00:00.000Z",
          },
          {
            id: "bbbbbbbbbbbbbbbb",
            email: "b@example.com",
            current: false,
            exhaustedUntil: "2026-09-03T17:00:00.000Z",
            usageLimits: reading("2026-09-03T08:00:00.000Z", 20, "2026-09-03T13:00:00.000Z"),
          },
        ],
        reading("2026-09-03T11:59:00.000Z", 10),
      ),
    ]);
    const live = memberOf(accounts, "a@example.com");
    expect(live.window.usedPercent).toBe(10);
    expect(live.window.resetsAt).toBe("2026-09-03T14:00:00.000Z");
    // A remembered reading still reads as spent until the mark passes.
    expect(memberOf(accounts, "b@example.com").window.usedPercent).toBe(100);
  });

  it("still lists every saved account from its snapshot while the instance has no live reading", () => {
    const accounts = onEnvironments([
      "env-a",
      [
        agy("antigravity", {
          accounts: [
            {
              id: "aaaaaaaaaaaaaaaa",
              email: "a@example.com",
              current: true,
              usageLimits: reading("2026-09-03T11:30:00.000Z", 40),
            },
            {
              id: "bbbbbbbbbbbbbbbb",
              email: "b@example.com",
              current: false,
              usageLimits: reading("2026-09-03T09:00:00.000Z", 70),
            },
          ],
        }),
      ],
    ]);
    expect(accounts.map((account) => account.email)).toEqual(["a@example.com", "b@example.com"]);
    expect(accounts.every((account) => account.snapshot === true)).toBe(true);
    expect(accounts[0]?.current).toBe(true);
  });

  it("keeps a lone account's snapshot while the instance has no live reading", () => {
    const accounts = onEnvironments([
      "env-a",
      [
        agy("antigravity", {
          accounts: [
            {
              id: "aaaaaaaaaaaaaaaa",
              email: "a@example.com",
              current: true,
              usageLimits: reading("2026-09-03T11:30:00.000Z", 40),
            },
          ],
        }),
      ],
    ]);
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      key: "env-a:antigravity",
      email: "a@example.com",
      snapshot: true,
    });
  });

  it("keeps the later exhaustion mark, and the current flag, whichever environment is fresher", () => {
    const older = agy("antigravity", {
      accounts: [
        {
          id: "aaaaaaaaaaaaaaaa",
          email: "a@example.com",
          current: true,
          exhaustedUntil: "2026-09-03T16:00:00.000Z",
          usageLimits: reading("2026-09-03T08:00:00.000Z", 80, "2026-09-03T13:00:00.000Z"),
        },
        { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false },
      ],
      usageLimits: unreadableLive,
    });
    const fresher = agy("antigravity", {
      accounts: [
        {
          id: "cccccccccccccccc",
          email: "a@example.com",
          current: false,
          usageLimits: reading("2026-09-03T11:00:00.000Z", 20, "2026-09-03T14:00:00.000Z"),
        },
        { id: "dddddddddddddddd", email: "d@example.com", current: true },
      ],
      usageLimits: unreadableLive,
    });
    const accounts = onEnvironments(["env-a", [older]], ["env-b", [fresher]]);
    const merged = accounts.find((account) => account.email === "a@example.com")!;
    expect(merged.limits.checkedAt).toBe("2026-09-03T11:00:00.000Z");
    expect(merged.exhaustedUntil).toBe(Date.parse("2026-09-03T16:00:00.000Z"));
    expect(merged.current).toBe(true);
    expect(memberOf(accounts, "a@example.com").window.usedPercent).toBe(100);
  });

  it("shows the snapshot, not the live reading, when the live reading is another account's", () => {
    const accounts = accountsOf([
      instance(
        [
          {
            id: "aaaaaaaaaaaaaaaa",
            email: "a@example.com",
            current: true,
            usageLimits: reading("2026-09-03T11:00:00.000Z", 30, undefined, "fp-a"),
          },
          { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false },
        ],
        reading("2026-09-03T11:59:00.000Z", 90, undefined, "fp-other"),
      ),
    ]);
    const current = accounts.find((account) => account.email === "a@example.com");
    expect(current?.snapshot).toBe(true);
    expect(current?.limits.windows[0]?.usedPercent).toBe(30);
  });
});
