// @effect-diagnostics globalTimers:off globalDate:off globalRandom:off -- The Electron host for the pet's window rules supplies plain timers, the clock and randomness.
// fork: desktop pet. The service that owns the pet's windows, tray, menus, saved settings, and
// the IPC its windows and the settings page use. Window rules live in PetWindowController.
import {
  BUILTIN_PET_ID,
  DEFAULT_PET_SETTINGS,
  normalizePetSettings,
  PET_MENU_ACTION_OPEN_SETTINGS,
  petOpenThreadAction,
  type PetImportResult,
  type PetOpenThreadTarget,
  type PetPackInfo,
  type PetPackPayload,
  type PetSettings,
  type PetStatusReport,
  type PetWindowEnv,
  type PetWindowInit,
} from "@t3tools/shared/desktopPet";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  EMPTY_PET_PLACEMENTS,
  normalizePetPlacements,
  type PetModeEvent,
  type PetPlacements,
  type PetShownMode,
} from "@t3tools/shared/petWindow";
import { getUiLocale, translate } from "@t3tools/client-runtime/i18n";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as Electron from "electron";

import * as DesktopAssets from "../../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../../app/DesktopObservability.ts";
import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import * as ElectronPowerMonitor from "../../electron/ElectronPowerMonitor.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { isMainRendererSender } from "../../selfHost/selfHostIpc.ts";
import { onLocaleChange } from "../../i18n/messages.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as Channels from "./petChannels.ts";
import { PetPackStore } from "./PetPackStore.ts";
import { petSenderKind, registerPetRenderer } from "./petTrust.ts";
import {
  PetWindowController,
  type PetControllerListener,
  type PetHost,
  type PetWindowPort,
} from "./PetWindowController.ts";
import { watchWindowsFullscreen } from "./windowsFullscreen.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-pet");

export class DesktopPet extends Context.Service<
  DesktopPet,
  {
    /** Installs the IPC, tray and listeners, and shows the pet when it is turned on. */
    readonly start: Effect.Effect<void, never, Scope.Scope>;
    readonly getSettings: Effect.Effect<PetSettings>;
    readonly updateSettings: (patch: Partial<PetSettings>) => Effect.Effect<PetSettings>;
    /** A form change from a menu, tray or command; the pet turns on first if it was off. */
    readonly dispatch: (event: PetModeEvent) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/fork/pet/DesktopPet") {}

const FULLSCREEN_POLL_MS = 3_000;
const PAGE_RETRY_MS = 1_500;
const REPLACE_WINDOW_MS = 5 * 60_000;

const t = (source: string, params?: Readonly<Record<string, string | number>>) =>
  translate(getUiLocale(), source, params);

class ElectronPetWindow implements PetWindowPort {
  closing = false;
  readonly window: Electron.BrowserWindow;
  private readonly platform: NodeJS.Platform;
  constructor(window: Electron.BrowserWindow, platform: NodeJS.Platform) {
    this.window = window;
    this.platform = platform;
  }
  getBounds() {
    return this.window.getBounds();
  }
  setBounds(rect: Electron.Rectangle) {
    if (!this.window.isDestroyed()) this.window.setBounds(rect, false);
  }
  show() {
    if (this.window.isDestroyed()) return;
    this.window.showInactive();
    this.window.setAlwaysOnTop(true, this.platform === "darwin" ? "floating" : "pop-up-menu");
  }
  hide() {
    if (!this.window.isDestroyed()) this.window.hide();
  }
  isVisible() {
    return !this.window.isDestroyed() && this.window.isVisible();
  }
  setIgnoreMouseEvents(ignore: boolean) {
    if (this.window.isDestroyed()) return;
    // Forwarding keeps the page hearing mouse moves, so it can tell when the pointer reaches the pet.
    if (ignore) this.window.setIgnoreMouseEvents(true, { forward: true });
    else this.window.setIgnoreMouseEvents(false);
  }
  setVisibleOnFullScreen(visible: boolean) {
    if (this.window.isDestroyed() || this.platform !== "darwin") return;
    this.window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: visible,
      // Electron's temporary UIElement transformation would remove the app from the Dock.
      skipTransformProcessType: true,
    });
  }
  setZoomFactor(factor: number) {
    if (!this.window.isDestroyed()) this.window.webContents.setZoomFactor(factor);
  }
  send(event: unknown) {
    if (!this.window.isDestroyed()) this.window.webContents.send(Channels.PET_EVENT_CHANNEL, event);
  }
  close() {
    this.closing = true;
    if (!this.window.isDestroyed()) this.window.destroy();
  }
}

