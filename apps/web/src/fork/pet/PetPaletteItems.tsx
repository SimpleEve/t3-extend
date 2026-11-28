// fork: command palette entries for the desktop pet. They are listed only in the desktop app.
import { PawPrintIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { useT } from "~/hooks/useT";
import { getPetBridge } from "./petBridge";

export function useCommandPalettePetItems(): CommandPaletteActionItem[] {
  const t = useT();
  const bridge = getPetBridge();
  if (bridge === undefined) return [];
  return [
    {
      kind: "action",
      value: "action:pet:toggle",
      title: t("Pet: Show or hide the desktop pet"),
      searchTerms: ["pet", "desktop pet", "mascot", "show", "hide", "toggle"],
      icon: <PawPrintIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pet.toggle",
      run: () => bridge.toggle("visibility"),
    },
    {
      kind: "action",
      value: "action:pet:orb",
      title: t("Pet: Collapse to an orb or expand"),
      searchTerms: ["pet", "desktop pet", "orb", "collapse", "expand", "ball"],
      icon: <PawPrintIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pet.orb",
      run: () => bridge.toggle("orb"),
    },
  ];
}
