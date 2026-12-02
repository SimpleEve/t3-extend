// fork: Settings → Providers → the Google accounts a separate Antigravity sign-in keeps.
import { minuteTick } from "@t3tools/client-runtime/clock";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  antigravityAccountLowest,
  antigravityAccountRows,
  antigravityRowsInOrder,
  formatAntigravityReset,
  maskAntigravityAccountEmail,
  moveAntigravityAccount,
  pendingAntigravityArrangement,
  type AntigravityArrangement,
  type AntigravityAccountRow,
} from "@t3tools/client-runtime/fork/antigravityAccounts/accounts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { antigravityQuotaGroupLabel, formatReadAgo } from "@t3tools/shared/usageLimitsCopy";
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Reanimated, { ReduceMotion, useAnimatedStyle, withTiming } from "react-native-reanimated";

import * as Dialog from "../components/ui/Dialog";
import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppText as Text } from "../components/ui/AppText";
import { ControlPill } from "../components/ui/ControlPill";
import { Menu } from "../components/ui/Menu";
import { useT, useUiLocale } from "../hooks/useT";
import { m } from "../i18n/messages";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { SettingsDragHandle } from "../features/settings/components/SettingsDragHandle";
import { PlanBadge } from "./PlanBadge";

const STALE_LIVE_READING_MS = 15 * 60_000;

