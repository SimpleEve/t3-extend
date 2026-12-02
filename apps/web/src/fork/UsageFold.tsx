// fork: the pieces a folded part of Usage > Limits is made of: the arrow, and what it still says.
import {
  usageTone,
  type UsageSummary,
  type UsageTone,
} from "@t3tools/client-runtime/fork/usageCollapse/collapse";
import { usageWindowLabel } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";

import { cn } from "../lib/utils";

const TONE_CLASS: Record<UsageTone, string> = {
  low: "text-destructive-foreground",
  warning: "text-warning-foreground",
  ok: "text-foreground",
};

/** Points right when folded and down when open; turned once by a class, never animated on a loop. */
export function FoldChevron({ open }: { readonly open: boolean }) {
  return (
    <ChevronRightIcon
      aria-hidden
      className={cn("size-3.5 shrink-0 text-muted-foreground", open && "rotate-90")}
    />
  );
}

/** The tightest window a folded part has, with its share left coloured by how tight it is. */
export function FoldSummary({ summary }: { readonly summary: UsageSummary | null }) {
  const gt = useGT();
  const m = useMessages();
  if (summary === null) return null;
  const text = gt("{remaining}% left", { remaining: summary.remaining });
  return (
    <span className="ml-auto flex min-w-0 shrink-0 items-baseline gap-1.5 text-xs font-normal tabular-nums">
      <span className="hidden max-w-64 truncate text-2xs text-muted-foreground @sm/usage:inline">
        {usageWindowLabel(summary.label, m)}
      </span>
      <span className={cn("font-medium", TONE_CLASS[usageTone(summary.remaining)])}>{text}</span>
    </span>
  );
}
