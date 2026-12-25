import {
  accountPlanLabel,
  subscriptionPlanLabel,
} from "@t3tools/client-runtime/fork/subscriptionPlan"; // fork:
import { PlanBadge } from "../../fork/PlanBadge"; // fork:
import { usageLimitsShowUsedAtom } from "../../state/preferences";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthProvidersManageScope,
  EnvironmentId,
  withCodexReadLimitsThroughCustomEndpoint,
} from "@t3tools/contracts";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  collectCodexCustomEndpointBlocked, // fork:
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type CodexCustomEndpointBlocked, // fork:
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatReadAgo, // fork:
  usageWindowLabel, // fork:
} from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages, Var, plural, part } from "gt-react-native";
import { use, useState } from "react";
import { Pressable, View } from "react-native";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button"; // fork:
import { ProviderIcon } from "../../components/ProviderIcon";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { appAtomRegistry } from "../../state/atom-registry"; // fork:
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server"; // fork:
import { useEnvironmentScope } from "../../state/session"; // fork:
import { useAtomCommand } from "../../state/use-atom-command"; // fork:
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { refillLabel, ResetCredits, resetLabels } from "./UsageLimitsSection";
import {
  mobileUsageAccountName,
  paceIsMeaningful,
} from "@t3tools/client-runtime/fork/antigravityAccounts/usageRows"; // fork:
import { AccountChip, PACE_LABEL } from "../../fork/accountChip"; // fork:
import { AccountUsageList, UsageBar } from "../../fork/AccountUsageList"; // fork:
import {
  poolUsageSummary,
  usageProviderCollapseKey,
} from "@t3tools/client-runtime/fork/usageCollapse/collapse"; // fork:
import { FoldChevron, FoldSummary } from "../../fork/UsageFold"; // fork:
import { useUsageCollapse } from "../../fork/useUsageCollapse"; // fork:
import { usageProviderKind, useProviderColors } from "./usageProviders";

