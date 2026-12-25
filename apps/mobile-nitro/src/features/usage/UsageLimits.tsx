import {
  accountUsageRows,
  mobileUsageAccountName,
  usageEmailInitials,
  usageAccountHue,
  usageBarColor,
  paceIsMeaningful,
} from "@t3tools/client-runtime/fork/antigravityAccounts/usageRows"; // fork:
import {
  accountPlanLabel,
  subscriptionPlanLabel,
} from "@t3tools/client-runtime/fork/subscriptionPlan"; // fork:
import { PlanBadge } from "../../fork/PlanBadge.tsx"; // fork:
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime"; // fork:
import {
  AuthProvidersManageScope, // fork:
  type EnvironmentId,
  withCodexReadLimitsThroughCustomEndpoint, // fork:
} from "@t3tools/contracts";
import {
  collectCodexCustomEndpointBlocked, // fork:
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type CodexCustomEndpointBlocked, // fork:
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  usageWindowLabel, // fork:
} from "@t3tools/shared/usageLimitsCopy";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { memo, type ReactNode, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { UsageRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts"; // fork:
import { Button } from "../../ui/Button.tsx"; // fork:
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { OpenLink } from "../../ui/OpenLink.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ProviderIcon } from "../modelPicker/ProviderIcon.tsx";
import { paceTickFraction, refillLabel, resetLabels } from "./limitLabels.ts";
import { useProviderColors } from "./usageColors.ts";
import { usageProviderKind } from "./usageProviders.ts";
import {
  environmentIdsKey,
  limitsAutoRefreshSetAtom,
  limitsRefreshFailuresAtom,
  refreshEnvironmentLimits,
} from "./usageLimitsRefresh.ts";

const PACE_LABEL = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
} as const;

const IDLE_ATOM = Atom.make(undefined);

/** Epoch ms floored to the minute, advancing each wall-clock minute. */
export function useNowMinuteMs(): number {
  const minute = useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot);
  return Date.parse(`${minute}:00Z`);
}

export function selectPresentations<Value>(
  presentations: ReadonlyMap<EnvironmentId, Value>,
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
): ReadonlyMap<EnvironmentId, Value> {
  return selectedEnvironmentIds === null
    ? presentations
    : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
}

/** While `active`, refreshes the selected environments' limits on a throttle; `refresh` forces it. */
export function useRefreshLimits(
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
  active: boolean,
) {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const now = useNowMinuteMs();
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const selected = [...selectPresentations(presentations, selectedEnvironmentIds)];
  const connectedIds = selected
    .filter(([, presentation]) => presentation.connection.phase === "connected")
    .map(([environmentId]) => environmentId);
  const connectedKey = environmentIdsKey(connectedIds);
  useAtomMount(active && connectedKey !== "" ? limitsAutoRefreshSetAtom(connectedKey) : IDLE_ATOM);
  const failedIds = new Set(
    useAtomValue(limitsRefreshFailuresAtom(environmentIdsKey(selected.map(([id]) => id)))),
  );
  const failedLabels = selected
    .filter(([environmentId]) => failedIds.has(environmentId))
    .map(([, presentation]) => presentation.entry.target.label);

  const refresh = async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    await Promise.all(
      connectedIds.map((environmentId) => refreshEnvironmentLimits(appAtomRegistry, environmentId)),
    ).finally(() => {
      refreshingRef.current = false;
      setRefreshing(false);
    });
  };
  return { now, refreshing, failedLabels, refresh };
}

function AccountChip(props: { readonly email: string }) {
  const hue = usageAccountHue(props.email);
  return (
    <View
      layout={{ width: 20, height: 20, justifyContent: "center", alignItems: "center" }}
      style={{ background: `hsl(${hue}, 45%, 82%)`, cornerRadius: 10 }}
    >
      <Text fontSize={9} fontWeight="bold" color={`hsl(${hue}, 45%, 28%)`}>
        {usageEmailInitials(props.email)}
      </Text>
    </View>
  );
}

const FILL = { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 } as const;

