import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const ALL_ENVIRONMENTS = "";

/** Environment tabs at the top of the sidebar's project filter; hidden with one environment. */
export function SidebarEnvironmentTabs({
  environments,
  connectedEnvironmentIds,
  environmentId,
  onEnvironmentChange,
}: {
  environments: readonly { environmentId: EnvironmentId; label: string }[];
  connectedEnvironmentIds: readonly EnvironmentId[];
  environmentId: EnvironmentId | null;
  onEnvironmentChange: (id: EnvironmentId | null) => void;
}) {
  const gt = useGT();
  if (environments.length < 2) return null;

  return (
    <div className="border-b px-2 py-1.5">
      <ToggleGroup
        aria-label={gt`Filter threads by environment`}
        size="xs"
        className="w-full *:min-w-0 *:flex-1"
        value={[environmentId ?? ALL_ENVIRONMENTS]}
        onValueChange={(next) => {
          const value = next[0];
          if (value === undefined) return;
          if (value === ALL_ENVIRONMENTS) onEnvironmentChange(null);
          else {
            const entry = environments.find((candidate) => candidate.environmentId === value);
            if (entry) onEnvironmentChange(entry.environmentId);
          }
        }}
      >
        <Toggle value={ALL_ENVIRONMENTS}>
          <span className="min-w-0 truncate">
            <T>All environments</T>
          </span>
        </Toggle>
        {environments
          .toSorted((a, b) => a.label.localeCompare(b.label))
          .map((entry) => {
            const duplicateName = environments.some(
              (other) => other !== entry && other.label === entry.label,
            );
            const offline = !connectedEnvironmentIds.includes(entry.environmentId);
            return (
              <SharedTooltipTrigger
                key={entry.environmentId}
                render={<Toggle value={entry.environmentId} />}
                label={
                  <span className="block max-w-64 [overflow-wrap:anywhere]">
                    {entry.label}
                    {offline ? (
                      <span className="block text-muted-foreground">
                        <T>Offline</T>
                      </span>
                    ) : null}
                    {duplicateName ? (
                      <span className="block text-muted-foreground">{entry.environmentId}</span>
                    ) : null}
                  </span>
                }
              >
                <span className={offline ? "min-w-0 truncate opacity-64" : "min-w-0 truncate"}>
                  {entry.label}
                </span>
              </SharedTooltipTrigger>
            );
          })}
      </ToggleGroup>
    </div>
  );
}
