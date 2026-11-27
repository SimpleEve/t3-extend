import { THEME_LOOK_LIMITS, ThemeLook } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  parseThemeLook,
  sanitizeThemeLook,
  themeBackgroundBlurSpace,
  themeBackgroundVeil,
  themeLookCssVariables,
  themeLooksEqual,
  withThemeLookValue,
} from "./forkThemeLook.ts";

const schemaAccepts = Schema.is(ThemeLook);
const HASH = "a".repeat(64);

describe("parseThemeLook", () => {
  it("accepts every field and treats an empty look as none", () => {
    const look = {
      fontUi: '"PingFang SC", system-ui',
      fontCode: "Menlo, monospace",
      radius: 0,
      density: 95,
      shadow: 0,
      chatWidth: "wide",
      glass: 40,
      background: HASH,
      backgroundOpacity: 25,
      backgroundBlur: 8,
      backgroundFit: "contain",
      backgroundPosition: "bottom-right",
      backgroundScope: "window",
    };
    expect(parseThemeLook(look)).toEqual(look);
    expect(schemaAccepts(look)).toBe(true);
    expect(parseThemeLook({})).toBeUndefined();
    expect(parseThemeLook(undefined)).toBeUndefined();
  });

  // The importer and the server schema must refuse the same values.
  it.each([
    ["radius too large", { radius: THEME_LOOK_LIMITS.radius.max + 1 }],
    ["density too small", { density: THEME_LOOK_LIMITS.density.min - 1 }],
    ["fractional shadow", { shadow: 99.5 }],
    ["glass as text", { glass: "40" }],
    ["background opacity above 100", { backgroundOpacity: 105 }],
    ["fractional background opacity", { backgroundOpacity: 32.5 }],
    ["background blur above 20", { backgroundBlur: 21 }],
    ["background blur as text", { backgroundBlur: "8" }],
    ["unknown fit", { backgroundFit: "zoom" }],
    ["unknown anchor", { backgroundPosition: "middle" }],
    ["unknown scope", { backgroundScope: "everywhere" }],
    ["unknown chat width", { chatWidth: "huge" }],
    ["font stack that loads a file", { fontUi: "url(https://example.com/a.woff)" }],
    ["font stack with a declaration", { fontCode: "Menlo; color: red" }],
    ["empty font stack", { fontUi: "" }],
    ["background that is not a hash", { background: "../../etc/passwd" }],
    ["background with capital digits", { background: "A".repeat(64) }],
  ])("refuses %s", (_label, look) => {
    expect(() => parseThemeLook(look)).toThrow();
    expect(schemaAccepts(look)).toBe(false);
  });

  it("refuses a setting it does not know instead of dropping it", () => {
    expect(() => parseThemeLook({ radius: 4, corners: 4 })).toThrow(/not a supported look/);
    expect(() => parseThemeLook("rounded")).toThrow();
  });

  it("names the choices a bad fit may take", () => {
    expect(() => parseThemeLook({ backgroundFit: "zoom" })).toThrow(
      'The look backgroundFit must be "cover", "contain", "stretch", "tile" or "center".',
    );
    expect(() => parseThemeLook({ chatWidth: "huge" })).toThrow(
      'The look chatWidth must be "comfortable", "wide" or "full".',
    );
  });
});

