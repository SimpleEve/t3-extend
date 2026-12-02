import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../test/render";
import { UsageLimitsPooled } from "../components/usage/UsageLimitsPooled";
import { useUsageCollapseStore } from "./usageCollapseStore";

const now = Date.parse("2026-09-03T12:00:00.000Z");

const window = (id: string, label: string, usedPercent: number, resetsAt: string) => ({
  id,
  kind: "session" as const,
  label,
  usedPercent,
  resetsAt,
  windowDurationMins: 300,
});

function antigravity(
  accounts: ServerProvider["auth"]["accounts"],
  live?: ServerProvider["usageLimits"],
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("antigravity"),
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
    usageLimits: live,
  };
}

const saved = (id: string, email: string, usedPercent: number, extra = {}) => ({
  id: id.padEnd(16, "0"),
  email,
  current: false,
  refreshable: true,
  usageLimits: {
    checkedAt: "2026-09-03T11:20:00.000Z",
    windows: [window("gemini-5h", "Gemini · 5-hour", usedPercent, "2026-09-03T15:00:00.000Z")],
  },
  ...extra,
});

const environment = (label: string, providers: ServerProvider[]) => ({
  entry: { target: { label } },
  serverConfig: { providers },
});

describe("Antigravity accounts listed by machine", () => {
  it("names each machine over its accounts, and a shared account after them", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("env-a"),
        environment("Laptop", [
          antigravity(
            [
              { ...saved("a1", "mine@example.com", 30), current: true },
              saved("a2", "both@example.com", 45),
            ],
            {
              checkedAt: "2026-09-03T11:59:00.000Z",
              windows: [window("gemini-5h", "Gemini · 5-hour", 30, "2026-09-03T15:00:00.000Z")],
            },
          ),
        ]),
      ],
      [
        EnvironmentId.make("env-b"),
        environment("Desk-Mini", [
          antigravity([
            { ...saved("b1", "mini@example.com", 10), current: true },
            saved("b2", "both@example.com", 45),
          ]),
        ]),
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={now} />,
    );

    const headings = screen.container.querySelectorAll("h4");
    expect(
      [...headings].map((heading) => heading.querySelector("span.truncate")?.textContent),
    ).toEqual(["Desk-Mini", "Laptop", "Desk-Mini, Laptop"]);
    await expect.element(screen.getByText("On 2 machines")).toBeVisible();
    // Each account is listed once, under its machine.
    for (const email of ["mine@example.com", "mini@example.com", "both@example.com"]) {
      expect(screen.container.textContent?.split(email).length).toBe(2);
    }
  });

  it("is unchanged for one machine: no machine headings", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("env-a"),
        environment("Laptop", [
          antigravity([
            { ...saved("a1", "mine@example.com", 30), current: true },
            saved("a2", "other@example.com", 45),
          ]),
        ]),
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={now} />,
    );
    await expect.element(screen.getByText("mine@example.com")).toBeVisible();
    expect(screen.container.querySelectorAll("h4")).toHaveLength(0);
  });
});

describe("a spent quota group", () => {
  it("is named in the row, and only its own family is faded; a mark whose time has passed is gone", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("env-a"),
        environment("Laptop", [
          antigravity([
            { ...saved("a1", "mine@example.com", 30), current: true },
            saved("a2", "spent@example.com", 100, {
              exhaustedGroups: [
                { group: "gemini", until: "2026-09-04T00:00:00.000Z" },
                { group: "3p", until: "2026-09-03T11:00:00.000Z" },
              ],
            }),
          ]),
        ]),
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={now} />,
    );
    await expect.element(screen.getByText(/Gemini out of quota until/u)).toBeVisible();
    expect(screen.container.textContent).not.toContain("Claude & GPT out of quota");
    const families = [...screen.container.querySelectorAll('[role="group"]')].filter((group) =>
      group.closest("li")?.textContent?.includes("spent@example.com"),
    );
    const faded = families.filter((group) => group.className.includes("opacity-50"));
    expect(faded.map((group) => group.getAttribute("aria-label"))).toEqual(["Gemini"]);
  });
});

describe("refreshing Usage > Limits", () => {
  it("offers a refresh on every account, the one in use too, and one that reads them all", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("env-a"),
        environment("Laptop", [
          antigravity([
            { ...saved("a1", "mine@example.com", 30), current: true },
            saved("a2", "other@example.com", 45),
          ]),
        ]),
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={now} />,
    );
    await expect.element(screen.getByText("mine@example.com")).toBeVisible();
    // One button per account, the account in use among them, and one for all of them.
    expect(
      screen.container.querySelectorAll('button[aria-label="Refresh this account"]'),
    ).toHaveLength(2);
    expect(
      screen.container.querySelectorAll('button[aria-label="Refresh all accounts"]'),
    ).toHaveLength(1);
    expect(
      screen.container.querySelectorAll('button[aria-label="Refresh other accounts"]'),
    ).toHaveLength(0);
  });
});

describe("folding Usage > Limits", () => {
  const twoMachines = () =>
    new Map([
      [
        EnvironmentId.make("env-a"),
        environment("Laptop", [
          antigravity([
            { ...saved("a1", "mine@example.com", 30), current: true },
            saved("a2", "tight@example.com", 92),
          ]),
        ]),
      ],
      [
        EnvironmentId.make("env-b"),
        environment("Desk-Mini", [
          antigravity([{ ...saved("b1", "mini@example.com", 10), current: true }]),
        ]),
      ],
    ]);
  const reset = () => {
    globalThis.localStorage.clear();
    useUsageCollapseStore.setState({ collapsed: [] });
  };

  it("folds a provider block to its name, count and tightest window, and opens it again", async () => {
    reset();
    await using screen = await render(
      <UsageLimitsPooled presentations={twoMachines()} now={now} />,
    );
    const toggle = screen.getByRole("button", { name: /Antigravity/ });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("tight@example.com")).toBeVisible();

    await toggle.click();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.container.textContent).not.toContain("tight@example.com");
    // The header still says how tight things are: the pooled share left, as the All accounts row had it.
    expect(screen.container.querySelector("h2")?.textContent).toMatch(/56% left$/);
    await expect.element(screen.getByText("3 accounts")).toBeVisible();

    await toggle.click();
    await expect.element(screen.getByText("tight@example.com")).toBeVisible();
    reset();
  });

  it("remembers a fold in this device's storage and folds one machine group on its own", async () => {
    reset();
    await using screen = await render(
      <UsageLimitsPooled presentations={twoMachines()} now={now} />,
    );
    await screen.getByRole("button", { name: /Laptop/ }).click();
    expect(screen.container.textContent).not.toContain("tight@example.com");
    await expect.element(screen.getByText("mini@example.com")).toBeVisible();
    const stored = JSON.parse(
      Object.keys(globalThis.localStorage)
        .filter((key) => key.endsWith(":usage-collapsed:v1"))
        .map((key) => globalThis.localStorage.getItem(key) ?? "null")[0] ?? "null",
    );
    expect(stored.collapsed).toEqual(["section:antigravity:env-a"]);
    reset();
  });
});
