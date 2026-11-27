import { HexValueInput } from "./HexValueInput";
import {
  THEME_BACKGROUND_DEFAULTS,
  THEME_BACKGROUND_FITS,
  THEME_BACKGROUND_POSITIONS,
  THEME_BACKGROUND_SCOPES,
  THEME_LOOK_LIMITS,
  type ChatWidth,
  type ThemeLook,
} from "@t3tools/contracts";
import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyPlusIcon,
  ImageIcon,
  MousePointer2Icon,
  RotateCcwIcon,
  Undo2Icon,
} from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { isFontFamilyAvailable, isMonospaceFamily } from "../../appearanceFonts";
import { useT } from "../../hooks/useT";
import { cn } from "../../lib/utils";
import { loadStoredThemeBackground } from "../../themeBackground";
import {
  type ThemeColorRole,
  type ThemeDefinition,
  updateThemeColorFamily,
} from "../../themePalette";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { FontFamilyPicker } from "../../components/settings/FontFamilyPicker";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../../components/settings/settingsLayout";
import { ThemeColorPicker } from "../../components/settings/ThemeColorPicker";
import { ThemeCssEditor } from "../../components/settings/ThemeCssEditor";
import {
  getThemeCardDefinition,
  previewColorsOf,
  STANDARD_THEME_CARDS,
} from "../../components/settings/ThemePreviewCircles";
import { ThemeWireframe } from "../../components/settings/ThemeWireframe";
import { isThemeColor, themeColorToHex } from "../../themePalette";
import { COLOR_GROUPS, colorFamilyOfRole, locateColorRole } from "./colorFamilies";
import { HalvesNotice } from "./HalvesNotice";
import { MySchemes } from "./MySchemes";
import { SaveSchemeDialog, UnsavedSwitchDialog } from "./SchemeDialogs";
import { THEME_BACKGROUND_ACCEPT, type BackgroundRefusal } from "./backgroundUpload.logic";
import { uploadThemeBackground } from "./backgroundUpload";
import {
  curatedFamilies,
  familyOfStack,
  nextStack,
  stackOfFamily,
  type FontKind,
} from "./fontChoice.logic";
import { THEME_PRESET_SEEDS } from "./presets";
import { overriddenSettings, schemeColors, schemesBasedOn, studioThemeKind } from "./studio.logic";
import { PickHint } from "./PickHint";
import { useColorInspector } from "./useColorInspector";
import { useThemeStudio } from "./useThemeStudio";

type Studio = ReturnType<typeof useThemeStudio>;

const NO_FONT = "__setting__";

const CHAT_WIDTH_LABELS: Record<ChatWidth, string> = {
  comfortable: "Comfortable",
  wide: "Wide",
  full: "Full",
};

function sliderStyle(ratio: number): CSSProperties {
  return {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  } as CSSProperties;
}

function LookSlider({
  id,
  title,
  description,
  unit,
  limit,
  value,
  onChange,
  disabled = false,
  off = false,
}: {
  id: string;
  title: string;
  description: string;
  unit: string;
  limit: {
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly default: number;
  };
  /** Absent means the theme leaves this alone. */
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  disabled?: boolean;
  /** There is nothing for the setting to act on, so it reads "Off" instead of its value. */
  off?: boolean;
}) {
  const t = useT();
  const shown = off ? limit.min : (value ?? limit.default);
  return (
    <SettingsRow
      id={id}
      title={title}
      description={description}
      resetAction={
        value !== undefined ? (
          <SettingResetButton
            ariaLabel={t("Reset {label} to default", { label: t(title) })}
            disabled={disabled}
            onClick={() => onChange(undefined)}
          />
        ) : null
      }
      control={
        <div className="flex w-full items-center gap-3 sm:w-56">
          <output
            className="min-w-14 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
            htmlFor={`${id}-range`}
          >
            {off ? t("Off") : `${shown}${unit}`}
          </output>
          <input
            aria-label={t(title)}
            className={cn("settings-slider min-w-0 flex-1", value === undefined && "opacity-60")}
            disabled={disabled}
            id={`${id}-range`}
            max={limit.max}
            min={limit.min}
            onChange={(event) => {
              const next = Number(event.currentTarget.value);
              // The default is "not set", the same as the reset button.
              if (Number.isInteger(next)) onChange(next === limit.default ? undefined : next);
            }}
            step={limit.step}
            style={sliderStyle((shown - limit.min) / (limit.max - limit.min))}
            type="range"
            value={shown}
          />
        </div>
      }
    />
  );
}