export function AntigravityAccounts({
  environmentId,
  provider,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
}) {
  const t = useT();
  const locale = useUiLocale();
  const now = Date.parse(
    `${useSyncExternalStore(minuteTick.subscribe, minuteTick.getSnapshot, minuteTick.getSnapshot)}Z`,
  );
  const saved = antigravityAccountRows(provider, now);
  // The order the user just arranged, shown until the server publishes its own.
  const [arranged, setArranged] = useState<AntigravityArrangement | null>(null);
  // Dropped the moment the server publishes another order, so it cannot return with the old one.
  const waiting = pendingAntigravityArrangement(saved, arranged);
  if (waiting !== arranged) setArranged(waiting);
  const [drag, setDrag] = useState<{ readonly id: string; readonly translation: number } | null>(
    null,
  );
  const [rowHeight, setRowHeight] = useState(0);
  // Each drop remounts the rows so the new order and the cleared offsets land in one frame.
  const [drops, setDrops] = useState(0);
  const rows = antigravityRowsInOrder(saved, waiting);
  const options = { reportFailure: false, reportDefect: false };
  const select = useAtomCommand(serverEnvironment.selectProviderAuthMethod, options);
  const remove = useAtomCommand(serverEnvironment.removeProviderAuthMethod, options);
  const signInAgain = useAtomCommand(serverEnvironment.startProviderAuth, options);
  const reorder = useAtomCommand(serverEnvironment.reorderProviderAuthMethods, options);
  const canManage = useAtomValue(
    serverEnvironment.selectProviderAuthMethod.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  if (rows.length === 0) return null;

  async function run(
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
    onFailure?: () => void,
  ) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    const result = await command();
    pendingRef.current = false;
    setPending(false);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      onFailure?.();
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, m) ?? failure.message)
          : t("Could not change the account. Try again."),
      );
    }
  }

  const ids = rows.map((row) => row.id);
  const move = (id: string, steps: number) => {
    const next = moveAntigravityAccount(ids, id, steps);
    if (next === ids) return;
    setArranged({ from: saved.map((row) => row.id), ids: next });
    void run(
      () => reorder({ environmentId, input: { instanceId: provider.instanceId, methodIds: next } }),
      // A refused order puts the published one back.
      () => setArranged(null),
    );
  };
  const dropSteps = (from: number, translation: number) =>
    rowHeight === 0
      ? 0
      : Math.min(rows.length - 1, Math.max(0, from + Math.round(translation / rowHeight))) - from;
  const dragFrom = drag === null ? -1 : ids.indexOf(drag.id);
  const dragTo = drag === null ? -1 : dragFrom + dropSteps(dragFrom, drag.translation);

  const label = (row: AntigravityAccountRow) =>
    row.email === null ? t("Account {number}", { number: row.position }) : row.email;
  const shown = (row: AntigravityAccountRow) =>
    row.email === null
      ? label(row)
      : revealed === row.id
        ? row.email
        : maskAntigravityAccountEmail(row.email);

  function confirm(
    row: AntigravityAccountRow,
    change: typeof select,
    question: string,
    action: string,
    destructive: boolean,
  ) {
    Dialog.alert(question, undefined, [
      { text: t("Cancel"), style: "cancel" },
      {
        text: action,
        style: destructive ? "destructive" : "default",
        onPress: () => {
          void run(() =>
            change({ environmentId, input: { instanceId: provider.instanceId, methodId: row.id } }),
          );
        },
      },
    ]);
  }

  return (
    <View className="border-t border-border-subtle">
      <View className="px-4 pt-3">
        <Text textRole="footnote" className="text-foreground-muted">
          {t("Saved accounts")}
        </Text>
      </View>
      <View className="px-4 pb-1">
        <Text textRole="footnote" className="text-foreground-muted">
          {t(
            "Add account saves another Google account without switching to it, and the account in use runs new turns. Gemini and Claude & GPT have separate quotas: when one runs out, the next account in this list that still has it takes over. Drag to change the order.",
          )}
        </Text>
      </View>
      {rows.map((row, index) => {
        const shift =
          dragFrom === -1 || index === dragFrom
            ? 0
            : dragFrom < dragTo && index > dragFrom && index <= dragTo
              ? -rowHeight
              : dragFrom > dragTo && index < dragFrom && index >= dragTo
                ? rowHeight
                : 0;
        const actions: MenuAction[] = [
          ...(row.signInRequired ? [{ id: "signin", title: t("Sign in again") }] : []),
          ...(row.current ? [] : [{ id: "use", title: t("Use") }]),
          { id: "remove", title: t("Remove"), attributes: { destructive: true } },
        ];
        // A sign-in that no longer works makes the last reading no promise of what is left.
        const found = row.signInRequired
          ? null
          : antigravityAccountLowest(row.usageLimits, now, row.exhausted);
        const remaining =
          found === null
            ? null
            : found.group === undefined
              ? t("{remaining}% left", { remaining: found.remaining })
              : t("{group} {remaining}% left", {
                  group: antigravityQuotaGroupLabel(found.group, m),
                  remaining: found.remaining,
                });
        // The account in use is read live; only a reading that has stopped refreshing is dated.
        const left =
          found === null || (row.current && found.readAgoMs < STALE_LIVE_READING_MS)
            ? remaining
            : `${remaining} · ${formatReadAgo(found.readAgoMs, m)}`;
        // The badge already says which account is in use, so its line carries only quota.
        const spent = [
          ...(row.signInRequired ? [t("Sign-in needed")] : []),
          ...row.exhausted.map(({ group, until }) => {
            const time = formatAntigravityReset(until, locale);
            return group === null
              ? t("Out of quota until {time}", { time })
              : t("{group} out of quota until {time}", {
                  group: antigravityQuotaGroupLabel(group, m),
                  time,
                });
          }),
        ];
        const state = spent.length > 0 ? spent.join(" · ") : row.current ? null : t("Saved");
        const status = [state, left].filter(Boolean).join(" · ");
        return (
          <AccountRowFrame
            key={`${row.id}:${drops}`}
            offset={index === dragFrom ? (drag?.translation ?? 0) : shift}
            lifted={index === dragFrom}
            onHeight={setRowHeight}
          >
            <View className="min-h-14 flex-row items-center gap-3 pl-4 pr-1 py-2">
              <Pressable
                accessibilityRole="button"
                onPress={() => setRevealed((current) => (current === row.id ? null : row.id))}
                className="min-w-0 shrink grow gap-0.5"
              >
                <View className="flex-row items-center gap-1.5">
                  <Text
                    textRole="body"
                    className="min-w-0 shrink text-foreground"
                    numberOfLines={1}
                  >
                    {shown(row)}
                  </Text>
                  {row.current ? (
                    <View className="rounded bg-subtle-strong px-1.5 py-0.5">
                      <Text textRole="footnote" className="text-foreground">
                        {t("In use")}
                      </Text>
                    </View>
                  ) : null}
                  <PlanBadge plan={row.plan} textRole="footnote" />
                </View>
                {status ? (
                  <Text textRole="footnote" className="text-foreground-muted">
                    {status}
                  </Text>
                ) : null}
              </Pressable>
              {pending ? (
                <View className="h-11 w-11 items-center justify-center">
                  <AppActivityIndicator colorClassName="accent-icon" />
                </View>
              ) : canManage ? (
                <Menu
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={label(row)}
                  title={label(row)}
                  actions={actions}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === "signin") {
                      void run(() =>
                        signInAgain({ environmentId, input: { instanceId: provider.instanceId } }),
                      );
                    } else if (nativeEvent.event === "use") {
                      confirm(
                        row,
                        select,
                        t(
                          "Use {account}? Running threads on this instance stop, and new turns use this account.",
                          { account: label(row) },
                        ),
                        t("Use"),
                        false,
                      );
                    } else if (nativeEvent.event === "remove") {
                      confirm(
                        row,
                        remove,
                        t(
                          "Remove {account}? Running threads on this instance stop. Sign in again to add it back.",
                          { account: label(row) },
                        ),
                        t("Remove"),
                        true,
                      );
                    }
                  }}
                >
                  <ControlPill icon="ellipsis" accessibilityLabel={label(row)} />
                </Menu>
              ) : null}
              {canManage && !pending ? (
                <SettingsDragHandle
                  title={label(row)}
                  canMoveUp={index > 0}
                  canMoveDown={index < rows.length - 1}
                  onStart={() => setDrag({ id: row.id, translation: 0 })}
                  onMove={(translation) => setDrag({ id: row.id, translation })}
                  onEnd={(translation, cancelled) => {
                    setDrag(null);
                    setDrops((count) => count + 1);
                    if (!cancelled) move(row.id, dropSteps(index, translation));
                  }}
                  onStep={(direction) => move(row.id, direction === "up" ? -1 : 1)}
                />
              ) : null}
            </View>
          </AccountRowFrame>
        );
      })}
      {error ? (
        <Text accessibilityRole="alert" className="px-4 pb-3 text-danger-foreground">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Slides a row while it is dragged or while another row is dragged past it. */
function AccountRowFrame(props: {
  readonly offset: number;
  readonly lifted: boolean;
  readonly onHeight: (height: number) => void;
  readonly children: ReactNode;
}) {
  const { lifted, offset } = props;
  const style = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: lifted
          ? offset
          : withTiming(offset, { duration: 160, reduceMotion: ReduceMotion.System }),
      },
    ],
    zIndex: lifted ? 1 : 0,
  }));
  return (
    <Reanimated.View
      style={style}
      onLayout={(event) => props.onHeight(event.nativeEvent.layout.height)}
      className={lifted ? "bg-grouped-card shadow-md" : undefined}
    >
      {props.children}
    </Reanimated.View>
  );
}