/** A damaged or missing file reads as nothing saved; the next save replaces it. */
function parseSavedState(raw: string): { settings?: unknown; placements?: unknown } {
  if (raw === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

const finiteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const power = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<
    | DesktopEnvironment.DesktopEnvironment
    | DesktopWindow.DesktopWindow
    | ElectronWindow.ElectronWindow
    | ElectronDialog.ElectronDialog
    | FileSystem.FileSystem
    | Path.Path
  >();
  const runPromise = Effect.runPromiseWith(context);
  const runFork = Effect.runForkWith(context);
  const runSync = Effect.runSyncWith(context);

  const settingsPath = path.join(environment.stateDir, "pet-settings.json");
  const petsRoot = path.join(environment.baseDir, environment.isDevelopment ? "pets-dev" : "pets");
  const builtinRoot = yield* assets.resolveResourcePath("pets").pipe(
    Effect.map(Option.getOrNull),
    Effect.orElseSucceed(() => null),
  );
  const store = new PetPackStore(builtinRoot, petsRoot);

  let settings: PetSettings = DEFAULT_PET_SETTINGS;
  let placements: PetPlacements = EMPTY_PET_PLACEMENTS;
  let currentPack: PetPackPayload | null = null;
  let packList: readonly PetPackInfo[] = [];
  let controller: PetWindowController | null = null;
  let tray: Electron.Tray | null = null;
  let status: PetStatusReport = { resident: "idle", attention: 0 };
  let saving: Promise<void> = Promise.resolve();
  let lastPicked: { readonly folder: string; readonly at: number } | null = null;

  const save = () => {
    const contents = `${JSON.stringify({ version: 1, settings, placements }, null, 2)}\n`;
    saving = saving
      .then(() =>
        runPromise(
          writeFileStringAtomically({ filePath: settingsPath, contents }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.catchCause((cause) =>
              logWarning("could not save the pet settings", { cause: String(cause) }),
            ),
          ) as Effect.Effect<void>,
        ),
      )
      .catch(() => undefined);
  };

  const load = Effect.gen(function* () {
    const raw = yield* fs.readFileString(settingsPath).pipe(Effect.orElseSucceed(() => ""));
    const parsed = parseSavedState(raw);
    settings = normalizePetSettings(parsed.settings);
    placements = normalizePetPlacements(parsed.placements);
  });

  const loadPack = async (petId: string): Promise<PetPackPayload | null> =>
    (await store.load(petId)) ?? (await store.load(BUILTIN_PET_ID));

  const refreshPacks = async () => {
    packList = await store.list();
  };

  /** A replaced pack that is the pet in use is drawn again from its new files. */
  const reloadCurrentPack = async () => {
    const pack = await loadPack(settings.petId);
    if (pack === null) return;
    currentPack = pack;
    controller?.broadcast({ type: "settings", settings, pack });
  };

  const main = () => {
    const window = runSync(electronWindow.main);
    return Option.isSome(window) && !window.value.isDestroyed() ? window.value : null;
  };

  const notifyMain = (channel: string, payload: unknown) => {
    main()?.webContents.send(channel, payload);
  };

  const currentEnv = (): PetWindowEnv => ({
    language: getUiLocale(),
    dark: Electron.nativeTheme.shouldUseDarkColors,
  });

  const buildInit = (kind: PetShownMode): PetWindowInit | null =>
    currentPack === null
      ? null
      : {
          kind,
          settings,
          pack: currentPack,
          platform: environment.platform,
          visible: controller?.visibleKind === kind,
          track: controller?.trackedKind() === kind,
          env: currentEnv(),
        };

  const openSettings = () =>
    runFork(
      desktopWindow
        .dispatchMenuAction(PET_MENU_ACTION_OPEN_SETTINGS, { reveal: true })
        .pipe(Effect.ignoreCause),
    );

  const openThread = (target: PetOpenThreadTarget) =>
    runFork(
      desktopWindow
        .dispatchMenuAction(petOpenThreadAction(target), { reveal: true })
        .pipe(Effect.ignoreCause),
    );

  const openApp = () => runFork(desktopWindow.revealOrCreateMain.pipe(Effect.ignoreCause));

  const applySettings = async (next: PetSettings): Promise<PetSettings> => {
    const previous = settings;
    settings = next;
    if (previous.petId !== next.petId || currentPack === null) {
      const pack = await loadPack(next.petId);
      if (pack !== null) {
        currentPack = pack;
        if (pack.manifest.id !== next.petId) settings = { ...settings, petId: pack.manifest.id };
      }
    }
    save();
    controller?.updateSettings(settings);
    if (currentPack !== null) {
      controller?.broadcast({ type: "settings", settings, pack: currentPack });
    }
    controller?.broadcast({ type: "env", env: currentEnv() });
    notifyMain(Channels.PET_SETTINGS_CHANGED_CHANNEL, settings);
    syncTray();
    return settings;
  };

  const updateSettings = async (patch: Partial<PetSettings>) =>
    applySettings(normalizePetSettings({ ...settings, ...patch }));

  const dispatch = async (event: PetModeEvent) => {
    // Showing the pet from a menu or tray while it is off means turning it on.
    if (!settings.enabled && event.type !== "hide" && event.type !== "suppress") {
      await applySettings(normalizePetSettings({ ...settings, enabled: true }));
    }
    controller?.dispatch(event);
  };

  const popupMenu = (kind: PetShownMode, sender: Electron.WebContents) => {
    const owner = Electron.BrowserWindow.fromWebContents(sender) ?? undefined;
    const dispatchEvent = (event: PetModeEvent) => () => void dispatch(event);
    const common: Electron.MenuItemConstructorOptions[] = [
      { type: "separator" },
      { label: t("Pet settings..."), click: openSettings },
      {
        label: t("Turn off pet"),
        click: () => void updateSettings({ enabled: false }),
      },
    ];
    const template: Electron.MenuItemConstructorOptions[] =
      kind === "pet"
        ? [
            { label: t("Collapse to orb"), click: dispatchEvent({ type: "collapse" }) },
            { label: t("Hide pet"), click: dispatchEvent({ type: "hide" }) },
            {
              label: settings.sound ? t("Mute pet sounds") : t("Unmute pet sounds"),
              click: () => void updateSettings({ sound: !settings.sound }),
            },
            {
              label: t("Switch pet"),
              submenu: packList.map((pack) => ({
                label: pack.manifest.name.default,
                type: "radio" as const,
                checked: pack.manifest.id === settings.petId,
                click: () => void updateSettings({ petId: pack.manifest.id }),
              })),
            },
            ...common,
          ]
        : [
            { label: t("Expand pet"), click: dispatchEvent({ type: "expand" }) },
            { label: t("Hide pet"), click: dispatchEvent({ type: "hide" }) },
            ...common,
          ];
    Electron.Menu.buildFromTemplate(template).popup(owner === undefined ? {} : { window: owner });
  };

  const trayTooltip = () =>
    status.attention > 0
      ? t("{appName}: {count} need you", {
          appName: environment.displayName,
          count: status.attention,
        })
      : environment.displayName;

  const syncTray = () => {
    if (!settings.enabled) {
      tray?.destroy();
      tray = null;
      return;
    }
    if (tray === null) {
      const iconPath = runSync(assets.iconPaths).png;
      const image = Option.match(iconPath, {
        onNone: () => Electron.nativeImage.createEmpty(),
        onSome: (file) =>
          Electron.nativeImage
            .createFromPath(file)
            .resize({ width: environment.platform === "darwin" ? 18 : 16 }),
      });
      tray = new Electron.Tray(image);
      tray.on("click", () => void dispatch({ type: "toggle" }));
      tray.setContextMenu(
        Electron.Menu.buildFromTemplate([
          { label: t("Show or hide pet"), click: () => void dispatch({ type: "toggle" }) },
          { label: t("Collapse to orb"), click: () => void dispatch({ type: "toggle-orb" }) },
          { type: "separator" },
          { label: t("Open {appName}", { appName: environment.displayName }), click: openApp },
          { label: t("Pet settings..."), click: openSettings },
          { type: "separator" },
          { label: t("Quit {appName}", { appName: environment.displayName }), role: "quit" },
        ]),
      );
    }
    tray.setToolTip(trayTooltip());
    // macOS shows a count beside the icon; elsewhere the tooltip carries it.
    if (environment.platform === "darwin") {
      tray.setTitle(status.attention > 0 ? ` ${status.attention}` : "");
    }
  };

  const listener: PetControllerListener = {
    modeChanged: (mode) => {
      settings = { ...settings, mode };
      save();
      notifyMain(Channels.PET_SETTINGS_CHANGED_CHANNEL, settings);
    },
    placementsChanged: (next) => {
      placements = next;
      save();
    },
    visibleChanged: () => undefined,
    statusChanged: (report) => {
      status = report;
      syncTray();
    },
  };

  const host: PetHost = {
    createWindow: (kind, bounds) => {
      const window = runSync(
        electronWindow.create(
          {
            ...bounds,
            show: false,
            frame: false,
            transparent: true,
            backgroundColor: "#00000000",
            hasShadow: false,
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            acceptFirstMouse: true,
            title: environment.displayName,
            ...(environment.platform === "darwin" && !settings.hideOnFullscreen
              ? { type: "panel" as const }
              : {}),
            webPreferences: {
              preload: environment.preloadPath,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              spellcheck: false,
            },
          },
          { auxiliary: true },
        ),
      );
      const port = new ElectronPetWindow(window, environment.platform);
      const unregister = registerPetRenderer(window.webContents, kind);
      window.setIgnoreMouseEvents(true, { forward: true });
      window.setAlwaysOnTop(true, environment.platform === "darwin" ? "floating" : "pop-up-menu");
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      window.on("closed", () => {
        unregister();
        if (!port.closing) controller?.windowGone(kind);
      });
      // A page of its own, so a pet window never loads the chat app.
      const petUrl = `${getDesktopUrl(environment.isDevelopment)}pet.html?kind=${kind}`;
      const load = () => {
        if (window.isDestroyed()) return;
        void window.loadURL(petUrl).catch(() => undefined);
      };
      // The pages come from the backend, which may still be starting.
      window.webContents.on("did-fail-load", (_event, _code, _description, _url, isMainFrame) => {
        if (isMainFrame && !port.closing) setTimeout(load, PAGE_RETRY_MS);
      });
      load();
      return port;
    },
    displays: () =>
      Electron.screen
        .getAllDisplays()
        .map((display) => ({ id: String(display.id), workArea: display.workArea })),
    primaryDisplayId: () => String(Electron.screen.getPrimaryDisplay().id),
    setInterval: (run, ms) => {
      const handle = setInterval(run, ms);
      return () => clearInterval(handle);
    },
    setTimeout: (run, ms) => {
      const handle = setTimeout(run, ms);
      return () => clearTimeout(handle);
    },
    now: () => Date.now(),
    random: () => Math.random(),
  };

  const installIpc = Effect.acquireRelease(
    Effect.sync(() => {
      const trustedMain = (event: Electron.IpcMainInvokeEvent) => {
        const contents = main()?.webContents;
        return isMainRendererSender({
          event,
          main: contents === undefined || contents.isDestroyed() ? undefined : contents,
          applicationUrl: getDesktopUrl(environment.isDevelopment),
        });
      };
      const channels: string[] = [];
      const handle = (
        channel: string,
        access: "pet" | "main" | "either",
        run: (args: {
          raw: unknown;
          kind: PetShownMode | null;
          event: Electron.IpcMainInvokeEvent;
        }) => unknown,
      ) => {
        channels.push(channel);
        Electron.ipcMain.removeHandler(channel);
        Electron.ipcMain.handle(channel, async (event, raw: unknown) => {
          const kind = petSenderKind(event);
          const allowed =
            access === "pet"
              ? kind !== null
              : access === "main"
                ? trustedMain(event)
                : kind !== null || trustedMain(event);
          if (!allowed) throw new Error("This pet request did not come from an app window.");
          return run({ raw, kind, event });
        });
      };
      const asTarget = (raw: unknown): PetOpenThreadTarget | null => {
        if (typeof raw !== "object" || raw === null) return null;
        const { environmentId, threadId } = raw as Record<string, unknown>;
        return typeof environmentId === "string" &&
          typeof threadId === "string" &&
          environmentId.length > 0 &&
          threadId.length > 0 &&
          environmentId.length < 300 &&
          threadId.length < 300
          ? { environmentId, threadId }
          : null;
      };

      handle(Channels.PET_GET_INIT_CHANNEL, "pet", ({ kind }) =>
        kind === null ? null : buildInit(kind),
      );
      handle(Channels.PET_GET_PACK_FILE_CHANNEL, "pet", async ({ raw }) => {
        if (!Array.isArray(raw) || typeof raw[0] !== "string" || typeof raw[1] !== "string") {
          return null;
        }
        return store.file(raw[0], raw[1]);
      });
      handle(Channels.PET_SET_INTERACTIVE_CHANNEL, "pet", ({ raw, kind }) => {
        if (kind !== null && typeof raw === "boolean") controller?.setInteractive(kind, raw);
      });
      // The cursor is read here, in screen points, so page zoom cannot skew a drag.
      handle(Channels.PET_DRAG_START_CHANNEL, "pet", ({ kind }) => {
        if (kind === null) return;
        const cursor = Electron.screen.getCursorScreenPoint();
        controller?.dragStart(kind, cursor.x, cursor.y);
      });
      handle(Channels.PET_DRAG_MOVE_CHANNEL, "pet", () => {
        const cursor = Electron.screen.getCursorScreenPoint();
        controller?.dragMove(cursor.x, cursor.y);
      });
      handle(Channels.PET_DRAG_END_CHANNEL, "pet", () => controller?.dragEnd());
      handle(Channels.PET_SET_CONTENT_SIZE_CHANNEL, "pet", ({ raw, kind }) => {
        if (kind === null) return;
        if (raw === null) return controller?.setContentSize(kind, null);
        if (typeof raw === "object" && raw !== null) {
          const { width, height } = raw as Record<string, unknown>;
          if (finiteNumber(width) && finiteNumber(height)) {
            controller?.setContentSize(kind, { width, height });
          }
        }
      });
      handle(Channels.PET_SHOW_MENU_CHANNEL, "pet", ({ kind, event }) => {
        if (kind !== null) popupMenu(kind, event.sender);
      });
      handle(Channels.PET_OPEN_THREAD_CHANNEL, "pet", ({ raw }) => {
        const target = asTarget(raw);
        if (target !== null) openThread(target);
      });
      handle(Channels.PET_OPEN_APP_CHANNEL, "pet", () => openApp());
      handle(Channels.PET_SET_MODE_CHANNEL, "either", ({ raw }) => {
        if (raw === "pet") return dispatch({ type: "expand" });
        if (raw === "orb") return dispatch({ type: "collapse" });
        if (raw === "hidden") return dispatch({ type: "hide" });
      });
      handle(Channels.PET_TOGGLE_CHANNEL, "main", ({ raw }) => {
        if (raw === "visibility") return dispatch({ type: "toggle" });
        if (raw === "orb") return dispatch({ type: "toggle-orb" });
      });
      handle(Channels.PET_REPORT_STATUS_CHANNEL, "pet", ({ raw }) => {
        if (typeof raw !== "object" || raw === null) return;
        const { resident, attention } = raw as Record<string, unknown>;
        if (
          (resident === "idle" ||
            resident === "waiting" ||
            resident === "failed" ||
            resident === "review" ||
            resident === "working") &&
          finiteNumber(attention)
        ) {
          controller?.reportStatus({ resident, attention: Math.max(0, Math.round(attention)) });
        }
      });
      handle(Channels.PET_GET_SETTINGS_CHANNEL, "main", () => settings);
      handle(Channels.PET_UPDATE_SETTINGS_CHANNEL, "main", ({ raw }) =>
        typeof raw === "object" && raw !== null
          ? updateSettings(raw as Partial<PetSettings>)
          : settings,
      );
      handle(Channels.PET_LIST_PACKS_CHANNEL, "main", async () => {
        await refreshPacks();
        return packList;
      });
      handle(Channels.PET_GET_PACK_PREVIEW_CHANNEL, "main", ({ raw }) =>
        typeof raw === "string" ? store.preview(raw) : null,
      );
      handle(
        Channels.PET_IMPORT_PACK_CHANNEL,
        "main",
        async ({ raw }): Promise<PetImportResult> => {
          const replace =
            typeof raw === "object" &&
            raw !== null &&
            (raw as { replace?: unknown }).replace === true;
          let folder: string | null = null;
          if (replace && lastPicked !== null && Date.now() - lastPicked.at < REPLACE_WINDOW_MS) {
            folder = lastPicked.folder;
          }
          if (folder === null) {
            const picked = await runPromise(
              dialog.pickFolder({
                owner: Option.fromNullishOr(main()),
                defaultPath: Option.none(),
              }),
            ).catch(() => Option.none<string>());
            if (Option.isNone(picked)) return { ok: false, reason: "cancelled" };
            folder = picked.value;
          }
          lastPicked = { folder, at: Date.now() };
          const result = await store.importFolder(folder, { replace });
          if (result.ok) {
            lastPicked = null;
            await refreshPacks();
            if (settings.petId === result.pack.manifest.id) await reloadCurrentPack();
          }
          return result;
        },
      );
      handle(Channels.PET_REMOVE_PACK_CHANNEL, "main", async ({ raw }) => {
        if (typeof raw !== "string") return false;
        const removed = await store.remove(raw);
        if (removed) {
          await refreshPacks();
          if (settings.petId === raw) await updateSettings({ petId: BUILTIN_PET_ID });
        }
        return removed;
      });
      return channels;
    }),
    (channels) =>
      Effect.sync(() => {
        for (const channel of channels) Electron.ipcMain.removeHandler(channel);
      }),
  );

  const start = Effect.gen(function* () {
    yield* load;
    yield* Effect.promise(async () => {
      await refreshPacks();
      currentPack = await loadPack(settings.petId);
      if (currentPack !== null && currentPack.manifest.id !== settings.petId) {
        settings = { ...settings, petId: currentPack.manifest.id };
      }
    }).pipe(
      Effect.catchCause((cause) =>
        logWarning("could not read the pet packs", { cause: String(cause) }),
      ),
    );
    controller = new PetWindowController(host, listener, { settings, placements });
    yield* installIpc;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        controller?.dispose();
        tray?.destroy();
        tray = null;
      }),
    );
    const suppress = (reason: "locked") => () => controller?.dispatch({ type: "suppress", reason });
    const release = (reason: "locked") => () => controller?.dispatch({ type: "release", reason });
    for (const name of ["lock-screen", "suspend"] as const) {
      yield* power.onSimpleEvent(name, suppress("locked"));
    }
    for (const name of ["unlock-screen", "resume"] as const) {
      yield* power.onSimpleEvent(name, release("locked"));
    }
    const onEnvChanged = () => controller?.broadcast({ type: "env", env: currentEnv() });
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        Electron.nativeTheme.on("updated", onEnvChanged);
        return onLocaleChange(onEnvChanged);
      }),
      (stopLocale) =>
        Effect.sync(() => {
          Electron.nativeTheme.removeListener("updated", onEnvChanged);
          stopLocale();
        }),
    );
    const onDisplaysChanged = () => controller?.displaysChanged();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        Electron.screen.on("display-added", onDisplaysChanged);
        Electron.screen.on("display-removed", onDisplaysChanged);
        Electron.screen.on("display-metrics-changed", onDisplaysChanged);
      }),
      () =>
        Effect.sync(() => {
          Electron.screen.removeListener("display-added", onDisplaysChanged);
          Electron.screen.removeListener("display-removed", onDisplaysChanged);
          Electron.screen.removeListener("display-metrics-changed", onDisplaysChanged);
        }),
    );
    if (environment.platform === "win32") {
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          watchWindowsFullscreen({
            intervalMs: FULLSCREEN_POLL_MS,
            watching: () => settings.enabled && settings.hideOnFullscreen,
            onChange: (fullscreen) =>
              controller?.dispatch({
                type: fullscreen ? "suppress" : "release",
                reason: "fullscreen",
              }),
          }),
        ),
        (stop) => Effect.sync(stop),
      );
    }
    controller.start();
    syncTray();
    yield* logInfo("desktop pet ready", { enabled: settings.enabled, mode: settings.mode });
  }).pipe(Effect.withSpan("desktop.pet.start"));

  return DesktopPet.of({
    start,
    getSettings: Effect.sync(() => settings),
    updateSettings: Effect.fn("desktop.pet.updateSettings")(function* (patch) {
      return yield* Effect.promise(() => updateSettings(patch));
    }),
    dispatch: Effect.fn("desktop.pet.dispatch")(function* (event) {
      yield* Effect.promise(() => dispatch(event));
    }),
  });
});

export const layer = Layer.effect(DesktopPet, make);
