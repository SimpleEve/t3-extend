import {
  THEME_BACKGROUND_DEFAULTS,
  THEME_BACKGROUND_FITS,
  THEME_BACKGROUND_HASH_PATTERN,
  THEME_BACKGROUND_POSITIONS,
  THEME_LOOK_FONT_STACK_MAX_LENGTH,
  THEME_LOOK_FONT_STACK_PATTERN,
  THEME_LOOK_KEYS,
  THEME_LOOK_LIMITS,
  type ThemeLook,
  type ThemeLookKey,
} from "@t3tools/contracts";

// fork: parsing and CSS for a theme's look. The limits live in contracts so the server schema,
// the theme file importer and the sliders agree on one set of numbers.

const CHOICES = {
  chatWidth: ["comfortable", "wide", "full"],
  backgroundFit: THEME_BACKGROUND_FITS,
  backgroundPosition: THEME_BACKGROUND_POSITIONS,
} as const;
type ChoiceLookKey = keyof typeof CHOICES;
const CHOICE_KEYS = Object.keys(CHOICES) as ReadonlyArray<ChoiceLookKey>;
const isChoiceKey = (key: string): key is ChoiceLookKey => key in CHOICES;
const isChoice = (key: ChoiceLookKey, value: unknown): boolean =>
  (CHOICES[key] as ReadonlyArray<unknown>).includes(value);
const NUMERIC_KEYS = [
  "radius",
  "density",
  "shadow",
  "glass",
  "backgroundOpacity",
  "backgroundBlur",
] as const;
type NumericLookKey = (typeof NUMERIC_KEYS)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isThemeLookFontStack(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= THEME_LOOK_FONT_STACK_MAX_LENGTH &&
    THEME_LOOK_FONT_STACK_PATTERN.test(value)
  );
}

function isThemeLookBackground(value: unknown): value is string {
  return typeof value === "string" && THEME_BACKGROUND_HASH_PATTERN.test(value);
}

function numberInRange(key: NumericLookKey, value: unknown): value is number {
  const { min, max } = THEME_LOOK_LIMITS[key];
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function clampThemeLookNumber(key: NumericLookKey, value: number): number {
  const { min, max } = THEME_LOOK_LIMITS[key];
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * For files a person or an agent wrote: every problem is an error, because a typo that is
 * silently dropped looks like a theme that does nothing.
 */
export function parseThemeLook(value: unknown): ThemeLook | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("A theme look must be an object.");
  const look: Partial<Record<ThemeLookKey, string | number>> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    if (!(THEME_LOOK_KEYS as ReadonlyArray<string>).includes(key)) {
      throw new Error(`"${key}" is not a supported look setting.`);
    }
    if (key === "fontUi" || key === "fontCode") {
      if (!isThemeLookFontStack(entry)) {
        throw new Error(
          `The look ${key} must be font family names separated by commas, up to ${THEME_LOOK_FONT_STACK_MAX_LENGTH} characters.`,
        );
      }
      look[key] = entry;
    } else if (key === "background") {
      if (!isThemeLookBackground(entry)) {
        throw new Error("The look background must be the 64-digit hash of a stored image.");
      }
      look[key] = entry;
    } else if (isChoiceKey(key)) {
      if (!isChoice(key, entry)) {
        const names = CHOICES[key].map((name) => `"${name}"`);
        throw new Error(
          `The look ${key} must be ${names.slice(0, -1).join(", ")} or ${names.at(-1)}.`,
        );
      }
      look[key] = entry as string;
    } else {
      const numericKey = key as NumericLookKey;
      if (!numberInRange(numericKey, entry)) {
        const { min, max } = THEME_LOOK_LIMITS[numericKey];
        throw new Error(`The look ${key} must be a whole number from ${min} to ${max}.`);
      }
      look[numericKey] = entry;
    }
  }
  return Object.keys(look).length > 0 ? (look as ThemeLook) : undefined;
}

/** For data that is already stored or published: keep what is valid, clamp numbers, drop the rest. */
export function sanitizeThemeLook(value: unknown): ThemeLook | undefined {
  if (!isRecord(value)) return undefined;
  const look: { -readonly [K in ThemeLookKey]?: ThemeLook[K] } = {};
  if (isThemeLookFontStack(value.fontUi)) look.fontUi = value.fontUi;
  if (isThemeLookFontStack(value.fontCode)) look.fontCode = value.fontCode;
  if (isThemeLookBackground(value.background)) look.background = value.background;
  for (const key of CHOICE_KEYS) {
    if (isChoice(key, value[key])) (look as Record<string, unknown>)[key] = value[key];
  }
  for (const key of NUMERIC_KEYS) {
    const entry = value[key];
    if (typeof entry === "number" && Number.isFinite(entry)) {
      look[key] = clampThemeLookNumber(key, entry);
    }
  }
  return Object.keys(look).length > 0 ? look : undefined;
}

