import type { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { RuntimeManagerPage, type RuntimeManagerTab } from "../fork/runtime/RuntimeManagerPage";

interface RuntimeRouteSearch {
  readonly tab?: RuntimeManagerTab;
  readonly env?: EnvironmentId;
}

const VALID_TABS = new Set<string>(["quick", "worktrees", "caches", "ports", "browsers"]);

export const Route = createFileRoute("/_chat/runtime")({
  validateSearch: (search: Record<string, unknown>): RuntimeRouteSearch => {
    const rawTab =
      typeof search.tab === "string" && VALID_TABS.has(search.tab)
        ? (search.tab as RuntimeManagerTab)
        : undefined;
    const rawEnv =
      typeof search.env === "string" && search.env.trim().length > 0
        ? (search.env.trim() as EnvironmentId)
        : undefined;
    return {
      ...(rawTab !== undefined ? { tab: rawTab } : {}),
      ...(rawEnv !== undefined ? { env: rawEnv } : {}),
    };
  },
  component: RuntimeRouteComponent,
});

function RuntimeRouteComponent() {
  const search = Route.useSearch();
  return <RuntimeManagerPage initialTab={search.tab} initialEnvironmentId={search.env ?? null} />;
}
