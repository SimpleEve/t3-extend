import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const ALL_ENVIRONMENTS = "all";

/** Environment picker at the top of the sidebar's project filter; hidden with one environment. */
export function SidebarEnvironmentSelect({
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

  const sorted = environments.toSorted((a, b) => a.label.localeCompare(b.label));
  const items: Record<string, string> = { [ALL_ENVIRONMENTS]: gt`All environments` };
  for (const entry of sorted) items[entry.environmentId] = entry.label;

  return (
    <div className="flex items-center gap-2 border-b px-3 py-1.5">
      <span className="shrink-0 text-xs text-muted-foreground">
        <T>Environment</T>
      </span>
      <Select
        value={environmentId ?? ALL_ENVIRONMENTS}
        items={items}
        onValueChange={(value) => {
          if (value === ALL_ENVIRONMENTS) onEnvironmentChange(null);
          else {
            const entry = environments.find((candidate) => candidate.environmentId === value);
            if (entry) onEnvironmentChange(entry.environmentId);
          }
        }}
      >
        <SelectTrigger
          size="xs"
          variant="ghost"
          aria-label={gt`Filter threads by environment`}
          className="ml-auto min-w-0 max-w-48"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value={ALL_ENVIRONMENTS}>
            <T>All environments</T>
          </SelectItem>
          {sorted.map((entry) => {
            const duplicateName = environments.some(
              (other) => other !== entry && other.label === entry.label,
            );
            const offline = !connectedEnvironmentIds.includes(entry.environmentId);
            return (
              <SelectItem key={entry.environmentId} value={entry.environmentId}>
                <span className="flex min-w-0 flex-col">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate">{entry.label}</span>
                    {offline ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">
                        <T>Offline</T>
                      </span>
                    ) : null}
                  </span>
                  {duplicateName ? (
                    <span className="max-w-56 truncate text-2xs text-muted-foreground">
                      {entry.environmentId}
                    </span>
                  ) : null}
                </span>
              </SelectItem>
            );
          })}
        </SelectPopup>
      </Select>
    </div>
  );
}
