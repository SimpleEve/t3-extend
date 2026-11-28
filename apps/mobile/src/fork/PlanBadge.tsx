// fork: a small badge naming the subscription tier Google reports for an Antigravity account.
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";

/** Same size and shape as the "In use" / "Current" pill beside it; no badge for an unnamed tier. */
export function PlanBadge({
  plan,
  textRole,
}: {
  readonly plan: string | null | undefined;
  /** The text role the neighbouring pill uses, so both read at one size. */
  readonly textRole?: "footnote";
}) {
  if (!plan) return null;
  return (
    <View className="max-w-24 shrink rounded bg-subtle px-1.5 py-0.5">
      <Text
        numberOfLines={1}
        {...(textRole === undefined ? {} : { textRole })}
        className={
          textRole === undefined
            ? "text-xs font-t3-medium text-foreground-muted"
            : "text-foreground-muted"
        }
      >
        {plan}
      </Text>
    </View>
  );
}
