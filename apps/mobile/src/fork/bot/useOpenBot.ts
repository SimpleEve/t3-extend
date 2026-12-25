// fork: the Bot hub opens above the current list and leaves its tab selected.
import { StackActions, useNavigation } from "@react-navigation/native";
import { Keyboard } from "react-native";
import { useT } from "../../hooks/useT";
import { useIsBoardBotTabHidden } from "../board/boardStore";

export const BOT_TOOLBAR_ICON = {
  type: "image",
  source: require("../../../assets/icons/bot.png"),
  tinted: true,
} as const;

export function useOpenBot() {
  const navigation = useNavigation();
  const t = useT();
  const hidden = useIsBoardBotTabHidden("bot");
  if (hidden) return null;
  return {
    accessibilityLabel: t("Open Bot"),
    onPress: () => {
      Keyboard.dismiss();
      navigation.dispatch(StackActions.push("BotHome"));
    },
  };
}
