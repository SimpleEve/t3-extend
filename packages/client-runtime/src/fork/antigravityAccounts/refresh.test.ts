import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { collectLimitAccounts } from "@t3tools/shared/usageLimits";
import { Atom, AtomRegistry } from "effect/reactivity";

import {
  accountRefreshFailed,
  accountRefreshKey,
  accountRefreshRequest,
  accountRefreshTarget,
  accountRefreshTargets,
  permittedRefreshEnvironmentsAtom,
  permittedRefreshTargets,
  refreshEnvironmentsKey,
} from "./refresh.ts";

const instanceId = ProviderInstanceId.make("antigravity");
const here = EnvironmentId.make("here");
const there = EnvironmentId.make("there");
const gone = EnvironmentId.make("gone");

const reading = {
  checkedAt: "2026-09-03T11:00:00.000Z",
  windows: [
    {
      id: "gemini-5h",
      kind: "session" as const,
      label: "Gemini · 5-hour",
      usedPercent: 40,
      resetsAt: "2026-09-03T13:00:00.000Z",
      windowDurationMins: 300,
    },
  ],
};

const instanceOf = (
  accounts: NonNullable<ServerProvider["auth"]["accounts"]>,
  id = instanceId,
): ServerProvider => ({
  instanceId: id,
  driver: ProviderDriverKind.make("antigravity"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", accounts },
  checkedAt: "2026-09-03T11:59:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits: reading,
});

const accountsOf = (providers: ServerProvider[]) =>
  collectLimitAccounts(
    new Map([[here, { entry: { target: { label: "Laptop" } }, serverConfig: { providers } }]]),
  );

describe("refreshing Antigravity accounts", () => {
  // fork: refreshing every account reads the one in use too, so an instance whose only refreshable
  // account is the one in use still gets a whole-instance target.
  it("targets an instance whose only refreshable account is the one in use", () => {
    const accounts = accountsOf([
      instanceOf([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true, refreshable: true },
        { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false, usageLimits: reading },
      ]),
    ]);
    expect(accountRefreshTargets(accounts)).toEqual([{ environmentId: here, instanceId }]);
    const current = accounts.find((account) => account.current)!;
    expect(accountRefreshTarget(current)).toEqual({
      environmentId: here,
      instanceId,
      accountId: "aaaaaaaaaaaaaaaa",
    });
    expect(accountRefreshKey(accountRefreshTarget(current)!, true)).toBe("here:antigravity:*");
    // The account the server cannot read on request has no button of its own.
    expect(accountRefreshTarget(accounts.find((account) => !account.current)!)).toBeNull();
  });

  it("makes one target per instance, whichever of its accounts can be refreshed", () => {
    const other = ProviderInstanceId.make("antigravity-work");
    const accounts = accountsOf([
      instanceOf([
        { id: "aaaaaaaaaaaaaaaa", email: "a@example.com", current: true, refreshable: true },
        { id: "bbbbbbbbbbbbbbbb", email: "b@example.com", current: false, refreshable: true },
      ]),
      instanceOf(
        [
          { id: "cccccccccccccccc", email: "c@example.com", current: true, usageLimits: reading },
          { id: "dddddddddddddddd", email: "d@example.com", current: false, usageLimits: reading },
        ],
        other,
      ),
    ]);
    expect(accountRefreshTargets(accounts)).toEqual([{ environmentId: here, instanceId }]);
  });

  it("names one account or, without one, the whole instance", () => {
    expect(
      accountRefreshRequest({ environmentId: here, instanceId, accountId: "aaaaaaaaaaaaaaaa" }),
    ).toEqual({ environmentId: here, input: { instanceId, methodId: "aaaaaaaaaaaaaaaa" } });
    expect(accountRefreshRequest({ environmentId: here, instanceId })).toEqual({
      environmentId: here,
      input: { instanceId },
    });
  });

  it("counts a request that did not succeed as failed, unless it was interrupted", () => {
    expect(accountRefreshFailed(undefined)).toBe(true);
    expect(accountRefreshFailed({ _tag: "Success" } as never)).toBe(false);
  });

  // fork: refresh-all asks each environment's own grant instead of the first one's.
  it("lists the environments that may refresh, one by one", () => {
    const grants = new Map([
      [here, true],
      [there, false],
      [gone, true],
    ]);
    const atoms = permittedRefreshEnvironmentsAtom((id) => Atom.make(grants.get(id) ?? false));
    const targets = [
      { environmentId: here, instanceId },
      { environmentId: there, instanceId },
      { environmentId: here, instanceId: ProviderInstanceId.make("other") },
    ];
    const key = refreshEnvironmentsKey(targets);
    // The same environment twice is asked once, in a stable order.
    expect(key).toBe(JSON.stringify([here, there].sort()));
    const registry = AtomRegistry.make();
    const permitted = registry.get(atoms(key));
    expect(JSON.parse(permitted)).toEqual([here]);
    expect(permittedRefreshTargets(targets, permitted)).toEqual([targets[0], targets[2]]);
    expect(permittedRefreshTargets(targets, JSON.stringify([]))).toEqual([]);
  });
});
