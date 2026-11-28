import {
  sanitizeCollapsedUsageKeys,
  toggleCollapsedUsageKey,
} from "@t3tools/client-runtime/fork/usageCollapse/collapse";
import { create } from "zustand";

// fork: which provider blocks and machine groups of Usage > Limits are folded. A device-local
// preference like the sidebar's fold state, so it stays out of the synced client settings.
const STORAGE_KEY = "t3extend:usage-collapsed:v1";

interface PersistedUsageCollapse {
  /** Keys from `usageProviderCollapseKey` and `usageSectionCollapseKey`; open unless listed. */
  readonly collapsed: readonly string[];
}

const DEFAULT_STATE: PersistedUsageCollapse = { collapsed: [] };

function readPersisted(): PersistedUsageCollapse {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULT_STATE;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_STATE;
    return { collapsed: sanitizeCollapsedUsageKeys((parsed as Record<string, unknown>).collapsed) };
  } catch {
    return DEFAULT_STATE;
  }
}

export const useUsageCollapseStore = create<PersistedUsageCollapse>(() =>
  typeof window === "undefined" ? DEFAULT_STATE : readPersisted(),
);

export function useUsageCollapsed(key: string): boolean {
  return useUsageCollapseStore((state) => state.collapsed.includes(key));
}

export function toggleUsageCollapsed(key: string) {
  const collapsed = toggleCollapsedUsageKey(useUsageCollapseStore.getState().collapsed, key);
  useUsageCollapseStore.setState({ collapsed });
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ collapsed }));
  } catch {}
}
