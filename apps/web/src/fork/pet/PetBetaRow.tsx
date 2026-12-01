// fork: desktop pet. Its switch in Settings → Labs, the only way to turn on this beta; the
// desktop app only.
import { Link } from "@tanstack/react-router";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { Switch } from "~/components/ui/switch";
import { useT } from "~/hooks/useT";
import { usePetSettings } from "./usePetSettings";

export function PetBetaRow() {
  const t = useT();
  const setting = useSearchableSetting();
  const pet = usePetSettings();
  if (!pet.available || pet.settings === null) return null;
  const on = pet.settings.enabled;
  return (
    <SettingsRow
      {...setting("desktop-pet-beta")}
      title={t("Desktop pet")}
      description={
        <>
          {t(
            "A small companion on your desktop that shows when a thread needs you, failed, or finished. Click it to open the app, at the thread that needs you.",
          )}
          {on ? (
            <>
              {" "}
              <Link to="/settings/pet" className="underline underline-offset-2">
                {t("Pet settings")}
              </Link>
            </>
          ) : null}
        </>
      }
      control={
        <Switch
          checked={on}
          onCheckedChange={(checked) => void pet.update({ enabled: Boolean(checked) })}
          aria-label={t("Desktop pet")}
        />
      }
    />
  );
}
