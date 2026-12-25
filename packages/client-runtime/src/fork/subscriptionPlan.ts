// fork: usage reports also put sign-in methods in "plan". Only badge a named subscription.
import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";

const tiers = [
  ["Free", "#e2e8f0", "#334155"],
  ["Go", "#cffafe", "#155e75"],
  ["Plus", "#d1fae5", "#065f46"],
  ["Pro", "#ede9fe", "#5b21b6"],
  ["Pro 100", "#cceeff", "#07568a"],
  ["Pro 200", "#f3e8ff", "#6b21a8"],
  ["Pro 500", "#fce7f3", "#9d174d"],
  ["Max", "#ffedd5", "#9a3412"],
  ["Ultra Lite", "#dbeafe", "#1e40af"],
  ["Ultra", "#fef08a", "#713f12"],
  ["Team", "#ccfbf1", "#115e59"],
  ["Business", "#e0e7ff", "#3730a3"],
  ["Business Premium", "#fae8ff", "#86198f"],
  ["Enterprise", "#ffe4e6", "#9f1239"],
  ["Edu", "#ecfccb", "#3f6212"],
  ["Standard", "#dcfce7", "#166534"],
  ["Legacy", "#f5f5f4", "#44403c"],
] as const;
const byName = new Map(
  tiers.map(([label, light, dark]) => [label.toLowerCase(), { label, light, dark }]),
);

export function planColors(label: string) {
  const known = byName.get(label.toLowerCase());
  if (known) return known;
  // Keep new tiers stable across accounts and devices, independent of display order.
  let hash = 0;
  for (const char of label.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  const hue = (Math.abs(hash) * 137) % 360;
  return { light: `hsl(${hue}, 76%, 91%)`, dark: `hsl(${hue}, 64%, 25%)` };
}

export function subscriptionPlanLabel(
  plan: string | null | undefined,
  driver?: string,
  windows?: readonly ServerProviderUsageWindow[],
): string | undefined {
  // Both OpenCode APIs return go_* windows only for an active Go subscription.
  if (driver === "opencode" && windows?.some((window) => window.id === "go_rolling")) return "Go";
  const raw = plan?.trim().replace(/\s+/g, " ");
  if (!raw) return undefined;
  const name = raw
    .replace(/^(?:chatgpt|claude|codex|google ai) /i, "")
    .replace(/ subscription$/i, "");
  const known = byName.get(name.toLowerCase());
  if (known) return known.label;
  if (/^(?:unknown|none|n\/a|subscription)$/i.test(name)) return undefined;
  if (driver === "muse" || /^(?:chatgpt|claude|codex) .+ subscription$/i.test(raw)) return name;
  return undefined;
}

export function accountPlanLabel(account: {
  readonly driver: string;
  readonly tier?: string | undefined;
  readonly plan?: string | undefined;
  readonly limits: { readonly windows: readonly ServerProviderUsageWindow[] };
}) {
  return (
    account.tier ?? subscriptionPlanLabel(account.plan, account.driver, account.limits.windows)
  );
}

export function providerPlanLabel(provider: ServerProvider | undefined) {
  if (!provider?.enabled || !provider.installed || provider.auth.status === "unauthenticated")
    return undefined;
  return (
    provider.auth.accounts?.find((account) => account.current)?.plan ??
    subscriptionPlanLabel(provider.auth.label, provider.driver, provider.usageLimits?.windows)
  );
}
