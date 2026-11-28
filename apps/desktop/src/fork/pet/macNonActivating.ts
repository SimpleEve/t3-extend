// fork: desktop pet. Electron has no option that stops a click from making the app frontmost on
// macOS (panels and focusable:false included); AppKit's private NSWindow `_setPreventsActivation:`
// does, reached through the Objective-C runtime.
import type { DataType as FfiDataType } from "ffi-rs";

const OBJC = "t3-pet-objc";

/** Resolves true once the window no longer activates the app on click; false when the call is not available. */
export async function preventMacWindowActivation(window: Electron.BrowserWindow): Promise<boolean> {
  try {
    const { DataType, load, open } = await import("ffi-rs");
    if (window.isDestroyed()) return false;
    open({ library: OBJC, path: "/usr/lib/libobjc.A.dylib" });
    const U = DataType.U64;
    const send = (
      receiver: number,
      selector: number,
      retType: FfiDataType,
      extra: readonly [FfiDataType, number][] = [],
    ) =>
      load({
        library: OBJC,
        funcName: "objc_msgSend",
        retType,
        paramsType: [U, U, ...extra.map(([type]) => type)],
        paramsValue: [receiver, selector, ...extra.map(([, value]) => value)],
      } as never) as number;
    const selector = (name: string) =>
      load({
        library: OBJC,
        funcName: "sel_registerName",
        retType: U,
        paramsType: [DataType.String],
        paramsValue: [name],
      } as never) as number;

    const view = Number(window.getNativeWindowHandle().readBigUInt64LE(0));
    const nsWindow = send(view, selector("window"), U);
    const setter = selector("_setPreventsActivation:");
    if (
      nsWindow === 0 ||
      send(nsWindow, selector("respondsToSelector:"), DataType.U8, [[U, setter]]) === 0
    ) {
      return false;
    }
    send(nsWindow, setter, DataType.Void, [[DataType.I32, 1]]);
    return true;
  } catch {
    return false;
  }
}