// Module-level so the picker can keep the filtered list while it is open.
const acceptUiFamily = (family: string) => stackOfFamily(family, "ui") !== undefined;
const acceptCodeFamily = (family: string) =>
  stackOfFamily(family, "code") !== undefined && isMonospaceFamily(family);

function FontStackRow({
  id,
  title,
  description,
  kind,
  value,
  overridesSetting,
  onChange,
}: {
  id: string;
  title: string;
  description: string;
  kind: FontKind;
  value: string | undefined;
  overridesSetting: boolean;
  onChange: (value: string | undefined) => void;
}) {
  const t = useT();
  const followSetting = t("Follow Appearance setting");
  // Shown while this device's fonts cannot be listed: the common ones it has.
  const common = curatedFamilies(kind, isFontFamilyAvailable);

  return (
    <SettingsRow
      id={id}
      title={title}
      description={description}
      status={
        overridesSetting ? (
          <Badge size="sm" variant="info">
            {t("Overrides your font setting")}
          </Badge>
        ) : null
      }
      resetAction={
        value !== undefined ? (
          <SettingResetButton
            ariaLabel={t("Reset {label} to default", { label: t(title) })}
            onClick={() => onChange(undefined)}
          />
        ) : null
      }
      control={
        <div className="w-full sm:w-64">
          <FontFamilyPicker
            acceptFamily={kind === "code" ? acceptCodeFamily : acceptUiFamily}
            ariaLabel={t(title)}
            defaultFamily={followSetting}
            defaultLabel={followSetting}
            fallbackFamilies={common}
            onSelect={(family) => {
              const next = nextStack(value, family, kind);
              if (next.change) onChange(next.stack);
            }}
            selectedFamily={familyOfStack(value)}
          />
        </div>
      }
    />
  );
}

function ColorRow({
  studio,
  role,
  label,
  selected,
}: {
  studio: Studio;
  role: ThemeColorRole;
  label: string;
  /** The row found by picking a color from the app. */
  selected: boolean;
}) {
  const t = useT();
  const colors = schemeColors(studio.working, studio.editAppearance) ?? studio.working.colors;
  const value = colors[role];
  const valid = isThemeColor(value);
  const hex = value.trim().toLowerCase().startsWith("oklch(")
    ? (themeColorToHex(value) ?? value)
    : value;
  const change = (next: string) =>
    studio.setColors((current) =>
      isThemeColor(next)
        ? updateThemeColorFamily(studio.editAppearance, current, role, next)
        : { ...current, [role]: next },
    );
  return (
    <div
      className={cn(
        "flex min-h-11 min-w-0 items-center gap-2 px-3 py-1.5 sm:px-4",
        selected && "bg-accent/30 ring-2 ring-inset ring-ring",
      )}
      data-theme-color-role={role}
    >
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{label}</span>
      <ThemeColorPicker
        label={label}
        onChange={change}
        onEditCancel={studio.cancelColorEdit}
        onEditStart={studio.startColorEdit}
        value={valid ? value : "#000000"}
      />
      <div className="w-28 shrink-0">
        <HexValueInput
          committed={hex}
          invalid={!valid}
          label={t("{label} hex value", { label })}
          onCommit={change}
        />
      </div>
    </div>
  );
}

