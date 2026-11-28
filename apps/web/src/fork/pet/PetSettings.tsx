// fork: Settings → Desktop pet (the desktop app only).
import {
  PET_SCALE_MAX,
  PET_SCALE_MIN,
  PET_SCALE_STEP,
  type PetPackInfo,
  type PetSettings as PetSettingsValue,
} from "@t3tools/shared/desktopPet";
import { pickPetText, type PetPackIssue } from "@t3tools/shared/petPack";
import { getUiLocale } from "@t3tools/client-runtime/i18n";
import { FolderInputIcon, Trash2Icon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "~/components/settings/settingsLayout";
import { useSearchableSetting } from "~/components/settings/settingsSearch";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Switch } from "~/components/ui/switch";
import { useT } from "~/hooks/useT";
import { cn } from "~/lib/utils";
import { useEnvironments } from "~/state/environments";
import { useProjects } from "~/state/entities";
import { describePetIssue } from "./petIssueText";
import { getPetBridge } from "./petBridge";
import { usePetSettings } from "./usePetSettings";

/** A drag over the slider reaches the pet at most this often. */
const SIZE_SEND_MS = 120;

function SizeSlider({
  scale,
  onCommit,
}: {
  readonly scale: number;
  readonly onCommit: (scale: number) => Promise<unknown> | undefined;
}) {
  const t = useT();
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(scale);
  const shown = draft ?? scale;
  const ratio = (shown - PET_SCALE_MIN) / (PET_SCALE_MAX - PET_SCALE_MIN);
  const send = (value: number) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    // The slider keeps the dragged value until the saved one has caught up, so it never jumps back.
    void Promise.resolve(onCommit(value)).then(() =>
      setDraft((now) => (now === value ? null : now)),
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending send must not fire after the page is gone
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <div className="flex w-full items-center gap-3 sm:w-56">
      <output
        className="min-w-14 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
        htmlFor="pet-size-range"
      >
        {`${Math.round(shown * 100)}%`}
      </output>
      <input
        aria-label={t("Size")}
        className="settings-slider min-w-0 flex-1"
        id="pet-size-range"
        max={PET_SCALE_MAX}
        min={PET_SCALE_MIN}
        onChange={(event) => {
          const next = Number(event.currentTarget.value);
          if (!Number.isFinite(next)) return;
          setDraft(next);
          latest.current = next;
          // The pet follows the drag as it goes, a few times a second rather than on every pixel.
          if (timer.current === null)
            timer.current = setTimeout(() => send(latest.current), SIZE_SEND_MS);
        }}
        onPointerUp={(event) => send(Number(event.currentTarget.value))}
        step={PET_SCALE_STEP}
        style={
          {
            "--settings-slider-progress": `${ratio * 100}%`,
            "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
          } as CSSProperties
        }
        type="range"
        value={shown}
      />
    </div>
  );
}

function PackPreview({ pack }: { readonly pack: PetPackInfo }) {
  const [source, setSource] = useState<{ readonly url: string; readonly isSheet: boolean } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the pack's preview bytes from the Electron main process
  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    void getPetBridge()
      ?.getPackPreview(pack.manifest.id)
      .then((preview) => {
        if (cancelled || preview === null) return;
        const mime = preview.isSheet
          ? pack.manifest.atlas.image.endsWith(".png")
            ? "image/png"
            : "image/webp"
          : (pack.manifest.preview ?? "").endsWith(".png")
            ? "image/png"
            : "image/webp";
        url = URL.createObjectURL(new Blob([preview.bytes as BlobPart], { type: mime }));
        setSource({ url, isSheet: preview.isSheet });
      });
    return () => {
      cancelled = true;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [pack.manifest]);
  const SIZE = 64;
  if (source === null) return <div style={{ width: SIZE, height: SIZE }} />;
  if (!source.isSheet) {
    return (
      <img
        src={source.url}
        alt=""
        style={{ width: SIZE, height: SIZE, imageRendering: "pixelated", objectFit: "contain" }}
      />
    );
  }
  const { cell, grid, pixelArt } = pack.manifest.atlas;
  const scale = SIZE / cell[1];
  const idleRow = pack.manifest.states.idle?.row ?? 0;
  return (
    <div style={{ width: SIZE, height: SIZE }} className="overflow-hidden">
      <div
        style={{
          width: cell[0],
          height: cell[1],
          backgroundImage: `url(${source.url})`,
          backgroundSize: `${cell[0] * grid[0]}px ${cell[1] * grid[1]}px`,
          backgroundPosition: `0px ${-idleRow * cell[1]}px`,
          imageRendering: pixelArt ? "pixelated" : "auto",
          transformOrigin: "top left",
          transform: `translateX(${(SIZE - cell[0] * scale) / 2}px) scale(${scale})`,
        }}
      />
    </div>
  );
}

