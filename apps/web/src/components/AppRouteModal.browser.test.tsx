import { redirect, useLocation } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../test/render";
import { useCommitOnBlur } from "../hooks/useCommitOnBlur";
import { useAppModalPeek } from "../fork/appModalPeek"; // fork: peek behind the modal
import { AppRouteModal } from "./AppRouteModal";

vi.mock("./chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

function CommitOnBlurField({ onCommit }: { onCommit: (next: string) => void }) {
  return <input aria-label="Instructions" {...useCommitOnBlur("", onCommit)} />;
}

describe("AppRouteModal", () => {
  it("commits a focused field when Esc closes it", async () => {
    const onCommit = vi.fn();
    await using _screen = await render(
      <AppRouteModal label="Settings">
        <CommitOnBlurField onCommit={onCommit} />
      </AppRouteModal>,
      { router: "/settings/general" },
    );

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    await userEvent.keyboard("{Escape}");

    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });

  // fork: the theme studio's color picker hides the modal to pick from the page behind it
  it("lets the page behind be used while it is peeked behind, and comes back as it was", async () => {
    const onBehindClick = vi.fn();
    await using _screen = await render(
      <>
        <button type="button" onClick={onBehindClick}>
          behind
        </button>
        <AppRouteModal label="Settings">
          <input aria-label="Draft" />
        </AppRouteModal>
      </>,
      { router: "/settings/general" },
    );
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect.element(settings).toBeVisible();
    await page.getByRole("textbox", { name: "Draft" }).fill("kept");

    // Hidden, not unmounted: the draft survives, and role queries skip what is hidden.
    const popup = () => document.querySelector("[data-app-modal]");
    await act(() => useAppModalPeek.getState().setPeeking(true));
    expect(popup()).not.toBeNull();
    expect(getComputedStyle(popup()!).visibility).toBe("hidden");
    await page.getByRole("button", { name: "behind" }).click();
    expect(onBehindClick).toHaveBeenCalledOnce();

    await act(() => useAppModalPeek.getState().setPeeking(false));
    expect(getComputedStyle(popup()!).visibility).toBe("visible");
    await expect.element(settings).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: "Draft" })).toHaveValue("kept");
  });

  // regression: #42075. Navigation: Back (mod+[) leaves the Settings route without closing the dialog.
  it("commits a focused field when the route goes back", async () => {
    const onCommit = vi.fn();
    function SettingsRoute() {
      const pathname = useLocation({ select: (location) => location.pathname });
      return pathname.startsWith("/settings") ? (
        <AppRouteModal label="Settings">
          <CommitOnBlurField onCommit={onCommit} />
        </AppRouteModal>
      ) : null;
    }
    await using screen = await render(<SettingsRoute />, { router: "/" });
    // The app redirects /settings, and the router skips onBeforeNavigate after a redirect.
    screen.router!.routeTree.update({
      beforeLoad: ({ location }: { location: { pathname: string } }) => {
        if (location.pathname === "/settings") throw redirect({ to: "/settings/general" });
      },
    });
    await screen.router!.navigate({ to: "/settings" });

    await page.getByRole("textbox", { name: "Instructions" }).fill("Keep titles short");
    screen.router!.history.back();

    await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledWith("Keep titles short");
  });
});
