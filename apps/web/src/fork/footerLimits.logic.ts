import { subscriptionPlanLabel } from "@t3tools/client-runtime/fork/subscriptionPlan"; // fork:
import {
  USAGE_WINDOW_KIND_ORDER,
  usageWindowSummary,
} from "@t3tools/client-runtime/fork/usageCollapse/windowSummary";
import {
  isProviderAvailable,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderAccount,
  type ServerProviderResetCredits,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { sortUsageWindows } from "@t3tools/shared/usageLimits";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

export type FooterLimitSeverity = "ok" | "warning" | "danger";

/** Remaining share under which the chip turns to the warning and danger colors. */
const FOOTER_LIMIT_WARNING_BELOW = 20;
const FOOTER_LIMIT_DANGER_BELOW = 5;

const DEFAULT_REFRESH_INTERVAL_MS = 5 * 60_000;

/**
 * How old a reading may get before the chip stops coloring it: twice the interval at which the
 * server refreshes provider status (Settings > Maintenance > Background activity), since one
 * missed refresh is not yet stale. A refresh that is switched off falls back to the default.
 */
export function footerLimitsStaleAfterMs(refreshIntervalMs: number): number {
  return 2 * (refreshIntervalMs > 0 ? refreshIntervalMs : DEFAULT_REFRESH_INTERVAL_MS);
}

export function footerLimitSeverity(remaining: number): FooterLimitSeverity {
  if (remaining < FOOTER_LIMIT_DANGER_BELOW) return "danger";
  if (remaining < FOOTER_LIMIT_WARNING_BELOW) return "warning";
  return "ok";
}

export interface FooterLimitEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export interface FooterLimitOtherAccount {
  readonly id: string;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly remaining: number | null;
  readonly severity: FooterLimitSeverity;
  readonly stale: boolean;
  readonly checkedAt: string | undefined;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly exhaustedUntil: string | undefined;
  readonly exhaustedGroups: ServerProviderAccount["exhaustedGroups"];
  readonly usageProbeFailure: ServerProviderAccount["usageProbeFailure"];
  readonly refreshable: boolean;
  readonly resetCredits: ServerProviderResetCredits | undefined;
  readonly hasFailedProbe: boolean;
}

export interface FooterLimitEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ServerProvider["driver"];
  readonly accentColor: string | undefined;
  readonly label: string;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  /** Share left in the tightest window that has not reset; 100 when every window has. */
  readonly remaining: number;
  /** Never above "ok" for an old reading. */
  readonly severity: FooterLimitSeverity;
  readonly stale: boolean;
  readonly tightest: ServerProviderUsageWindow | null;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly checkedAt: string;
  readonly resetCredits: ServerProviderResetCredits | undefined;
  readonly otherAccounts: readonly FooterLimitOtherAccount[];
}

export type FooterLimitPanelItem =
  | {
      readonly kind: "limits";
      readonly instanceId: ProviderInstanceId;
      readonly driver: ServerProvider["driver"];
      readonly accentColor: string | undefined;
      readonly label: string;
      readonly entry: FooterLimitEntry;
    }
  | {
      readonly kind: "codexCustomEndpointBlocked";
      readonly instanceId: ProviderInstanceId;
      readonly driver: ServerProvider["driver"];
      readonly accentColor: string | undefined;
      readonly label: string;
      readonly email: string | undefined;
      readonly plan: string | undefined;
      readonly endpoint: string | undefined;
    }
  | {
      readonly kind: "unavailable";
      readonly instanceId: ProviderInstanceId;
      readonly driver: ServerProvider["driver"];
      readonly accentColor: string | undefined;
      readonly label: string;
      readonly email: string | undefined;
      readonly plan: string | undefined;
      readonly limits: ServerProviderUsageLimits;
    };

function readableUsageLimits(
  limits: ServerProviderUsageLimits | undefined,
): ServerProviderUsageLimits | undefined {
  return limits !== undefined && limitsNotice(limits) === null && limits.windows.length > 0
    ? limits
    : undefined;
}

/**
 * Antigravity stores per-account snapshots in `auth.accounts` and omits top-level `usageLimits`
 * right after startup or an account switch. Fall back to the active (or first readable) account's
 * snapshot so the footer chip and popover still show Antigravity alongside Codex/Claude.
 */
function resolveEffectiveUsageLimits(
  provider: ServerProvider,
): ServerProviderUsageLimits | undefined {
  const direct = readableUsageLimits(provider.usageLimits);
  if (direct !== undefined) return direct;
  const accounts = provider.auth?.accounts ?? [];
  const active = accounts.find((account) => account.current);
  const activeReading = readableUsageLimits(active?.usageLimits);
  if (activeReading !== undefined) return activeReading;
  for (const account of accounts) {
    const reading = readableUsageLimits(account.usageLimits);
    if (reading !== undefined) return reading;
  }
  return undefined;
}