/** Where the window would be at an even burn rate, with a card-colored gap so it reads on any fill. */
function PaceTick(props: { readonly timeLeft: number | null }) {
  const theme = useTheme();
  const fraction = paceTickFraction(props.timeLeft);
  if (fraction === null) return null;
  return (
    <View layout={{ ...FILL, flexDirection: "row" }} isUserInteractionEnabled={false}>
      {fraction > 0 ? <View layout={{ flex: fraction }} /> : null}
      <View layout={{ width: 4, alignItems: "center" }} style={{ background: theme.groupedCard }}>
        <View
          layout={{ width: 2, flex: 1 }}
          style={{ background: theme.foreground, cornerRadius: 1 }}
        />
      </View>
      {fraction < 1 ? <View layout={{ flex: 1 - fraction }} /> : null}
    </View>
  );
}

function CreditCount(props: { readonly account: LimitAccount }) {
  const theme = useTheme();
  const credits = props.account.limits.resetCredits?.availableCount ?? 0;
  if (!credits) return null;
  return (
    <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name="ticket" size={13} color={theme.foreground} />
      <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
        {String(credits)}
      </Text>
    </View>
  );
}

// fork: one thin meter per window. Its press target is the full row.
function UsageBar(props: {
  readonly remaining: number;
  readonly showUsed: boolean;
  readonly color: string;
  readonly refill: number;
  readonly pace: number | null;
}) {
  const theme = useTheme();
  const { remaining, showUsed, color, pace } = props;
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const refill = Math.min(100 - remaining, props.refill);
  return (
    <View layout={{ flex: 1, height: 4, overflow: "hidden" }} style={{ cornerRadius: 2 }}>
      <View layout={FILL} style={{ background: theme.foreground, opacity: 0.1 }} />
      {displayed > 0 ? (
        <View layout={{ ...FILL, flexDirection: "row" }}>
          <View
            layout={{ flex: displayed }}
            style={{
              background: usageBarColor(remaining, color),
              cornerRadius: 2,
            }}
          />
          {displayed < 100 ? <View layout={{ flex: 100 - displayed }} /> : null}
        </View>
      ) : null}
      {refill > 0 ? (
        <View layout={{ ...FILL, flexDirection: "row" }}>
          <View layout={{ flex: (showUsed ? displayed : 100) - refill }} />
          <View layout={{ flex: refill }} style={{ background: color, opacity: 0.2 }} />
          {showUsed && remaining > 0 ? <View layout={{ flex: remaining }} /> : null}
        </View>
      ) : null}
      <PaceTick timeLeft={pace === null ? null : usageLimitDisplayPercent(pace, showUsed)} />
    </View>
  );
}

