import {
  accountPlanLabel,
  subscriptionPlanLabel,
} from "@t3tools/client-runtime/fork/subscriptionPlan"; // fork:
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts"; // fork:
import { forecastWindowUsage } from "@t3tools/shared/fork/usageForecast"; // fork:
import {
  CHATGPT_USAGE_URL,
  collectCodexCustomEndpointBlocked, // fork:
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type CodexCustomEndpointBlocked, // fork:
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import { T, Var, useGT, useMessages, plural, part } from "gt-react";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  AlertTriangleIcon,
  AlignLeftIcon, // fork:
  CircleDotIcon, // fork:
  ExternalLinkIcon,
  InfoIcon,
  Link2Icon, // fork:
  TicketIcon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  type ReactNode,
  type RefObject,
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import {
  updateClientSettings, // fork:
  useClientSettings,
  usePrimarySettings,
} from "../../hooks/useSettings";
import { useT } from "../../hooks/useT"; // fork:
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Badge } from "../ui/badge"; // fork:
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group"; // fork:
import { SharedTooltipTrigger } from "../ui/shared-tooltip"; // fork:
import {
  PaceIcon,
  ResetCreditDialog,
  ResetCredits, // fork:
  barColor,
  usePaceMark,
  useResetCredit,
} from "./UsageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatReadAgo, // fork:
  usageWindowLabel, // fork:
  formatDuration,
  formatResetsIn,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";
import { listsAccountUsage } from "@t3tools/client-runtime/fork/antigravityAccounts/usageRows"; // fork:
import { AccountUsageList } from "../../fork/AccountUsageList"; // fork:
import { PlanBadge } from "../../fork/PlanBadge"; // fork:
import { QuotaRing } from "../../fork/QuotaRing"; // fork:
import { EarlyExhaustionCallout, useUsageForecastText } from "../../fork/UsageForecastNote"; // fork:
import { useEnableCodexCustomEndpointLimits } from "../../fork/useEnableCodexCustomEndpointLimits"; // fork:
import {
  setUsageLimitsDisplayStyle,
  useUsageLimitsDisplayStyle,
  type UsageLimitsDisplayStyle,
} from "../../fork/usageLimitsDisplayStore"; // fork:
import {
  poolUsageSummary,
  usageProviderCollapseKey,
} from "@t3tools/client-runtime/fork/usageCollapse/collapse"; // fork:
import { toggleUsageCollapsed, useUsageCollapsed } from "../../fork/usageCollapseStore"; // fork:
import { FoldChevron, FoldSummary } from "../../fork/UsageFold"; // fork:

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Account ${{ initials: accountInitials(email) }}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

// fork: severity-aware meter fill color matching Magpie's low-headroom cues.
function meterFillColor(remaining: number, color: string): string {
  if (remaining < 5) return "var(--destructive)";
  if (remaining < 20) return "var(--warning)";
  return color;
}

// fork: tone bucket shared between QuotaRing and text indicators.
function meterTone(remaining: number): "ok" | "warning" | "danger" {
  if (remaining < 5) return "danger";
  if (remaining < 20) return "warning";
  return "ok";
}

