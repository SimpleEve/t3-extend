import { userEvent } from "vite-plus/test/browser";
import { expect, it } from "vite-plus/test";

import themeLookCss from "./themeLook.css?raw";

// fork: a side panel's plain wrappers are cleared by themeLook.css, but a variant on the same element
// (hover, selected) keeps winning over the clear, and a wrapper that is not marked keeps its fill.
const UTILITIES = `@layer theme, base, clerk, components, utilities;
@layer utilities {
  .bg-background { background-color: rgb(250, 0, 0); }
  .hover\\:bg-accent:hover { background-color: rgb(0, 0, 250); }
}`;

it("clears a marked wrapper by order and still lets a hover color win", async () => {
  const style = document.createElement("style");
  style.textContent = `${UTILITIES}\n${themeLookCss}`;
  document.head.append(style);
  const root = document.createElement("div");
  root.id = "root";
  root.innerHTML = `<div data-right-panel-cell>
    <div id="plain" data-panel-wrapper class="bg-background"></div>
    <div id="hover" data-panel-wrapper class="bg-background hover:bg-accent" style="height:20px"></div>
    <div id="unmarked" class="bg-background"></div>
  </div>`;
  document.body.append(root);
  document.documentElement.dataset.themeBackground = "";
  try {
    const color = (id: string) => getComputedStyle(root.querySelector(`#${id}`)!).backgroundColor;
    expect(color("plain")).toBe("rgba(0, 0, 0, 0)");
    expect(color("hover")).toBe("rgba(0, 0, 0, 0)");
    expect(color("unmarked")).toBe("rgb(250, 0, 0)");

    await userEvent.hover(root.querySelector("#hover")!);
    expect(color("hover")).toBe("rgb(0, 0, 250)");
  } finally {
    delete document.documentElement.dataset.themeBackground;
    root.remove();
    style.remove();
  }
});

it("leaves a panel outside #root alone", () => {
  const style = document.createElement("style");
  style.textContent = `${UTILITIES}\n${themeLookCss}`;
  document.head.append(style);
  const sheet = document.createElement("div");
  sheet.innerHTML = `<div data-right-panel-cell><div id="plain" data-panel-wrapper class="bg-background"></div></div>`;
  document.body.append(sheet);
  document.documentElement.dataset.themeBackground = "";
  try {
    expect(getComputedStyle(sheet.querySelector("#plain")!).backgroundColor).toBe("rgb(250, 0, 0)");
  } finally {
    delete document.documentElement.dataset.themeBackground;
    sheet.remove();
    style.remove();
  }
});
