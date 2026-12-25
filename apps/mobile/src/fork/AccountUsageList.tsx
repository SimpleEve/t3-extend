// fork: keep all of an account's windows together below the provider totals.
import { accountPlanLabel } from "@t3tools/client-runtime/fork/subscriptionPlan";
import { useNavigation } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { usageLimitsShowUsedAtom } from "../state/preferences";
import { formatAntigravityReset } from "@t3tools/client-runtime/fork/antigravityAccounts/accounts";
import { accountRefreshTarget } from "@t3tools/client-runtime/fork/antigravityAccounts/refresh";
import {
  accountUsageFamilySpent,
  accountUsageGroups,
  accountUsageRows,
  mobileUsageAccountName,
  usageBarColor,
  type AccountUsageColumn,
  type AccountUsageGroup,
  type AccountUsageRow,
  type AccountUsageSection,
} from "@t3tools/client-runtime/fork/antigravityAccounts/usageRows";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  antigravityQuotaGroupLabel,
  cursorUsageWindowDetails,
  formatReadAgo,
  usageWindowLabel,
} from "@t3tools/shared/usageLimitsCopy";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";
import { AccountChip, PACE_LABEL } from "./accountChip";
import {
  accountRowsUsageSummary,
  usageSectionCollapseKey,
} from "@t3tools/client-runtime/fork/usageCollapse/collapse";
import { PlanBadge } from "./PlanBadge";
import { FoldChevron, FoldSummary } from "./UsageFold";
import { useUsageCollapse } from "./useUsageCollapse";
import { refillLabel, resetLabels } from "../features/usage/UsageLimitsSection";
import { useT, useUiLocale } from "../hooks/useT";
import {
  ProbeFailureNote,
  RefreshAccountButton,
  RefreshAllAccountsButton,
  useAccountUsageRefresh,
  type AccountUsageRefresh,
} from "./RefreshAccountUsage";

export function UsageBar({
  remaining,
  showUsed,
  color,
  refillPercent,
  paceLeft,
}: {
  readonly remaining: number;
  readonly showUsed: boolean;
  readonly color: string;
  readonly refillPercent: number;
  /** Where an even pace would stand; null draws no tick. */
  readonly paceLeft: number | null;
}) {
  return (
    <View className="relative h-[4px] min-w-12 flex-1 rounded-full bg-foreground/10">
      <View className="absolute inset-0 overflow-hidden rounded-full">
        <View
          className="absolute inset-y-0 left-0 rounded-full"
          style={{
            width: `${usageLimitDisplayPercent(remaining, showUsed)}%`,
            backgroundColor: usageBarColor(remaining, color),
          }}
        />
        {remaining < 100 && refillPercent > 0 ? (
          <View
            className="absolute inset-y-0"
            style={{
              right: `${showUsed ? remaining : 0}%`,
              width: `${Math.min(100 - remaining, refillPercent)}%`,
              backgroundColor: color,
              opacity: 0.2,
            }}
          />
        ) : null}
      </View>
      {paceLeft === null ? null : (
        <View
          pointerEvents="none"
          className="absolute -bottom-0.5 -top-0.5 w-0.5 rounded-full bg-foreground"
          style={{
            left: `${Math.min(Math.max(usageLimitDisplayPercent(paceLeft, showUsed), 3), 97)}%`,
            marginLeft: -1,
          }}
        />
      )}
    </View>
  );
}