/**
 * The settings whose default is what the app does when the look says nothing, so setting one to its
 * default changes nothing. (chatWidth and the fonts have no such value: unset follows the user's own.)
 */
const DEFAULT_LOOK_VALUES: Readonly<Partial<Record<ThemeLookKey, string | number>>> = {
  radius: THEME_LOOK_LIMITS.radius.default,
  density: THEME_LOOK_LIMITS.density.default,
  shadow: THEME_LOOK_LIMITS.shadow.default,
  glass: THEME_LOOK_LIMITS.glass.default,
  backgroundOpacity: THEME_LOOK_LIMITS.backgroundOpacity.default,
  backgroundBlur: THEME_LOOK_LIMITS.backgroundBlur.default,
  backgroundFit: THEME_BACKGROUND_DEFAULTS.fit,
  backgroundPosition: THEME_BACKGROUND_DEFAULTS.position,
};

/** What a look says about one setting, with a value equal to the default read as not said. */
function lookValue(look: ThemeLook | undefined, key: ThemeLookKey): string | number | undefined {
  const value = look?.[key];
  return value === DEFAULT_LOOK_VALUES[key] ? undefined : value;
}

/** Two looks are equal when they ask for the same thing, so an explicit default equals none. */
export function themeLooksEqual(a: ThemeLook | undefined, b: ThemeLook | undefined): boolean {
  return THEME_LOOK_KEYS.every((key) => lookValue(a, key) === lookValue(b, key));
}

/** Sets or clears one setting, and returns undefined when nothing is left. A default is cleared, not kept. */
export function withThemeLookValue<K extends ThemeLookKey>(
  look: ThemeLook | undefined,
  key: K,
  value: ThemeLook[K] | undefined,
): ThemeLook | undefined {
  const next: { -readonly [P in ThemeLookKey]?: ThemeLook[P] } = { ...look };
  if (value === undefined || value === DEFAULT_LOOK_VALUES[key]) delete next[key];
  else next[key] = value;
  return Object.keys(next).length > 0 ? next : undefined;
}

const THEME_LOOK_SHADOW_VARIABLES = [
  "--shadow-2xs",
  "--shadow-xs",
  "--shadow-sm",
  "--shadow-md",
  "--shadow-lg",
  "--shadow-xl",
  "--shadow-2xl",
] as const;

/** Tailwind's stock shadows, as [offsets, alpha] layers, so strength scales only the alpha. */
const STOCK_SHADOWS: Readonly<Record<(typeof THEME_LOOK_SHADOW_VARIABLES)[number], string>> = {
  "--shadow-2xs": "0 1px|0.05",
  "--shadow-xs": "0 1px 2px 0|0.05",
  "--shadow-sm": "0 1px 3px 0|0.1;0 1px 2px -1px|0.1",
  "--shadow-md": "0 4px 6px -1px|0.1;0 2px 4px -2px|0.1",
  "--shadow-lg": "0 10px 15px -3px|0.1;0 4px 6px -4px|0.1",
  "--shadow-xl": "0 20px 25px -5px|0.1;0 8px 10px -6px|0.1",
  "--shadow-2xl": "0 25px 50px -12px|0.25",
};

function themeLookShadowValue(
  variable: (typeof THEME_LOOK_SHADOW_VARIABLES)[number],
  strength: number,
): string {
  const scale = clampThemeLookNumber("shadow", strength) / 100;
  return STOCK_SHADOWS[variable]
    .split(";")
    .map((layer) => {
      const [offsets, alpha] = layer.split("|") as [string, string];
      return `${offsets} rgb(0 0 0 / ${Math.min(1, Number(alpha) * scale).toFixed(3)})`;
    })
    .join(", ");
}

const THEME_SURFACE_BLUR_MAX = 16;

export const THEME_BACKGROUND_VEIL_VARIABLE = "--theme-background-veil";

/**
 * The layer drawn over a background image: the theme's background color, as opaque as the image
 * is hidden. `--theme-background-image` carries it, so everything that paints the image gets it.
 */
export function themeBackgroundVeil(opacity: number = THEME_LOOK_LIMITS.backgroundOpacity.default) {
  const visible = clampThemeLookNumber("backgroundOpacity", opacity);
  return `color-mix(in srgb, var(--background) ${100 - visible}%, transparent)`;
}

