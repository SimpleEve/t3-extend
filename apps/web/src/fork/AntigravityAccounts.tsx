// fork: Settings → Antigravity → the Google accounts a separate sign-in keeps.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  antigravityAccountRows,
  antigravityRowsInOrder,
  moveAntigravityAccount,
  pendingAntigravityArrangement,
  type AntigravityArrangement,
  type AntigravityAccountRow,
} from "@t3tools/client-runtime/fork/antigravityAccounts/accounts";
import { antigravityAccountStatusLine } from "@t3tools/client-runtime/fork/antigravityAccounts/statusLine";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { SettingsRow } from "../components/settings/settingsLayout";
import { cn } from "../lib/utils";
import { useNowMinute } from "../hooks/useNowMinute";
import { useT, useUiLocale } from "../hooks/useT";
import { ensureLocalApi } from "../localApi";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { PlanBadge } from "./PlanBadge";
import { TranslatedDndContext } from "./TranslatedDndContext";

export function AntigravityAccounts({
  environmentId,
  provider,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
}) {
  const t = useT();
  const m = useMessages();
  const locale = useUiLocale();
  const now = Date.parse(`${useNowMinute()}Z`);
  const saved = antigravityAccountRows(provider, now);
  // The order the user just arranged, shown until the server publishes its own.
  const [arranged, setArranged] = useState<AntigravityArrangement | null>(null);
  // Dropped the moment the server publishes another order, so it cannot return with the old one.
  const waiting = pendingAntigravityArrangement(saved, arranged);
  if (waiting !== arranged) setArranged(waiting);
  const rows = antigravityRowsInOrder(saved, waiting);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const commands = { reportFailure: false, reportDefect: false };
  const select = useAtomCommand(serverEnvironment.selectProviderAuthMethod, commands);
  const remove = useAtomCommand(serverEnvironment.removeProviderAuthMethod, commands);
  const signInAgain = useAtomCommand(serverEnvironment.startProviderAuth, commands);
  const reorder = useAtomCommand(serverEnvironment.reorderProviderAuthMethods, commands);
  const canManage = useAtomValue(
    serverEnvironment.selectProviderAuthMethod.permissionAtom(environmentId),
  );
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // The account whose sign-in was just started here, and the flow that was started for it.
  const [signingIn, setSigningIn] = useState<{
    readonly id: string;
    readonly flowId: string | null;
  } | null>(null);
  const authState = useEnvironmentQuery(
    serverEnvironment.providerAuthState({
      environmentId,
      input: { instanceId: provider.instanceId },
    }),
    m,
  ).data;
  const flowActive =
    authState?.phase === "starting" ||
    authState?.phase === "waiting" ||
    authState?.phase === "verifying";
  if (rows.length === 0) return null;

  const label = (row: AntigravityAccountRow) =>
    row.email === null ? t("Account {number}", { number: row.position }) : row.email;
  async function run(
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
    onFailure?: () => void,
  ) {
    if (pendingRef.current) return undefined;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    let settled: AtomCommandResult<unknown, unknown> | undefined;
    try {
      settled = await command();
      if (settled._tag !== "Success" && !isAtomCommandInterrupted(settled)) {
        onFailure?.();
        const failure = squashAtomCommandFailure(settled);
        setError(
          failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : t("Could not change the account. Try again."),
        );
      }
    } catch {
      onFailure?.();
      setError(t("Could not change the account. Try again."));
    }
    pendingRef.current = false;
    setPending(false);
    return settled;
  }

  // The browser button is in the sign-in section above, so the click would otherwise change
  // nothing where the user is looking.
  const signIn = async (row: AntigravityAccountRow) => {
    const result = await run(() =>
      signInAgain({ environmentId, input: { instanceId: provider.instanceId } }),
    );
    if (result?._tag !== "Success") return;
    const started = result.value as { readonly flowId?: string | null };
    setSigningIn({ id: row.id, flowId: started.flowId ?? null });
    Array.from(document.querySelectorAll<HTMLElement>("[data-provider-sign-in]"))
      .find((section) => section.dataset.providerSignIn === provider.instanceId)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const act = (row: AntigravityAccountRow, change: typeof select, question: string) => {
    void ensureLocalApi()
      .dialogs.confirm(question)
      .then((confirmed) => {
        if (confirmed) {
          void run(() =>
            change({
              environmentId,
              input: { instanceId: provider.instanceId, methodId: row.id },
            }),
          );
        }
      });
  };
  const disabled = readOnly || pending || !canManage;
  const ids = rows.map((row) => row.id);
  const move = (id: string, steps: number) => {
    const next = moveAntigravityAccount(ids, id, steps);
    if (next === ids) return;
    setArranged({ from: saved.map((row) => row.id), ids: next });
    void run(
      () =>
        reorder({
          environmentId,
          input: { instanceId: provider.instanceId, methodIds: next },
        }),
      // A refused order puts the published one back.
      () => setArranged(null),
    );
  };
  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const from = ids.indexOf(String(event.active.id));
    const to = ids.indexOf(String(event.over.id));
    if (from !== -1 && to !== -1) move(String(event.active.id), to - from);
  };

  return (
    <SettingsRow
      title={t("Saved accounts")}
      description={t(
        "Add account saves another Google account without switching to it, and the account in use runs new turns. Gemini and Claude & GPT have separate quotas: when one runs out, the next account in this list that still has it takes over. Drag to change the order.",
      )}
      status={
        error === null ? undefined : (
          <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
            {error}
          </p>
        )
      }
    >
      <TranslatedDndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={ids} strategy={verticalListSortingStrategy}>
          <ol
            aria-label={t("Saved accounts, in the order they take over")}
            className="divide-y divide-border/60"
          >
            {rows.map((row, index) => {
              const status = antigravityAccountStatusLine(row, now, { t, m, locale });
              return (
                <AccountRow
                  key={row.id}
                  id={row.id}
                  name={label(row)}
                  position={index + 1}
                  count={rows.length}
                  disabled={disabled}
                  onMove={(steps) => move(row.id, steps)}
                  actions={
                    <>
                      {row.signInRequired ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          onClick={() => void signIn(row)}
                        >
                          {t("Sign in again")}
                        </Button>
                      ) : null}
                      {row.current ? null : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          onClick={() =>
                            act(
                              row,
                              select,
                              t(
                                "Use {account}? Running threads on this instance stop, and new turns use this account.",
                                { account: label(row) },
                              ),
                            )
                          }
                        >
                          {t("Use")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          act(
                            row,
                            remove,
                            t(
                              "Remove {account}? Running threads on this instance stop. Sign in again to add it back.",
                              { account: label(row) },
                            ),
                          )
                        }
                      >
                        {t("Remove")}
                      </Button>
                    </>
                  }
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">{label(row)}</span>
                    {row.current ? (
                      <Badge size="sm" variant="secondary">
                        {t("In use")}
                      </Badge>
                    ) : null}
                    <PlanBadge plan={row.plan} />
                  </div>
                  {status ? <div className="text-xs text-muted-foreground">{status}</div> : null}
                  {signingIn?.id === row.id &&
                  flowActive &&
                  (signingIn.flowId === null || authState?.flowId === signingIn.flowId) ? (
                    <div role="status" className="text-xs text-foreground">
                      {t("Finish signing in as {account} with the sign-in link above.", {
                        account: label(row),
                      })}
                    </div>
                  ) : null}
                </AccountRow>
              );
            })}
          </ol>
        </SortableContext>
      </TranslatedDndContext>
    </SettingsRow>
  );
}

