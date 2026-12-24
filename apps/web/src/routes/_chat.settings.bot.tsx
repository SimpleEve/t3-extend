// fork: the same Bot profile is editable here and from the topic header.
import { createFileRoute } from "@tanstack/react-router";

import { BotSettingsPage } from "../fork/bot/BotSettingsDialog";

export const Route = createFileRoute("/_chat/settings/bot")({
  component: BotSettingsPage,
});
