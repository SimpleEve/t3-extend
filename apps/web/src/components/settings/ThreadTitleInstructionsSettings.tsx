import {
  DEFAULT_THREAD_TITLE_AUTO_REGENERATE_INTERVAL,
  MAX_THREAD_TITLE_AUTO_REGENERATE_INTERVAL,
  MIN_THREAD_TITLE_AUTO_REGENERATE_INTERVAL,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function clampAutoRegenerateInterval(raw: string, fallback: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.round(parsed);
  return Math.min(
    MAX_THREAD_TITLE_AUTO_REGENERATE_INTERVAL,
    Math.max(MIN_THREAD_TITLE_AUTO_REGENERATE_INTERVAL, rounded),
  );
}

function AutoRegenerateIntervalInput({
  value,
  mixed,
  onCommit,
}: {
  value: number;
  mixed: boolean;
  onCommit: (turns: number) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(() => (mixed ? "" : String(value)));
  const [dirty, setDirty] = useState(false);
  const [syncedValue, setSyncedValue] = useState<{ value: number; mixed: boolean }>({
    value,
    mixed,
  });

  if (syncedValue.value !== value || syncedValue.mixed !== mixed) {
    setSyncedValue({ value, mixed });
    setDraft(mixed ? "" : String(value));
    setDirty(false);
  }

  const commit = () => {
    if (!dirty) return;
    const next = clampAutoRegenerateInterval(draft, value);
    if (next === null) {
      setDraft(mixed ? "" : String(value));
      setDirty(false);
      return;
    }
    setDraft(String(next));
    setDirty(false);
    if (mixed || next !== value) {
      onCommit(next);
    }
  };

  return (
    <Input
      size="sm"
      type="number"
      min={MIN_THREAD_TITLE_AUTO_REGENERATE_INTERVAL}
      max={MAX_THREAD_TITLE_AUTO_REGENERATE_INTERVAL}
      className="w-full sm:w-24"
      value={draft}
      placeholder={mixed ? gt`Mixed` : String(DEFAULT_THREAD_TITLE_AUTO_REGENERATE_INTERVAL)}
      onChange={(event) => {
        setDraft(event.target.value);
        setDirty(true);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") commit();
        if (event.key === "Escape" && dirty) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(mixed ? "" : String(value));
          setDirty(false);
        }
      }}
      aria-label={gt`Turns between automatic thread title updates`}
    />
  );
}

export function ThreadTitleInstructionsSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const { targets } = useSettingsScope();
  const scopeKey = targets.map((target) => `${target.environmentId}:${target.projectId}`).join(",");
  const edited = useRef(false);
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["threadTitleInstructions"]);
  const mixedAutoRegenerate = useScopedSettingsMixed(["threadTitleAutoRegenerateInterval"]);
  const autoRegenerateInterval = settings.threadTitleAutoRegenerateInterval;

  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["threadTitleInstructions"]}
        {...searchableSetting("thread-title-instructions")}
        description={gt`Appended to the prompt for new and regenerated thread titles.`}
        resetAction={
          mixed || settings.threadTitleInstructions !== "" ? (
            <SettingResetButton
              ariaLabel={gt`Reset thread title instructions to default`}
              onClick={() => updateSettings({ threadTitleInstructions: "" })}
            />
          ) : null
        }
      >
        <div className="mt-3 max-w-2xl pb-3.5">
          <Textarea
            key={`${scopeKey}:${mixed}:${settings.threadTitleInstructions}`}
            dir="auto"
            aria-label={gt`Thread title instructions`}
            onChange={() => {
              edited.current = true;
            }}
            rows={4}
            defaultValue={mixed ? "" : settings.threadTitleInstructions}
            placeholder={
              mixed
                ? gt`Mixed. Enter instructions to apply to all selected targets.`
                : gt`Keep titles to a few words. Lead with the main subject.`
            }
            onBlur={(event) => {
              const value = event.target.value.trim();
              if (edited.current && (mixed || value !== settings.threadTitleInstructions))
                updateSettings({ threadTitleInstructions: value });
              edited.current = false;
            }}
          />
        </div>
      </SettingsRow>
      <SettingsRow
        serverScoped
        settingKeys={["threadTitleAutoRegenerateInterval"]}
        {...searchableSetting("thread-title-auto-regenerate")}
        description={gt`Silently refresh auto-generated thread titles after every N user messages. Manually renamed threads are left untouched.`}
        resetAction={
          mixedAutoRegenerate || autoRegenerateInterval !== null ? (
            <SettingResetButton
              ariaLabel={gt`Reset auto-regenerate thread titles to default`}
              onClick={() => updateSettings({ threadTitleAutoRegenerateInterval: null })}
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["threadTitleAutoRegenerateInterval"]}
            checked={autoRegenerateInterval !== null}
            onCheckedChange={(checked) =>
              updateSettings({
                threadTitleAutoRegenerateInterval: checked
                  ? DEFAULT_THREAD_TITLE_AUTO_REGENERATE_INTERVAL
                  : null,
              })
            }
            aria-label={gt`Auto-regenerate thread titles`}
          />
        }
      />
      {autoRegenerateInterval !== null ? (
        <SettingsRow
          serverScoped
          settingKeys={["threadTitleAutoRegenerateInterval"]}
          {...searchableSetting("thread-title-auto-regenerate-interval")}
          description={gt`Number of user messages between automatic title refreshes (2–100).`}
          control={
            <AutoRegenerateIntervalInput
              value={autoRegenerateInterval}
              mixed={mixedAutoRegenerate}
              onCommit={(turns) => updateSettings({ threadTitleAutoRegenerateInterval: turns })}
            />
          }
        />
      ) : null}
    </>
  );
}
