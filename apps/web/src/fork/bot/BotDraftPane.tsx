// fork: zero-side-effect draft composer for starting a new Master Bot topic only on first send.
import { useAtom } from "@effect/atom-react";
import {
  botTopicDraftAtom,
  emptyBotTopicDraft,
} from "@t3tools/client-runtime/fork/board/botTopicDraft";
import type { EnvironmentId, ModelSelection } from "@t3tools/contracts";
import { ArrowUpIcon, BotIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Spinner } from "../../components/ui/spinner";
import { Textarea } from "../../components/ui/textarea";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/utils";
import { useForkBotState } from "../board/boardStore";
import { BotModelPicker } from "./BotModelPicker";

export function BotDraftPane({
  botDisplayName,
  environmentId,
  canOperate,
  hostOffline,
  sending,
  compact = false,
  onSend,
}: {
  readonly botDisplayName: string;
  readonly environmentId: EnvironmentId | null;
  readonly canOperate: boolean;
  readonly hostOffline: boolean;
  readonly sending: boolean;
  readonly compact?: boolean;
  readonly onSend: (message: string, modelSelection: ModelSelection | null) => Promise<boolean>;
}) {
  const t = useT();
  const { state, loading } = useForkBotState(environmentId);
  const [draft, setDraft] = useAtom(botTopicDraftAtom(environmentId));

  if (environmentId === null || hostOffline || !canOperate) {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <BotIcon />
          </EmptyMedia>
          <EmptyTitle>{botDisplayName}</EmptyTitle>
          <EmptyDescription>
            {hostOffline ? t("Host offline") : t("Board is read-only on this connection.")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner size="sm" />
      </div>
    );
  }

  const bot = state?.bot;
  const trimmed = draft.text.trim();

  const handleSubmit = async () => {
    if (trimmed.length === 0 || sending) return;
    const sent = await onSend(trimmed, draft.modelSelection);
    if (sent) {
      setDraft(emptyBotTopicDraft);
    }
  };

  return (
    <div
      data-fork-bot-draft-pane=""
      className={cn(
        "flex min-h-0 flex-1 flex-col items-center justify-center",
        compact ? "px-4 py-4" : "px-6 py-8",
      )}
    >
      <div className={cn("flex w-full flex-col gap-5", compact ? "max-w-full" : "max-w-xl")}>
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-10 items-center justify-center rounded-xl border border-border/70 bg-card/70 text-muted-foreground">
            <BotIcon className="size-5" />
          </div>
          <h2 className="text-sm font-medium tracking-tight text-foreground">
            {t("Start a conversation with Bot")}
          </h2>
          <p className="max-w-md text-xs text-muted-foreground">
            {bot?.description.trim() ||
              t(
                "Bot coordinates requirements, board cards, scheduled check-ins, and dispatches execution threads to your hosts.",
              )}
          </p>
        </div>

        <div className="@container flex flex-col rounded-xl border border-border/80 bg-card/60 p-2.5 text-sm shadow-xs/5 transition-colors focus-within:border-ring/45 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/15 [&_textarea]:resize-none">
          <Textarea
            unstyled
            autoFocus
            rows={compact ? 3 : 4}
            disabled={sending}
            value={draft.text}
            placeholder={t("Ask Bot anything…")}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void handleSubmit();
              }
            }}
          />
          <div className="mt-1.5 flex items-center justify-between gap-2 px-1">
            <BotModelPicker
              environmentId={environmentId}
              botModel={bot?.modelSelection ?? null}
              value={draft.modelSelection}
              onChange={(modelSelection) => setDraft({ ...draft, modelSelection })}
              disabled={sending}
            />
            <span className="ms-auto hidden shrink-0 text-2xs text-muted-foreground/75 @[30rem]:inline">
              {t("Enter to send · Shift+Enter for new line")}
            </span>
            <Button
              aria-label={t("Send")}
              size="icon-xs-pill"
              disabled={sending || trimmed.length === 0}
              onClick={() => void handleSubmit()}
            >
              {sending ? <Spinner size="xs" /> : <ArrowUpIcon className="size-3.5" />}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
