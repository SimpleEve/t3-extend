// fork: the pieces a folded part of Usage > Limits is made of: the arrow, and what it still says.
import {
  usageTone,
  type UsageSummary,
  type UsageTone,
} from "@t3tools/client-runtime/fork/usageCollapse/collapse";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { cn } from "../lib/cn";

const TONE_CLASS: Record<UsageTone, string> = {
  low: "text-danger-foreground",
  warning: "text-warning-foreground",
  ok: "text-foreground",
};

export function FoldChevron({ open }: { readonly open: boolean }) {
  return (
    <SymbolView
      name={open ? "chevron.down" : "chevron.right"}
      size={12}
      tintColorClassName="accent-icon"
    />
  );
}

/** The tightest window a folded part has, with its share left coloured by how tight it is. */
export function FoldSummary({ summary }: { readonly summary: UsageSummary | null }) {
  const gt = useGT();
  if (summary === null) return null;
  return (
    <View className="ml-auto shrink-0 items-end">
      <Text
        className={cn(
          "text-xs font-t3-medium tabular-nums",
          TONE_CLASS[usageTone(summary.remaining)],
        )}
      >
        {gt("{remaining}% left", { remaining: summary.remaining })}
      </Text>
    </View>
  );
}
