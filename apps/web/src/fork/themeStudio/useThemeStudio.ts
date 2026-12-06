import type { ThemeLook } from "@t3tools/contracts";
import { FORK } from "@t3tools/shared/forkIdentity";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useT } from "../../hooks/useT";
import {
  readThemeHalvesRaw,
  refreshTheme,
  useTheme,
  useThemeHalvesStored,
} from "../../hooks/useTheme";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { themeServerEnvironmentThemesAtom } from "../../state/server";
import {
  applyThemeColorPreview,
  getPresetThemes,
  getStandardThemeColors,
  getThemeDefinition,
  installCustomTheme,
  removeCustomTheme,
  resolveThemeHalf,
  THEME_PREVIEW_ID,
  updateCustomTheme,
  type ThemeColors,
  type ThemeDefinition,
} from "../../themePalette";
import {
  beginScheme,
  editableAppearance,
  halvesWithout,
  hasUnsavedChanges,
  placeTheme,
  restoreSchemeToPreset,
  schemeBase,
  schemeColors,
  schemeCopyOf,
  STOCK_THEME_ID,
  studioOrigin,
  uniqueSchemeLabel,
  withSchemeColors,
  withSchemeCss,
  withSchemeLook,
} from "./studio.logic";
import { themeBackgroundUpload } from "./backgroundUpload";
import { adoptPublishedBackground, useBackgroundTransfer } from "./backgroundTransfer";
import { copyName, themeDisplayLabel } from "./themeDisplayLabel";
import { useThemeStudioDraft, useThemeStudioIntent } from "./themeStudioStore";

const NO_UPLOAD_PERMISSION = Atom.make(false);

/** The stock T3 theme has no definition of its own, so editing it starts from its two palettes. */
function stockDefinition(): ThemeDefinition {
  return {
    id: STOCK_THEME_ID,
    label: FORK.appBaseName,
    appearance: "light",
    colors: getStandardThemeColors("light"),
    variants: { dark: getStandardThemeColors("dark") },
  };
}

