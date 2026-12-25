// fork: show subscription tiers in account lists and usage reports.
import { planColors } from "@t3tools/client-runtime/fork/subscriptionPlan";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";

/** Same size and shape as the "In use" / "Current" pill beside it; no badge for an unnamed tier. */
export function PlanBadge({
  plan,
  textRole,
}: {
  readonly plan: string | null | undefined;
  /** The text role the neighbouring pill uses, so both read at one size. */
  readonly textRole?: "footnote";
}) {
  const { themeAppearance } = useAppearancePreferences();
  if (!plan) return null;
  const { light, dark } = planColors(plan);
  const isDark = themeAppearance === "dark";
  return (
    <View
      className="max-w-36 shrink rounded px-1.5 py-0.5"
      style={{ backgroundColor: isDark ? dark : light }}
    >
      <Text
        numberOfLines={1}
        {...(textRole === undefined ? {} : { textRole })}
        style={{ color: isDark ? light : dark }}
        className={textRole === undefined ? "text-xs font-t3-medium" : undefined}
      >
        {plan}
      </Text>
    </View>
  );
}

export function ProviderNameWithPlan({
  name,
  plan,
}: {
  readonly name: string;
  readonly plan: string | undefined;
}) {
  return (
    <View className="min-w-0 flex-row flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <Text textRole="body" className="max-w-full text-foreground" numberOfLines={1}>
        {name}
      </Text>
      <PlanBadge plan={plan} textRole="footnote" />
    </View>
  );
}