// fork: multiple accounts use AccountUsageList, grouped by account rather than by window.
function PoolWindowRow({
  pool,
  color,
  now,
  environmentIds,
  label,
  accountLabel,
  description,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly label?: string | null;
  readonly accountLabel: string;
  readonly description?: string;
}) {
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const single = pool.members[0];
  if (!single) return null;
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const openAccount = () =>
    navigation.navigate("SettingsUsageAccount", {
      accountKey: single.account.key,
      windowId: pool.id,
      windowKind: pool.kind,
      environmentIds,
    });
  const refill = nextRefill
    ? refillLabel(nextRefill.member.window, now, nextRefill.restoresPercent, m)
    : null;
  const reset = refill ?? resetLabels(single.window, now, m)?.full;
  const timeLeft = paceIsMeaningful(single.account, now)
    ? paceRemainingPercent(single.window, now)
    : null; // fork: stale snapshots have no pace
  const windowLabel = label === null ? null : (label ?? usageWindowLabel(pool, m));
  const quotaLabel = showUsed
    ? gt`${{ used: usageLimitDisplayPercent(pool.remainingPercent, true) }}% used`
    : gt`${{ remaining: pool.remainingPercent }}% left`;
  const summary = (
    <View className="gap-1">
      <View className="flex-row items-center gap-2">
        {windowLabel !== null ? (
          <Text className="min-w-0 flex-1 text-base font-t3-medium text-foreground">
            {windowLabel}
          </Text>
        ) : null}
        <Text className="text-base font-t3-medium tabular-nums text-foreground">{quotaLabel}</Text>
        <SymbolView
          name="chevron.right"
          size={12}
          tintColorClassName="accent-foreground-tertiary"
        />
      </View>
      {description ? <Text className="text-sm text-foreground-muted">{description}</Text> : null}
      <View className="flex-row items-center">
        <UsageBar
          remaining={pool.remainingPercent}
          showUsed={showUsed}
          color={normalizeProviderAccentColor(single.account.accentColor) ?? color}
          refillPercent={single.window.resetsAt ? single.refillPercent : 0}
          paceLeft={timeLeft}
        />
      </View>
      {reset || pool.pace ? (
        <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
          {reset ? (
            <Text className="text-sm tabular-nums text-foreground-muted">{reset}</Text>
          ) : null}
          {pool.pace ? (
            <Text className="text-sm text-foreground-muted">{m(PACE_LABEL[pool.pace])}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        accountLabel,
        windowLabel,
        description,
        quotaLabel,
        timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
        reset,
        pool.pace && m(PACE_LABEL[pool.pace]),
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={gt`Show account details`}
      onPress={openAccount}
      className="min-h-[44px] justify-center active:opacity-60"
    >
      {summary}
    </Pressable>
  );
}

// fork: actionable card when Codex has a ChatGPT login behind a custom endpoint.
function CodexCustomEndpointCard({
  item,
  showEnvironment,
}: {
  readonly item: CodexCustomEndpointBlocked;
  readonly showEnvironment: boolean;
}) {
  const gt = useGT();
  const canManage = useEnvironmentScope(item.environmentId, AuthProvidersManageScope);
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
    reportDefect: false,
  });
  const [saving, setSaving] = useState(false);

  const enable = async () => {
    if (saving || !canManage) return;
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(item.environmentId));
    if (config === null) return;
    setSaving(true);
    await mutateProviderInstance({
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
    });
    setSaving(false);
  };

  return (
    <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
      <View className="flex-row items-center gap-2.5">
        <ProviderIcon provider="codex" size={20} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Text
              className="min-w-0 shrink text-base font-t3-medium text-foreground"
              numberOfLines={1}
            >
              {item.displayName}
            </Text>
            <PlanBadge plan={subscriptionPlanLabel(item.plan)} />
          </View>
          {item.email ? (
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {showEnvironment ? `${item.email} · ${item.environmentLabel}` : item.email}
            </Text>
          ) : showEnvironment ? (
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {item.environmentLabel}
            </Text>
          ) : null}
        </View>
      </View>
      {item.endpoint ? (
        <View className="rounded-lg bg-subtle px-2.5 py-1.5">
          <Text numberOfLines={1} className="font-mono text-xs text-foreground-muted">
            {item.endpoint}
          </Text>
        </View>
      ) : null}
      <Text className="text-sm text-foreground-muted">
        <T>
          Codex is using a custom endpoint, so subscription limits are hidden by default. Enable
          reading to fetch your signed-in ChatGPT account's limits through Codex CLI.
        </T>
      </Text>
      <Button
        label={saving ? gt`Enabling…` : gt`Enable subscription limits`}
        tone="primary"
        loading={saving}
        disabled={!canManage || saving}
        onPress={() => void enable()}
      />
    </View>
  );
}

export function UsageLimitsSection({
  now,
  failedLabels,
  selectedEnvironmentIds,
}: {
  readonly now: number;
  readonly failedLabels: readonly string[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}) {
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const presentations = useAtomValueWhileVisible(
    environmentPresentations.presentationsWithProvidersAtom,
    use(NativeWorkspaceTabActivityContext)?.active ?? true,
  );
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  const pools = collectLimitPools(collectLimitAccounts(selected), now);
  const codexBlocked = collectCodexCustomEndpointBlocked(selected); // fork:
  const quotaSources = collectHttpQuotaSources(selected);
  const m = useMessages();
  const notices = collectLimitNotices(selected, m);
  const externalLinks = collectExternalUsageLinks(selected, m);
  const colors = useProviderColors();
  const gt = useGT();
  const { collapsed: collapsedKeys, toggle: toggleFold } = useUsageCollapse(); // fork:
  return (
    <View className="gap-4">
      {pools.length === 0 &&
      codexBlocked.length === 0 &&
      notices.length === 0 &&
      failedLabels.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <Text className="py-12 text-center text-base text-foreground-muted">
          {selected.size === 0
            ? gt`Select an environment to see limits.`
            : gt`No provider on the selected environments reports subscription limits.`}
        </Text>
      ) : null}
      {quotaSources.map((source) => (
        <View key={source.key} className="gap-3 rounded-[24px] bg-grouped-card p-4">
          <Text className="text-base font-t3-medium text-foreground">{source.label}</Text>
          {source.quotaAccounts?.map((account) => (
            <View key={account.id} className="gap-1">
              <Text className="text-sm font-t3-medium text-foreground">{account.label}</Text>
              {account.windows.map((window) => {
                const remaining = remainingPercent(window);
                const reset = resetLabels(window, now, m);
                return (
                  <View key={window.id} className="flex-row justify-between gap-3">
                    <Text className="shrink text-sm text-foreground-muted">
                      {usageWindowLabel(window, m) /* fork: */}
                    </Text>
                    <Text className="text-sm text-foreground-muted">
                      {showUsed
                        ? gt`${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
                        : gt`${{ remaining }}% left`}
                      {reset ? ` · ${reset.compact}` : ""}
                    </Text>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ))}
      {pools.map((pool) => {
        const single = pool.accounts.length === 1 ? pool.accounts[0] : undefined;
        const provider = providerClients.get(pool.driver)?.label ?? pool.driver;
        // fork: show which saved Google account the single reading belongs to.
        const currentEmail = pool.driver === "antigravity" ? single?.email : undefined;
        const account = currentEmail ?? (single && mobileUsageAccountName(single));
        const currentLabel = currentEmail ? gt({ context: "the account in use" })`Current` : null;
        const readAgo =
          currentEmail && single?.snapshot
            ? formatReadAgo(Math.max(0, now - Date.parse(single.limits.checkedAt)), m)
            : null;
        const listed = pool.accounts.length > 1;
        const accountCount = listed
          ? gt`${plural({ count: pool.accounts.length }, { one: part`${{ count: pool.accounts.length }} account`, other: part`${{ count: pool.accounts.length }} accounts` })}`
          : null;
        const count = single?.limits.resetCredits?.availableCount ?? 0;
        const credits =
          count > 0
            ? gt`${plural({ count }, { one: part`${{ count }} reset credit banked`, other: part`${{ count }} reset credits banked` })}`
            : undefined;
        const plan = single && accountPlanLabel(single); // fork:
        const accountLabel = [
          provider,
          plan,
          account === provider ? null : account,
          currentLabel,
          readAgo,
          accountCount,
          credits,
        ]
          .filter(Boolean)
          .join(", ");
        const foldKey = usageProviderCollapseKey(pool.driver); // fork: usage groups
        const folded = collapsedKeys.includes(foldKey);
        const heading = (
          <Pressable
            className="min-h-[44px] min-w-0 flex-row items-center gap-2"
            accessibilityRole="button"
            accessibilityLabel={accountLabel}
            accessibilityState={{ expanded: !folded }}
            onPress={() => toggleFold(foldKey)}
          >
            <FoldChevron open={!folded} />
            <ProviderIcon provider={pool.driver} size={20} />
            <View className="min-w-0 flex-1">
              <View className="flex-row items-center gap-1.5">
                <Text
                  className="min-w-0 shrink text-base font-t3-medium text-foreground"
                  numberOfLines={1}
                >
                  {provider}
                </Text>
                <PlanBadge plan={plan} />
                {accountCount ? (
                  <Text className="text-xs tabular-nums text-foreground-muted">{accountCount}</Text>
                ) : null}
              </View>
              {currentEmail ? (
                <View className="flex-row items-center gap-1.5">
                  <AccountChip email={currentEmail} />
                  <Text numberOfLines={1} className="min-w-0 shrink text-sm text-foreground-muted">
                    {currentEmail}
                  </Text>
                  <Text className="text-xs font-t3-medium text-foreground">{currentLabel}</Text>
                  {readAgo ? (
                    <Text className="text-xs text-foreground-muted">{readAgo}</Text>
                  ) : null}
                </View>
              ) : account && account !== provider ? (
                <Text numberOfLines={1} className="text-sm text-foreground-muted">
                  {account}
                </Text>
              ) : null}
            </View>
            {count > 0 ? (
              <View className="flex-row items-center gap-1" accessible accessibilityLabel={credits}>
                <SymbolView name="ticket" size={13} tintColorClassName="accent-icon" />
                <Text className="text-sm font-t3-medium tabular-nums text-foreground">{count}</Text>
              </View>
            ) : null}
            {folded ? <FoldSummary summary={poolUsageSummary(pool)} /> : null}
          </Pressable>
        );
        const rows =
          folded || listed
            ? []
            : displayLimitWindows(pool).map((window) => ({
                window,
                details:
                  pool.driver === "cursor"
                    ? cursorUsageWindowDetails(window.id, pool, m)
                    : undefined,
              }));
        return (
          <View
            key={pool.driver}
            className="gap-2 rounded-[24px] border-continuous bg-grouped-card px-4 py-2"
          >
            {heading}
            {!folded && listed ? (
              <AccountUsageList
                pool={pool}
                color={colors[usageProviderKind(pool.driver) ?? "codex"]}
                now={now}
                environmentIds={
                  selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds]
                }
              />
            ) : null}
            {rows.map(({ window, details }) => (
              <PoolWindowRow
                key={`${window.kind}:${window.id}`}
                pool={window}
                color={colors[usageProviderKind(pool.driver) ?? "codex"]}
                now={now}
                environmentIds={
                  selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds]
                }
                accountLabel={accountLabel}
                label={details?.label}
                description={details?.description}
              />
            ))}
          </View>
        );
      })}
      {codexBlocked.map((item) => (
        <CodexCustomEndpointCard
          key={`${item.environmentId}:${item.instanceId}`}
          item={item}
          showEnvironment={selected.size > 1}
        />
      ))}
      {externalLinks.map((link) => (
        <View
          key={`${link.driver}:${link.url}`}
          className="gap-3 rounded-xl border border-border-subtle p-4"
        >
          <Text className="text-base font-t3-medium text-foreground">{link.label}</Text>
          <Text className="text-xs text-foreground-muted">{link.accounts.join(", ")}</Text>
          {link.message ? (
            <Text className="text-sm text-foreground-muted">{link.message}</Text>
          ) : null}
          <Pressable
            accessibilityRole="link"
            className="min-h-11 justify-center"
            onPress={() => void tryOpenExternalUrl(link.url)}
          >
            <Text className="text-sm font-t3-medium text-primary">
              <T>Manage usage</T>
            </Text>
          </Pressable>
        </View>
      ))}
      {notices.length > 0 || failedLabels.length > 0 ? (
        <View
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="flex-row items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-3"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={16}
            tintColorClassName="accent-warning-foreground"
          />
          <View className="min-w-0 flex-1 gap-0.5">
            {notices.map((notice) => (
              <Text key={notice} className="text-sm font-t3-medium text-warning-foreground">
                {notice}
              </Text>
            ))}
            {failedLabels.length > 0 ? (
              <Text className="text-sm font-t3-medium text-warning-foreground">
                <T>
                  <Var>{failedLabels.join(", ")}</Var> could not refresh limits. Showing the last
                  known values.
                </T>
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

type AccountScreenProps = StaticScreenProps<{
  accountKey: string;
  windowId: string;
  windowKind: LimitPoolWindow["kind"];
  environmentIds: readonly string[] | null;
}>;

export function UsageLimitAccountScreen({ route }: AccountScreenProps) {
  const insets = useSafeAreaInsets();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const { accountKey, windowId, windowKind, environmentIds } = route.params;
  const now = useNowMinuteMs();
  const selectedIds =
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id)));
  const selected =
    selectedIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedIds.has(id)));
  const accounts = collectLimitAccounts(selected);
  const account = accounts.find((candidate) => candidate.key === accountKey);
  const plan = account && accountPlanLabel(account); // fork:
  const pool = collectLimitPools(accounts, now)
    .find((candidate) => candidate.driver === account?.driver)
    ?.windows.find((candidate) => candidate.id === windowId && candidate.kind === windowKind);
  const window = pool?.members.find((member) => member.account.key === accountKey)?.window;
  const evenPace =
    window && account && paceIsMeaningful(account, now) ? paceRemainingPercent(window, now) : null; // fork:
  const reset = pool?.resets.find((candidate) => candidate.member.account.key === accountKey);
  const [revealed, setRevealed] = useState(false);
  const gt = useGT();
  const m = useMessages(); // fork:
  return (
    <SettingsScreen title={gt({ context: "screen title" })`Account`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {!account || !window ? (
          <Text className="text-base text-foreground-muted">
            <T>This account is no longer reporting limits on the selected environments.</T>
          </Text>
        ) : (
          <>
            <View className="gap-2">
              <View className="flex-row items-center gap-2">
                <ProviderIcon provider={account.driver} size={24} />
                <Text className="flex-1 text-xl font-t3-bold text-foreground">
                  {account.displayName ??
                    providerClients.get(account.driver)?.label ??
                    account.driver}
                </Text>
              </View>
              {account.email ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={revealed ? gt`Hide account email` : gt`Reveal account email`}
                  onPress={() => setRevealed((value) => !value)}
                  className="min-h-[44px] justify-center"
                >
                  <Text className="text-sm text-foreground-muted">
                    {revealed ? account.email : "••••••@••••••"}
                  </Text>
                </Pressable>
              ) : null}
              {plan ? (
                <View className="flex-row">
                  <PlanBadge plan={plan} />
                </View>
              ) : account.plan ? (
                <Text selectable className="text-sm text-foreground-muted">
                  {account.plan}
                </Text>
              ) : null}
              {account.current ? ( // fork:
                <View className="self-start rounded bg-subtle-strong px-1.5 py-0.5">
                  <Text className="text-xs font-t3-medium text-foreground">
                    {gt({ context: "the account in use" })`Current`}
                  </Text>
                </View>
              ) : null}
              {account.snapshot ? (
                <Text className="text-sm text-foreground-muted">
                  {formatReadAgo(Math.max(0, now - Date.parse(account.limits.checkedAt)), m)}
                  {paceIsMeaningful(account, now) ? "" : ` · ${gt`may be out of date`}`}
                </Text>
              ) : null}
            </View>
            <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-t3-medium text-foreground">
                {usageWindowLabel(window, m) /* fork: */}
              </Text>
              <Text className="text-3xl font-t3-bold tabular-nums text-foreground">
                {showUsed ? (
                  <T>
                    <Var>{usageLimitDisplayPercent(remainingPercent(window), true)}</Var>% used
                  </T>
                ) : (
                  <T>
                    <Var>{remainingPercent(window)}</Var>% left
                  </T>
                )}
              </Text>
              {window.resetsAt ? (
                <Text selectable className="text-sm text-foreground-muted">
                  <T>
                    Resets{" "}
                    <Var>
                      {new Date(window.resetsAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </Var>
                  </T>
                </Text>
              ) : null}
              {evenPace !== null ? (
                <Text className="text-sm text-foreground-muted">
                  {showUsed ? (
                    <T>
                      Even pace: <Var>{usageLimitDisplayPercent(evenPace, true)}</Var>% used by now
                    </T>
                  ) : (
                    <T>
                      Even pace: <Var>{evenPace}</Var>% left by now
                    </T>
                  )}
                </Text>
              ) : null}
              {reset && reset.restoresPercent > 0 ? (
                <Text className="text-sm text-foreground-muted">
                  <T>
                    Restores <Var>{reset.restoresPercent}</Var>% of the pool
                  </T>
                </Text>
              ) : null}
            </View>
            <View className="gap-2 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-t3-medium text-foreground">
                {account.environments.length
                  ? gt({ context: "heading for environments signed in to the account" })`Signed in`
                  : gt({ context: "heading for where account limits come from" })`Source`}
              </Text>
              {account.environments.length ? (
                account.environments.map((environment) => (
                  <Text key={environment.environmentId} className="text-sm text-foreground-muted">
                    {environment.label}
                  </Text>
                ))
              ) : (
                <Text className="text-sm text-foreground-muted">{account.sourceLabel}</Text>
              )}
            </View>
            {account.redeem && account.limits.resetCredits ? (
              <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Reset credits</T>
                </Text>
                <ResetCredits
                  key={account.key}
                  environmentId={account.redeem.environmentId}
                  input={account.redeem.input}
                  credits={account.limits.resetCredits}
                  now={now}
                />
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
