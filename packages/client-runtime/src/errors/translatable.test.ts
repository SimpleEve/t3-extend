import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSetupError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { mFallback, type M, type Msg } from "gt-i18n";

import overrides from "../i18n/gt-zh-overrides.json" with { type: "json" };
import { errorDisplayMessage, thrownErrorMessage } from "./translatable.ts";

const decodeSetupError = Schema.decodeSync(ProviderSetupError);
const encodeSetupError = Schema.encodeSync(ProviderSetupError);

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
  // Resolves a message the way the apps do in Chinese: the fork's own zh sentences, values filled in.
  const zh = ((message: string | Msg) => {
    const source =
      typeof message === "string"
        ? message
        : (message.tree as ReadonlyArray<string | ReadonlyArray<unknown>>)
            .map((part) => (typeof part === "string" ? part : `{${String(part[0])}}`))
            .join("");
    const values: Record<string, unknown> = typeof message === "string" ? {} : message.values;
    const target = (overrides.messages as Record<string, string>)[source];
    if (target === undefined) return mFallback(message);
    return target.replace(/\{(\w+)\}/gu, (match, name: string) =>
      name in values ? String(values[name]) : match,
    );
  }) as unknown as M;
  const english = "Paste the code from the Antigravity page, or that page's full URL.";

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
    const editors = "Antigravity 1.5 only serves allowlisted editors, not T3 Extend.";
    expect(thrownErrorMessage(failing(editors, { code: "runtimeEditorsOnlyManaged" }), zh)).toBe(
      editors,
    );
    expect(errorDisplayMessage(failing(english), zh)).toBe(english);
  });
});
