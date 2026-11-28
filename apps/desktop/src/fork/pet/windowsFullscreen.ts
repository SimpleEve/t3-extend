// @effect-diagnostics globalTimers:off -- A plain polling loop around one native call.
// fork: desktop pet. Whether another program is running fullscreen on Windows, which has no
// Electron API for it. macOS needs none: its pet window is a plain window (not a panel) while
// the pet is meant to hide there, and a plain window stays out of other apps' fullscreen spaces.
// Not exercised on a real Windows machine yet.

/** QUERY_USER_NOTIFICATION_STATE values that mean the user cannot be interrupted. */
const FULLSCREEN_STATES: ReadonlySet<number> = new Set([
  2, // QUNS_BUSY: a fullscreen application
  3, // QUNS_RUNNING_D3D_FULL_SCREEN
  4, // QUNS_PRESENTATION_MODE
  7, // QUNS_APP: a Microsoft Store app in full screen
]);

function isFullscreenNotificationState(state: number): boolean {
  return FULLSCREEN_STATES.has(state);
}

let probe: Promise<() => number> | undefined;

/** Reads SHQueryUserNotificationState; resolves null when the call is not available. */
async function queryWindowsFullscreen(): Promise<boolean | null> {
  probe ??= import("ffi-rs").then(({ DataType, load, open }) => {
    open({ library: "t3-pet-shell32", path: "shell32.dll" });
    return () => {
      const out = Buffer.alloc(4);
      load({
        library: "t3-pet-shell32",
        funcName: "SHQueryUserNotificationState",
        retType: DataType.I32,
        paramsType: [DataType.U8Array],
        paramsValue: [out],
      });
      return out.readInt32LE(0);
    };
  });
  try {
    return isFullscreenNotificationState((await probe)());
  } catch {
    return null;
  }
}

/** Polls while `watching()` holds and reports each change; returns the function that stops it. */
export function watchWindowsFullscreen(input: {
  readonly intervalMs: number;
  readonly watching: () => boolean;
  readonly onChange: (fullscreen: boolean) => void;
}): () => void {
  let fullscreen = false;
  const handle = setInterval(() => {
    if (!input.watching()) {
      if (fullscreen) {
        fullscreen = false;
        input.onChange(false);
      }
      return;
    }
    void queryWindowsFullscreen().then((now) => {
      if (now === null || now === fullscreen) return;
      fullscreen = now;
      input.onChange(now);
    });
  }, input.intervalMs);
  return () => clearInterval(handle);
}
