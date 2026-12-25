// fork: bottom-left sidebar footer icon button for Project Board (placed right beside Usage).
import { useLocation, useRouter } from "@tanstack/react-router";
import { LayoutDashboardIcon } from "lucide-react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../../components/ui/sidebar";
import { useT } from "../../hooks/useT";
import { navigateToTabTarget } from "../chatTabsNavigation";
import { useChatTabsStore } from "../chatTabsStore";
import { useBoardNeedsYouCount } from "./boardStore";

export function ForkSidebarBoardUtilityItem() {
  const t = useT();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const needsYouCount = useBoardNeedsYouCount();

  const boardActive = pathname === "/board" || pathname === "/board/";
  const boardLabel = needsYouCount > 0 ? `${t("Board")} (${needsYouCount})` : t("Board");

  const handleClick = () => {
    if (isMobile) setOpenMobile(false);
    if (!boardActive) {
      void router.navigate({ to: "/board" });
      return;
    }
    const { tabs, activeId } = useChatTabsStore.getState();
    const previous = tabs.find((tab) => tab.id === activeId);
    if (previous) void navigateToTabTarget(router, previous.target, { replace: true });
    else void router.navigate({ to: "/", replace: true });
  };

  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={boardLabel}
            data-fork-board-utility=""
            isActive={boardActive}
            aria-pressed={boardActive}
            onClick={handleClick}
            size="icon"
          >
            <LayoutDashboardIcon />
          </SidebarMenuButton>
        }
        label={boardLabel}
      />
      {needsYouCount > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
        />
      ) : null}
    </SidebarMenuItem>
  );
}