function ColorsSection({ studio }: { studio: Studio }) {
  const t = useT();
  const [allOpenByHand, setAllOpenByHand] = useState(false);
  const inspector = useColorInspector();
  const { selection } = inspector;
  const selectedRole = selection?.role ?? null;
  const allOpen =
    allOpenByHand || (selectedRole !== null && locateColorRole(selectedRole).needsAllColors);
  const family = selectedRole === null ? null : colorFamilyOfRole(selectedRole);
  const selectedLabel =
    selectedRole === null
      ? ""
      : selectedRole === "canvas"
        ? t("Background")
        : selectedRole === "accent"
          ? t("Accent")
          : t(family?.label ?? selectedRole, undefined, "theme color");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the page to the row a color picked from the app belongs to, once it has rendered
  useEffect(() => {
    // While picking the page is hidden; it is scrolled once it is back.
    if (selection === null || inspector.inspecting) return;
    const frame = requestAnimationFrame(() => {
      document
        .querySelector(`#theme-studio-colors [data-theme-color-role="${selection.role}"]`)
        ?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
          block: "center",
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [selection, inspector.inspecting]);

  return (
    <SettingsSection
      data-theme-editor-panel
      id="theme-studio-colors"
      title={t("Colors")}
      headerAction={
        <div className="flex items-center gap-3">
          <p className="text-xs text-muted-foreground">
            {studio.editAppearance === "dark"
              ? t("Editing the dark palette")
              : t("Editing the light palette")}
          </p>
          <Button
            aria-pressed={inspector.inspecting}
            size="xs"
            variant={inspector.inspecting ? "secondary" : "outline"}
            onClick={inspector.inspecting ? inspector.clear : inspector.start}
          >
            <MousePointer2Icon />
            {inspector.inspecting ? t("Cancel") : t("Pick from the app")}
          </Button>
        </div>
      }
    >
      {inspector.phase === "idle" ? null : (
        <PickHint phase={inspector.phase} label={selectedLabel} onBack={inspector.back} />
      )}
      <ColorRow
        studio={studio}
        role="canvas"
        label={t("Background")}
        selected={selectedRole === "canvas"}
      />
      <ColorRow
        studio={studio}
        role="accent"
        label={t("Accent")}
        selected={selectedRole === "accent"}
      />
      <div className="px-3 py-2 sm:px-4">
        <Button
          aria-expanded={allOpen}
          size="xs"
          variant="ghost"
          onClick={() => {
            if (allOpen) inspector.clear();
            setAllOpenByHand(!allOpen);
          }}
        >
          {allOpen ? <ChevronDownIcon /> : <ChevronRightIcon />}
          {t("All colors")}
        </Button>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(
            "Every role the app paints, grouped. Changing one also updates the roles that follow it.",
          )}
        </p>
      </div>
      {allOpen ? (
        <div className="space-y-4 py-3">
          {COLOR_GROUPS.map((group) => (
            <div className="space-y-1" key={group.id}>
              <h4 className="px-3 text-xs font-medium uppercase tracking-wide text-muted-foreground sm:px-4">
                {t(group.title)}
              </h4>
              {group.families.map((family) => (
                <ColorRow
                  key={family.id}
                  studio={studio}
                  role={family.role}
                  label={t(family.label, undefined, "theme color")}
                  selected={selectedRole === family.role}
                />
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </SettingsSection>
  );
}

function PresetCard({
  definition,
  active,
  modified,
  mineCount,
  note,
  onUse,
  onHover,
}: {
  definition: ThemeDefinition;
  active: boolean;
  modified: boolean;
  mineCount: number;
  note: string | null;
  onUse: () => void;
  onHover: (hovered: boolean) => void;
}) {
  const t = useT();
  const card = getThemeCardDefinition(definition);
  const panes = card.previews.flatMap((preview, index) =>
    preview.colors
      ? [
          {
            colors: preview.colors,
            ...(card.previews.length > 1
              ? { clip: index === 0 ? ("left" as const) : ("right" as const) }
              : {}),
          },
        ]
      : [],
  );
  return (
    <button
      aria-pressed={active}
      className={cn(
        "group flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-border/70 bg-card/40 p-2 text-left outline-none transition-colors hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active && "border-ring bg-accent/20",
      )}
      data-theme-preset={definition.id}
      onBlur={() => onHover(false)}
      onClick={onUse}
      onFocus={() => onHover(true)}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      type="button"
    >
      <ThemeWireframe className="aspect-[16/10]" panes={panes} />
      <span className="flex min-w-0 items-center gap-1.5 px-0.5">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{t(definition.label)}</span>
        {modified ? (
          <Badge size="sm" variant="warning">
            {t("Edited")}
          </Badge>
        ) : null}
        {active ? <CheckIcon aria-hidden className="size-3.5 shrink-0 text-foreground" /> : null}
      </span>
      {note ? <span className="px-0.5 text-xs text-muted-foreground">{note}</span> : null}
      {mineCount > 0 ? (
        <span className="px-0.5 text-xs text-muted-foreground">
          {t("My versions: {count}", { count: mineCount })}
        </span>
      ) : null}
    </button>
  );
}

function PresetsSection({ studio }: { studio: Studio }) {
  const t = useT();
  const activeId = studio.working.basedOn ?? studio.working.id;
  const stock = STANDARD_THEME_CARDS[0]!;
  const stockActive = studio.applied === null && studio.draft === null;
  const needsBackground = new Set(
    THEME_PRESET_SEEDS.filter((seed) => seed.needsBackground).map((seed) => seed.id),
  );
  return (
    <SettingsSection id="theme-studio-presets" title={t("Presets")}>
      <div className="space-y-3 p-3 sm:p-4">
        <p className="text-xs text-muted-foreground">
          {t(
            "Hover to preview, click to use. Change a preset, then save your version as a scheme; the preset stays as it is.",
          )}
        </p>
        <HalvesNotice studio={studio} />
        <div
          className="grid gap-2.5"
          style={{ gridTemplateColumns: "repeat(auto-fill, minmax(11rem, 1fr))" }}
        >
          <button
            aria-pressed={stockActive}
            className={cn(
              "flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-border/70 bg-card/40 p-2 text-left outline-none transition-colors hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              stockActive && "border-ring bg-accent/20",
            )}
            data-theme-preset="default"
            onClick={() => studio.choose(null)}
            type="button"
          >
            <ThemeWireframe
              className="aspect-[16/10]"
              panes={(["light", "dark"] as const).flatMap((mode) => {
                const colors = previewColorsOf(stock, mode);
                return colors
                  ? [{ colors, clip: mode === "light" ? ("left" as const) : ("right" as const) }]
                  : [];
              })}
            />
            <span className="flex items-center gap-1.5 px-0.5">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{stock.label}</span>
              {stockActive ? <CheckIcon aria-hidden className="size-3.5" /> : null}
            </span>
          </button>
          {[...studio.presets, ...BUILT_IN_THEMES].map((definition) => (
            <PresetCard
              active={activeId === definition.id}
              definition={definition}
              key={definition.id}
              modified={activeId === definition.id && studio.draft !== null}
              mineCount={schemesBasedOn(definition.id, studio.customThemes).length}
              note={needsBackground.has(definition.id) ? t("Needs a background image") : null}
              onHover={(hovered) => studio.setHovered(hovered ? definition : null)}
              onUse={() => studio.choose(definition.id)}
            />
          ))}
        </div>
      </div>
    </SettingsSection>
  );
}

function FontsSection({ studio }: { studio: Studio }) {
  const t = useT();
  const navigate = useNavigate();
  const look = studio.working.look;
  const overridden = overriddenSettings(look);
  return (
    <SettingsSection id="theme-studio-fonts" title={t("Fonts")}>
      <FontStackRow
        description={t(
          "The font for the interface and messages. Fonts must be installed on this device.",
        )}
        id="theme-studio-font-ui"
        kind="ui"
        onChange={(value) => studio.setLook("fontUi", value)}
        overridesSetting={overridden.includes("fontUi")}
        title={t("Interface font")}
        value={look?.fontUi}
      />
      <FontStackRow
        description={t("The font for code blocks and diffs.")}
        id="theme-studio-font-code"
        kind="code"
        onChange={(value) => studio.setLook("fontCode", value)}
        overridesSetting={overridden.includes("fontCode")}
        title={t("Code font")}
        value={look?.fontCode}
      />
      <div className="px-3 py-2 sm:px-4">
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            void navigate({
              to: "/settings/appearance",
              hash: "typography",
              state: { settingsTargetHighlight: true },
            })
          }
        >
          {t("Font sizes are in Appearance")}
          <ArrowRightIcon />
        </Button>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("Your own settings apply wherever the theme above leaves a font alone.")}
        </p>
      </div>
    </SettingsSection>
  );
}

function LayoutSection({ studio }: { studio: Studio }) {
  const t = useT();
  const look = studio.working.look;
  const chatWidth = look?.chatWidth;
  return (
    <SettingsSection id="theme-studio-layout" title={t("Layout")}>
      <LookSlider
        description={t("How round corners are. 0 is square.")}
        id="theme-studio-radius"
        limit={THEME_LOOK_LIMITS.radius}
        onChange={(value) => studio.setLook("radius", value)}
        title={t("Corner radius")}
        unit=" px"
        value={look?.radius}
      />
      <LookSlider
        description={t("How much room there is between things. Lower is tighter.")}
        id="theme-studio-density"
        limit={THEME_LOOK_LIMITS.density}
        onChange={(value) => studio.setLook("density", value)}
        title={t("Density")}
        unit="%"
        value={look?.density}
      />
      <LookSlider
        description={t("How strong shadows are. 0 is flat.")}
        id="theme-studio-shadow"
        limit={THEME_LOOK_LIMITS.shadow}
        onChange={(value) => studio.setLook("shadow", value)}
        title={t("Shadow")}
        unit="%"
        value={look?.shadow}
      />
      <SettingsRow
        id="theme-studio-chat-width"
        title={t("Chat width")}
        description={t("How wide messages and the composer can grow.")}
        status={
          chatWidth !== undefined ? (
            <Badge size="sm" variant="info">
              {t("Overrides your chat width setting")}
            </Badge>
          ) : null
        }
        resetAction={
          chatWidth !== undefined ? (
            <SettingResetButton
              ariaLabel={t("Reset {label} to default", { label: t("Chat width") })}
              onClick={() => studio.setLook("chatWidth", undefined)}
            />
          ) : null
        }
        control={
          <div className="w-full sm:w-52">
            <Select
              value={chatWidth ?? NO_FONT}
              onValueChange={(value) => {
                if (value === "comfortable" || value === "wide" || value === "full") {
                  studio.setLook("chatWidth", value);
                } else {
                  studio.setLook("chatWidth", undefined);
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={t("Chat width")}>
                <SelectValue>
                  {chatWidth === undefined
                    ? t("Follow Appearance setting")
                    : t(CHAT_WIDTH_LABELS[chatWidth])}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value={NO_FONT}>{t("Follow Appearance setting")}</SelectItem>
                <SelectItem value="comfortable">{t("Comfortable")}</SelectItem>
                <SelectItem value="wide">{t("Wide")}</SelectItem>
                <SelectItem value="full">{t("Full")}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        }
      />
    </SettingsSection>
  );
}

/** The stored picture's thumbnail. A picture published beside the theme has none; the box stays empty. */
function BackgroundThumb({ hash }: { hash: string | undefined }) {
  const [loaded, setLoaded] = useState<{ hash: string; url: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- downloads the stored picture for the thumbnail and frees its blob URL when the picture changes
  useEffect(() => {
    if (hash === undefined) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    loadStoredThemeBackground(hash, controller.signal).then(
      (image) => {
        if (image === null || controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(image);
        setLoaded({ hash, url: objectUrl });
      },
      () => {},
    );
    return () => {
      controller.abort();
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [hash]);
  const url = loaded !== null && loaded.hash === hash ? loaded.url : null;
  return (
    <div
      className="grid h-10 w-16 shrink-0 place-items-center overflow-hidden rounded-md border border-border/70 bg-muted/40"
      data-theme-background-thumb
    >
      {url !== null ? (
        <img alt="" className="size-full object-cover" src={url} />
      ) : (
        <ImageIcon aria-hidden className="size-4 text-muted-foreground" />
      )}
    </div>
  );
}

const BACKGROUND_FIT_LABELS: Record<(typeof THEME_BACKGROUND_FITS)[number], string> = {
  cover: "Fill",
  contain: "Fit inside",
  stretch: "Stretch",
  tile: "Tile",
  center: "Original size",
};

const BACKGROUND_SCOPE_LABELS: Record<(typeof THEME_BACKGROUND_SCOPES)[number], string> = {
  chat: "Chat only",
  window: "Whole window",
};

const BACKGROUND_POSITION_LABELS: Record<(typeof THEME_BACKGROUND_POSITIONS)[number], string> = {
  "top-left": "Top left",
  top: "Top",
  "top-right": "Top right",
  left: "Left",
  center: "Center",
  right: "Right",
  "bottom-left": "Bottom left",
  bottom: "Bottom",
  "bottom-right": "Bottom right",
};

/** A setting with a few named values. Choosing the default clears it, so a theme only keeps what it changes. */
function LookChoice<T extends string>({
  id,
  title,
  description,
  options,
  labels,
  value,
  defaultValue,
  onChange,
  disabled,
}: {
  id: string;
  title: string;
  description: string;
  options: ReadonlyArray<T>;
  labels: Record<T, string>;
  value: T | undefined;
  defaultValue: T;
  onChange: (value: T | undefined) => void;
  disabled: boolean;
}) {
  const t = useT();
  return (
    <SettingsRow
      id={id}
      title={title}
      description={description}
      resetAction={
        value !== undefined ? (
          <SettingResetButton
            ariaLabel={t("Reset {label} to default", { label: t(title) })}
            disabled={disabled}
            onClick={() => onChange(undefined)}
          />
        ) : null
      }
      control={
        <div className="w-full sm:w-52">
          <Select
            disabled={disabled}
            value={value ?? defaultValue}
            onValueChange={(next) => {
              const choice = options.find((option) => option === next);
              if (choice !== undefined) onChange(choice === defaultValue ? undefined : choice);
            }}
          >
            <SelectTrigger size="sm" aria-label={t(title)}>
              <SelectValue>{t(labels[value ?? defaultValue])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {options.map((option) => (
                <SelectItem key={option} value={option}>
                  {t(labels[option])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      }
    />
  );
}

/** How far an arrow key moves through the nine anchors, which read left to right, top to bottom. */
const POSITION_ARROW_STEPS: Readonly<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -3,
  ArrowDown: 3,
};

/**
 * Nine anchors laid out like the picture they place. A radio group: one stop in the Tab order, the
 * arrow keys move and choose, as native radios do.
 */
function PositionGrid({
  value,
  onChange,
  disabled,
  label,
}: {
  value: NonNullable<ThemeLook["backgroundPosition"]>;
  onChange: (value: NonNullable<ThemeLook["backgroundPosition"]>) => void;
  disabled: boolean;
  label: string;
}) {
  const t = useT();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const count = THEME_BACKGROUND_POSITIONS.length;
  return (
    <div
      aria-label={label}
      className="grid grid-cols-3 gap-1 rounded-md border border-border/70 bg-muted/40 p-1"
      onKeyDown={(event) => {
        const step = POSITION_ARROW_STEPS[event.key];
        if (step === undefined || disabled) return;
        event.preventDefault();
        const current = THEME_BACKGROUND_POSITIONS.indexOf(value);
        const next = (current + step + count) % count;
        const target = THEME_BACKGROUND_POSITIONS[next];
        if (target === undefined) return;
        onChange(target);
        buttons.current[next]?.focus();
      }}
      role="radiogroup"
    >
      {THEME_BACKGROUND_POSITIONS.map((position, index) => {
        const selected = position === value;
        return (
          <button
            aria-checked={selected}
            aria-label={t(BACKGROUND_POSITION_LABELS[position], undefined, "image position")}
            className={cn(
              "size-5 rounded-xs border border-border/70 bg-background outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50",
              selected && "border-primary bg-primary",
            )}
            disabled={disabled}
            key={position}
            onClick={() => onChange(position)}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            role="radio"
            tabIndex={selected ? 0 : -1}
            type="button"
          />
        );
      })}
    </div>
  );
}

function BackgroundSection({ studio }: { studio: Studio }) {
  const t = useT();
  const look = studio.working.look;
  const stored = look?.background;
  const locked = studio.backgroundLocked || !studio.background;
  const canUpload = studio.canUpload;
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [refusal, setRefusal] = useState<BackgroundRefusal | null>(null);

  const choose = async (file: File) => {
    setUploading(true);
    setRefusal(null);
    const outcome = await uploadThemeBackground(file);
    setUploading(false);
    if (outcome.ok) studio.setLook("background", outcome.hash);
    else setRefusal(outcome.reason);
  };
  const refusalText =
    refusal === null
      ? null
      : refusal === "type"
        ? t("Choose a JPEG, PNG or WebP image.")
        : refusal === "size"
          ? t("The image is larger than 16 MB.")
          : refusal === "full"
            ? t(
                "This server already keeps as many background images as it allows. Delete some from the backgrounds folder of its themes directory.",
              )
            : t("Could not upload the image. Check the connection and try again.");

  return (
    <SettingsSection id="theme-studio-background" title={t("Background")}>
      <SettingsRow
        id="theme-studio-background-image"
        title={t("Background image")}
        description={
          stored !== undefined
            ? t(
                "The image is stored on this server. An exported scheme refers to it but does not contain it.",
              )
            : studio.background
              ? t("Published with this theme as a file beside it. Choose an image to use another.")
              : t("Choose a JPEG, PNG or WebP of up to 16 MB. It is stored on this server.")
        }
        status={
          <Badge size="sm" variant={studio.background ? "success" : "outline"}>
            {studio.background ? t("In use") : t("None")}
          </Badge>
        }
        control={
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <BackgroundThumb hash={stored} />
            <input
              accept={THEME_BACKGROUND_ACCEPT}
              aria-hidden
              className="hidden"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void choose(file);
              }}
              ref={input}
              tabIndex={-1}
              type="file"
            />
            <Button
              disabled={!canUpload || uploading}
              size="xs"
              variant="outline"
              onClick={() => input.current?.click()}
            >
              {uploading ? t("Uploading…") : t("Choose image…")}
            </Button>
            {stored !== undefined ? (
              <Button
                disabled={uploading}
                size="xs"
                variant="outline"
                onClick={() => {
                  setRefusal(null);
                  studio.setLook("background", undefined);
                }}
              >
                {t("Remove")}
              </Button>
            ) : null}
          </div>
        }
      >
        <div className="space-y-1 pt-2 text-xs">
          {refusalText !== null ? (
            <p aria-live="polite" className="text-destructive">
              {refusalText}
            </p>
          ) : null}
          {canUpload ? null : (
            <p className="text-muted-foreground">
              {t("This connection cannot add images to this server.")}
            </p>
          )}
          {studio.backgroundLocked ? (
            <p className="text-muted-foreground">
              {t(
                "This image comes with the theme file, and this connection cannot add it to the studio's image library. Set the image options in the theme file.",
              )}
            </p>
          ) : null}
          {studio.transferring ? (
            <p aria-live="polite" className="text-muted-foreground">
              {t("Adding the image to the studio's image library…")}
            </p>
          ) : null}
          {studio.transferFailed ? (
            <p aria-live="polite" className="text-destructive">
              {t(
                "The theme's image could not be added to the studio's image library, so this copy has no background image. Choose an image to add one.",
              )}
            </p>
          ) : null}
        </div>
      </SettingsRow>
      <LookSlider
        description={t("How much of the image shows through. Lower keeps text readable.")}
        disabled={locked}
        id="theme-studio-background-opacity"
        limit={THEME_LOOK_LIMITS.backgroundOpacity}
        off={!studio.background}
        onChange={(value) => studio.setLook("backgroundOpacity", value)}
        title={t("Image opacity")}
        unit="%"
        value={look?.backgroundOpacity}
      />
      <LookSlider
        description={t("Softens the image so text stands out.")}
        disabled={locked}
        id="theme-studio-background-blur"
        limit={THEME_LOOK_LIMITS.backgroundBlur}
        off={!studio.background}
        onChange={(value) => studio.setLook("backgroundBlur", value)}
        title={t("Image blur")}
        unit=" px"
        value={look?.backgroundBlur}
      />
      <LookChoice
        defaultValue={THEME_BACKGROUND_DEFAULTS.fit}
        description={t(
          "How the image fills the window. Fill crops the edges; Fit inside shows all of it.",
        )}
        disabled={locked}
        id="theme-studio-background-fit"
        labels={BACKGROUND_FIT_LABELS}
        onChange={(value) => studio.setLook("backgroundFit", value)}
        options={THEME_BACKGROUND_FITS}
        title={t("Image fit")}
        value={look?.backgroundFit}
      />
      <SettingsRow
        id="theme-studio-background-position"
        title={t("Image position")}
        description={t("Which part of the image stays in view, or where tiles start.")}
        resetAction={
          look?.backgroundPosition !== undefined ? (
            <SettingResetButton
              ariaLabel={t("Reset {label} to default", { label: t("Image position") })}
              disabled={locked}
              onClick={() => studio.setLook("backgroundPosition", undefined)}
            />
          ) : null
        }
        control={
          <PositionGrid
            disabled={locked}
            label={t("Image position")}
            onChange={(value) =>
              studio.setLook(
                "backgroundPosition",
                value === THEME_BACKGROUND_DEFAULTS.position ? undefined : value,
              )
            }
            value={look?.backgroundPosition ?? THEME_BACKGROUND_DEFAULTS.position}
          />
        }
      />
      <LookChoice
        defaultValue={THEME_BACKGROUND_DEFAULTS.scope}
        description={t(
          "Whole window also lets the image show behind the sidebar, header and composer.",
        )}
        disabled={locked}
        id="theme-studio-background-scope"
        labels={BACKGROUND_SCOPE_LABELS}
        onChange={(value) => studio.setLook("backgroundScope", value)}
        options={THEME_BACKGROUND_SCOPES}
        title={t("Image area")}
        value={look?.backgroundScope}
      />
      <LookSlider
        description={t(
          "Makes the sidebar, header and composer see-through and blurs what is behind them. Only with a background image.",
        )}
        disabled={locked}
        id="theme-studio-glass"
        limit={THEME_LOOK_LIMITS.glass}
        off={!studio.background}
        onChange={(value) => studio.setLook("glass", value)}
        title={t("Panel glass")}
        unit="%"
        value={look?.glass}
      />
    </SettingsSection>
  );
}

function CssSection({ studio }: { studio: Studio }) {
  const t = useT();
  const css = studio.working.css ?? "";
  const [open, setOpen] = useState(css !== "");
  return (
    <SettingsSection id="theme-studio-css" title={t("Custom CSS")}>
      <div className="space-y-2 p-3 sm:p-4">
        <Button aria-expanded={open} size="xs" variant="ghost" onClick={() => setOpen(!open)}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          {open ? t("Hide CSS") : css ? t("Show CSS") : t("Add CSS")}
        </Button>
        {open ? (
          <>
            <p className="text-xs text-muted-foreground">
              {t(
                "Saved with this scheme and included when you export it. Web and desktop only. Rules that load remote files are ignored.",
              )}
            </p>
            <ThemeCssEditor onChange={studio.setCss} value={css} />
          </>
        ) : null}
      </div>
    </SettingsSection>
  );
}

function StudioHeader({ studio }: { studio: Studio }) {
  const t = useT();
  const { working } = studio;
  const kind = studioThemeKind({
    id: working.id,
    stock: studio.applied === null,
    presetIds: new Set(studio.presets.map((preset) => preset.id)),
    builtInIds: new Set(BUILT_IN_THEMES.map((theme) => theme.id)),
    savedIds: new Set(studio.customThemes.map((saved) => saved.id)),
  });
  const isPreset = kind === "preset";
  const customLook = working.look !== undefined;
  const [saveOpen, setSaveOpen] = useState(false);
  const openSave = () => {
    studio.clearSaveFailed();
    setSaveOpen(true);
  };
  return (
    <div
      className="sticky top-0 z-10 -mx-1 rounded-xl border border-border/60 bg-background px-3 py-2.5 sm:px-4"
      data-theme-studio-header
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-48 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="min-w-0 truncate text-sm font-semibold">{studio.labelOf(working)}</h2>
            {studio.dirty ? (
              <Badge size="sm" variant="warning">
                {t("Unsaved changes")}
              </Badge>
            ) : (
              <Badge size="sm" variant="outline">
                {kind === "preset"
                  ? t("Preset")
                  : kind === "builtIn"
                    ? t("Built-in")
                    : kind === "default"
                      ? t("Default")
                      : kind === "scheme"
                        ? t("Scheme")
                        : t("Published")}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {studio.isFork
              ? studio.preset
                ? t("Saves as a new scheme based on {name}", {
                    name: studio.labelOf(studio.preset),
                  })
                : t("Saves as a new scheme")
              : studio.preset
                ? t("Based on {name}", { name: studio.labelOf(studio.preset) })
                : customLook
                  ? t("Fonts and layout come from this theme.")
                  : t("Fonts and layout come from your own settings.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {studio.preset && !isPreset ? (
            <Button size="xs" variant="outline" onClick={studio.restoreToPreset}>
              <Undo2Icon />
              {t("Restore to preset")}
            </Button>
          ) : null}
          <Button disabled={!studio.dirty} size="xs" variant="outline" onClick={studio.revert}>
            {t("Revert unsaved changes")}
          </Button>
          <Button
            disabled={studio.applied === null && studio.draft === null}
            size="xs"
            variant="outline"
            onClick={() => studio.choose(null)}
          >
            <RotateCcwIcon />
            {t("Reset theme to default")}
          </Button>
          {studio.isFork ? null : (
            <Button size="xs" variant="outline" onClick={openSave}>
              <CopyPlusIcon />
              {t("Save as new scheme…")}
            </Button>
          )}
          {studio.isFork ? (
            <Button disabled={!studio.dirty} size="xs" onClick={openSave}>
              {t("Save as my scheme…")}
            </Button>
          ) : studio.draft !== null || kind === "scheme" ? (
            <Button disabled={!studio.dirty} size="xs" onClick={studio.apply}>
              {t("Save")}
            </Button>
          ) : null}
        </div>
      </div>
      {studio.saveFailed ? (
        <p aria-live="polite" className="mt-2 text-xs text-destructive">
          {t("Could not save the scheme. Browser storage may be unavailable or full.")}
        </p>
      ) : null}
      <SaveSchemeDialog onOpenChange={setSaveOpen} open={saveOpen} studio={studio} />
    </div>
  );
}

/** Says what the page is for, and where the other half of theme work is. */
function StudioIntro() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1">
      <p className="min-w-48 flex-1 text-xs text-muted-foreground">
        {t("Make and change themes here. Choose which one to use in Appearance.")}
      </p>
      <Button
        size="xs"
        variant="outline"
        onClick={() => void navigate({ to: "/settings/appearance", hash: "appearance" })}
      >
        {t("Go to Appearance")}
        <ArrowRightIcon />
      </Button>
    </div>
  );
}

export function ThemeStudioPanel() {
  const studio = useThemeStudio();
  return (
    <SettingsPageContainer>
      <StudioIntro />
      <StudioHeader studio={studio} />
      <PresetsSection studio={studio} />
      <MySchemes studio={studio} />
      <ColorsSection studio={studio} />
      <FontsSection studio={studio} />
      <LayoutSection studio={studio} />
      <BackgroundSection studio={studio} />
      <CssSection studio={studio} />
      <UnsavedSwitchDialog studio={studio} />
    </SettingsPageContainer>
  );
}
