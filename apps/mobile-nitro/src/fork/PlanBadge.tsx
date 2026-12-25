// fork: same subscription badge as the other clients.
import { planColors } from "@t3tools/client-runtime/fork/subscriptionPlan";
import { Text, View } from "nitro-ui-renderer";

import { useTheme } from "../ui/theme.ts";

export function PlanBadge({ plan }: { readonly plan: string | undefined }) {
  const theme = useTheme();
  if (!plan) return null;
  const { light, dark } = planColors(plan);
  const isDark = theme.appearance === "dark";
  return (
    <View
      layout={{ maxWidth: 132, flexShrink: 1, paddingHorizontal: 6, paddingVertical: 2 }}
      style={{ background: isDark ? dark : light, cornerRadius: 4 }}
    >
      <Text fontSize={12} fontWeight="medium" numberOfLines={1} color={isDark ? light : dark}>
        {plan}
      </Text>
    </View>
  );
}
