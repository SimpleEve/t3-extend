import * as Schema from "effect/Schema";

import { ChatWidth } from "./settings.ts";

// fork: a theme's "look" is everything about it that is not a color: fonts, shape, density,
// shadow, chat width and panel glass. Every field is optional and bounded; a client that does
// not know the field ignores it, so mobile keeps working with themes that carry one.

/** Whole numbers, so a theme file never depends on how a float is printed. */
export const THEME_LOOK_LIMITS = {
  /** Corner radius in px at the default root font size. */
  radius: { min: 0, max: 24, step: 1, default: 8 },
  /** Percent of the default spacing scale; below 100 is tighter. */
  density: { min: 80, max: 120, step: 5, default: 100 },
  /** Percent of the default shadow strength. */
  shadow: { min: 0, max: 200, step: 10, default: 100 },
  /** Percent translucency of panels. Only has an effect while a background image is shown. */
  glass: { min: 0, max: 100, step: 5, default: 0 },
  /** Percent of the background image that shows through; the rest is covered by the theme's own background color. */
  backgroundOpacity: { min: 0, max: 100, step: 5, default: 30 },
  /** Blur of the background image in px, as seen at a 1440 px wide window. */
  backgroundBlur: { min: 0, max: 20, step: 1, default: 0 },
} as const;

/** How a background image fills the window: crop to cover, show whole, stretch, tile, or keep its size. */
export const THEME_BACKGROUND_FITS = ["cover", "contain", "stretch", "tile", "center"] as const;
export const THEME_BACKGROUND_POSITIONS = [
  "top-left",
  "top",
  "top-right",
  "left",
  "center",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right",
] as const;
/** `chat` paints the image behind the conversation; `window` also lets it show behind the panels. */
export const THEME_BACKGROUND_SCOPES = ["chat", "window"] as const;
export const THEME_BACKGROUND_DEFAULTS = {
  fit: "cover",
  position: "center",
  scope: "chat",
} as const;

/** The most a background image may weigh; the server refuses more, and the studio checks first. */
export const THEME_BACKGROUND_MAX_BYTES = 16 * 1024 * 1024;

/** A background image is named by the SHA-256 of its bytes, so the same picture is stored once. */
export const THEME_BACKGROUND_HASH_PATTERN = /^[0-9a-f]{64}$/;
export const ThemeLookBackground = Schema.String.check(
  Schema.isPattern(THEME_BACKGROUND_HASH_PATTERN),
);

export const THEME_LOOK_FONT_STACK_MAX_LENGTH = 200;

/**
 * Family names only. No parentheses, colons, slashes, semicolons or braces, so a stack cannot
 * carry url(), @font-face or another declaration. Fonts are never loaded from the network.
 */
export const THEME_LOOK_FONT_STACK_PATTERN = /^[\p{L}\p{N} ,'"._-]+$/u;

export const ThemeLookFontStack = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(THEME_LOOK_FONT_STACK_MAX_LENGTH),
  Schema.isPattern(THEME_LOOK_FONT_STACK_PATTERN),
);

const ranged = (limit: { readonly min: number; readonly max: number }) =>
  Schema.Int.check(Schema.isBetween({ minimum: limit.min, maximum: limit.max }));

export const ThemeLook = Schema.Struct({
  /** Interface font stack, tried before the app's own stack. */
  fontUi: Schema.optional(ThemeLookFontStack),
  /** Code and terminal font stack. */
  fontCode: Schema.optional(ThemeLookFontStack),
  radius: Schema.optional(ranged(THEME_LOOK_LIMITS.radius)),
  density: Schema.optional(ranged(THEME_LOOK_LIMITS.density)),
  shadow: Schema.optional(ranged(THEME_LOOK_LIMITS.shadow)),
  chatWidth: Schema.optional(ChatWidth),
  glass: Schema.optional(ranged(THEME_LOOK_LIMITS.glass)),
  /** Hash of an image the environment stores for this theme's background. */
  background: Schema.optional(ThemeLookBackground),
  backgroundOpacity: Schema.optional(ranged(THEME_LOOK_LIMITS.backgroundOpacity)),
  backgroundBlur: Schema.optional(ranged(THEME_LOOK_LIMITS.backgroundBlur)),
  backgroundFit: Schema.optional(Schema.Literals(THEME_BACKGROUND_FITS)),
  backgroundPosition: Schema.optional(Schema.Literals(THEME_BACKGROUND_POSITIONS)),
  backgroundScope: Schema.optional(Schema.Literals(THEME_BACKGROUND_SCOPES)),
});
export type ThemeLook = typeof ThemeLook.Type;

/**
 * `ThemeLook` for what a person or an agent wrote. Anything this version does not know is an
 * error that names it, because a typo that is silently dropped looks like a theme that does
 * nothing. Reading what a server sends stays on `ThemeLook`, so a newer server's look still
 * loads on an older client.
 */
export const ThemeLookInput = Schema.StructWithRest(ThemeLook, [
  Schema.Record(Schema.String, Schema.Unknown),
]).check(
  Schema.makeFilter((look) => {
    const unknown = Object.keys(look).filter((key) => !isThemeLookKey(key));
    return unknown.length === 0
      ? undefined
      : `${unknown.map((key) => JSON.stringify(key)).join(", ")} ${unknown.length === 1 ? "is" : "are"} not a supported look setting. Supported: ${THEME_LOOK_KEYS.join(", ")}.`;
  }),
);

export const THEME_LOOK_KEYS = [
  "fontUi",
  "fontCode",
  "radius",
  "density",
  "shadow",
  "chatWidth",
  "glass",
  "background",
  "backgroundOpacity",
  "backgroundBlur",
  "backgroundFit",
  "backgroundPosition",
  "backgroundScope",
] as const satisfies ReadonlyArray<keyof ThemeLook>;
export type ThemeLookKey = (typeof THEME_LOOK_KEYS)[number];
function isThemeLookKey(key: string): key is ThemeLookKey {
  return (THEME_LOOK_KEYS as ReadonlyArray<string>).includes(key);
}