function PackCard({
  pack,
  selected,
  onSelect,
  onRemove,
}: {
  readonly pack: PetPackInfo;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onRemove: () => void;
}) {
  const t = useT();
  const locale = getUiLocale() === "zh-Hans" ? "zh-CN" : "en";
  const { manifest } = pack;
  return (
    <div
      className={cn(
        "relative flex w-36 flex-col items-center gap-1.5 rounded-xl border p-3 text-center transition-colors",
        selected ? "border-primary bg-accent/50" : "border-border hover:bg-accent/30",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex w-full cursor-pointer flex-col items-center gap-1.5 outline-none"
      >
        <PackPreview pack={pack} />
        <span className="w-full truncate text-sm font-medium">
          {pickPetText(manifest.name, locale)}
        </span>
      </button>
      <div className="flex w-full min-w-0 flex-wrap items-center justify-center gap-1">
        <Badge variant="outline" size="sm">
          {pack.origin === "builtin" ? t("Built in") : t("Imported")}
        </Badge>
        <span className="w-full min-w-0 truncate text-xs text-muted-foreground">
          {manifest.license.assets}
        </span>
      </div>
      {pack.origin === "community" ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          className="absolute top-1 right-1"
          aria-label={t("Remove {name}", { name: pickPetText(manifest.name, locale) })}
          onClick={onRemove}
        >
          <Trash2Icon className="size-3.5" />
        </Button>
      ) : null}
    </div>
  );
}

function ProjectFilter({
  settings,
  onChange,
}: {
  readonly settings: PetSettingsValue;
  readonly onChange: (keys: readonly string[]) => void;
}) {
  const t = useT();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const labelOf = new Map(
    environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const showMachine = environments.length > 1;
  const selected = new Set(settings.projectFilter);
  const toggle = (key: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(key);
    else next.delete(key);
    onChange([...next]);
  };
  if (projects.length === 0) return null;
  return (
    <div className="space-y-1 px-4 pb-3">
      {projects.map((project) => {
        const key = `${project.environmentId}:${project.id}`;
        return (
          <label key={key} className="flex cursor-pointer items-center gap-2 py-0.5 text-sm">
            <Checkbox
              checked={selected.has(key)}
              onCheckedChange={(checked) => toggle(key, checked === true)}
            />
            <span className="min-w-0 truncate">{project.title}</span>
            {showMachine ? (
              <span className="shrink-0 text-xs text-muted-foreground">
                {labelOf.get(project.environmentId) ?? ""}
              </span>
            ) : null}
          </label>
        );
      })}
      <p className="pt-1 text-xs text-muted-foreground">
        {selected.size === 0
          ? t("Watching every project. Tick some to watch only those.")
          : t("Watching only the ticked projects.")}
      </p>
    </div>
  );
}

export function PetSettings() {
  const t = useT();
  const setting = useSearchableSetting();
  const pet = usePetSettings();
  const [importIssues, setImportIssues] = useState<readonly PetPackIssue[] | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [replaceAsk, setReplaceAsk] = useState<{
    readonly existing: PetPackInfo;
    readonly incoming: PetPackInfo;
  } | null>(null);

  if (!pet.available) {
    return (
      <SettingsPageContainer>
        <p className="px-3 text-sm text-muted-foreground sm:px-4">
          {t("The desktop pet is only available in the T3 Extend desktop app.")}
        </p>
      </SettingsPageContainer>
    );
  }
  const { settings } = pet;
  if (settings === null) return <SettingsPageContainer>{null}</SettingsPageContainer>;

  const bridge = getPetBridge();
  const importPack = async (options?: { readonly replace?: boolean }) => {
    setImportIssues(null);
    setImportError(null);
    setReplaceAsk(null);
    const result = await bridge?.importPack(options).catch((error: unknown) => ({
      ok: false as const,
      reason: "error" as const,
      message: error instanceof Error ? error.message : String(error),
    }));
    if (result === undefined || result.ok) {
      await pet.refreshPacks();
      return;
    }
    if (result.reason === "invalid") setImportIssues(result.issues);
    else if (result.reason === "error") setImportError(result.message);
    else if (result.reason === "exists") setReplaceAsk(result);
  };
  const removePack = async (id: string) => {
    await bridge?.removePack(id);
    await pet.refreshPacks();
  };

  return (
    <SettingsPageContainer>
      <SettingsSection id="desktop-pet" title={t("Desktop pet")}>
        <SettingsRow
          id={setting("desktop-pet").id}
          title={t("Show the desktop pet")}
          description={t(
            "A small companion on your desktop that shows when a thread needs you, failed, or finished. Click it to open the app, at the thread that needs you.",
          )}
          control={
            <Switch
              checked={settings.enabled}
              onCheckedChange={(checked) => void pet.update({ enabled: Boolean(checked) })}
              aria-label={t("Show the desktop pet")}
            />
          }
        />
        <SettingsRow
          id={setting("pet-size").id}
          title={t("Size")}
          description={t("You can also scroll or pinch over the pet to resize it.")}
          control={
            <SizeSlider scale={settings.scale} onCommit={(scale) => void pet.update({ scale })} />
          }
        />
        <SettingsRow
          id={setting("pet-click").id}
          title={t("Open T3 Extend when the pet is clicked")}
          description={t(
            "A click brings the app forward, to the thread that needs you if there is one. Off, a click only makes the pet wave.",
          )}
          control={
            <Switch
              checked={settings.openAppOnClick}
              onCheckedChange={(checked) => void pet.update({ openAppOnClick: Boolean(checked) })}
              aria-label={t("Open T3 Extend when the pet is clicked")}
            />
          }
        />
        <SettingsRow
          id={setting("pet-wander").id}
          title={t("Walk around on its own")}
          description={t(
            "While nothing needs you, the pet strolls along the bottom of the screen.",
          )}
          control={
            <Switch
              checked={settings.wander}
              onCheckedChange={(checked) => void pet.update({ wander: Boolean(checked) })}
              aria-label={t("Walk around on its own")}
            />
          }
        />
        <SettingsRow
          id={setting("pet-fullscreen").id}
          title={t("Hide while an app is full screen")}
          control={
            <Switch
              checked={settings.hideOnFullscreen}
              onCheckedChange={(checked) => void pet.update({ hideOnFullscreen: Boolean(checked) })}
              aria-label={t("Hide while an app is full screen")}
            />
          }
        />
        <SettingsRow
          id={setting("pet-sound").id}
          title={t("Sounds")}
          description={t("Play a pet's own sounds when its state changes, if its pack has any.")}
          control={
            <Switch
              checked={settings.sound}
              onCheckedChange={(checked) => void pet.update({ sound: Boolean(checked) })}
              aria-label={t("Sounds")}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        id="pet-choose"
        title={t("Choose a pet")}
        headerAction={
          <Button size="xs" variant="ghost-muted" onClick={() => void importPack()}>
            <FolderInputIcon className="size-3" />
            {t("Import a folder...")}
          </Button>
        }
      >
        <div id={setting("pet-choose").id} className="flex flex-wrap gap-3 px-4 py-3">
          {pet.packs.map((pack) => (
            <PackCard
              key={pack.manifest.id}
              pack={pack}
              selected={pack.manifest.id === settings.petId}
              onSelect={() => void pet.update({ petId: pack.manifest.id })}
              onRemove={() => void removePack(pack.manifest.id)}
            />
          ))}
        </div>
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          {t(
            "Import a pet pack folder, or a pet made for Codex. The folder is copied; the original is left untouched.",
          )}
        </p>
        {importIssues !== null ? (
          <div role="alert" className="space-y-0.5 px-4 pb-3 text-sm text-destructive">
            <p>{t("That folder is not a valid pet pack:")}</p>
            <ul className="list-disc pl-5">
              {importIssues.slice(0, 5).map((issue) => (
                <li key={`${issue.code}:${issue.path ?? ""}:${issue.detail ?? ""}`}>
                  {describePetIssue(issue, t)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {replaceAsk !== null ? (
          <div role="alert" className="space-y-2 px-4 pb-3 text-sm">
            <p>
              {t("A pet named {name} is already installed. Replace it with this one?", {
                name: pickPetText(replaceAsk.existing.manifest.name, getUiLocale()),
              })}
            </p>
            <div className="flex gap-2">
              <Button size="xs" onClick={() => void importPack({ replace: true })}>
                {t("Replace")}
              </Button>
              <Button size="xs" variant="outline" onClick={() => setReplaceAsk(null)}>
                {t("Cancel")}
              </Button>
            </div>
          </div>
        ) : null}
        {importError !== null ? (
          <p role="alert" className="px-4 pb-3 text-sm text-destructive">
            {t("Could not import the pet: {error}", { error: importError })}
          </p>
        ) : null}
      </SettingsSection>

      <SettingsSection id="pet-projects" title={t("Projects to watch")}>
        <div id={setting("pet-projects").id}>
          <ProjectFilter
            settings={settings}
            onChange={(keys) => void pet.update({ projectFilter: keys })}
          />
        </div>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