function FamilyGroup({
  family,
  muted,
  children,
}: {
  readonly family: string | null;
  /** This family's quota is spent while the account's other quota is not. */
  readonly muted?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <View className={muted ? "opacity-50" : undefined}>
      {family ? (
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {family}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

function AccountCell({
  row,
  window,
  refillPercent,
  label,
  name,
  color,
  now,
  onOpen,
  heading,
  accountLabel,
}: {
  readonly accountLabel: string;
  readonly heading: ReactNode;
  readonly row: AccountUsageRow;
  readonly window: NonNullable<AccountUsageRow["cells"][number]>["window"];
  readonly refillPercent: number;
  readonly label: string;
  readonly name: string;
  readonly color: string;
  readonly now: number;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = row.paceMeaningful ? paceRemainingPercent(window, now) : null;
  const resets = resetLabels(window, now, m);
  const identity = [accountLabel, label].join(", ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        showUsed
          ? gt`${{ name: identity }}: ${{ used: displayed }}% used`
          : gt`${{ name: identity }}: ${{ remaining }}% left`,
        resets?.full ?? null,
        timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={gt`Show account details`}
      onPress={onOpen}
      className={cn(
        "min-h-[44px] justify-center active:opacity-60",
        heading ? "gap-0.5 pt-1.5" : "pb-1",
      )}
    >
      {heading}
      <View className="flex-row items-center gap-2">
        <Text numberOfLines={1} className="w-16 text-xs text-foreground-muted">
          {name}
        </Text>
        <UsageBar
          remaining={remaining}
          showUsed={showUsed}
          color={color}
          refillPercent={refillPercent}
          paceLeft={timeLeft}
        />
        <Text
          numberOfLines={1}
          className="w-11 text-right text-xs font-t3-medium tabular-nums text-foreground"
        >
          {displayed}%
        </Text>
        {resets ? (
          <View className="w-[118px] min-w-0 shrink flex-row items-center justify-end gap-1">
            <SymbolView
              name="arrow.clockwise"
              size={11}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="shrink text-right text-xs tabular-nums text-foreground-muted">
              {resets.compact}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

function PooledBlock({
  windows,
  groups,
  accounts,
  color,
  now,
  refresh,
  columns,
}: {
  readonly columns: readonly { readonly description: string | undefined }[];
  readonly windows: ReadonlyArray<LimitPoolWindow>;
  readonly groups: ReadonlyArray<AccountUsageGroup>;
  readonly accounts: ReadonlyArray<LimitAccount>;
  readonly color: string;
  readonly now: number;
  readonly refresh: AccountUsageRefresh;
}) {
  const gt = useGT();
  const t = useT();
  const m = useMessages();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  return (
    <View className="gap-1 rounded-xl bg-subtle px-3 py-2">
      <View className="gap-0.5">
        <View className="flex-row items-center gap-1.5">
          <Text className="text-sm font-t3-medium text-foreground">
            {gt({ context: "usage pooled over every saved account" })`All accounts`}
          </Text>
          {accounts.some((account) => account.refresh) ? (
            <RefreshAllAccountsButton accounts={accounts} controller={refresh} />
          ) : null}
        </View>
        {refresh.failed ? (
          <Text accessibilityRole="alert" className="text-xs text-danger-foreground">
            {t("Could not start the refresh. Try again.")}
          </Text>
        ) : null}
      </View>
      <View className="gap-2">
        {groups.map((group) => (
          <FamilyGroup key={group.family ?? ""} family={group.family}>
            {group.windows.map(({ index, name }) => {
              const window = windows[index];
              if (!window) return null;
              const nextRefill = window.resets.find(
                (reset) => reset.at > now && reset.restoresPercent > 0,
              );
              const displayed = usageLimitDisplayPercent(window.remainingPercent, showUsed);
              return (
                <View key={index} className="gap-0.5 py-0.5">
                  <View className="flex-row items-center gap-2">
                    <Text numberOfLines={1} className="w-16 text-xs text-foreground-muted">
                      {name}
                    </Text>
                    <UsageBar
                      remaining={window.remainingPercent}
                      showUsed={showUsed}
                      color={color}
                      refillPercent={0}
                      paceLeft={null}
                    />
                    <Text className="w-20 text-right text-xs font-t3-medium tabular-nums text-foreground">
                      {showUsed
                        ? gt`${{ used: displayed }}% used`
                        : gt`${{ remaining: displayed }}% left`}
                    </Text>
                  </View>
                  {columns[index]?.description ? (
                    <Text className="text-xs text-foreground-muted">
                      {columns[index]?.description}
                    </Text>
                  ) : null}
                  {nextRefill || window.pace ? (
                    <View className="flex-row flex-wrap items-center justify-between gap-x-2">
                      {nextRefill ? (
                        <Text className="text-xs tabular-nums text-foreground-muted">
                          {refillLabel(
                            nextRefill.member.window,
                            now,
                            nextRefill.restoresPercent,
                            m,
                          )}
                        </Text>
                      ) : null}
                      {window.pace ? (
                        <Text className="text-xs text-foreground-muted">
                          {m(PACE_LABEL[window.pace])}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </FamilyGroup>
        ))}
      </View>
    </View>
  );
}

function AccountBlock({
  row,
  groups,
  columns,
  windows,
  color,
  now,
  environmentIds,
  refresh,
}: {
  readonly row: AccountUsageRow;
  readonly groups: ReadonlyArray<AccountUsageGroup>;
  readonly columns: ReadonlyArray<AccountUsageColumn>;
  readonly windows: ReadonlyArray<LimitPoolWindow>;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly refresh: AccountUsageRefresh;
}) {
  const gt = useGT();
  const t = useT();
  const m = useMessages();
  const navigation = useNavigation();
  const { account } = row;
  const locale = useUiLocale();
  const spent = row.exhaustedUntil !== null;
  const dimmed = spent || row.readAgoMs !== null;
  const note = row.unread
    ? gt`No reading yet`
    : row.readAgoMs === null
      ? null
      : formatReadAgo(row.readAgoMs, m);
  const accent = normalizeProviderAccentColor(account.accentColor) ?? color;
  const refreshTarget = accountRefreshTarget(account);
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const accountName =
    (account.driver === "antigravity" ? account.email : mobileUsageAccountName(account)) ??
    t("Account {number}", { number: row.position });
  const plan = accountPlanLabel(account);
  const accountLabel = [accountName, plan].filter(Boolean).join(", ");
  const heading = (
    <View className="gap-0.5">
      <View className="flex-row items-center gap-1.5">
        {account.email ? <AccountChip email={account.email} /> : null}
        <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-1.5 gap-y-1">
          <Text
            numberOfLines={1}
            className={cn(
              "max-w-full text-sm font-t3-medium",
              spent ? "text-foreground-muted" : "text-foreground",
            )}
          >
            {accountName}
          </Text>
          {row.current ? (
            <View className="rounded bg-subtle-strong px-1.5 py-0.5">
              <Text className="text-xs font-t3-medium text-foreground">
                {gt({ context: "the account in use" })`Current`}
              </Text>
            </View>
          ) : null}
          <PlanBadge plan={plan} />
        </View>
        {credits > 0 ? (
          <View className="flex-row items-center gap-0.5">
            <SymbolView name="ticket" size={12} tintColorClassName="accent-icon" />
            <Text className="text-xs font-t3-medium tabular-nums text-foreground">{credits}</Text>
          </View>
        ) : null}
        {refreshTarget === null ? null : (
          <RefreshAccountButton target={refreshTarget} controller={refresh} />
        )}
      </View>
      {note ? <Text className="text-xs text-foreground-muted">{note}</Text> : null}
      {row.exhausted.map(({ group, until }) => {
        const time = formatAntigravityReset(until, locale);
        return (
          <Text key={group ?? ""} className="text-xs tabular-nums text-foreground-muted">
            {group === null
              ? t("Out of quota until {time}", { time })
              : t("{group} out of quota until {time}", {
                  group: antigravityQuotaGroupLabel(group, m),
                  time,
                })}
          </Text>
        );
      })}
      <ProbeFailureNote account={account} />
    </View>
  );
  // Share the heading with the first tap target, except when it has its own controls or status.
  const first =
    groups.length === 1 && groups[0]?.family === null && account.driver !== "antigravity"
      ? row.cells.findIndex((cell) => cell !== null)
      : -1;
  const only = first >= 0 && !row.cells.some((cell, index) => index !== first && cell !== null);
  return (
    <View className={cn(first < 0 && "pt-2", (only || row.unread) && "pb-2")}>
      {first < 0 ? heading : null}
      {row.unread ? null : (
        <View className={cn("gap-2", dimmed && "opacity-70")}>
          {groups
            .filter((group) => group.windows.some(({ index }) => row.cells[index]))
            .map((group) => (
              <FamilyGroup
                key={group.family ?? ""}
                family={group.family}
                muted={accountUsageFamilySpent(row, columns, group)}
              >
                {group.windows.map(({ index, name }) => {
                  const member = row.cells[index];
                  const poolWindow = windows[index];
                  if (!member || !poolWindow) return null;
                  const ownLabel =
                    group.family === null && member.window.kind === "session"
                      ? usageWindowLabel(member.window, m)
                      : undefined;
                  return (
                    <AccountCell
                      accountLabel={accountLabel}
                      heading={index === first ? heading : null}
                      key={index}
                      row={row}
                      window={member.window}
                      refillPercent={member.window.resetsAt ? member.refillPercent : 0}
                      label={ownLabel ?? columns[index]?.label ?? name}
                      name={ownLabel ?? name}
                      color={accent}
                      now={now}
                      onOpen={() =>
                        navigation.navigate("SettingsUsageAccount", {
                          accountKey: account.key,
                          windowId: poolWindow.id,
                          windowKind: poolWindow.kind,
                          environmentIds,
                        })
                      }
                    />
                  );
                })}
              </FamilyGroup>
            ))}
        </View>
      )}
    </View>
  );
}

/** Names the machine, or machines, whose accounts follow; pressing it folds them. */
function MachineHeading({
  section,
  folded,
  onToggle,
}: {
  readonly section: AccountUsageSection;
  readonly folded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const t = useT();
  const count = section.rows.length;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={section.label ?? ""}
      accessibilityState={{ expanded: !folded }}
      onPress={onToggle}
      className="min-h-9 flex-row items-center gap-2 border-t border-border-subtle bg-subtle px-4 py-2"
    >
      <FoldChevron open={!folded} />
      <Text numberOfLines={1} className="min-w-0 shrink text-xs font-t3-medium text-foreground">
        {section.label}
      </Text>
      <Text numberOfLines={1} className="text-xs tabular-nums text-foreground-muted">
        {section.shared
          ? t("On {count} machines", { count: section.machineCount })
          : gt`${plural({ count }, { one: part`${{ count }} account`, other: part`${{ count }} accounts` })}`}
      </Text>
      {folded ? <FoldSummary summary={accountRowsUsageSummary(section.rows)} /> : null}
    </Pressable>
  );
}

export function AccountUsageList({
  pool,
  color,
  now,
  environmentIds,
}: {
  readonly pool: LimitPool;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
}) {
  const { columns: sent, windows, sections } = accountUsageRows(pool, now);
  const m = useMessages();
  // The family headings, window names and screen reader labels all come from these.
  const columns = sent.map((column) => {
    const details =
      pool.driver === "cursor" ? cursorUsageWindowDetails(column.id, pool, m) : undefined;
    return {
      ...column,
      label: details?.label ?? usageWindowLabel(column.label, m),
      description: details?.description,
    };
  });
  const groups = accountUsageGroups(columns);
  const refresh = useAccountUsageRefresh();
  const { collapsed, toggle } = useUsageCollapse();
  return (
    <View>
      <PooledBlock
        columns={columns}
        windows={windows}
        groups={groups}
        accounts={pool.accounts}
        color={color}
        now={now}
        refresh={refresh}
      />
      {sections.map((section) => {
        const foldKey = usageSectionCollapseKey(pool.driver, section.key);
        const folded = section.label !== null && collapsed.includes(foldKey);
        return (
          <View key={section.key}>
            {section.label === null ? null : (
              <MachineHeading section={section} folded={folded} onToggle={() => toggle(foldKey)} />
            )}
            {(folded ? [] : section.rows).map((row) => (
              <View key={row.account.key} className="border-t border-border-subtle">
                <AccountBlock
                  row={row}
                  groups={groups}
                  columns={columns}
                  windows={windows}
                  color={color}
                  now={now}
                  environmentIds={environmentIds}
                  refresh={refresh}
                />
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}
