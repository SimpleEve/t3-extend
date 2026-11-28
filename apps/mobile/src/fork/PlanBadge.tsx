// fork: a small badge naming the subscription tier Google reports for an Antigravity account.
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";

/** Nothing for an account Google named no tier for: a tier is never guessed. */
export function PlanBadge({ plan }: { readonly plan: string | null | undefined }) {
  if (!plan) return null;
  return (
    <View className="max-w-24 shrink rounded border border-border px-1.5 py-0.5">
      <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground-muted">
        {plan}
      </Text>
    </View>
  );
}