export function useThemeStudio() {
  const t = useT();
  const { theme, themeHalves, resolvedTheme, appearanceMode, setTheme, setThemeHalf } = useTheme();
  const customThemes = useCustomThemes();
  const environmentThemes = useAtomValue(themeServerEnvironmentThemesAtom);
  const appliedId = resolveThemeHalf(theme, themeHalves, resolvedTheme);
  // A saved scheme is read from the list this hook subscribes to, so an edit that was just applied
  // shows at once. getThemeDefinition reads the same list, but the compiler cannot see that and
  // would keep the old definition for as long as the id stays the same.
  const applied =
    customThemes.find((saved) => saved.id === appliedId) ?? getThemeDefinition(appliedId);
  const base = applied ?? stockDefinition();

  const storedHalves = useThemeHalvesStored();
  // Light and dark set apart: the studio changes the half in use and leaves the other alone.
  const place = (themeId: string) => {
    const placement = placeTheme(readThemeHalvesRaw(), resolvedTheme, themeId);
    return placement.kind === "half"
      ? setThemeHalf(placement.appearance, placement.themeId)
      : setTheme(placement.themeId);
  };
  const halvesInUse = placeTheme(storedHalves, resolvedTheme, "").kind === "half";

  const labelOf = (definition: ThemeDefinition) => themeDisplayLabel(definition, t);
  const mineLabel = (definition: ThemeDefinition) =>
    t("{name} (mine)", { name: labelOf(definition) });

  // Kept in a store, so leaving the page and coming back finds the same unsaved draft.
  const draft = useThemeStudioDraft((state) => state.draft);
  const setDraft = useThemeStudioDraft((state) => state.setDraft);
  const explicitCopy = useThemeStudioDraft((state) => state.explicitCopy);
  const setExplicitCopy = useThemeStudioDraft((state) => state.setExplicitCopy);
  const [hovered, setHovered] = useState<ThemeDefinition | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  // A switch to another theme that waits for an answer, because it would drop an unsaved draft.
  const [pendingSwitch, setPendingSwitch] = useState<{
    themeId: string | null;
    targetName: string;
    /** The theme chosen is the one being edited, or the preset it was made from. */
    sameTheme: boolean;
  } | null>(null);
  const colorEditSnapshot = useRef<ThemeDefinition | null | undefined>(undefined);
  const working = draft ?? base;
  const savedScheme = draft ? (customThemes.find((saved) => saved.id === draft.id) ?? null) : null;
  const dirty =
    hasUnsavedChanges(draft, savedScheme, base) || (explicitCopy && draft !== null && !savedScheme);
  const editAppearance = editableAppearance(working, resolvedTheme);
  const preset = schemeBase(working.basedOn, getThemeDefinition, customThemes);
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const canUpload = useAtomValue(
    environmentId === null
      ? NO_UPLOAD_PERMISSION
      : themeBackgroundUpload.createUploadUrl.permissionAtom(environmentId),
  );
  const canAdopt = useAtomValue(
    environmentId === null
      ? NO_UPLOAD_PERMISSION
      : themeBackgroundUpload.adoptPublished.permissionAtom(environmentId),
  );
  const transferring = useBackgroundTransfer((state) => state.pending.has(working.id));
  const failedTransfer = useBackgroundTransfer((state) => state.failed.has(working.id));
  const clearTransferFailed = useBackgroundTransfer((state) => state.clearFailed);
  // A picture published beside a theme is not stored in the look, and goes with the theme's id.
  const hasFileBackground = (theme: ThemeDefinition) =>
    theme.look?.background === undefined &&
    !customThemes.some((saved) => saved.id === theme.id) &&
    environmentThemes?.find((published) => published.id === theme.id)?.background !== undefined;
  // A stored image chosen in the studio, one published beside the theme, or one on its way.
  const background =
    working.look?.background !== undefined || hasFileBackground(working) || transferring;
  // The theme's picture cannot be kept for an edit, so this connection can only look at it.
  const backgroundLocked = hasFileBackground(working) && !canAdopt;
  // A copy that failed to get its picture says so until it has one, or has none to lose.
  const transferFailed = failedTransfer && working.look?.background === undefined;

  // The first edit of a theme with a picture beside it starts a copy; the server keeps the picture
  // for that copy, and the copy records which one.
  const keepFileBackground = (forked: ThemeDefinition, source: ThemeDefinition) => {
    if (
      forked.id !== source.id &&
      forked.look?.background === undefined &&
      hasFileBackground(source) &&
      canAdopt
    ) {
      void adoptPublishedBackground(forked.id, source.id);
    }
  };

  const edit = (update: (scheme: ThemeDefinition) => ThemeDefinition) => {
    const started = useThemeStudioDraft.getState().draft === null;
    setDraft((current) =>
      update(
        current ??
          beginScheme({
            base,
            savedThemes: customThemes,
            mineLabel: mineLabel(base),
            restorable: applied !== null,
          }),
      ),
    );
    const forked = useThemeStudioDraft.getState().draft;
    if (started && forked !== null) keepFileBackground(forked, base);
  };

  const setColors = (update: (colors: ThemeColors) => ThemeColors) =>
    edit((scheme) => {
      const colors = schemeColors(scheme, editAppearance) ?? scheme.colors;
      return withSchemeColors(scheme, editAppearance, update(colors));
    });
  const setLook = <K extends keyof ThemeLook>(key: K, value: ThemeLook[K] | undefined) => {
    // Choosing or removing a picture answers a failed copy of the theme's own.
    if (key === "background") clearTransferFailed(working.id);
    edit((scheme) => withSchemeLook(scheme, key, value));
  };
  const setCss = (css: string) => edit((scheme) => withSchemeCss(scheme, css));

  // A color edit also rewrites derived roles, so cancelling restores the whole draft.
  const startColorEdit = () => {
    colorEditSnapshot.current = draft;
  };
  const cancelColorEdit = () => {
    if (colorEditSnapshot.current !== undefined) setDraft(colorEditSnapshot.current);
    colorEditSnapshot.current = undefined;
  };

  const previewing = hovered ?? draft;
  // While the server keeps a copy's picture, the preview goes on showing the one it came from.
  const pendingSource = useBackgroundTransfer((state) =>
    previewing === null ? undefined : state.pending.get(previewing.id),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- paints the draft or hovered preset on the document as a live preview, and restores the stored theme when there is none
  useEffect(() => {
    if (previewing === null) {
      if (document.documentElement.dataset.themeId === THEME_PREVIEW_ID) refreshTheme();
      return;
    }
    const appearance = schemeColors(previewing, resolvedTheme)
      ? resolvedTheme
      : previewing.appearance;
    applyThemeColorPreview(
      schemeColors(previewing, appearance) ?? previewing.colors,
      appearance,
      previewing.syntax,
      previewing.css,
      previewing.look,
      pendingSource,
    );
  }, [previewing, resolvedTheme, pendingSource]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the page must not leave a preview painted
  useEffect(
    () => () => {
      if (document.documentElement.dataset.themeId === THEME_PREVIEW_ID) refreshTheme();
    },
    [],
  );

  // A "Duplicate" or "Create" request starts as a copy, replacing any draft left from before; an
  // "Edit" switches to its theme. Layout timing, so the copy is there on the first painted frame.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the one-shot request a theme library button or the command palette left in the studio store
  useLayoutEffect(() => {
    const intent = useThemeStudioIntent.getState().take();
    if (intent === null) return;
    if (intent.duplicate) {
      const { origin, restorable } = studioOrigin({
        themeId: intent.themeId,
        find: getThemeDefinition,
        applied,
        stock: stockDefinition(),
      });
      const copy = beginScheme({
        base: origin,
        savedThemes: customThemes,
        mineLabel: intent.name ?? mineLabel(origin),
        restorable,
        forceFork: true,
      });
      setDraft(copy);
      keepFileBackground(copy, origin);
      setExplicitCopy(true);
      return;
    }
    if (intent.themeId === null) return;
    const target = getThemeDefinition(intent.themeId);
    // A draft of another theme is not what an Edit of this one asked to see.
    const { draft: kept } = useThemeStudioDraft.getState();
    if (kept !== null && kept.id !== intent.themeId && kept.basedOn !== intent.themeId) {
      setDraft(null);
      setExplicitCopy(false);
    }
    if (target !== null && target.id !== appliedId) place(target.id);
  });

  const select = (themeId: string | null) => {
    setDraft(null);
    setExplicitCopy(false);
    setHovered(null);
    setSaveFailed(false);
    return setTheme(themeId ?? (appearanceMode === "system" ? "system" : appearanceMode));
  };

  // Saves a copy of what is on screen under a name. A saved scheme the copy came from stays as it
  // was, so versions of one preset never write over each other.
  const saveAs = (name: string) => {
    const copy = schemeCopyOf({
      scheme:
        draft ??
        beginScheme({
          base,
          savedThemes: customThemes,
          mineLabel: mineLabel(base),
          restorable: applied !== null,
        }),
      name,
      savedThemes: customThemes,
      labelOf,
    });
    if (draft === null) keepFileBackground(copy, base);
    try {
      installCustomTheme(copy);
    } catch {
      setSaveFailed(true);
      return false;
    }
    if (!place(copy.id)) {
      setSaveFailed(true);
      return false;
    }
    setSaveFailed(false);
    setDraft(null);
    setExplicitCopy(false);
    setHovered(null);
    return true;
  };

  // The name a new version starts with: the fork's own name, or a copy of the scheme in use.
  const suggestedName =
    draft !== null && savedScheme === null
      ? draft.label
      : applied !== null && customThemes.some((saved) => saved.id === applied.id)
        ? copyName(labelOf(applied), t)
        : mineLabel(base);

  const duplicate = (scheme: ThemeDefinition) => {
    try {
      installCustomTheme(
        schemeCopyOf({
          scheme,
          name: copyName(labelOf(scheme), t),
          savedThemes: customThemes,
          labelOf,
        }),
      );
    } catch {
      setSaveFailed(true);
    }
  };

  // A person's click on a theme. With unsaved changes it asks first instead of dropping them.
  const choose = (themeId: string | null) => {
    if (dirty) {
      const target =
        themeId === null
          ? null
          : (customThemes.find((saved) => saved.id === themeId) ?? getThemeDefinition(themeId));
      setPendingSwitch({
        themeId,
        targetName: target === null ? stockDefinition().label : labelOf(target),
        sameTheme: themeId !== null && (themeId === working.id || themeId === working.basedOn),
      });
      return;
    }
    select(themeId);
  };
  // A save that fails leaves the dialog open, where the error shows.
  const resolveSwitch = (action: "save" | "discard" | "keep", name?: string) => {
    const target = pendingSwitch;
    if (target === null) return;
    if (action === "save" && !(savedScheme ? apply() : saveAs(name ?? suggestedName))) return;
    setPendingSwitch(null);
    if (action !== "keep") select(target.themeId);
  };

  const apply = () => {
    if (draft === null) return false;
    try {
      if (savedScheme) updateCustomTheme(draft);
      else installCustomTheme(draft);
    } catch {
      setSaveFailed(true);
      return false;
    }
    if (applied?.id !== draft.id && !place(draft.id)) {
      setSaveFailed(true);
      return false;
    }
    setSaveFailed(false);
    // The effect repaints from the stored scheme once there is no draft.
    setDraft(null);
    setExplicitCopy(false);
    return true;
  };

  const clearSaveFailed = () => setSaveFailed(false);

  const revert = () => {
    setDraft(null);
    setExplicitCopy(false);
    setSaveFailed(false);
  };

  const rename = (scheme: ThemeDefinition, label: string) => {
    const requested = label.trim();
    if (requested === "" || requested === scheme.label) return;
    const name = uniqueSchemeLabel({
      name: requested,
      savedThemes: customThemes,
      labelOf,
      exceptId: scheme.id,
    });
    if (name === scheme.label) return;
    try {
      updateCustomTheme({ ...scheme, label: name });
    } catch {
      setSaveFailed(true);
      return;
    }
    setDraft((current) => (current?.id === scheme.id ? { ...current, label: name } : current));
  };

  const remove = (scheme: ThemeDefinition) => {
    // Read before setTheme clears the mix; a half whose theme has not loaded yet still counts.
    const halves = readThemeHalvesRaw();
    const modeOnly = appearanceMode === "system" ? "system" : appearanceMode;
    if (getThemeDefinition(theme)?.id === scheme.id) {
      if (!setTheme(modeOnly)) return;
      const kept = halvesWithout(halves, scheme.id);
      for (const appearance of ["light", "dark"] as const) {
        const half = kept[appearance];
        if (half !== undefined) setThemeHalf(appearance, half);
      }
    } else {
      for (const appearance of ["light", "dark"] as const) {
        if (halves[appearance] === scheme.id) setThemeHalf(appearance, null);
      }
    }
    setHovered(null);
    try {
      removeCustomTheme(scheme.id);
    } catch {
      setSaveFailed(true);
      return;
    }
    setDraft((current) => (current?.id === scheme.id ? null : current));
  };

  const presetLabel = (themeId: string) => {
    const definition = schemeBase(themeId, getThemeDefinition, customThemes);
    return definition ? labelOf(definition) : null;
  };

  const restoreToPreset = () => {
    if (preset === null) return;
    edit((scheme) => restoreSchemeToPreset(scheme, preset));
  };

  return {
    t,
    working,
    applied,
    draft,
    dirty,
    halvesInUse,
    saveFailed,
    isFork: draft !== null && savedScheme === null,
    editAppearance,
    preset,
    background,
    backgroundLocked,
    transferring,
    transferFailed,
    canUpload,
    customThemes,
    presets: getPresetThemes(),
    resolvedTheme,
    themeHalves,
    theme,
    appearanceMode,
    setTheme,
    setThemeHalf,
    setHovered,
    setColors,
    setLook,
    setCss,
    startColorEdit,
    cancelColorEdit,
    select,
    choose,
    pendingSwitch,
    resolveSwitch,
    saveAs,
    clearSaveFailed,
    suggestedName,
    duplicate,
    apply,
    revert,
    restoreToPreset,
    rename,
    remove,
    labelOf,
    presetLabel,
  };
}
