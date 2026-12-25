import { useAtomValue } from "@effect/atom-react";
import { formatAntigravityReset } from "@t3tools/client-runtime/fork/antigravityAccounts/accounts";
import {
  antigravityQuotaSummaries,
  windowHasReset,
} from "@t3tools/client-runtime/fork/usageCollapse/windowSummary";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  DEFAULT_SERVER_SETTINGS,
  type AntigravityQuotaGroup,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderResetCredits,
  type ServerProviderUsageWindow,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveServerBackgroundActivitySettings } from "@t3tools/shared/backgroundActivitySettings";
import { forecastWindowUsage } from "@t3tools/shared/fork/usageForecast";
import {
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import {
  antigravityQuotaGroupLabel,
  formatDuration,
  formatReadAgo,
  formatResetsIn,
  limitsNotice,
  resetCreditChoices,
  usageWindowLabel,
} from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import * as Duration from "effect/Duration";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import {
  AlignLeftIcon,
  ArrowUpDownIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDotIcon,
  ExternalLinkIcon,
  GaugeIcon,
  Link2Icon,
  TicketIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ProviderInstanceIcon } from "../components/chat/ProviderInstanceIcon";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { PopoverClose } from "../components/ui/popover";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import {
  ResetCreditDialog,
  barColor,
  usePaceMark,
  useResetCredit,
} from "../components/usage/UsageLimits";
import { AccountChip } from "../components/usage/UsageLimitsPooled";
import { usageLimitsRefreshInput } from "../components/usage/usageLimitsRefresh";
import {
  readUsagePagePreferences,
  saveUsagePagePreferences,
} from "../components/usage/usagePagePreferences";
import { PROVIDER_PRESENTATION } from "../components/usage/usageProviders";
import { useNowMinute } from "../hooks/useNowMinute";
import { updateClientSettings, useClientSettings, usePrimarySettings } from "../hooks/useSettings";
import { useT, useUiLocale } from "../hooks/useT";
import { cn } from "../lib/utils";
import { ensureLocalApi } from "../localApi";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { formatRelativeTimeLabel, formatUpcomingTimestamp } from "../timestampFormat";
import { FOOTER_TONE_CLASS, FooterChip } from "./FooterChip";
import { type FooterChipSize, type FooterDensity, footerChipSize } from "./footerDensity.logic";
import { FooterEnvironmentSwitcher } from "./FooterEnvironmentSwitcher";
import {
  collectFooterLimitPanels,
  collectFooterLimits,
  footerLimitSeverity,
  type FooterLimitEntry,
  type FooterLimitEnvironment,
  type FooterLimitOtherAccount,
  type FooterLimitPanelItem,
  footerLimitsStaleAfterMs,
  mostUrgentLimit,
  splitUsageWindowLabel,
} from "./footerLimits.logic";
import { PlanBadge } from "./PlanBadge";
import { QuotaRing } from "./QuotaRing";
import { RefreshAccountButton, useAccountUsageRefresh } from "./RefreshAccountUsage";
import { EarlyExhaustionCallout, useUsageForecastText } from "./UsageForecastNote";
import { useEnableCodexCustomEndpointLimits } from "./useEnableCodexCustomEndpointLimits";
import {
  setUsageLimitsDisplayStyle,
  useUsageLimitsDisplayStyle,
  type UsageLimitsDisplayStyle,
} from "./usageLimitsDisplayStore";

function providerLabel(provider: ServerProvider): string {
  if (provider.displayName) return provider.displayName;
  const presentation = Object.values(PROVIDER_PRESENTATION).find(
    (entry) => entry.driverKind === provider.driver,
  );
  return presentation?.label ?? provider.driver;
}

function shortPlanLabel(plan: string | undefined): string | null {
  if (!plan) return null;
  const trimmed = plan.trim();
  if (
    !trimmed ||
    trimmed.toLowerCase() === "google account" ||
    trimmed.toLowerCase() === "chatgpt"
  ) {
    return null;
  }
  const stripped = trimmed
    .replace(/^ChatGPT\s+/i, "")
    .replace(/\s+Subscription$/i, "")
    .trim();
  return stripped || trimmed;
}

function barFillColor(color: string, tone: "ok" | "warning" | "danger"): string {
  if (tone === "danger") return "var(--destructive)";
  if (tone === "warning") return "var(--warning)";
  return color;
}

const POPOVER_CARD_CLASS =
  "rounded-xl border border-border bg-popover text-popover-foreground shadow-xl";

const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const NO_PROVIDERS_ATOM = Atom.make<ReadonlyArray<ServerProvider> | null>(null);
const NO_SETTINGS_ATOM = Atom.make<ServerSettings | null>(null);

export interface FooterLimitsData {
  readonly entries: readonly FooterLimitEntry[];
  readonly panels: readonly FooterLimitPanelItem[];
}

/**
 * Usable subscription windows and actionable provider panels of the shown environment. Windows
 * that have reset and readings older than twice the server's refresh interval no longer set the
 * color; the minute clock re-evaluates both without any extra refresh.
 */
export function useFooterLimits(environmentId: EnvironmentId | null): FooterLimitsData {
  const providers = useAtomValue(
    environmentId === null
      ? NO_PROVIDERS_ATOM
      : serverEnvironment.providersValueAtom(environmentId),
  );
  const settings = useAtomValue(
    environmentId === null ? NO_SETTINGS_ATOM : serverEnvironment.settingsValueAtom(environmentId),
  );
  const now = Date.parse(`${useNowMinute()}Z`);
  const refreshInterval = resolveServerBackgroundActivitySettings(
    settings ?? DEFAULT_SERVER_SETTINGS,
  ).providerHealthRefreshInterval;
  const clock = {
    now,
    staleAfterMs: footerLimitsStaleAfterMs(Duration.toMillis(refreshInterval)),
  };
  const resolvedProviders = providers ?? EMPTY_PROVIDERS;
  return {
    entries: collectFooterLimits(resolvedProviders, providerLabel, clock),
    panels: collectFooterLimitPanels(resolvedProviders, providerLabel, clock),
  };
}

function limitsLabels(data: FooterLimitsData) {
  const urgent = mostUrgentLimit(data.entries);
  if (urgent !== null) {
    return {
      full: data.entries.map((entry) => `${entry.label} ${entry.remaining}%`).join(" · "),
      // The tightest provider by name, so a bare percentage never has to be guessed at.
      compact: `${urgent.label} ${urgent.remaining}%`,
    };
  }
  const first = data.panels[0];
  if (!first) return { full: "", compact: "" };
  return {
    full: data.panels.map((item) => item.label).join(" · "),
    compact: first.label,
  };
}

export function footerLimitsSize(data: FooterLimitsData): FooterChipSize {
  return footerChipSize(limitsLabels(data));
}

function MiniQuotaRing({
  percent,
  color,
  tone,
}: {
  readonly percent: number;
  readonly color: string;
  readonly tone: "ok" | "warning" | "danger";
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const fill = barFillColor(color, tone);
  const track = "color-mix(in srgb, var(--foreground) 14%, transparent)";
  return (
    <span
      aria-hidden
      className="inline-grid size-3.5 shrink-0 place-items-center rounded-full"
      style={{ background: `conic-gradient(${fill} ${clamped}%, ${track} 0)` }}
    >
      <span className="size-2.5 rounded-full bg-popover" />
    </span>
  );
}

function QuotaSummaryRows({
  rows,
  stale,
  now,
  showUsed,
  meter,
}: {
  readonly rows: readonly {
    readonly group?: AntigravityQuotaGroup;
    readonly remaining: number | null;
    readonly tightest?: ServerProviderUsageWindow | null;
  }[];
  readonly stale: boolean;
  readonly now: number;
  readonly showUsed: boolean;
  readonly meter?: { readonly color: string; readonly style: UsageLimitsDisplayStyle };
}) {
  const m = useMessages();
  return (
    <span className="flex shrink-0 flex-col gap-1 tabular-nums">
      {rows.map(({ group, remaining, tightest }) => {
        if (remaining === null)
          return (
            <span key="unread" className="text-2xs text-muted-foreground/75">
              -
            </span>
          );
        const percent = usageLimitDisplayPercent(remaining, showUsed);
        const tone = stale ? "ok" : footerLimitSeverity(remaining);
        const resetMs = tightest?.resetsAt ? Date.parse(tightest.resetsAt) : Number.NaN;
        return (
          <span key={group ?? "all"} className="flex items-center justify-end gap-1.5">
            {group ? (
              <span className="me-auto text-2xs font-medium">
                {antigravityQuotaGroupLabel(group, m)}
              </span>
            ) : null}
            {meter && resetMs > now ? (
              <span className="max-w-20 truncate text-3xs text-muted-foreground">
                {formatDuration(resetMs - now, m)}
              </span>
            ) : null}
            {meter?.style === "ring" ? (
              <MiniQuotaRing percent={percent} color={meter.color} tone={tone} />
            ) : meter?.style === "bar" ? (
              <span
                aria-hidden
                className="relative h-1 w-7 shrink-0 overflow-hidden rounded-full bg-foreground/12"
              >
                {percent > 0 ? (
                  <span
                    className="absolute inset-y-0 left-0 min-w-1 rounded-full"
                    style={{
                      width: `${percent}%`,
                      backgroundColor: barFillColor(meter.color, tone),
                    }}
                  />
                ) : null}
              </span>
            ) : null}
            <span
              className={cn(
                "w-7 shrink-0 text-end text-2xs font-semibold",
                tone === "ok" ? "text-foreground" : FOOTER_TONE_CLASS[tone],
              )}
            >
              {percent}%
            </span>
          </span>
        );
      })}
    </span>
  );
}

function WindowRingTile({
  window,
  checkedAt,
  color,
  stale,
  showUsed,
  now,
  featured,
  onToggleMode,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly checkedAt?: string | undefined;
  readonly color: string;
  readonly stale: boolean;
  readonly showUsed: boolean;
  readonly now: number;
  readonly featured: boolean;
  readonly onToggleMode: () => void;
}) {
  const t = useT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const reset = windowHasReset(window, now);
  const remaining = reset ? 100 : remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const tone = stale || reset ? "ok" : footerLimitSeverity(remaining);
  const resetsAtMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const hasFutureReset = Boolean(window.resetsAt && !reset && Number.isFinite(resetsAtMs));
  const timeLeft = !stale && !reset ? paceRemainingPercent(window, now) : null;
  const paceMark = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const translated = usageWindowLabel(window.label, m);
  const { family, period } = splitUsageWindowLabel(translated);
  // Keep the full translated label in tooltip/aria-label; drop the redundant "(shared)" suffix on tight tiles.
  const compactFamily = family?.replace(/\s*(?:\(shared\)|（共用）)$/u, "") ?? null;
  const resetCaption = reset
    ? t("resets now")
    : hasFutureReset
      ? formatDuration(resetsAtMs - now, m)
      : window.usedPercent === 0
        ? t("Not used yet")
        : null;
  const resetTimestamp =
    hasFutureReset && window.resetsAt
      ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
      : null;
  const forecast = !reset ? forecastWindowUsage(window, now, checkedAt) : null;
  const forecastText = useUsageForecastText(forecast, now);

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          onClick={onToggleMode}
          aria-label={
            showUsed
              ? `${translated}: ${t("{used}% used", { used: displayed })}`
              : `${translated}: ${t("{remaining}% left", { remaining })}`
          }
          className={cn(
            "group flex min-w-0 cursor-pointer items-center rounded-lg border border-border/45 bg-muted/20 text-start transition-colors outline-none hover:border-border hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            featured ? "gap-2.5 p-2" : "gap-1.5 p-1.5",
          )}
        />
      }
      label={
        <div className="flex flex-col gap-0.5 text-2xs">
          <span className="font-medium text-foreground">{translated}</span>
          <span className="text-muted-foreground tabular-nums">
            {showUsed
              ? t("{used}% used", { used: displayed })
              : t("{remaining}% left", { remaining })}
            {timeLeft !== null ? ` · ${t("{percent}% of window left", { percent: timeLeft })}` : ""}
          </span>
          {hasFutureReset && resetTimestamp ? (
            <span className="text-muted-foreground tabular-nums">
              {t("Resets in {duration} · {time}", {
                duration: formatDuration(resetsAtMs - now, m),
                time: resetTimestamp,
              })}
            </span>
          ) : reset ? (
            <span className="text-muted-foreground">{t("resets now")}</span>
          ) : null}
          {forecastText.dailyBudget ? (
            <span
              className={cn(
                "tabular-nums",
                forecast?.willRunOutEarly
                  ? FOOTER_TONE_CLASS[forecast.severity]
                  : "text-muted-foreground",
              )}
            >
              {forecastText.dailyBudget}
            </span>
          ) : null}
          {forecastText.summary ? (
            <span
              className={cn(
                "tabular-nums",
                forecast?.willRunOutEarly
                  ? FOOTER_TONE_CLASS[forecast.severity]
                  : "text-muted-foreground",
              )}
            >
              {forecastText.badge ? `${forecastText.badge} · ` : ""}
              {forecastText.summary}
            </span>
          ) : null}
          <span className="text-muted-foreground/80">
            {showUsed ? t("Click to show remaining") : t("Click to show used")}
          </span>
        </div>
      }
    >
      <QuotaRing
        percent={displayed}
        color={color}
        tone={tone}
        size={featured ? "md" : "sm"}
        pacePercent={paceMark}
        innerSurfaceClassName="bg-popover"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {compactFamily ? (
          <span className="truncate text-3xs leading-tight text-muted-foreground">
            {compactFamily}
          </span>
        ) : null}
        <span className="truncate font-medium text-foreground text-2xs leading-tight">
          {period}
        </span>
        {featured ? (
          <span className="truncate text-3xs text-muted-foreground tabular-nums">
            {hasFutureReset && resetTimestamp
              ? t("Resets in {duration} · {time}", {
                  duration: formatDuration(resetsAtMs - now, m),
                  time: resetTimestamp,
                })
              : (resetCaption ?? "")}
          </span>
        ) : resetCaption ? (
          <span
            className={cn(
              "truncate text-3xs leading-tight tabular-nums",
              tone === "ok" ? "text-muted-foreground" : FOOTER_TONE_CLASS[tone],
            )}
          >
            {resetCaption}
          </span>
        ) : null}
        {forecastText.dailyBudget ? (
          <span
            className={cn(
              "truncate text-3xs leading-tight tabular-nums",
              forecast?.willRunOutEarly
                ? cn("font-medium", FOOTER_TONE_CLASS[forecast.severity])
                : "text-muted-foreground",
            )}
          >
            {forecastText.dailyBudget}
          </span>
        ) : null}
      </div>
    </SharedTooltipTrigger>
  );
}

