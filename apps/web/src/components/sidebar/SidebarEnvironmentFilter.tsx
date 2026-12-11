import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ServerIcon } from "lucide-react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

export function SidebarEnvironmentFilter({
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

  const selected = environments.find((entry) => entry.environmentId === environmentId);
  const environment = selected?.label;
  const label = environment
    ? gt`Filter threads by environment: ${{ environment }}`
    : gt`Filter threads by environment`;

  return (
    <Menu>
      <MenuTrigger
        render={<SidebarHeaderIconButton label={label} isActive={selected !== undefined} />}
      >
        <ServerIcon />
      </MenuTrigger>
      <MenuPopup align="end" className="w-56">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Environment</T>
          </MenuGroupLabel>
          <MenuRadioGroup
            value={environmentId ?? ""}
            onValueChange={(value) => {
              if (value === "") onEnvironmentChange(null);
              else {
                const entry = environments.find((candidate) => candidate.environmentId === value);
                if (entry) onEnvironmentChange(entry.environmentId);
              }
            }}
          >
            <MenuRadioItem value="" closeOnClick>
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  <T>All environments</T>
                </span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
            {environments
              .toSorted((a, b) => a.label.localeCompare(b.label))
              .map((entry) => {
                const duplicateName = environments.some(
                  (other) => other !== entry && other.label === entry.label,
                );
                return (
                  <SharedTooltipTrigger
                    key={entry.environmentId}
                    render={<MenuRadioItem value={entry.environmentId} closeOnClick />}
                    label={
                      <span className="block max-w-64 [overflow-wrap:anywhere]">
                        {entry.label}
                        {duplicateName ? (
                          <span className="block text-muted-foreground">{entry.environmentId}</span>
                        ) : null}
                      </span>
                    }
                    disabled={!duplicateName && entry.label.length < 14}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{entry.label}</span>
                        {duplicateName ? (
                          <>
                            {" "}
                            <span className="block truncate text-2xs text-muted-foreground">
                              {entry.environmentId}
                            </span>
                          </>
                        ) : null}
                      </span>
                      {!connectedEnvironmentIds.includes(entry.environmentId) ? (
                        <>
                          {" "}
                          <span className="shrink-0 text-2xs text-muted-foreground">
                            <T>Offline</T>
                          </span>
                        </>
                      ) : null}
                      <MenuRadioItemIndicator />
                    </span>
                  </SharedTooltipTrigger>
                );
              })}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
