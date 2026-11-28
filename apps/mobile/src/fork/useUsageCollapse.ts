// fork: which parts of Usage > Limits are folded, kept in this device's preferences.
import { toggleCollapsedUsageKey } from "@t3tools/client-runtime/fork/usageCollapse/collapse";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom, saveMobilePreferences } from "../state/preferences";
import { useAtomCommand } from "../state/use-atom-command";

export function useUsageCollapse() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferences);
  const collapsed = loaded ? (preferences.value.usageCollapsedGroups ?? []) : [];
  // The transform reads the optimistic list, so two presses in one frame fold two different parts.
  const toggle = (key: string) => {
    if (!loaded) return;
    void save({
      transform: (current) => ({
        usageCollapsedGroups: toggleCollapsedUsageKey(current.usageCollapsedGroups ?? [], key),
      }),
    });
  };
  return { collapsed, toggle } as const;
}
