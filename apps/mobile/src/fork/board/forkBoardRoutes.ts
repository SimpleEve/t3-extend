// fork: root stack screen definitions for mobile Project Board and Master Bot, kept here to keep Stack.tsx minimal.
import { createNativeStackScreen } from "@react-navigation/native-stack";
import { getUiLocale, translate } from "@t3tools/client-runtime/i18n";

import { pageRoute, sheetRoute } from "../../features/layout/route-options";
import {
  BoardArchiveSheet,
  BoardCreateTaskSheet,
  BoardExtractFromThreadSheet,
  BoardIntakeSettingsSheet,
} from "./BoardDialogsSheets";
import { BoardQuickCaptureSheet } from "./BoardQuickCaptureSheet";
import { BoardTaskDetailScreen } from "./BoardTaskDetailScreen";
import { BotModelPickerScreen } from "../bot/botModelPickerStore";
import { BotNewTopicScreen } from "../bot/BotNewTopicScreen";
import { BotScreen } from "../bot/BotScreen";
import { BotSchedulesScreen } from "../bot/BotSchedulesScreen";
import { BotSettingsScreen } from "../bot/BotSettingsScreen";
import { BotTopicHistorySheet } from "../bot/BotTopicHistorySheet";
import { BotTopicScreen } from "../bot/BotTopicScreen";

export const botSettingsScreen = (options: object) =>
  createNativeStackScreen({
    screen: BotSettingsScreen,
    linking: "settings/bot",
    options: {
      ...options,
      get title() {
        return translate(getUiLocale(), "Bot settings");
      },
    },
  });

export const forkBoardAndBotScreens = (modelPickerOptions: object) => ({
  BoardTaskDetail: createNativeStackScreen({
    screen: BoardTaskDetailScreen,
    options: pageRoute(),
  }),
  BoardQuickCapture: createNativeStackScreen({
    screen: BoardQuickCaptureSheet,
    options: sheetRoute({ detent: 0.72, androidFit: true }),
  }),
  BoardCreateTask: createNativeStackScreen({
    screen: BoardCreateTaskSheet,
    options: sheetRoute({ detent: 0.85, android: "card", itemStyle: "editor" }),
  }),
  BoardArchive: createNativeStackScreen({
    screen: BoardArchiveSheet,
    options: sheetRoute({ detent: 0.78, androidMaxDetent: 0.95 }),
  }),
  BoardIntakeSettings: createNativeStackScreen({
    screen: BoardIntakeSettingsSheet,
    options: sheetRoute({ detent: 0.65, androidFit: true }),
  }),
  BoardExtractFromThread: createNativeStackScreen({
    screen: BoardExtractFromThreadSheet,
    options: sheetRoute({ detent: 0.78, androidMaxDetent: 0.95 }),
  }),
  BotHome: createNativeStackScreen({
    screen: BotScreen,
    options: pageRoute(),
  }),
  BotTopic: createNativeStackScreen({
    screen: BotTopicScreen,
    options: pageRoute({ duoMinimize: "onScrollUp" }),
  }),
  BotNewTopic: createNativeStackScreen({
    screen: BotNewTopicScreen,
    options: pageRoute(),
  }),
  BotTopicHistory: createNativeStackScreen({
    screen: BotTopicHistorySheet,
    options: sheetRoute({ detent: 0.78, androidMaxDetent: 0.95 }),
  }),
  BotSchedules: createNativeStackScreen({
    screen: BotSchedulesScreen,
    options: pageRoute(),
  }),
  BotModelPicker: createNativeStackScreen({
    screen: BotModelPickerScreen,
    options: modelPickerOptions,
  }),
});