describe("sanitizeThemeLook", () => {
  it("keeps valid values, clamps numbers and drops the rest", () => {
    expect(
      sanitizeThemeLook({
        fontUi: "Georgia, serif",
        fontCode: "bad(stack)",
        radius: 99,
        density: 50.4,
        shadow: "strong",
        chatWidth: "huge",
        glass: Number.NaN,
        background: "not-a-hash",
        extra: true,
      }),
    ).toEqual({ fontUi: "Georgia, serif", radius: 24, density: 80 });
    expect(sanitizeThemeLook({ background: HASH })).toEqual({ background: HASH });
    expect(sanitizeThemeLook({ backgroundOpacity: 140 })).toEqual({ backgroundOpacity: 100 });
    expect(sanitizeThemeLook({ backgroundOpacity: -3 })).toEqual({ backgroundOpacity: 0 });
    expect(sanitizeThemeLook({ backgroundOpacity: "30" })).toBeUndefined();
    expect(sanitizeThemeLook({ backgroundBlur: 99.4 })).toEqual({ backgroundBlur: 20 });
    expect(
      sanitizeThemeLook({
        backgroundFit: "tile",
        backgroundPosition: "top",
        backgroundScope: "window",
      }),
    ).toEqual({ backgroundFit: "tile", backgroundPosition: "top", backgroundScope: "window" });
    expect(
      sanitizeThemeLook({ backgroundFit: "zoom", backgroundPosition: 3, backgroundScope: "all" }),
    ).toBeUndefined();
    expect(sanitizeThemeLook(null)).toBeUndefined();
    expect(sanitizeThemeLook({ chatWidth: "huge" })).toBeUndefined();
  });
});

describe("look values", () => {
  it("sets, clears and compares one setting", () => {
    const withRadius = withThemeLookValue(undefined, "radius", 2);
    expect(withRadius).toEqual({ radius: 2 });
    expect(themeLooksEqual(withRadius, { radius: 2 })).toBe(true);
    expect(themeLooksEqual(withRadius, { radius: 3 })).toBe(false);
    expect(themeLooksEqual(undefined, {})).toBe(true);
    expect(themeLooksEqual({ backgroundOpacity: 40 }, { backgroundOpacity: 35 })).toBe(false);
    expect(themeLooksEqual({ backgroundOpacity: 40 }, undefined)).toBe(false);
    expect(withThemeLookValue(withRadius, "radius", undefined)).toBeUndefined();
  });

  it("does not keep a setting that is set to its default, and reads an explicit default as none", () => {
    expect(
      withThemeLookValue({ radius: 2 }, "radius", THEME_LOOK_LIMITS.radius.default),
    ).toBeUndefined();
    expect(withThemeLookValue({ backgroundBlur: 6 }, "backgroundBlur", 0)).toBeUndefined();
    expect(withThemeLookValue({ radius: 2 }, "backgroundFit", "cover")).toEqual({ radius: 2 });
    expect(withThemeLookValue(undefined, "backgroundPosition", "center")).toBeUndefined();
    expect(withThemeLookValue(undefined, "backgroundOpacity", 30)).toBeUndefined();
    expect(withThemeLookValue(undefined, "backgroundOpacity", 35)).toEqual({
      backgroundOpacity: 35,
    });
    // A theme file that says the default out loud is the same look as one that does not.
    expect(themeLooksEqual({ backgroundFit: "cover", radius: 8 }, undefined)).toBe(true);
    expect(themeLooksEqual({ backgroundOpacity: 30 }, {})).toBe(true);
    expect(themeLooksEqual({ backgroundFit: "contain" }, { backgroundFit: "cover" })).toBe(false);
    // chatWidth has no default of its own: unset follows the user's setting.
    expect(themeLooksEqual({ chatWidth: "comfortable" }, undefined)).toBe(false);
  });
});

