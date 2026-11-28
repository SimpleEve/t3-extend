// fork: desktop pet. What the main window does for the pet: works out the status the pet shows
// and hands it over (so the pet page needs no connections of its own), opens the thread a click on
// the pet points at, opens the pet's settings, and offers the pet once to anyone who has not met it.
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { PetBridge } from "@t3tools/shared/desktopPet";
import {
  parsePetOpenThreadAction,
  PET_MENU_ACTION_OPEN_SETTINGS,
} from "@t3tools/shared/desktopPet";
import { useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useEffect } from "react";

import { Button } from "~/components/ui/button";
import { useT } from "~/hooks/useT";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { getPetBridge } from "./petBridge";
import { petFeedAtom, petFilterKey } from "./petStatusAtom";
import { usePetSettings } from "./usePetSettings";

function PetIntroCard() {
  const t = useT();
  const pet = usePetSettings();
  const { settings } = pet;
  if (!pet.available || settings === null || settings.enabled || settings.introDismissed) {
    return null;
  }
  const dismiss = () => void pet.update({ introDismissed: true });
  return (
    <section
      aria-label={t("Desktop pet")}
      className="fixed right-4 bottom-4 z-50 w-80 rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-lg"
    >
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        className="absolute top-2 right-2"
        aria-label={t("Dismiss")}
        onClick={dismiss}
      >
        <XIcon className="size-3.5" />
      </Button>
      <h2 className="pr-6 text-sm font-medium">{t("Meet your desktop pet")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {t(
          "A small companion that shows when a thread needs you, failed, or finished. Click it to open the app, at the thread that needs you. You can change this later in Settings → Desktop pet.",
        )}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={dismiss}>
          {t("Not now")}
        </Button>
        <Button size="sm" onClick={() => void pet.update({ enabled: true, introDismissed: true })}>
          {t("Turn on")}
        </Button>
      </div>
    </section>
  );
}

function PetStatusPublisher({
  bridge,
  projectFilter,
}: {
  readonly bridge: PetBridge;
  readonly projectFilter: readonly string[];
}) {
  const update = useAtomValue(petFeedAtom(petFilterKey(projectFilter)));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the status to the pet window through the desktop process
  useEffect(() => {
    bridge.publishStatus(update);
  }, [bridge, update]);
  return null;
}

export function PetMainWindowCoordinator() {
  const router = useRouter();
  const pet = usePetSettings();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pet's window asks the main window to navigate over the desktop menu-action channel
  useEffect(() => {
    const bridge = getPetBridge();
    const open = (action: string) => {
      if (action === PET_MENU_ACTION_OPEN_SETTINGS) {
        void router.navigate({ to: "/settings/pet" });
        return true;
      }
      const target = parsePetOpenThreadAction(action);
      if (target === null) return false;
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          scopeThreadRef(target.environmentId as EnvironmentId, target.threadId as ThreadId),
        ),
      });
      return true;
    };
    const stop = window.desktopBridge?.onMenuAction((action) => {
      // The desktop process keeps the action until it is collected; hearing it here settles it.
      if (open(action)) void bridge?.takePendingAction();
    });
    // A click on the pet can open this window and ask for a thread before this page was ready
    // to hear it, so it asks for whatever it missed.
    // The desktop process hands each action over once, so this applies it even if the effect was
    // already re-run (React mounts it twice in development) by the time the answer comes back.
    void bridge?.takePendingAction().then((action) => {
      if (action !== null) open(action);
    });
    return () => stop?.();
  }, [router]);
  const bridge = getPetBridge();
  if (bridge === undefined) return null;
  return (
    <>
      {pet.settings?.enabled === true ? (
        <PetStatusPublisher bridge={bridge} projectFilter={pet.settings.projectFilter} />
      ) : null}
      <PetIntroCard />
    </>
  );
}
