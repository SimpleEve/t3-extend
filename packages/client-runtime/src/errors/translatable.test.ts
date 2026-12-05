import { ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import { Schema } from "effect";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import { afterEach } from "vite-plus/test";

import { squashAtomCommandFailure } from "../state/runtime.ts";
import { decodeOptions } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import overrides from "../i18n/gt-zh-overrides.json" with { type: "json" };
import { setUiLocale } from "../i18n/store.ts";
import { errorDisplayMessage, thrownErrorMessage } from "./translatable.ts";

const decodeDefect = Schema.decodeUnknownSync(Schema.Defect());
const decodeSetupError = Schema.decodeSync(ProviderSetupError);
const encodeSetupError = Schema.encodeSync(ProviderSetupError);

describe("thrownErrorMessage", () => {
  it("shows the text of a string defect that came back over RPC", () => {
    const defect = decodeDefect(
      "RPC contract is registered but unavailable in the control plane: projectClone.start",
    );
    const error = squashAtomCommandFailure({ cause: Cause.die(defect) });

    expect(thrownErrorMessage(error)).toBe(
      "RPC contract is registered but unavailable in the control plane: projectClone.start",
    );
  });
});

// fork: a setup error that came over the wire with a code reads in the UI language.
describe("a setup error with a code", () => {
  const failing = (detail: string, i18n?: { code: string; params?: Record<string, string> }) =>
    decodeSetupError(
      encodeSetupError(
        new ProviderSetupError({
          instanceId: ProviderInstanceId.make("antigravity"),
          operation: "respond",
          detail,
          ...(i18n ? { i18n } : {}),
        }),
      ),
    );
  const zh = ((message: string) => {
    const options = decodeOptions(message) as Record<string, unknown> | undefined;
    const source = typeof options?.$_source === "string" ? options.$_source : message;
    const target = (overrides.messages as Record<string, string>)[source] ?? source;
    return target.replace(/\{(\w+)\}/gu, (match, name: string) =>
      options !== undefined && name in options ? String(options[name]) : match,
    );
  }) as unknown as MFunctionType;
  const english = "Paste the code from the Antigravity page, or that page's full URL.";

  afterEach(async () => {
    await setUiLocale("en");
  });

  it("is shown in Chinese by both ways an app reads an error", () => {
    const error = failing(english, { code: "setupPasteCode" });
    expect(thrownErrorMessage(error, zh)).toBe(
      "请粘贴 Antigravity 页面上的代码，或该页面的完整网址。",
    );
    expect(errorDisplayMessage(error, zh)).toBe(
      "请粘贴 Antigravity 页面上的代码，或该页面的完整网址。",
    );
    expect(thrownErrorMessage(error)).toBe(english);
  });

  it("shows the English it carries when it has no code, a code from a newer server, or a part missing", () => {
    expect(thrownErrorMessage(failing(english), zh)).toBe(english);
    expect(thrownErrorMessage(failing(english, { code: "fromANewerServer" }), zh)).toBe(english);
    const editors = "Antigravity 1.5 only serves allowlisted editors, not T3 Code.";
    expect(thrownErrorMessage(failing(editors, { code: "runtimeEditorsOnlyManaged" }), zh)).toBe(
      editors,
    );
    expect(errorDisplayMessage(failing(english), zh)).toBe(english);
  });
});