/** One saved account. The handle drags; the step buttons do the same from the keyboard. */
function AccountRow(props: {
  readonly id: string;
  readonly name: string;
  readonly position: number;
  readonly count: number;
  readonly disabled: boolean;
  readonly onMove: (steps: number) => void;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  const t = useT();
  const { name, disabled } = props;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: props.id, disabled });
  return (
    <li
      ref={setNodeRef}
      data-solid-surface={isDragging ? "" : undefined}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex min-w-0 items-center gap-2 py-2 text-sm",
        isDragging && "relative z-10 rounded-lg bg-background px-2 shadow-md",
      )}
    >
      <span className="w-3 shrink-0 text-xs tabular-nums text-muted-foreground">
        {props.position}
      </span>
      <span
        ref={setActivatorNodeRef}
        {...(disabled ? {} : listeners)}
        aria-hidden
        className={cn(
          "hidden size-6 shrink-0 items-center justify-center rounded text-muted-foreground/70 sm:flex",
          disabled
            ? "opacity-40"
            : "cursor-grab touch-none hover:text-foreground active:cursor-grabbing",
        )}
      >
        <GripVerticalIcon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1">{props.children}</div>
      <span className="flex items-center gap-0.5">
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={disabled || props.position === 1}
          aria-label={t("Move {name} up", { name })}
          onClick={() => props.onMove(-1)}
        >
          <ArrowUpIcon />
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          disabled={disabled || props.position === props.count}
          aria-label={t("Move {name} down", { name })}
          onClick={() => props.onMove(1)}
        >
          <ArrowDownIcon />
        </Button>
      </span>
      {props.actions}
    </li>
  );
}