describe("themeLookCssVariables", () => {
  it("clears every variable when there is no look", () => {
    expect(Object.values(themeLookCssVariables(undefined)).every((value) => value === null)).toBe(
      true,
    );
  });

  it("writes the shape variables and scales shadows by strength", () => {
    const stock = themeLookCssVariables({ shadow: 100 });
    const flat = themeLookCssVariables({ shadow: 0 });
    expect(stock["--shadow-md"]).toBe(
      "0 4px 6px -1px rgb(0 0 0 / 0.100), 0 2px 4px -2px rgb(0 0 0 / 0.100)",
    );
    expect(flat["--shadow-md"]).toBe(
      "0 4px 6px -1px rgb(0 0 0 / 0.000), 0 2px 4px -2px rgb(0 0 0 / 0.000)",
    );
    expect(themeLookCssVariables({ radius: 0, density: 80 })).toMatchObject({
      "--radius": "0rem",
      "--spacing": "0.2rem",
    });
  });

  it("lets the larger corner sizes shrink with the radius, so zero is square everywhere", () => {
    // index.css derives each tier as `--radius ± step × --radius-grow`, clamped at zero.
    const grow = (radius: number) => themeLookCssVariables({ radius })["--radius-grow"];
    expect(grow(0)).toBe("0");
    expect(grow(4)).toBe("0.5");
    expect(grow(8)).toBe("1");
    expect(grow(24)).toBe("1");
    expect(themeLookCssVariables(undefined)["--radius-grow"]).toBeNull();
    expect(themeLookCssVariables({ radius: 0 })["--control-radius"]).toBe("0rem");
  });

  it("derives panel opacity and blur from glass, and none from zero", () => {
    expect(themeLookCssVariables({ glass: 40 })).toMatchObject({
      "--theme-panel-alpha": "60%",
      "--theme-panel-blur": "10px",
    });
    expect(themeLookCssVariables({ glass: 0 })["--theme-panel-alpha"]).toBeNull();
  });

  it("covers a background image with the background color, by 100 minus its opacity", () => {
    expect(themeLookCssVariables({ backgroundOpacity: 10 })["--theme-background-veil"]).toBe(
      "color-mix(in srgb, var(--background) 90%, transparent)",
    );
    expect(themeLookCssVariables({ backgroundOpacity: 100 })["--theme-background-veil"]).toBe(
      "color-mix(in srgb, var(--background) 0%, transparent)",
    );
    expect(themeLookCssVariables({ backgroundOpacity: 0 })["--theme-background-veil"]).toBe(
      "color-mix(in srgb, var(--background) 100%, transparent)",
    );
  });

  it("leaves the veil to its default of 30% visible when the look sets none", () => {
    expect(themeLookCssVariables({ radius: 4 })["--theme-background-veil"]).toBeNull();
    expect(THEME_LOOK_LIMITS.backgroundOpacity.default).toBe(30);
    expect(themeBackgroundVeil()).toBe("color-mix(in srgb, var(--background) 70%, transparent)");
    expect(themeBackgroundVeil(250)).toBe("color-mix(in srgb, var(--background) 0%, transparent)");
  });

  it("maps fit and anchor to size, repeat and position, and leaves each null when unset", () => {
    expect(themeLookCssVariables({ backgroundFit: "contain" })).toMatchObject({
      "--theme-background-size": "contain",
      "--theme-background-repeat": "no-repeat",
      "--theme-background-position": null,
    });
    expect(themeLookCssVariables({ backgroundFit: "tile" })).toMatchObject({
      "--theme-background-size": "var(--theme-background-natural, auto)",
      "--theme-background-repeat": "repeat",
    });
    expect(themeLookCssVariables({ backgroundFit: "stretch" })["--theme-background-size"]).toBe(
      "100% 100%",
    );
    expect(themeLookCssVariables({ backgroundFit: "center" })).toMatchObject({
      "--theme-background-size": "var(--theme-background-natural, auto)",
      "--theme-background-repeat": "no-repeat",
    });
    expect(themeLookCssVariables({ backgroundPosition: "bottom-right" })).toMatchObject({
      "--theme-background-position": "right bottom",
      "--theme-background-size": null,
    });
    expect(
      themeLookCssVariables({ backgroundPosition: "top" })["--theme-background-position"],
    ).toBe("center top");
    const none = themeLookCssVariables(undefined);
    expect(none["--theme-background-size"]).toBeNull();
    expect(none["--theme-background-position"]).toBeNull();
  });

  it("measures blur in image pixels only for images that keep their size", () => {
    expect(themeBackgroundBlurSpace(undefined)).toBe("view");
    expect(themeBackgroundBlurSpace("cover")).toBe("view");
    expect(themeBackgroundBlurSpace("tile")).toBe("image");
    expect(themeBackgroundBlurSpace("center")).toBe("image");
  });
});