/** Every variable a look can set on the document root besides fonts, so applying one can clear the rest. */
export const THEME_LOOK_VARIABLES = [
  "--radius",
  "--radius-grow",
  "--control-radius",
  "--spacing",
  "--theme-surface-alpha",
  "--theme-surface-blur",
  THEME_BACKGROUND_VEIL_VARIABLE,
  "--theme-background-position",
  "--theme-background-size",
  "--theme-background-repeat",
  ...THEME_LOOK_SHADOW_VARIABLES,
] as const;

const BACKGROUND_POSITION_CSS: Readonly<
  Record<(typeof THEME_BACKGROUND_POSITIONS)[number], string>
> = {
  "top-left": "left top",
  top: "center top",
  "top-right": "right top",
  left: "left center",
  center: "center",
  right: "right center",
  "bottom-left": "left bottom",
  bottom: "center bottom",
  "bottom-right": "right bottom",
};

const BACKGROUND_FIT_CSS: Readonly<
  Record<(typeof THEME_BACKGROUND_FITS)[number], { size: string; repeat: string }>
> = {
  cover: { size: "cover", repeat: "no-repeat" },
  contain: { size: "contain", repeat: "no-repeat" },
  stretch: { size: "100% 100%", repeat: "no-repeat" },
  // `auto` is the picture's own size, unless the app shows a smaller copy (a blurred one) of it
  tile: { size: "var(--theme-background-natural, auto)", repeat: "repeat" },
  center: { size: "var(--theme-background-natural, auto)", repeat: "no-repeat" },
};

/** The blur a look asks of its background image, and the unit it is meant in. */
export function themeLookBackgroundBlur(look: ThemeLook | undefined): {
  readonly px: number;
  readonly space: "view" | "image";
} {
  return {
    px: look?.backgroundBlur ?? 0,
    space: themeBackgroundBlurSpace(look?.backgroundFit),
  };
}

/** Tiled and centered images keep their own size, so a blur radius means image pixels there. */
export function themeBackgroundBlurSpace(fit: ThemeLook["backgroundFit"]): "view" | "image" {
  return fit === "tile" || fit === "center" ? "image" : "view";
}

/** A null value means the variable must be removed so the app's own value shows. */
export function themeLookCssVariables(
  look: ThemeLook | undefined,
): Readonly<Record<(typeof THEME_LOOK_VARIABLES)[number], string | null>> {
  const glass = look?.glass ?? THEME_LOOK_LIMITS.glass.default;
  return {
    "--radius": look?.radius === undefined ? null : `${look.radius / 16}rem`,
    // 1 from the stock radius up and shrinking to 0 below it, so the sizes around --radius close
    // up with it and a radius of 0 leaves no rounded tier. index.css reads it with a fallback of 1.
    // Inputs, badges and sidebar rows use their own constant, so the radius has to reach it too.
    "--control-radius": look?.radius === undefined ? null : `${look.radius / 16}rem`,
    "--radius-grow":
      look?.radius === undefined
        ? null
        : String(Math.min(1, look.radius / THEME_LOOK_LIMITS.radius.default)),
    "--spacing": look?.density === undefined ? null : `${(0.25 * look.density) / 100}rem`,
    // How opaque the interface's fills are, and the blur of the few large panels (sidebar, header,
    // composer, side panels) that keep the picture behind them readable. Only read with a background.
    "--theme-surface-alpha": `${100 - glass}%`,
    "--theme-surface-blur": `${Math.min(THEME_SURFACE_BLUR_MAX, Math.round(glass / 2))}px`,
    // Unset stays null: the image's own fallback applies the default.
    [THEME_BACKGROUND_VEIL_VARIABLE]:
      look?.backgroundOpacity === undefined ? null : themeBackgroundVeil(look.backgroundOpacity),
    "--theme-background-position":
      look?.backgroundPosition === undefined
        ? null
        : BACKGROUND_POSITION_CSS[look.backgroundPosition],
    "--theme-background-size":
      look?.backgroundFit === undefined ? null : BACKGROUND_FIT_CSS[look.backgroundFit].size,
    "--theme-background-repeat":
      look?.backgroundFit === undefined ? null : BACKGROUND_FIT_CSS[look.backgroundFit].repeat,
    ...Object.fromEntries(
      THEME_LOOK_SHADOW_VARIABLES.map((variable) => [
        variable,
        look?.shadow === undefined ? null : themeLookShadowValue(variable, look.shadow),
      ]),
    ),
  } as Record<(typeof THEME_LOOK_VARIABLES)[number], string | null>;
}