function WindowBarRow({
  window,
  checkedAt,
  color,
  stale,
  showUsed,
  now,
  onToggleMode,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly checkedAt?: string | undefined;
  readonly color: string;
  readonly stale: boolean;
  readonly showUsed: boolean;
  readonly now: number;
  readonly onToggleMode: () => void;
}) {
  const t = useT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const reset = windowHasReset(window, now);
  const remaining = reset ? 100 : remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const tone = stale || reset ? "ok" : footerLimitSeverity(remaining);
  const resetsAtMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const hasFutureReset = Boolean(window.resetsAt && !reset && Number.isFinite(resetsAtMs));
  const timeLeft = !stale && !reset ? paceRemainingPercent(window, now) : null;
  const [barRef, paceMark] = usePaceMark(
    timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed),
  );
  const translated = usageWindowLabel(window.label, m);
  const compactLabel = translated.replace(/\s*(?:\(shared\)|（共用）)/gu, "");
  const resetsIn = reset
    ? t("resets now")
    : hasFutureReset
      ? formatResetsIn(window, now, m)
      : window.usedPercent === 0
        ? t("Not used yet")
        : null;
  const resetTimestamp =
    hasFutureReset && window.resetsAt
      ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
      : null;
  const fill = barFillColor(color, tone);
  const forecast = !reset ? forecastWindowUsage(window, now, checkedAt) : null;
  const forecastText = useUsageForecastText(forecast, now);

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          onClick={onToggleMode}
          aria-label={
            showUsed
              ? `${translated}: ${t("{used}% used", { used: displayed })}`
              : `${translated}: ${t("{remaining}% left", { remaining })}`
          }
          className="group flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-md px-1 py-0.5 text-start transition-colors outline-none hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      label={
        <div className="flex flex-col gap-0.5 text-2xs">
          <span className="font-medium text-foreground">{translated}</span>
          <span className="text-muted-foreground tabular-nums">
            {showUsed
              ? t("{used}% used", { used: displayed })
              : t("{remaining}% left", { remaining })}
            {timeLeft !== null ? ` · ${t("{percent}% of window left", { percent: timeLeft })}` : ""}
          </span>
          {hasFutureReset && resetTimestamp ? (
            <span className="text-muted-foreground tabular-nums">
              {t("Resets in {duration} · {time}", {
                duration: formatDuration(resetsAtMs - now, m),
                time: resetTimestamp,
              })}
            </span>
          ) : reset ? (
            <span className="text-muted-foreground">{t("resets now")}</span>
          ) : null}
          {forecastText.dailyBudget ? (
            <span
              className={cn(
                "tabular-nums",
                forecast?.willRunOutEarly
                  ? FOOTER_TONE_CLASS[forecast.severity]
                  : "text-muted-foreground",
              )}
            >
              {forecastText.dailyBudget}
            </span>
          ) : null}
          {forecastText.summary ? (
            <span
              className={cn(
                "tabular-nums",
                forecast?.willRunOutEarly
                  ? FOOTER_TONE_CLASS[forecast.severity]
                  : "text-muted-foreground",
              )}
            >
              {forecastText.badge ? `${forecastText.badge} · ` : ""}
              {forecastText.summary}
            </span>
          ) : null}
          <span className="text-muted-foreground/80">
            {showUsed ? t("Click to show remaining") : t("Click to show used")}
          </span>
        </div>
      }
    >
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="flex min-w-0 items-baseline gap-1 text-2xs">
          <span className="truncate font-medium text-foreground">{compactLabel}</span>
          {resetsIn ? (
            <span className="shrink-0 truncate text-3xs text-muted-foreground tabular-nums">
              · {resetsIn}
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "shrink-0 text-2xs font-semibold tabular-nums",
            tone === "ok" ? "text-foreground" : FOOTER_TONE_CLASS[tone],
          )}
        >
          {displayed}%
        </span>
      </div>
      <div ref={barRef} aria-hidden className="relative h-1 w-full rounded-full bg-foreground/10">
        <div className="absolute inset-0 overflow-hidden rounded-full" style={paceMark?.gap}>
          {displayed > 0 ? (
            <div
              className="absolute inset-y-0 left-0 min-w-1 rounded-full"
              style={{ width: `${displayed}%`, backgroundColor: fill }}
            />
          ) : null}
        </div>
        {paceMark ? (
          <span
            className="absolute -inset-y-0.5 w-px -translate-x-1/2 rounded-full bg-foreground/75"
            style={paceMark.tick}
          />
        ) : null}
      </div>
      {forecastText.dailyBudget && !forecast?.willRunOutEarly ? (
        <span className="text-3xs text-muted-foreground tabular-nums">
          {forecastText.dailyBudget}
        </span>
      ) : null}
      {forecast?.willRunOutEarly ? (
        <EarlyExhaustionCallout
          forecast={forecast}
          now={now}
          compact
          showDailyBudget
          className="pt-0.5"
        />
      ) : null}
    </SharedTooltipTrigger>
  );
}