function AccountAvatar({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function SegmentPopover({
  account,
  window,
  reset,
  now,
  redeem,
  onRedeem,
  readAgoMs, // fork:
  paceMeaningful, // fork:
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
  /** fork: how old a remembered reading is; absent for a live one. */
  readonly readAgoMs?: number | null | undefined;
  /** fork: false when the reading is too old for its pace to mean anything. */
  readonly paceMeaningful?: boolean | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const t = useT(); // fork:
  const plan = accountPlanLabel(account); // fork:
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceMeaningful === false ? null : paceRemainingPercent(window, now); // fork:
  const forecast = forecastWindowUsage(window, now, account.limits.checkedAt); // fork:
  const forecastText = useUsageForecastText(forecast, now); // fork:
  const resetsIn = formatResetsIn(window, now, m, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true, m)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} />
          <span className="truncate">
            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
          </span>
          {account.current ? ( // fork:
            <Badge size="sm" variant="secondary">
              {gt({ context: "the account in use" })`Current`}
            </Badge>
          ) : null}
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={gt`Toggle account email visibility`}
            revealTooltip={gt`Click to reveal email`}
            hideTooltip={gt`Click to hide email`}
            className="w-fit"
          />
        ) : null}
      </div>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {plan || account.plan ? ( // fork:
          <Row label={gt({ context: "subscription plan" })`Plan`}>
            {plan ? <PlanBadge plan={plan} /> : account.plan}
          </Row>
        ) : null}
        {where ? (
          <Row
            label={
              account.environments.length > 0
                ? gt`Signed in`
                : gt({ context: "signed in through a source" })`Via`
            }
          >
            {where}
          </Row>
        ) : null}
      </dl>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row
          label={
            showUsed
              ? gt({ context: "consumed usage" })`Used`
              : gt({ context: "remaining usage" })`Left`
          }
        >
          {displayed}%
        </Row>
        {readAgoMs !== null && readAgoMs !== undefined ? ( // fork:
          <Row label={gt({ context: "when the usage was last read" })`Reading`}>
            {formatReadAgo(readAgoMs, m)}
            {paceMeaningful === false ? ` · ${gt`may be out of date`}` : ""}
          </Row>
        ) : null}
        {window.resetsAt ? (
          <Row label={gt({ context: "when the usage window resets" })`Resets`}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
            {resetsIn ? ` · ${resetsIn}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={gt`Even pace`}>
            {showUsed
              ? gt`${{ elapsed: usageLimitDisplayPercent(timeLeft, true) }}% used by now`
              : gt`${{ timeLeft }}% left by now`}
          </Row>
        ) : null}
        {forecastText.dailyBudget ? ( // fork:
          <Row label={t("Daily budget")}>{forecastText.dailyBudget}</Row>
        ) : null}
        {forecastText.summary ? ( // fork:
          <Row label={t("Forecast")}>
            <span
              className={
                forecast?.willRunOutEarly
                  ? forecast.severity === "danger"
                    ? "text-destructive-foreground"
                    : "text-warning-foreground"
                  : undefined
              }
            >
              {forecastText.badge ? `${forecastText.badge} · ` : ""}
              {forecastText.summary}
            </span>
          </Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={gt({ context: "a reset credit restores part of the pool" })`Restores`}>
            {gt`+${{ percent: reset.restoresPercent }}% of pool`}
          </Row>
        ) : null}
      </dl>
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busy || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busy ? gt`Using…` : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every segment on the page shares one popover, so hovering or clicking another
 * segment moves it instead of opening a second one. The payload is the segment
 * it currently describes.
 */
export type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "now" | "onRedeem">; // fork: exported for the account list
export const SegmentPopoverContext = createContext<ReturnType<
  // fork: exported for the account list
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  now,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly now: number;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the segment can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
      />
    </PopoverPopup>
  );
}

// fork: unified single-account window meter supporting both horizontal bar and circular ring styles.
function SingleAccountWindowMeter({
  pool,
  member,
  color,
  now,
  label,
  description,
  redeem,
  style,
  featured = false,
}: {
  readonly pool: LimitPoolWindow;
  readonly member: LimitPoolMember;
  readonly color: string;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly style: UsageLimitsDisplayStyle;
  readonly featured?: boolean;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const gt = useGT();
  const m = useMessages();
  const { account, window } = member;
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const pacePercent = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const [barRef, paceMark] = usePaceMark(pacePercent);
  const accent = normalizeProviderAccentColor(account.accentColor) ?? color;
  const fill = meterFillColor(remaining, accent);
  const tone = meterTone(remaining);
  const reset = pool.resets.find((entry) => entry.member.account.key === account.key);
  const resetsIn = formatResetsIn(window, now, m);
  const resetsAt = window.resetsAt
    ? formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)
    : null;
  const title = label === null ? null : (label ?? usageWindowLabel(pool.label, m));
  const payload: SegmentPayload = { account, window, reset, redeem };
  const toneClass =
    tone === "danger"
      ? "text-destructive-foreground"
      : tone === "warning"
        ? "text-warning-foreground"
        : "text-foreground";
  const ariaLabel = [
    title,
    showUsed ? gt`${{ used: displayed }}% used` : gt`${{ remaining }}% left`,
    resetsIn,
    timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
  ]
    .filter(Boolean)
    .join(", ");

  const resetsAtMs = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const resetDuration =
    window.resetsAt && Number.isFinite(resetsAtMs) && resetsAtMs > now
      ? formatDuration(resetsAtMs - now, m)
      : null;
  const compactResetText =
    resetsAt && resetDuration
      ? `${resetsAt} · ${resetDuration}`
      : (resetsIn ?? (window.usedPercent === 0 ? gt`Not used yet` : ""));
  const forecast = forecastWindowUsage(window, now, account.limits.checkedAt);
  const forecastText = useUsageForecastText(forecast, now);

  if (style === "ring") {
    return (
      <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/50 bg-background/55 p-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <PopoverTrigger
            handle={popover}
            payload={payload}
            openOnHover
            render={
              <button
                type="button"
                aria-label={ariaLabel}
                className="shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <QuotaRing
              percent={displayed}
              color={accent}
              tone={tone}
              size={featured ? "md" : "sm"}
              pacePercent={pacePercent}
              innerSurfaceClassName="bg-card"
            />
          </PopoverTrigger>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
              <span className="min-w-0 truncate font-medium text-foreground">
                {title ?? usageWindowLabel(pool.label, m)}
              </span>
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={() => void updateClientSettings({ usageLimitsShowUsed: !showUsed })}
                    className={cn(
                      "shrink-0 cursor-pointer rounded-sm font-semibold tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      toneClass,
                    )}
                  />
                }
                label={showUsed ? gt`Switch to remaining` : gt`Switch to used`}
              >
                {showUsed ? gt`${{ used: displayed }}% used` : gt`${{ remaining }}% left`}
              </SharedTooltipTrigger>
            </div>
            <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground tabular-nums">
              <span className="min-w-0 truncate">
                {compactResetText}
                {forecastText.dailyBudget ? ` · ${forecastText.dailyBudget}` : ""}
              </span>
              {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
            </div>
          </div>
        </div>
        {forecast?.willRunOutEarly ? (
          <EarlyExhaustionCallout forecast={forecast} now={now} compact />
        ) : null}
        {description ? <p className="text-2xs text-muted-foreground">{description}</p> : null}
      </div>
    );
  }

  return (
    <div className="col-span-full grid grid-cols-subgrid items-center gap-y-1">
      <span className="max-w-32 truncate text-xs text-muted-foreground">
        {title ?? usageWindowLabel(pool.label, m)}
      </span>

      <PopoverTrigger
        handle={popover}
        payload={payload}
        openOnHover
        render={
          <button
            type="button"
            aria-label={ariaLabel}
            className="flex h-5 w-full min-w-16 cursor-pointer items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        <span
          ref={barRef}
          aria-hidden
          className="relative h-1 w-full rounded-full bg-foreground/10"
        >
          <span className="absolute inset-0 overflow-hidden rounded-full" style={paceMark?.gap}>
            {displayed > 0 ? (
              <span
                className="absolute inset-y-0 left-0 min-w-1 rounded-full"
                style={{ width: `${displayed}%`, backgroundColor: fill }}
              />
            ) : null}
          </span>
          {paceMark ? (
            <span
              className="absolute -inset-y-0.5 w-px -translate-x-1/2 rounded-full bg-foreground/75"
              style={paceMark.tick}
            />
          ) : null}
        </span>
      </PopoverTrigger>

      <SharedTooltipTrigger
        render={
          <button
            type="button"
            onClick={() => void updateClientSettings({ usageLimitsShowUsed: !showUsed })}
            className={cn(
              "shrink-0 cursor-pointer rounded-sm text-end text-xs font-semibold tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              toneClass,
            )}
          />
        }
        label={showUsed ? gt`Switch to remaining` : gt`Switch to used`}
      >
        {displayed}%
      </SharedTooltipTrigger>

      <span className="flex items-center justify-end gap-1.5 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
        {compactResetText ? <span>{compactResetText}</span> : null}
        {forecastText.dailyBudget ? (
          <span
            className={cn(
              forecast?.willRunOutEarly
                ? cn(
                    "font-medium",
                    forecast.severity === "danger"
                      ? "text-destructive-foreground"
                      : "text-warning-foreground",
                  )
                : "text-muted-foreground",
            )}
          >
            {forecastText.dailyBudget}
          </span>
        ) : null}
        {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
      </span>

      {forecast?.willRunOutEarly ? (
        <EarlyExhaustionCallout forecast={forecast} now={now} className="col-span-full pb-0.5" />
      ) : null}

      {description ? (
        <p className="col-span-full text-2xs text-muted-foreground">{description}</p>
      ) : null}
    </div>
  );
}

// fork: wraps SingleAccountWindowMeter with reset-credit confirmation dialog when redeemable.
function SingleAccountWindowItem({
  pool,
  member,
  color,
  now,
  label,
  description,
  style,
  featured = false,
}: {
  readonly pool: LimitPoolWindow;
  readonly member: LimitPoolMember;
  readonly color: string;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
  readonly style: UsageLimitsDisplayStyle;
  readonly featured?: boolean;
}) {
  const redeemAt = member.account.redeem;
  if (!redeemAt) {
    return (
      <SingleAccountWindowMeter
        pool={pool}
        member={member}
        color={color}
        now={now}
        label={label}
        description={description}
        redeem={null}
        style={style}
        featured={featured}
      />
    );
  }
  return (
    <RedeemableSingleAccountWindowMeter
      redeemAt={redeemAt}
      pool={pool}
      member={member}
      color={color}
      now={now}
      label={label}
      description={description}
      style={style}
      featured={featured}
    />
  );
}

function RedeemableSingleAccountWindowMeter({
  redeemAt,
  ...props
}: Omit<Parameters<typeof SingleAccountWindowMeter>[0], "redeem"> & {
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  return (
    <>
      <SingleAccountWindowMeter {...props} redeem={redeem} />
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
    </>
  );
}

// fork: calm divider-separated reset-credits footer inside account cards (no box-in-box).
function AccountResetCreditsFooter({
  account,
  now,
}: {
  readonly account: LimitAccount;
  readonly now: number;
}) {
  const m = useMessages();
  const credits = account.limits.resetCredits;
  if (!credits || credits.availableCount === 0) return null;
  if (account.redeem) {
    return (
      <div className="group flex items-center gap-2 border-t border-border/50 pt-2">
        <TicketIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <ResetCredits
            environmentId={account.redeem.environmentId}
            input={account.redeem.input}
            credits={credits}
            now={now}
            revealActionOnHover
          />
        </div>
      </div>
    );
  }
  const summary = resetCreditChoices(
    credits,
    { instanceId: ProviderInstanceId.make(account.key) },
    now,
    false,
    m,
  )[0]?.summary;
  if (!summary) return null;
  return (
    <div className="flex items-center gap-2 border-t border-border/50 pt-2 text-xs text-muted-foreground tabular-nums">
      <TicketIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate">{summary}</span>
    </div>
  );
}

// fork: unified Magpie multi-account view for non-Antigravity pools (replaces old thick segment bars).
function MultiAccountPoolView({
  pool,
  windows,
  color,
  now,
  style,
}: {
  readonly pool: LimitPool;
  readonly windows: readonly LimitPoolWindow[];
  readonly color: string;
  readonly now: number;
  readonly style: UsageLimitsDisplayStyle;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const count = pool.accounts.length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2.5 rounded-lg border border-border/50 bg-muted/35 p-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-foreground">
            {gt({ context: "usage pooled over every saved account" })`All accounts`}
          </span>
          <span className="text-2xs text-muted-foreground tabular-nums">
            {gt`${plural({ count }, { one: part`${{ count }} account`, other: part`${{ count }} accounts` })}`}
          </span>
        </div>
        <div
          className={cn(
            style === "ring"
              ? cn(
                  "grid gap-2.5",
                  windows.length === 1 ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2",
                )
              : "grid grid-cols-[minmax(0,auto)_minmax(5rem,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5",
          )}
        >
          {windows.map((window) => {
            const details =
              pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
            const title =
              details?.label === null
                ? null
                : (details?.label ?? usageWindowLabel(window.label, m));
            const nextRefill = window.resets.find(
              (reset) => reset.at > now && reset.restoresPercent > 0,
            );
            const displayed = usageLimitDisplayPercent(window.remainingPercent, showUsed);
            const tone = meterTone(window.remainingPercent);
            const fill = meterFillColor(window.remainingPercent, color);
            if (style === "ring") {
              return (
                <div
                  key={`${window.kind}:${window.id}`}
                  className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border/40 bg-background/55 px-2.5 py-2"
                >
                  <QuotaRing
                    percent={displayed}
                    color={color}
                    tone={tone}
                    size="sm"
                    innerSurfaceClassName="bg-card"
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5 text-xs">
                      <span className="min-w-0 truncate font-medium text-foreground">
                        {title ?? usageWindowLabel(window.label, m)}
                      </span>
                      {window.pace ? <PaceIcon pace={window.pace} /> : null}
                    </div>
                    {nextRefill ? (
                      <span className="truncate text-2xs text-muted-foreground tabular-nums">
                        <T context="usage limit refill">
                          <span className="font-medium text-foreground">
                            ↻ +<Var>{nextRefill.restoresPercent}</Var>%
                          </span>{" "}
                          in <Var>{formatDuration(nextRefill.at - now, m)}</Var>
                        </T>
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            }
            return (
              <div
                key={`${window.kind}:${window.id}`}
                className="col-span-full grid grid-cols-subgrid items-center"
              >
                <span className="max-w-32 truncate text-xs text-muted-foreground">
                  {title ?? usageWindowLabel(window.label, m)}
                </span>
                <div className="relative h-1 w-full overflow-hidden rounded-full bg-foreground/10">
                  {displayed > 0 ? (
                    <div
                      className="absolute inset-y-0 left-0 min-w-1 rounded-full"
                      style={{ width: `${displayed}%`, backgroundColor: fill }}
                    />
                  ) : null}
                </div>
                <span className="shrink-0 text-end text-xs font-semibold text-foreground tabular-nums">
                  {displayed}%
                </span>
                <span className="flex items-center justify-end gap-1.5 text-2xs whitespace-nowrap text-muted-foreground tabular-nums">
                  {nextRefill ? (
                    <span>
                      <T context="usage limit refill">
                        <span className="font-medium text-foreground">
                          ↻ +<Var>{nextRefill.restoresPercent}</Var>%
                        </span>{" "}
                        in <Var>{formatDuration(nextRefill.at - now, m)}</Var>
                      </T>
                    </span>
                  ) : null}
                  {window.pace ? <PaceIcon pace={window.pace} /> : null}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
        {pool.accounts.map((account) => {
          const accountPlan = accountPlanLabel(account);
          const where =
            account.environments.length > 0
              ? account.environments.map((environment) => environment.label).join(", ")
              : account.sourceLabel;
          const accountCredits = account.limits.resetCredits?.availableCount ?? 0;
          const accent = normalizeProviderAccentColor(account.accentColor) ?? color;
          const accountWindows = windows.map((window) => ({
            window,
            member: window.members.find((entry) => entry.account.key === account.key) ?? null,
          }));
          return (
            <div
              key={account.key}
              className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border/50 bg-background/65 p-3"
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <AccountAvatar account={account} className="size-5" />
                  <div className="flex min-w-0 flex-col">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-foreground">
                        {account.email ??
                          account.displayName ??
                          providerClients.get(account.driver)?.label ??
                          account.driver}
                      </span>
                      <PlanBadge plan={accountPlan} />
                    </div>
                    {where ? (
                      <span className="truncate text-2xs text-muted-foreground">{where}</span>
                    ) : null}
                  </div>
                </div>
                {accountCredits > 0 ? (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-muted/60 px-1.5 py-0.5 text-2xs font-medium text-foreground tabular-nums">
                    <TicketIcon className="size-3" aria-hidden />
                    {accountCredits}
                  </span>
                ) : null}
              </div>

              <div
                className={cn(
                  style === "ring"
                    ? cn(
                        "grid gap-2",
                        accountWindows.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1",
                      )
                    : "grid grid-cols-[minmax(0,auto)_minmax(4.5rem,1fr)_auto_auto] items-center gap-x-2.5 gap-y-1.5",
                )}
              >
                {accountWindows.map(({ window, member }) => {
                  const details =
                    pool.driver === "cursor"
                      ? cursorUsageWindowDetails(window.id, pool, m)
                      : undefined;
                  if (member) {
                    return (
                      <SingleAccountWindowItem
                        key={`${window.kind}:${window.id}`}
                        pool={window}
                        member={member}
                        color={accent}
                        now={now}
                        label={details?.label}
                        description={details?.description}
                        style={style}
                      />
                    );
                  }
                  if (window.kind === "monthly" && account.limits.zeroSpendCap) {
                    return (
                      <div
                        key={`${window.kind}:${window.id}`}
                        className="col-span-full flex items-center justify-between gap-2 rounded-md border border-dashed border-border/70 px-2.5 py-1.5 text-xs text-muted-foreground"
                      >
                        <span className="truncate">
                          {details?.label ?? usageWindowLabel(window.label, m)}
                        </span>
                        <span className="shrink-0 font-medium">{gt`$0 cap`}</span>
                      </div>
                    );
                  }
                  return null;
                })}
              </div>

              <AccountResetCreditsFooter account={account} now={now} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      T3 Extend cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a
      Codex CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/** A provider that already has limit bars keeps its external usage note behind an info button. */
function ExternalUsageInfo({ link }: { readonly link: ExternalUsageLink }) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<Button size="icon-micro" variant="ghost-muted" aria-label={link.label} />}
      >
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        width="md"
        padding="compact"
        aria-label={link.label}
      >
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <p className="text-foreground">
            <ExternalUsageMessage link={link} />
          </p>
          <p className="break-words text-muted-foreground">{link.accounts.join(", ")}</p>
          <span className="-ms-2">
            <ManageUsageButton link={link} />
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

// fork: actionable Magpie card when Codex has a ChatGPT login behind a custom endpoint.
function CodexCustomEndpointCard({
  item,
  showEnvironment,
}: {
  readonly item: CodexCustomEndpointBlocked;
  readonly showEnvironment: boolean;
}) {
  const gt = useGT();
  const plan = subscriptionPlanLabel(item.plan);
  const { canManage, isEnabling, enable } = useEnableCodexCustomEndpointLimits(item.environmentId);
  const enabling = isEnabling(item.environmentId, item.instanceId);

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card/55 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <ProviderInstanceIcon
            driverKind={ProviderDriverKind.make("codex")}
            displayName={item.displayName}
            indicatorBackground="var(--card)"
            className="size-6"
            iconClassName="size-4 text-foreground/85"
          />
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <h2 className="truncate text-sm font-medium text-foreground">{item.displayName}</h2>
              <PlanBadge plan={plan} />
              {showEnvironment ? (
                <span className="truncate text-2xs text-muted-foreground">
                  {item.environmentLabel}
                </span>
              ) : null}
            </div>
            {item.email ? (
              <span className="truncate text-xs text-muted-foreground">{item.email}</span>
            ) : null}
          </div>
        </div>
        <Badge size="sm" variant="warning">
          {gt`Custom endpoint`}
        </Badge>
      </div>

      {item.endpoint ? (
        <div className="flex items-center gap-1.5 rounded-lg border border-border/50 bg-muted/30 px-2.5 py-1.5 text-xs text-muted-foreground">
          <Link2Icon className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate font-mono">{item.endpoint}</span>
        </div>
      ) : null}

      <p className="text-xs leading-relaxed text-muted-foreground">
        <T>
          Codex is using a custom endpoint, so subscription limits are hidden by default. Enable
          reading to fetch your signed-in ChatGPT account's limits through Codex CLI.
        </T>
      </p>

      <div className="mt-auto flex justify-end">
        <Button
          size="xs"
          disabled={!canManage || enabling}
          onClick={() => void enable(item.environmentId, item.instanceId)}
        >
          {enabling ? gt`Enabling…` : gt`Enable subscription limits`}
        </Button>
      </div>
    </section>
  );
}

function PoolSection({
  pool,
  now,
  links,
  style,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly links: readonly ExternalUsageLink[];
  readonly style: UsageLimitsDisplayStyle;
}) {
  const color = barColor(pool.driver);
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const windows = displayLimitWindows(pool);
  const m = useMessages();
  const gt = useGT(); // fork:
  const listed = listsAccountUsage(pool); // fork:
  const singleAccount = pool.accounts.length === 1 ? pool.accounts[0] : undefined; // fork:
  const multiAccount = pool.accounts.length > 1; // fork:
  const collapseKey = usageProviderCollapseKey(pool.driver); // fork:
  const collapsed = useUsageCollapsed(collapseKey); // fork:
  const contentId = useId(); // fork:
  const plan = singleAccount && accountPlanLabel(singleAccount); // fork:
  const creditCount = singleAccount?.limits.resetCredits?.availableCount ?? 0; // fork:

  return (
    <section
      className={cn(
        "@container/usage flex min-w-0 flex-col gap-3.5 rounded-xl border border-border/60 bg-card/55 p-4",
        multiAccount && "lg:col-span-2",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-foreground">
          {/* fork: the name, icon and count are one button that folds the block */}
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-controls={contentId}
            onClick={() => toggleUsageCollapsed(collapseKey)}
            className="-mx-1.5 flex shrink-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-0.5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <FoldChevron open={!collapsed} />
            <ProviderInstanceIcon
              driverKind={pool.driver}
              displayName={label}
              indicatorBackground="var(--card)"
              className="size-5"
              iconClassName="size-4 text-foreground/85"
            />
            <span>{label}</span>
            {multiAccount ? (
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {gt`${plural({ count: pool.accounts.length }, { one: part`${{ count: pool.accounts.length }} account`, other: part`${{ count: pool.accounts.length }} accounts` })}`}
              </span>
            ) : null}
          </button>
          {singleAccount ? ( // fork:
            <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-normal text-muted-foreground">
              <PlanBadge plan={plan} />
              {singleAccount.snapshot ? (
                <span className="shrink-0 tabular-nums">
                  {formatReadAgo(Math.max(0, now - Date.parse(singleAccount.limits.checkedAt)), m)}
                </span>
              ) : null}
              {creditCount > 0 ? (
                <span className="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-muted/60 px-1.5 py-0.5 text-2xs font-medium text-foreground tabular-nums">
                  <TicketIcon className="size-3" aria-hidden />
                  {creditCount}
                </span>
              ) : null}
            </span>
          ) : null}
          {collapsed ? <FoldSummary summary={poolUsageSummary(pool)} /> : null}
          {links.map((link) => (
            <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />
          ))}
        </h2>
      </div>

      <div id={contentId} className={collapsed ? "hidden" : "flex flex-col gap-3"}>
        {collapsed ? null : listed ? (
          /* fork: several Antigravity accounts render as Magpie nested account cards */
          <AccountUsageList pool={pool} color={color} now={now} />
        ) : singleAccount ? (
          /* fork: single-account providers use Magpie recessed account card with hairline bars / slim rings */
          <div className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-border/50 bg-background/65 px-3.5 py-2.5">
            {singleAccount.email ? (
              <div className="flex min-w-0 items-center gap-1.5">
                <AccountChip email={singleAccount.email} />
                <span className="min-w-0 truncate text-xs font-medium text-foreground">
                  {singleAccount.email}
                </span>
                {pool.driver === "antigravity" ? (
                  <Badge size="sm" variant="secondary">
                    {gt({ context: "the account in use" })`Current`}
                  </Badge>
                ) : null}
              </div>
            ) : null}
            <div
              className={cn(
                style === "ring"
                  ? cn(
                      "grid gap-2.5",
                      windows.length === 1 ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-2",
                    )
                  : "grid grid-cols-[minmax(0,auto)_minmax(5rem,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5",
              )}
            >
              {windows.map((window) => {
                const member = window.members[0];
                if (!member) return null;
                const details =
                  pool.driver === "cursor"
                    ? cursorUsageWindowDetails(window.id, pool, m)
                    : undefined;
                return (
                  <SingleAccountWindowItem
                    key={`${window.kind}:${window.id}`}
                    pool={window}
                    member={member}
                    color={color}
                    now={now}
                    label={details?.label}
                    description={details?.description}
                    style={style}
                    featured={windows.length === 1}
                  />
                );
              })}
            </div>
            <AccountResetCreditsFooter account={singleAccount} now={now} />
          </div>
        ) : (
          /* fork: multi-account non-Antigravity pools share the same unified nested card layout */
          <MultiAccountPoolView
            pool={pool}
            windows={windows}
            color={color}
            now={now}
            style={style}
          />
        )}
      </div>
    </section>
  );
}

export function UsageLimitsPooled({
  presentations,
  now,
}: {
  readonly presentations: Parameters<typeof collectLimitAccounts>[0];
  readonly now: number;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const style = useUsageLimitsDisplayStyle(); // fork:
  const gt = useGT();
  const m = useMessages();
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const codexBlocked = collectCodexCustomEndpointBlocked(presentations); // fork:
  const quotaSources = collectHttpQuotaSources(presentations);
  const notices = collectLimitNotices(presentations, m);
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const unplacedLinks = externalLinks.filter(
    (link) => !pools.some((pool) => pool.driver === link.driver),
  );
  const hasAnyContent =
    pools.length > 0 ||
    codexBlocked.length > 0 ||
    notices.length > 0 ||
    externalLinks.length > 0 ||
    quotaSources.length > 0;

  return (
    <div className="flex flex-col gap-5">
      {!hasAnyContent ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}

      {pools.length > 0 || quotaSources.length > 0 ? ( // fork: quick Ring/Bar + Left/Used switchers on Limits view
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {gt`${plural(
              { count: pools.length + quotaSources.length },
              {
                one: part`${{ count: pools.length + quotaSources.length }} provider reporting limits`,
                other: part`${{ count: pools.length + quotaSources.length }} providers reporting limits`,
              },
            )}`}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              aria-label={gt`Usage display style`}
              variant="segmented"
              value={[style]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "ring" || value === "bar") {
                  setUsageLimitsDisplayStyle(value);
                }
              }}
            >
              <Toggle value="ring">
                <CircleDotIcon className="size-3.5" aria-hidden />
                {gt({ context: "circular ring chart style" })`Rings`}
              </Toggle>
              <Toggle value="bar">
                <AlignLeftIcon className="size-3.5" aria-hidden />
                {gt({ context: "horizontal progress bar style" })`Bars`}
              </Toggle>
            </ToggleGroup>
            <ToggleGroup
              aria-label={gt`Usage display mode`}
              variant="segmented"
              value={[showUsed ? "used" : "left"]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "left" || value === "used") {
                  void updateClientSettings({ usageLimitsShowUsed: value === "used" });
                }
              }}
            >
              <Toggle value="left">{gt({ context: "remaining usage" })`Left`}</Toggle>
              <Toggle value="used">{gt({ context: "consumed usage" })`Used`}</Toggle>
            </ToggleGroup>
          </div>
        </div>
      ) : null}

      <SegmentPopoverContext value={segmentPopover}>
        {pools.length > 0 || codexBlocked.length > 0 ? (
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            {pools.map((pool) => (
              <Fragment key={pool.driver}>
                <PoolSection
                  pool={pool}
                  now={now}
                  links={externalLinks.filter((link) => link.driver === pool.driver)}
                  style={style}
                />
              </Fragment>
            ))}
            {codexBlocked.map((item) => (
              <CodexCustomEndpointCard
                key={`${item.environmentId}:${item.instanceId}`}
                item={item}
                showEnvironment={presentations.size > 1}
              />
            ))}
          </div>
        ) : null}
      </SegmentPopoverContext>

      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              now={now}
            />
          ) : null
        }
      </Popover>

      {quotaSources.map((source) => (
        <section
          key={source.key}
          className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/55 p-4"
        >
          <h2 className="text-sm font-medium text-foreground">{source.label}</h2>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {source.quotaAccounts?.map((account) => (
              <div
                key={account.id}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/50 bg-background/65 p-3"
              >
                <h3 className="truncate text-xs font-medium text-foreground">{account.label}</h3>
                <div
                  className={cn(
                    style === "ring"
                      ? cn(
                          "grid gap-2",
                          account.windows.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1",
                        )
                      : "grid grid-cols-[minmax(0,auto)_minmax(4.5rem,1fr)_auto_auto] items-center gap-x-2.5 gap-y-1.5",
                  )}
                >
                  {account.windows.map((window) => {
                    const remaining = remainingPercent(window);
                    const displayed = usageLimitDisplayPercent(remaining, showUsed);
                    const tone = meterTone(remaining);
                    const fill = meterFillColor(remaining, "var(--primary)");
                    const reset = formatResetsIn(window, now, m);
                    const windowTitle = usageWindowLabel(window.label, m);
                    if (style === "ring") {
                      return (
                        <div
                          key={window.id}
                          className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border/40 bg-muted/20 px-2.5 py-2"
                        >
                          <QuotaRing
                            percent={displayed}
                            color="var(--primary)"
                            tone={tone}
                            size="sm"
                            innerSurfaceClassName="bg-card"
                          />
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {windowTitle}
                            </span>
                            {reset ? (
                              <span className="truncate text-2xs text-muted-foreground tabular-nums">
                                {reset}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={window.id}
                        className="col-span-full grid grid-cols-subgrid items-center"
                      >
                        <span className="max-w-32 truncate text-xs text-muted-foreground">
                          {windowTitle}
                        </span>
                        <div className="relative h-1 w-full overflow-hidden rounded-full bg-foreground/10">
                          {displayed > 0 ? (
                            <div
                              className="absolute inset-y-0 left-0 min-w-1 rounded-full"
                              style={{ width: `${displayed}%`, backgroundColor: fill }}
                            />
                          ) : null}
                        </div>
                        <span className="shrink-0 text-end text-xs font-semibold text-foreground tabular-nums">
                          {displayed}%
                        </span>
                        <span className="max-w-28 truncate text-end text-2xs text-muted-foreground tabular-nums">
                          {reset ?? ""}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
      {unplacedLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/55 p-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}