function providerAccountMetadata(
  provider: ServerProvider,
  clock: { readonly now: number; readonly staleAfterMs: number },
  resolvedLimits?: ServerProviderUsageLimits,
) {
  const accounts = provider.auth?.accounts ?? [];
  const active =
    accounts.find((account) => account.current) ??
    (resolvedLimits !== undefined
      ? accounts.find((account) => account.usageLimits === resolvedLimits)
      : undefined);
  const email = active?.email ?? provider.auth?.email;
  const plan =
    active?.plan ??
    subscriptionPlanLabel(provider.auth?.label, provider.driver, resolvedLimits?.windows);
  const otherAccounts: FooterLimitOtherAccount[] = accounts
    .filter((account) => account !== active)
    .map((account) => {
      const limits = account.usageLimits;
      const windows = limits ? sortFooterWindows(provider.driver, limits.windows) : [];
      const remaining =
        windows.length === 0 ? null : usageWindowSummary(windows, clock.now).remaining;
      const checkedAtMs = limits ? Date.parse(limits.checkedAt) : Number.NaN;
      const stale = Number.isFinite(checkedAtMs) && clock.now - checkedAtMs > clock.staleAfterMs;
      return {
        id: account.id,
        email: account.email,
        plan: account.plan,
        remaining,
        severity: remaining === null || stale ? "ok" : footerLimitSeverity(remaining),
        stale,
        checkedAt: limits?.checkedAt,
        windows,
        exhaustedUntil: account.exhaustedUntil,
        exhaustedGroups: account.exhaustedGroups,
        usageProbeFailure: account.usageProbeFailure,
        refreshable: account.refreshable === true,
        resetCredits: limits?.resetCredits,
        hasFailedProbe: account.usageProbeFailure !== undefined,
      };
    });
  return { email, plan, otherAccounts };
}

function sortFooterWindows(
  driver: ServerProvider["driver"],
  windows: readonly ServerProviderUsageWindow[],
): readonly ServerProviderUsageWindow[] {
  if (driver === "antigravity") {
    return sortUsageWindows(driver, windows);
  }
  return [...windows].sort(
    (left, right) =>
      USAGE_WINDOW_KIND_ORDER[left.kind] - USAGE_WINDOW_KIND_ORDER[right.kind] ||
      (left.windowDurationMins ?? 0) - (right.windowDurationMins ?? 0),
  );
}

/**
 * One entry per usable provider. A provider with no readable window (unsupported, probe failed,
 * disabled, not installed) is left out, so an environment with nothing to show shows no chip.
 */
export function collectFooterLimits(
  providers: readonly ServerProvider[],
  labelOf: (provider: ServerProvider) => string,
  clock: { readonly now: number; readonly staleAfterMs: number },
): readonly FooterLimitEntry[] {
  const entries: FooterLimitEntry[] = [];
  for (const provider of providers) {
    if (!provider.enabled || !provider.installed || !isProviderAvailable(provider)) {
      continue;
    }
    const limits = resolveEffectiveUsageLimits(provider);
    if (!limits) continue;
    const { tightest, remaining } = usageWindowSummary(limits.windows, clock.now);
    const checkedAt = Date.parse(limits.checkedAt);
    const stale = Number.isFinite(checkedAt) && clock.now - checkedAt > clock.staleAfterMs;
    const { email, plan, otherAccounts } = providerAccountMetadata(provider, clock, limits);
    entries.push({
      instanceId: provider.instanceId,
      driver: provider.driver,
      accentColor: provider.accentColor,
      label: labelOf(provider),
      email,
      plan,
      remaining,
      severity: stale ? "ok" : footerLimitSeverity(remaining),
      stale,
      tightest,
      windows: sortFooterWindows(provider.driver, limits.windows),
      checkedAt: limits.checkedAt,
      resetCredits: limits.resetCredits,
      otherAccounts,
    });
  }
  return entries;
}

/**
 * All providers to show in the footer popover's switcher: usable providers first, followed by
 * authenticated providers whose limits need setup, failed to probe, or link to an external page.
 */
export function collectFooterLimitPanels(
  providers: readonly ServerProvider[],
  labelOf: (provider: ServerProvider) => string,
  clock: { readonly now: number; readonly staleAfterMs: number },
): readonly FooterLimitPanelItem[] {
  const usable = collectFooterLimits(providers, labelOf, clock);
  const usableIds = new Set(usable.map((entry) => entry.instanceId));
  const items: FooterLimitPanelItem[] = usable.map((entry) => ({
    kind: "limits",
    instanceId: entry.instanceId,
    driver: entry.driver,
    accentColor: entry.accentColor,
    label: entry.label,
    entry,
  }));

  for (const provider of providers) {
    if (usableIds.has(provider.instanceId)) continue;
    const limits = provider.usageLimits;
    if (!limits || !provider.enabled || !provider.installed || !isProviderAvailable(provider)) {
      continue;
    }
    const label = labelOf(provider);
    const { email, plan } = providerAccountMetadata(provider, clock);
    if (
      provider.driver === "codex" &&
      limits.unavailable?.code === "codexCustomEndpointLimitsDisabled"
    ) {
      items.push({
        kind: "codexCustomEndpointBlocked",
        instanceId: provider.instanceId,
        driver: provider.driver,
        accentColor: provider.accentColor,
        label,
        email,
        plan,
        endpoint: provider.auth?.endpoint,
      });
      continue;
    }
    if (
      provider.auth?.status === "authenticated" &&
      (limits.needsUsageAccess ||
        limits.externalUsage !== undefined ||
        limits.unavailable?.reason === "probeFailed" ||
        (limits.unavailable?.reason === "unsupported" && Boolean(limits.unavailable.code)))
    ) {
      items.push({
        kind: "unavailable",
        instanceId: provider.instanceId,
        driver: provider.driver,
        accentColor: provider.accentColor,
        label,
        email,
        plan,
        limits,
      });
    }
  }
  return items;
}

/** Splits a translated window label like "Gemini · 5 小时" into family and period. */
export function splitUsageWindowLabel(label: string): {
  readonly family: string | null;
  readonly period: string;
} {
  const separator = label.lastIndexOf(" · ");
  if (separator <= 0) return { family: null, period: label };
  return {
    family: label.slice(0, separator),
    period: label.slice(separator + 3),
  };
}

/** The most urgent entry, which the compact chip stands for. */
export function mostUrgentLimit(entries: readonly FooterLimitEntry[]): FooterLimitEntry | null {
  let urgent: FooterLimitEntry | null = null;
  for (const entry of entries) {
    if (urgent === null || entry.remaining < urgent.remaining) urgent = entry;
  }
  return urgent;
}