function WindowMeters({
  windows,
  checkedAt,
  color,
  stale,
  showUsed,
  style,
  now,
  compact = false,
  onToggleMode,
}: {
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly checkedAt?: string | undefined;
  readonly color: string;
  readonly stale: boolean;
  readonly showUsed: boolean;
  readonly style: UsageLimitsDisplayStyle;
  readonly now: number;
  readonly compact?: boolean;
  readonly onToggleMode: () => void;
}) {
  const m = useMessages();
  if (style === "bar") {
    return (
      <div className="flex flex-col gap-1.5">
        {windows.map((window) => (
          <WindowBarRow
            key={window.id}
            window={window}
            checkedAt={checkedAt}
            color={color}
            stale={stale}
            showUsed={showUsed}
            now={now}
            onToggleMode={onToggleMode}
          />
        ))}
      </div>
    );
  }
  const ringWarnings = windows
    .map((window) => {
      const reset = windowHasReset(window, now);
      const forecast = !reset ? forecastWindowUsage(window, now, checkedAt) : null;
      if (!forecast?.willRunOutEarly) return null;
      const prefix =
        windows.length > 1
          ? usageWindowLabel(window.label, m).replace(/\s*(?:\(shared\)|（共用）)/gu, "")
          : null;
      return { id: window.id, forecast, prefix };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  return (
    <div className="flex flex-col gap-1.5">
      <div className={cn("grid gap-1.5", windows.length === 1 ? "grid-cols-1" : "grid-cols-2")}>
        {windows.map((window) => (
          <WindowRingTile
            key={window.id}
            window={window}
            checkedAt={checkedAt}
            color={color}
            stale={stale}
            showUsed={showUsed}
            now={now}
            featured={!compact && windows.length === 1}
            onToggleMode={onToggleMode}
          />
        ))}
      </div>
      {ringWarnings.length > 0 ? (
        <div className="flex flex-col gap-1 pt-0.5">
          {ringWarnings.map((item) => (
            <EarlyExhaustionCallout
              key={item.id}
              forecast={item.forecast}
              now={now}
              compact
              prefix={item.prefix}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FooterResetCreditsSection({
  environmentId,
  instanceId,
  credits,
  now,
  onConfirmingChange,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly instanceId: ProviderInstanceId;
  readonly credits: ServerProviderResetCredits;
  readonly now: number;
  readonly onConfirmingChange?: (open: boolean) => void;
}) {
  if (credits.availableCount === 0) return null;
  if (environmentId === null) {
    return <FooterResetCreditsSummary credits={credits} now={now} />;
  }
  return (
    <RedeemableFooterResetCredits
      environmentId={environmentId}
      instanceId={instanceId}
      credits={credits}
      now={now}
      onConfirmingChange={onConfirmingChange}
    />
  );
}

function FooterResetCreditsSummary({
  credits,
  now,
}: {
  readonly credits: ServerProviderResetCredits;
  readonly now: number;
}) {
  const t = useT();
  const m = useMessages();
  const expiresMs = credits.nextExpiresAt ? Date.parse(credits.nextExpiresAt) - now : Number.NaN;
  const expires = Number.isFinite(expiresMs) ? formatDuration(expiresMs, m) : null;
  return (
    <div className="flex items-start gap-2 border-t border-border/50 pt-2">
      <TicketIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium text-foreground text-2xs tabular-nums">
          {t("Resettable {count} time(s)", { count: credits.availableCount })}
        </span>
        {expires ? (
          <span className="text-3xs text-muted-foreground tabular-nums">
            {t("Expires in {duration}", { duration: expires })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Calm reset-credits display: shows count and expiration quietly by default, and reveals the
 * redeem button only when hovering or focusing the ticket block (always gated by ResetCreditDialog).
 */
function RedeemableFooterResetCredits({
  environmentId,
  instanceId,
  credits,
  now,
  onConfirmingChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly credits: ServerProviderResetCredits;
  readonly now: number;
  readonly onConfirmingChange?: ((open: boolean) => void) | undefined;
}) {
  const t = useT();
  const m = useMessages();
  const redeem = useResetCredit(environmentId);
  const choices = resetCreditChoices(credits, { instanceId }, now, true, m);
  const expiresMs = credits.nextExpiresAt ? Date.parse(credits.nextExpiresAt) - now : Number.NaN;
  const expires = Number.isFinite(expiresMs) ? formatDuration(expiresMs, m) : null;
  const hasMultipleOptions = Boolean(credits.options && credits.options.length > 1);
  const revealClass =
    "shrink-0 pointer-events-none opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100";

  const openConfirm = (choice: (typeof choices)[number]) => {
    onConfirmingChange?.(true);
    redeem.confirm(choice);
  };

  const handleOpenChange = (open: boolean) => {
    redeem.setConfirming(open);
    onConfirmingChange?.(open);
  };

  return (
    <div className="group flex flex-col gap-1 border-t border-border/50 pt-2">
      {hasMultipleOptions ? (
        choices.map((choice) => (
          <div key={choice.key} className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-2xs text-foreground tabular-nums">
              <TicketIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{choice.summary}</span>
            </span>
            {choice.availableCount > 0 ? (
              <span className={revealClass}>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busy || !redeem.canManageProviders}
                  onClick={() => openConfirm(choice)}
                >
                  {redeem.busy ? t("Using…") : choice.actionLabel}
                </Button>
              </span>
            ) : null}
          </div>
        ))
      ) : (
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            <TicketIcon className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-foreground text-2xs tabular-nums">
                {t("Resettable {count} time(s)", { count: credits.availableCount })}
              </span>
              {expires ? (
                <span className="text-3xs text-muted-foreground tabular-nums">
                  {t("Expires in {duration}", { duration: expires })}
                </span>
              ) : null}
            </div>
          </div>
          {choices[0] && choices[0].availableCount > 0 ? (
            <span className={revealClass}>
              <Button
                size="xs"
                variant="outline"
                disabled={redeem.busy || !redeem.canManageProviders}
                onClick={() => {
                  const first = choices[0];
                  if (first) openConfirm(first);
                }}
              >
                {redeem.busy ? t("Using…") : choices[0].actionLabel}
              </Button>
            </span>
          ) : null}
        </div>
      )}
      {redeem.status ? (
        <span role="status" className="text-3xs text-muted-foreground">
          {redeem.status}
        </span>
      ) : null}
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={handleOpenChange}
        choice={redeem.choice}
        onConfirm={() => {
          onConfirmingChange?.(false);
          void redeem.redeem();
        }}
        disabled={!redeem.canManageProviders}
      />
    </div>
  );
}

function OtherSavedAccountRow({
  account,
  driver,
  environmentId,
  instanceId,
  color,
  now,
  showUsed,
  style,
  expanded,
  onToggleExpand,
  onToggleMode,
  refreshController,
}: {
  readonly account: FooterLimitOtherAccount;
  readonly driver: FooterLimitEntry["driver"];
  readonly environmentId: EnvironmentId | null;
  readonly instanceId: ProviderInstanceId;
  readonly color: string;
  readonly now: number;
  readonly showUsed: boolean;
  readonly style: UsageLimitsDisplayStyle;
  readonly expanded: boolean;
  readonly onToggleExpand: () => void;
  readonly onToggleMode: () => void;
  readonly refreshController: ReturnType<typeof useAccountUsageRefresh>;
}) {
  const t = useT();
  const m = useMessages();
  const locale = useUiLocale();
  const groups = driver === "antigravity" ? antigravityQuotaSummaries(account.windows, now) : [];
  const name = account.email ?? account.id.slice(0, 8);
  const readAgoMs = account.checkedAt ? Math.max(0, now - Date.parse(account.checkedAt)) : null;
  const readAgo =
    readAgoMs !== null && Number.isFinite(readAgoMs) ? formatReadAgo(readAgoMs, m) : null;
  const plan = shortPlanLabel(account.plan);
  const failure = account.usageProbeFailure;
  const failureText =
    failure === undefined
      ? null
      : failure.reason === "expired"
        ? t("sign-in expired, sign in to this account again")
        : failure.reason === "timeout"
          ? t("timed out")
          : failure.reason === "unavailable"
            ? t("quota could not be read")
            : t("unexpected error");
  const exhaustedList =
    account.exhaustedGroups && account.exhaustedGroups.length > 0
      ? account.exhaustedGroups
          .map((entry) => ({ group: entry.group, until: Date.parse(entry.until) }))
          .filter((entry) => Number.isFinite(entry.until) && entry.until > now)
      : account.exhaustedUntil && Date.parse(account.exhaustedUntil) > now
        ? [{ group: null, until: Date.parse(account.exhaustedUntil) }]
        : [];
  const creditCount = account.resetCredits?.availableCount ?? 0;

  return (
    <div className="flex flex-col rounded-lg border border-border/50 bg-muted/20">
      <div className="flex min-w-0 items-center gap-1 px-2 py-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggleExpand}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {expanded ? (
            <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
            <span className="max-w-full truncate text-2xs font-medium text-foreground">{name}</span>
            {account.email || plan || creditCount > 0 ? (
              <span className="flex max-w-full items-center gap-1">
                {account.email ? <AccountChip email={account.email} /> : null}
                <PlanBadge plan={plan} />
                {creditCount > 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-0.5 text-3xs font-medium text-muted-foreground tabular-nums">
                    <TicketIcon className="size-2.5" aria-hidden />
                    {creditCount}
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
          <QuotaSummaryRows
            rows={groups.length > 0 ? groups : [account]}
            stale={account.stale}
            now={now}
            showUsed={showUsed}
          />
        </button>
        {account.refreshable && environmentId !== null ? (
          <RefreshAccountButton
            target={{ environmentId, instanceId, accountId: account.id }}
            controller={refreshController}
            label={t("Refresh this account")}
          />
        ) : null}
      </div>

      {expanded ? (
        <div className="flex flex-col gap-1.5 border-t border-border/40 px-2 py-2">
          <div className="flex flex-wrap items-center justify-between gap-1 text-3xs text-muted-foreground tabular-nums">
            <span>{readAgo ?? t("No reading yet")}</span>
            {account.windows.length > 0 && account.stale ? (
              <span>{t("may be out of date")}</span>
            ) : null}
          </div>

          {exhaustedList.map(({ group, until }) => {
            const time = formatAntigravityReset(until, locale);
            return (
              <span key={group ?? "all"} className="text-3xs text-muted-foreground tabular-nums">
                {group === null
                  ? t("Out of quota until {time}", { time })
                  : t("{group} out of quota until {time}", {
                      group: antigravityQuotaGroupLabel(group, m),
                      time,
                    })}
              </span>
            );
          })}

          {failureText ? (
            <span role="status" className="text-3xs text-destructive">
              {t("Could not refresh: {reason}", { reason: failureText })}
            </span>
          ) : null}

          {account.windows.length > 0 ? (
            <WindowMeters
              windows={account.windows}
              checkedAt={account.checkedAt}
              color={color}
              stale={account.stale}
              showUsed={showUsed}
              style={style}
              now={now}
              compact
              onToggleMode={onToggleMode}
            />
          ) : null}

          {account.resetCredits && account.resetCredits.availableCount > 0 ? (
            <FooterResetCreditsSummary credits={account.resetCredits} now={now} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ReadyDetailFlyout({
  entry,
  environmentId,
  now,
  showUsed,
  style,
  refreshing,
  onRefresh,
  onToggleMode,
  onConfirmingChange,
}: {
  readonly entry: FooterLimitEntry;
  readonly environmentId: EnvironmentId | null;
  readonly now: number;
  readonly showUsed: boolean;
  readonly style: UsageLimitsDisplayStyle;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onToggleMode: () => void;
  readonly onConfirmingChange: (open: boolean) => void;
}) {
  const t = useT();
  const m = useMessages();
  const color = normalizeProviderAccentColor(entry.accentColor) ?? barColor(entry.driver);
  const plan = shortPlanLabel(entry.plan);
  const refreshController = useAccountUsageRefresh();
  const [expandedAccountIds, setExpandedAccountIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const toggleAccount = (accountId: string) => {
    setExpandedAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) next.delete(accountId);
      else next.add(accountId);
      return next;
    });
  };

  const allExpanded =
    entry.otherAccounts.length > 0 &&
    entry.otherAccounts.every((account) => expandedAccountIds.has(account.id));

  const toggleAllAccounts = () => {
    if (allExpanded) {
      setExpandedAccountIds(new Set());
      return;
    }
    setExpandedAccountIds(new Set(entry.otherAccounts.map((account) => account.id)));
  };

  return (
    <div
      className={cn(
        "flex max-w-[calc(100vw-1.5rem)] shrink-0 flex-col",
        entry.driver === "antigravity" ? "w-80" : "w-72",
        POPOVER_CARD_CLASS,
      )}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-2.5 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <ProviderInstanceIcon
            driverKind={entry.driver}
            displayName={entry.label}
            accentColor={entry.accentColor}
            indicatorBackground="var(--popover)"
            className="size-4"
            iconClassName="size-3.5 text-foreground/85"
          />
          <span className="truncate font-semibold text-foreground text-xs">{entry.label}</span>
          <PlanBadge plan={plan} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="text-3xs text-muted-foreground tabular-nums">
            {t("Updated {time}", { time: formatRelativeTimeLabel(entry.checkedAt, now, m) })}
          </span>
          {environmentId !== null ? (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={t("Refresh limits")}
              aria-busy={refreshing}
              disabled={refreshing}
              onClick={onRefresh}
            >
              <RefreshIcon size="xs" refreshing={refreshing} />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex max-h-[min(56vh,360px)] min-h-0 flex-col gap-1.5 overflow-y-auto overscroll-contain p-2">
        <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/65 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-2xs font-medium text-foreground">
              {entry.email ?? t("System default")}
            </span>
            <button
              type="button"
              onClick={onToggleMode}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1 py-0.5 text-3xs text-muted-foreground transition-colors outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span>{showUsed ? t("Used") : t("Left")}</span>
              <ArrowUpDownIcon className="size-2.5" aria-hidden />
            </button>
          </div>

          <WindowMeters
            windows={entry.windows}
            checkedAt={entry.checkedAt}
            color={color}
            stale={entry.stale}
            showUsed={showUsed}
            style={style}
            now={now}
            onToggleMode={onToggleMode}
          />

          {entry.resetCredits && entry.resetCredits.availableCount > 0 ? (
            <FooterResetCreditsSection
              environmentId={environmentId}
              instanceId={entry.instanceId}
              credits={entry.resetCredits}
              now={now}
              onConfirmingChange={onConfirmingChange}
            />
          ) : null}
        </div>

        {entry.otherAccounts.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-3xs font-medium text-muted-foreground">
                {t("Other saved accounts ({count})", { count: entry.otherAccounts.length })}
              </span>
              {entry.otherAccounts.length > 1 ? (
                <button
                  type="button"
                  onClick={toggleAllAccounts}
                  className="cursor-pointer rounded-sm px-1 py-0.5 text-3xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  {allExpanded ? t("Collapse all") : t("Expand all")}
                </button>
              ) : null}
            </div>
            <div className="flex flex-col gap-1">
              {entry.otherAccounts.map((account) => (
                <OtherSavedAccountRow
                  key={account.id}
                  account={account}
                  driver={entry.driver}
                  environmentId={environmentId}
                  instanceId={entry.instanceId}
                  color={color}
                  now={now}
                  showUsed={showUsed}
                  style={style}
                  expanded={expandedAccountIds.has(account.id)}
                  onToggleExpand={() => toggleAccount(account.id)}
                  onToggleMode={onToggleMode}
                  refreshController={refreshController}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function CodexCustomEndpointFlyout({
  item,
  environmentId,
}: {
  readonly item: Extract<FooterLimitPanelItem, { readonly kind: "codexCustomEndpointBlocked" }>;
  readonly environmentId: EnvironmentId | null;
}) {
  const t = useT();
  const plan = shortPlanLabel(item.plan);
  const { canManage, isEnabling, enable } = useEnableCodexCustomEndpointLimits(environmentId);
  const enabling = environmentId !== null && isEnabling(environmentId, item.instanceId);

  return (
    <div className={cn("flex w-72 shrink-0 flex-col gap-2 p-2.5", POPOVER_CARD_CLASS)}>
      <div className="flex items-center gap-2">
        <ProviderInstanceIcon
          driverKind={item.driver}
          displayName={item.label}
          accentColor={item.accentColor}
          indicatorBackground="var(--popover)"
          className="size-5"
          iconClassName="size-3.5 text-foreground/85"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-semibold text-foreground text-xs">{item.label}</span>
            <PlanBadge plan={plan} />
          </div>
          {item.email ? (
            <span className="truncate text-3xs text-muted-foreground">{item.email}</span>
          ) : null}
        </div>
      </div>

      {item.endpoint ? (
        <div className="flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/30 px-2 py-1 text-2xs text-muted-foreground">
          <Link2Icon className="size-3 shrink-0" aria-hidden />
          <span className="truncate font-mono">{item.endpoint}</span>
        </div>
      ) : null}

      <p className="text-2xs leading-relaxed text-muted-foreground">
        {t(
          "Codex uses a custom endpoint, so subscription limits are hidden by default. Enable reading to fetch your signed-in ChatGPT account's limits through Codex CLI.",
        )}
      </p>

      {environmentId !== null ? (
        <div className="flex justify-end">
          <Button
            size="xs"
            disabled={!canManage || enabling}
            onClick={() => void enable(environmentId, item.instanceId)}
          >
            {enabling ? t("Enabling…") : t("Enable subscription limits")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function UnavailableFlyout({
  item,
}: {
  readonly item: Extract<FooterLimitPanelItem, { readonly kind: "unavailable" }>;
}) {
  const m = useMessages();
  const t = useT();
  const plan = shortPlanLabel(item.plan);
  const notice = limitsNotice(item.limits, m);
  const external = item.limits.externalUsage;

  return (
    <div className={cn("flex w-72 shrink-0 flex-col gap-2 p-2.5", POPOVER_CARD_CLASS)}>
      <div className="flex items-center gap-2">
        <ProviderInstanceIcon
          driverKind={item.driver}
          displayName={item.label}
          accentColor={item.accentColor}
          indicatorBackground="var(--popover)"
          className="size-5"
          iconClassName="size-3.5 text-foreground/85"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-semibold text-foreground text-xs">{item.label}</span>
            <PlanBadge plan={plan} />
          </div>
          {item.email ? (
            <span className="truncate text-3xs text-muted-foreground">{item.email}</span>
          ) : null}
        </div>
      </div>
      {notice ? <p className="text-2xs leading-relaxed text-muted-foreground">{notice}</p> : null}
      {external ? (
        <div className="flex justify-end">
          <Button
            size="xs"
            variant="outline"
            onClick={() => void ensureLocalApi().shell.openExternal(external.url)}
          >
            {t("Manage usage")}
            <ExternalLinkIcon className="size-3" aria-hidden />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function LimitsPanel(props: {
  readonly scopeEnvironmentId: EnvironmentId | null;
  readonly environments: readonly FooterLimitEnvironment[];
  readonly scopeData: FooterLimitsData;
  readonly machineLabel: string | null;
  readonly pickedEnvironmentId: EnvironmentId | null;
  readonly onSelectEnvironment: (environmentId: EnvironmentId) => void;
}) {
  const {
    scopeEnvironmentId,
    environments,
    scopeData,
    machineLabel,
    pickedEnvironmentId,
    onSelectEnvironment,
  } = props;
  const t = useT();
  const navigate = useNavigate();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const style = useUsageLimitsDisplayStyle();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  // Flyout opens only while hovering/focusing a provider row and closes once the pointer leaves.
  const [activeId, setActiveId] = useState<ProviderInstanceId | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const dialogOpenRef = useRef(false);
  // Only mounted while the panel is open, so the minute clock runs only then.
  const now = Date.parse(`${useNowMinute()}Z`);

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      globalThis.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openFlyout = (id: ProviderInstanceId) => {
    clearCloseTimer();
    setActiveId(id);
  };

  const scheduleCloseFlyout = () => {
    clearCloseTimer();
    if (dialogOpenRef.current) return;
    closeTimerRef.current = globalThis.setTimeout(() => {
      closeTimerRef.current = null;
      if (!dialogOpenRef.current) setActiveId(null);
    }, 140);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the pending hover-close timeout on unmount
  useEffect(
    () => () => {
      if (closeTimerRef.current !== null) {
        globalThis.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    },
    [],
  );

  const activeEnvironmentId =
    pickedEnvironmentId !== null &&
    environments.some((env) => env.environmentId === pickedEnvironmentId)
      ? pickedEnvironmentId
      : scopeEnvironmentId;
  const switchedEnvironment =
    activeEnvironmentId !== null && activeEnvironmentId !== scopeEnvironmentId;
  const switchedData = useFooterLimits(switchedEnvironment ? activeEnvironmentId : null);
  const panels = switchedEnvironment ? switchedData.panels : scopeData.panels;
  const hasGroupedLimits = panels.some(
    (item) => item.kind === "limits" && item.driver === "antigravity",
  );

  const activePanel =
    activeId !== null ? (panels.find((item) => item.instanceId === activeId) ?? null) : null;

  const toggleMode = () => {
    void updateClientSettings({ usageLimitsShowUsed: !showUsed });
  };

  const handleRefresh = async () => {
    if (refreshing || activeEnvironmentId === null) return;
    setRefreshing(true);
    await refreshProviders({
      environmentId: activeEnvironmentId,
      input: usageLimitsRefreshInput(false),
    });
    setRefreshing(false);
  };

  const openUsageDetails = () => {
    saveUsagePagePreferences({ ...readUsagePagePreferences(), metric: "limits" });
    void navigate({ to: "/usage" });
  };

  return (
    <div
      className={cn(
        "flex flex-col items-start gap-1.5",
        hasGroupedLimits ? "md:flex-row md:items-end" : "sm:flex-row sm:items-end",
      )}
    >
      {/* Compact main quick-view card */}
      <div
        className={cn(
          "flex max-w-[calc(100vw-1.5rem)] shrink-0 flex-col",
          hasGroupedLimits ? "w-90" : "w-76",
          POPOVER_CARD_CLASS,
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-border/50 px-2.5 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="shrink-0 font-semibold text-foreground text-xs">
              {t("Subscription limits")}
            </span>
            <FooterEnvironmentSwitcher
              environments={environments}
              activeEnvironmentId={activeEnvironmentId}
              scopeEnvironmentId={scopeEnvironmentId}
              fallbackLabel={machineLabel}
              onSelectEnvironment={(environmentId) => {
                onSelectEnvironment(environmentId);
                setActiveId(null);
              }}
            />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {panels.some((item) => item.kind === "limits") ? (
              <div
                role="group"
                aria-label={t("Display style")}
                className="inline-flex rounded-md bg-muted/60 p-0.5"
              >
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Bar view")}
                      aria-pressed={style === "bar"}
                      onClick={() => setUsageLimitsDisplayStyle("bar")}
                      className={cn(
                        "inline-flex cursor-pointer items-center justify-center rounded-sm p-1 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        style === "bar"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    />
                  }
                  label={t("Bar view")}
                >
                  <AlignLeftIcon className="size-3" aria-hidden />
                </SharedTooltipTrigger>
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={t("Ring view")}
                      aria-pressed={style === "ring"}
                      onClick={() => setUsageLimitsDisplayStyle("ring")}
                      className={cn(
                        "inline-flex cursor-pointer items-center justify-center rounded-sm p-1 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        style === "ring"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    />
                  }
                  label={t("Ring view")}
                >
                  <CircleDotIcon className="size-3" aria-hidden />
                </SharedTooltipTrigger>
              </div>
            ) : null}
            {activeEnvironmentId !== null ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={t("Refresh limits")}
                aria-busy={refreshing}
                disabled={refreshing}
                onClick={() => void handleRefresh()}
              >
                <RefreshIcon size="xs" refreshing={refreshing} />
              </Button>
            ) : null}
          </div>
        </div>

        <div
          role="tablist"
          aria-label={t("Subscription providers")}
          onMouseLeave={scheduleCloseFlyout}
          className="flex max-h-56 flex-col gap-0.5 overflow-y-auto p-1"
        >
          {panels.length === 0 ? (
            <div className="flex min-h-20 items-center justify-center px-3 py-4 text-center text-2xs text-muted-foreground">
              {t("No provider on this environment reports subscription limits.")}
            </div>
          ) : (
            panels.map((item) => {
              const isSelected = activePanel?.instanceId === item.instanceId;
              const plan =
                item.kind === "limits"
                  ? shortPlanLabel(item.entry.plan)
                  : shortPlanLabel(item.plan);
              const groups =
                item.kind === "limits" && item.driver === "antigravity"
                  ? antigravityQuotaSummaries(item.entry.windows, now)
                  : [];
              const color = normalizeProviderAccentColor(item.accentColor) ?? barColor(item.driver);

              return (
                <button
                  key={item.instanceId}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onMouseEnter={() => openFlyout(item.instanceId)}
                  onFocus={() => openFlyout(item.instanceId)}
                  onClick={() => openFlyout(item.instanceId)}
                  className={cn(
                    "flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isSelected
                      ? "bg-muted/80 text-foreground"
                      : "text-foreground/90 hover:bg-muted/50",
                  )}
                >
                  <ProviderInstanceIcon
                    driverKind={item.driver}
                    displayName={item.label}
                    accentColor={item.accentColor}
                    indicatorBackground="var(--popover)"
                    className="size-4"
                    iconClassName="size-3.5"
                  />
                  <span
                    className={cn(
                      "flex min-w-0 flex-1",
                      groups.length > 0 ? "flex-col" : "items-baseline gap-1",
                    )}
                  >
                    <span
                      className={cn(
                        "text-xs font-medium",
                        groups.length > 0 ? "truncate" : "shrink-0",
                      )}
                    >
                      {item.label}
                    </span>
                    {plan ? (
                      <span className="min-w-0 truncate text-3xs text-muted-foreground">
                        {groups.length > 0 ? plan : `· ${plan}`}
                      </span>
                    ) : null}
                  </span>
                  {item.kind === "limits" ? (
                    <span className="flex shrink-0 items-center gap-1.5">
                      <QuotaSummaryRows
                        rows={groups.length > 0 ? groups : [item.entry]}
                        stale={item.entry.stale}
                        now={now}
                        showUsed={showUsed}
                        meter={{ color, style }}
                      />
                      <ChevronRightIcon
                        className={cn(
                          "size-3 shrink-0",
                          isSelected ? "text-foreground" : "text-muted-foreground/55",
                        )}
                        aria-hidden
                      />
                    </span>
                  ) : item.kind === "codexCustomEndpointBlocked" ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <Badge size="sm" variant="warning">
                        !
                      </Badge>
                      <ChevronRightIcon
                        className="size-3 shrink-0 text-muted-foreground/60"
                        aria-hidden
                      />
                    </span>
                  ) : (
                    <ChevronRightIcon
                      className="size-3 shrink-0 text-muted-foreground/60"
                      aria-hidden
                    />
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="border-t border-border/50 p-1">
          <PopoverClose
            onClick={openUsageDetails}
            render={
              <button
                type="button"
                className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1 text-2xs text-muted-foreground transition-colors outline-none hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <span>{t("Usage details & history")}</span>
            <ChevronRightIcon className="size-3 shrink-0" aria-hidden />
          </PopoverClose>
        </div>
      </div>

      {/* Compact side detail flyout (shown only while hovering a provider row or the flyout itself) */}
      {activePanel !== null ? (
        <div
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleCloseFlyout}
          className="flex shrink-0"
        >
          {activePanel.kind === "limits" ? (
            <ReadyDetailFlyout
              key={`${activeEnvironmentId ?? "local"}:${activePanel.instanceId}`}
              entry={activePanel.entry}
              environmentId={activeEnvironmentId}
              now={now}
              showUsed={showUsed}
              style={style}
              refreshing={refreshing}
              onRefresh={() => void handleRefresh()}
              onToggleMode={toggleMode}
              onConfirmingChange={(open) => {
                dialogOpenRef.current = open;
                if (open) clearCloseTimer();
              }}
            />
          ) : activePanel.kind === "codexCustomEndpointBlocked" ? (
            <CodexCustomEndpointFlyout item={activePanel} environmentId={activeEnvironmentId} />
          ) : (
            <UnavailableFlyout item={activePanel} />
          )}
        </div>
      ) : null}
    </div>
  );
}

const EMPTY_ENVIRONMENTS: readonly FooterLimitEnvironment[] = [];

export function FooterUsageLimits(props: {
  readonly environmentId: EnvironmentId | null;
  readonly environments?: readonly FooterLimitEnvironment[];
  readonly data: FooterLimitsData;
  readonly density: FooterDensity;
  readonly machineLabel: string | null;
}) {
  const { environmentId, environments = EMPTY_ENVIRONMENTS, data, density, machineLabel } = props;
  const t = useT();
  const [pickedEnvironmentId, setPickedEnvironmentId] = useState<EnvironmentId | null>(null);
  const urgent = mostUrgentLimit(data.entries);
  if (data.panels.length === 0) return null;
  const tone = urgent?.severity ?? "ok";
  const labels = limitsLabels(data);
  return (
    <FooterChip
      icon={<GaugeIcon />}
      density={density}
      tone={tone}
      popoverWidth="auto"
      popoverVariant="bare"
      popoverPadding="none"
      ariaLabel={t("Subscription limits")}
      fullLabel={
        data.entries.length > 0 ? (
          data.entries.map((entry, index) => (
            <span key={entry.instanceId}>
              {index === 0 ? "" : " · "}
              <span className={FOOTER_TONE_CLASS[entry.severity]}>
                {entry.label} {entry.remaining}%
              </span>
            </span>
          ))
        ) : (
          <span>{labels.full}</span>
        )
      }
      compactLabel={labels.compact}
    >
      <LimitsPanel
        scopeEnvironmentId={environmentId}
        environments={environments}
        scopeData={data}
        machineLabel={machineLabel}
        pickedEnvironmentId={pickedEnvironmentId}
        onSelectEnvironment={setPickedEnvironmentId}
      />
    </FooterChip>
  );
}