function PoolWindowRow(props: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly label?: string | null;
  readonly heading?: ReactNode;
  readonly description?: string;
}) {
  const { pool, now } = props;
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<UsageRoutes>>();
  const single = pool.columns.length === 1 ? pool.members[0] : undefined;
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const refill = nextRefill
    ? refillLabel(nextRefill.member.window, now, nextRefill.restoresPercent, m)
    : null;
  const resetDetail = refill ?? (single && resetLabels(single.window, now, m)?.full);
  const bar = (
    <UsageBar
      remaining={pool.remainingPercent}
      color={normalizeProviderAccentColor(single?.account.accentColor) ?? props.color}
      showUsed={showUsed}
      refill={single?.window.resetsAt ? single.refillPercent : 0}
      pace={
        single && paceIsMeaningful(single.account, now)
          ? paceRemainingPercent(single.window, now)
          : null
      }
    />
  );
  const summary = (
    <View layout={{ gap: 3 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {props.heading ?? (
          <Text
            fontSize={single ? 14 : 12}
            color={single ? theme.foreground : theme.secondary}
            layout={single ? { flex: 1 } : { width: 64 }}
            numberOfLines={1}
          >
            {props.label ?? usageWindowLabel(pool, m)}
          </Text>
        )}
        {single ? null : bar}
        <Text fontSize={single ? 14 : 12} fontWeight="medium" color={theme.foreground}>
          {showUsed
            ? m(msg`${{ used: usageLimitDisplayPercent(pool.remainingPercent, true) }}% used`)
            : m(msg`${{ remaining: pool.remainingPercent }}% left`)}
        </Text>
        {single ? <Icon name="chevron.right" size={12} color={theme.tertiary} /> : null}
      </View>
      {props.description ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {props.description}
        </Text>
      ) : null}
      {single ? <View layout={{ flexDirection: "row" }}>{bar}</View> : null}
      {resetDetail || pool.pace ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {refill === null ? null : (
            <Icon name="arrow.clockwise" size={12} color={theme.secondary} />
          )}
          <Text fontSize={12} color={theme.secondary} layout={{ flex: 1 }} numberOfLines={0}>
            {resetDetail ?? ""}
          </Text>
          {pool.pace ? (
            <Text fontSize={12} color={theme.secondary}>
              {m(PACE_LABEL[pool.pace])}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
  if (!single) return summary;
  return (
    <Pressable
      onPress={() =>
        navigation.push("UsageAccount", {
          accountKey: single.account.key,
          windowId: pool.id,
          windowKind: pool.kind,
          environmentIds: props.environmentIds,
        })
      }
      layout={{ minHeight: 44 }}
    >
      {summary}
    </Pressable>
  );
}

const CARD_SLOT_LAYOUT = { paddingTop: 12 } as const;
const EMPTY_PRESENTATIONS_ATOM = Atom.make<
  Atom.Type<typeof environmentPresentations.presentationsWithProvidersAtom>
>(new Map());

const LimitPoolCard = memo(function LimitPoolCard(props: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
}) {
  const { pool, now, environmentIds } = props;
  const theme = useTheme();
  const colors = useProviderColors();
  const m = useMessages();
  const single = pool.accounts.length === 1 ? pool.accounts[0] : undefined;
  const label = providerClients.get(pool.driver)?.label ?? pool.driver;
  const heading = (
    <View layout={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 8 }}>
      <ProviderIcon driver={pool.driver} size={20} />
      <View layout={{ flex: 1, gap: 2 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text
            fontSize={16}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={2}
            layout={{ flexShrink: 1 }}
          >
            {label}
          </Text>
          <PlanBadge plan={single && accountPlanLabel(single)} />
        </View>
        {single?.displayName && single.displayName !== label ? (
          <Text fontSize={13} color={theme.secondary} numberOfLines={1}>
            {single.displayName}
          </Text>
        ) : null}
      </View>
      {single?.email ? <AccountChip email={single.email} /> : null}
      {single ? <CreditCount account={single} /> : null}
    </View>
  );
  const { windows, rows: accounts } = accountUsageRows(pool, now);
  const rows = windows.map((window) => ({
    window,
    details: pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined,
  }));
  const inlineHeading = single && rows.length === 1 && rows[0]?.details?.label === null;
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
  const navigation = useNavigation<StackNavigationProp<UsageRoutes>>();
  const color = colors[usageProviderKind(pool.driver) ?? "codex"];
  return (
    <View layout={CARD_SLOT_LAYOUT}>
      <View
        layout={{ gap: single ? 10 : 0, paddingHorizontal: 16, paddingVertical: 12 }}
        style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
      >
        {inlineHeading ? null : <View layout={{ flexDirection: "row" }}>{heading}</View>}
        <View
          layout={
            single
              ? { gap: 10 }
              : { gap: 6, paddingHorizontal: 12, paddingVertical: 8, marginTop: 8 }
          }
          style={single ? {} : { background: theme.subtle, cornerRadius: 12 }}
        >
          {single ? null : (
            <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
              {m(msg({ context: "usage pooled over every saved account" })`All accounts`)}
            </Text>
          )}
          {rows.map(({ window, details }) => (
            <PoolWindowRow
              key={`${window.kind}:${window.id}`}
              pool={window}
              color={color}
              now={now}
              environmentIds={environmentIds}
              heading={inlineHeading ? heading : null}
              label={details?.label}
              description={details?.description}
            />
          ))}
        </View>
        {single
          ? null
          : accounts.map(({ account, cells, position, paceMeaningful }) => {
              const first = cells.findIndex((cell) => cell !== null);
              const accountHeading = (
                <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {account.email ? <AccountChip email={account.email} /> : null}
                  <View
                    layout={{
                      flex: 1,
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      columnGap: 6,
                      rowGap: 4,
                    }}
                  >
                    <Text
                      fontSize={14}
                      fontWeight="medium"
                      color={theme.foreground}
                      numberOfLines={1}
                      layout={{ flexShrink: 1 }}
                    >
                      {mobileUsageAccountName(account) ??
                        `${m(msg({ context: "fallback account name" })`Account`)} ${position}`}
                    </Text>
                    <PlanBadge plan={accountPlanLabel(account)} />
                  </View>
                  <CreditCount account={account} />
                </View>
              );
              return (
                <View key={account.key}>
                  <View layout={{ height: 1 }} style={{ background: theme.separator }} />
                  {first < 0 ? accountHeading : null}
                  {rows.map(({ window, details }, index) => {
                    const member = cells[index];
                    if (!member) return null;
                    const remaining = remainingPercent(member.window);
                    const reset = resetLabels(member.window, now, m);
                    return (
                      <Pressable
                        key={`${window.kind}:${window.id}`}
                        onPress={() =>
                          navigation.push("UsageAccount", {
                            accountKey: account.key,
                            windowId: window.id,
                            windowKind: window.kind,
                            environmentIds,
                          })
                        }
                        layout={{
                          minHeight: 44,
                          justifyContent: "center",
                          gap: 2,
                          paddingTop: index === first ? 6 : 0,
                          paddingBottom:
                            index === first && cells.some((cell, other) => cell && other !== first)
                              ? 0
                              : 5,
                        }}
                      >
                        {index === first ? accountHeading : null}
                        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Text
                            fontSize={12}
                            color={theme.secondary}
                            numberOfLines={1}
                            layout={{ width: 64 }}
                          >
                            {details?.label ?? usageWindowLabel(member.window, m)}
                          </Text>
                          <UsageBar
                            remaining={remaining}
                            showUsed={showUsed}
                            color={normalizeProviderAccentColor(account.accentColor) ?? color}
                            refill={member.window.resetsAt ? member.refillPercent : 0}
                            pace={paceMeaningful ? paceRemainingPercent(member.window, now) : null}
                          />
                          <Text
                            fontSize={12}
                            fontWeight="medium"
                            color={theme.foreground}
                            textAlign="end"
                            layout={{ width: 36 }}
                          >{`${usageLimitDisplayPercent(remaining, showUsed)}%`}</Text>
                          {reset ? (
                            <View
                              layout={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 4,
                                width: 92,
                                justifyContent: "flex-end",
                                flexShrink: 1,
                              }}
                            >
                              <Icon name="arrow.clockwise" size={11} color={theme.secondary} />
                              <Text
                                fontSize={12}
                                numberOfLines={2}
                                textAlign="end"
                                color={theme.secondary}
                                layout={{ flexShrink: 1 }}
                              >
                                {reset.compact}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              );
            })}
      </View>
    </View>
  );
});

const QuotaSourceCard = memo(function QuotaSourceCard(props: {
  readonly source: ReturnType<typeof collectHttpQuotaSources>[number];
  readonly now: number;
}) {
  const { source, now } = props;
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
  const theme = useTheme();
  const m = useMessages();
  return (
    <View layout={CARD_SLOT_LAYOUT}>
      <View
        layout={{ gap: 12, padding: 16 }}
        style={{ background: theme.groupedCard, cornerRadius: 24 }}
      >
        <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
          {source.label}
        </Text>
        {source.quotaAccounts?.map((account) => (
          <View key={account.id} layout={{ gap: 4 }}>
            <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
              {account.label}
            </Text>
            {account.windows.map((window) => {
              const remaining = remainingPercent(window);
              const reset = resetLabels(window, now, m);
              return (
                <View
                  key={window.id}
                  layout={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}
                >
                  <Text fontSize={14} color={theme.secondary} layout={{ flexShrink: 1 }}>
                    {usageWindowLabel(window, m) /* fork: */}
                  </Text>
                  <Text fontSize={14} color={theme.secondary}>
                    {`${
                      showUsed
                        ? m(msg`${{ used: usageLimitDisplayPercent(remaining, true) }}% used`)
                        : m(msg`${{ remaining }}% left`)
                    }${reset ? ` · ${reset.compact}` : ""}`}
                  </Text>
                </View>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
});

// fork: actionable card when Codex has a ChatGPT login behind a custom endpoint.
const CodexCustomEndpointCard = memo(function CodexCustomEndpointCard(props: {
  readonly item: CodexCustomEndpointBlocked;
  readonly showEnvironment: boolean;
}) {
  const { item, showEnvironment } = props;
  const theme = useTheme();
  const m = useMessages();
  const canManage = useEnvironmentScope(item.environmentId, AuthProvidersManageScope);
  const [saving, setSaving] = useState(false);

  const enable = async () => {
    if (saving || !canManage) return;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(item.environmentId));
    if (config === null) return;
    setSaving(true);
    await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.mutateProviderInstance,
      {
        environmentId: item.environmentId,
        input: {
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId: item.instanceId,
            instance: withCodexReadLimitsThroughCustomEndpoint(
              config.settings.providerInstances[item.instanceId],
              true,
            ),
          },
        },
      },
      { reportFailure: false, reportDefect: false },
    );
    setSaving(false);
  };

  return (
    <View layout={CARD_SLOT_LAYOUT}>
      <View
        layout={{ gap: 12, padding: 16 }}
        style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ProviderIcon driver="codex" size={20} />
          <View layout={{ flex: 1, gap: 2 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text
                fontSize={16}
                fontWeight="medium"
                color={theme.foreground}
                numberOfLines={1}
                layout={{ flexShrink: 1 }}
              >
                {item.displayName}
              </Text>
              <PlanBadge plan={subscriptionPlanLabel(item.plan)} />
            </View>
            {item.email ? (
              <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                {showEnvironment ? `${item.email} · ${item.environmentLabel}` : item.email}
              </Text>
            ) : showEnvironment ? (
              <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                {item.environmentLabel}
              </Text>
            ) : null}
          </View>
        </View>
        {item.endpoint ? (
          <View
            layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
            style={{ background: theme.subtle, cornerRadius: 8 }}
          >
            <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
              {item.endpoint}
            </Text>
          </View>
        ) : null}
        <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
          {m(
            msg(
              "Codex is using a custom endpoint, so subscription limits are hidden by default. Enable reading to fetch your signed-in ChatGPT account's limits through Codex CLI.",
            ),
          )}
        </Text>
        <Button
          label={saving ? m(msg("Enabling…")) : m(msg("Enable subscription limits"))}
          tone="primary"
          disabled={!canManage || saving}
          onPress={() => void enable()}
        />
      </View>
    </View>
  );
});

const ExternalUsageLinkCard = memo(function ExternalUsageLinkCard(props: {
  readonly link: ReturnType<typeof collectExternalUsageLinks>[number];
}) {
  const { link } = props;
  const theme = useTheme();
  return (
    <View layout={CARD_SLOT_LAYOUT}>
      <View
        layout={{ gap: 8, padding: 16, borderWidth: 1 }}
        style={{ borderColor: theme.border, cornerRadius: 12 }}
      >
        <Text fontSize={16} fontWeight="medium" color={theme.foreground}>
          {link.label}
        </Text>
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {link.accounts.join(", ")}
        </Text>
        {link.message ? (
          <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
            {link.message}
          </Text>
        ) : null}
        <ManageUsage url={link.url} />
      </View>
    </View>
  );
});

const LimitNoticesCard = memo(function LimitNoticesCard(props: {
  readonly notices: readonly string[];
  readonly failedLabels: readonly string[];
}) {
  const { notices, failedLabels } = props;
  const theme = useTheme();
  const m = useMessages();
  return (
    <View layout={CARD_SLOT_LAYOUT}>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 8,
          paddingLeft: 14,
          paddingRight: 14,
          paddingTop: 12,
          paddingBottom: 12,
          borderWidth: 1,
        }}
        style={{
          background: theme.warningBackground,
          borderColor: theme.warningBorder,
          cornerRadius: 12,
        }}
      >
        <Icon name="exclamationmark.triangle" size={16} color={theme.warningForeground} />
        <View layout={{ flex: 1, gap: 2 }}>
          {notices.map((notice) => (
            <Text
              key={notice}
              fontSize={14}
              fontWeight="medium"
              color={theme.warningForeground}
              numberOfLines={0}
            >
              {notice}
            </Text>
          ))}
          {failedLabels.length > 0 ? (
            <Text
              fontSize={14}
              fontWeight="medium"
              color={theme.warningForeground}
              numberOfLines={0}
            >
              {m(
                msg`${{ labels: failedLabels.join(", ") }} could not refresh limits. Showing the last known values.`,
              )}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
});

/**
 * Subscription limits for the selected environments as individual list blocks so each provider
 * card mounts lazily in UsageScreen's List rather than all providers inside a single cell.
 */
export function useUsageLimitBlocks(props: {
  readonly enabled: boolean;
  readonly now: number;
  readonly failedLabels: readonly string[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}): readonly { readonly key: string; readonly node: ReactNode; readonly signature: string }[] {
  const { enabled, now, failedLabels, selectedEnvironmentIds } = props;
  const theme = useTheme();
  const m = useMessages();
  const presentations = useAtomValue(
    enabled ? environmentPresentations.presentationsWithProvidersAtom : EMPTY_PRESENTATIONS_ATOM,
  );
  const environmentIds = useMemo(
    () => (selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds]),
    [selectedEnvironmentIds],
  );
  return useMemo(() => {
    if (!enabled) return [];
    const selected = selectPresentations(presentations, selectedEnvironmentIds);
    const pools = collectLimitPools(collectLimitAccounts(selected), now);
    const codexBlocked = collectCodexCustomEndpointBlocked(selected); // fork:
    const quotaSources = collectHttpQuotaSources(selected);
    const notices = collectLimitNotices(selected, m);
    const externalLinks = collectExternalUsageLinks(selected, m);
    const blocks: { readonly key: string; readonly node: ReactNode; readonly signature: string }[] =
      [];
    if (
      pools.length === 0 &&
      codexBlocked.length === 0 &&
      notices.length === 0 &&
      failedLabels.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0
    ) {
      const emptyText =
        selected.size === 0
          ? m(msg("Select an environment to see limits."))
          : m(msg("No provider on the selected environments reports subscription limits."));
      blocks.push({
        key: "limits:empty",
        signature: `empty:${emptyText}`,
        node: (
          <View layout={CARD_SLOT_LAYOUT}>
            <Text
              fontSize={16}
              color={theme.secondary}
              textAlign="center"
              numberOfLines={0}
              layout={{ paddingTop: 48, paddingBottom: 48 }}
            >
              {emptyText}
            </Text>
          </View>
        ),
      });
      return blocks;
    }
    for (const source of quotaSources) {
      blocks.push({
        key: `limits:quota:${source.key}`,
        signature: JSON.stringify([source, now]),
        node: <QuotaSourceCard source={source} now={now} />,
      });
    }
    for (const pool of pools) {
      blocks.push({
        key: `limits:pool:${pool.driver}`,
        signature: JSON.stringify([pool, now, environmentIds]),
        node: <LimitPoolCard pool={pool} now={now} environmentIds={environmentIds} />,
      });
    }
    for (const item of codexBlocked) {
      blocks.push({
        key: `limits:codex-custom-endpoint:${item.environmentId}:${item.instanceId}`,
        signature: JSON.stringify([item, selected.size > 1]),
        node: <CodexCustomEndpointCard item={item} showEnvironment={selected.size > 1} />,
      });
    }
    for (const link of externalLinks) {
      blocks.push({
        key: `limits:link:${link.driver}:${link.url}`,
        signature: JSON.stringify(link),
        node: <ExternalUsageLinkCard link={link} />,
      });
    }
    if (notices.length > 0 || failedLabels.length > 0) {
      blocks.push({
        key: "limits:notices",
        signature: JSON.stringify([notices, failedLabels]),
        node: <LimitNoticesCard notices={notices} failedLabels={failedLabels} />,
      });
    }
    return blocks;
  }, [
    enabled,
    presentations,
    selectedEnvironmentIds,
    now,
    m,
    failedLabels,
    theme.secondary,
    environmentIds,
  ]);
}

export function ManageUsage(props: { readonly url: string }) {
  const m = useMessages();
  const host = URL.canParse(props.url) ? new URL(props.url).host : props.url;
  return <OpenLink url={props.url} label={m(msg`Manage usage at ${{ host }}`)} />;
}
