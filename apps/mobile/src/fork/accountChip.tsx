// fork: account initials and pace labels shared by the single and multi-account views.
import {
  usageAccountHue,
  usageEmailInitials,
} from "@t3tools/client-runtime/fork/antigravityAccounts/usageRows";
import { msg } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../components/ui/AppText";

export const PACE_LABEL = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
} as const;

export function AccountChip({ email }: { readonly email: string }) {
  const hue = usageAccountHue(email);
  return (
    <View
      className="size-5 items-center justify-center rounded-full"
      style={{ backgroundColor: `hsl(${hue}, 45%, 82%)` }}
    >
      <Text className="text-[9px] font-t3-bold" style={{ color: `hsl(${hue}, 45%, 28%)` }}>
        {usageEmailInitials(email)}
      </Text>
    </View>
  );
}
