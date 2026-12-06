import {
  ANTIGRAVITY_AUTH_NOTICE_CODES,
  ANTIGRAVITY_INSTALL_NOTICE_CODES,
  ANTIGRAVITY_PROVIDER_NOTICE_CODES,
  ANTIGRAVITY_SETUP_NOTICE_CODES,
  ANTIGRAVITY_TURN_NOTICE_CODES,
  type LocalizedNotice,
} from "@t3tools/contracts";
import { antigravityNoticeText } from "@t3tools/shared/fork/antigravityNoticeCopy";
import { mFallback, type M, type Msg } from "gt-i18n";
import { afterEach, describe, expect, it } from "vite-plus/test";

import overrides from "../../i18n/gt-zh-overrides.json" with { type: "json" };
import { setUiLocale } from "../../i18n/store.ts";
import { serverNoticeText } from "./notices.ts";

// Resolves a `msg()` the way the apps do in Chinese: the fork's own zh sentences, variables filled in.
const sourceOf = (message: Msg) =>
  (message.tree as ReadonlyArray<string | ReadonlyArray<unknown>>)
    .map((part) => (typeof part === "string" ? part : `{${String(part[0])}}`))
    .join("");
const zh = ((message: string | Msg) => {
  const source = typeof message === "string" ? message : sourceOf(message);
  const values: Record<string, unknown> = typeof message === "string" ? {} : message.values;
  const target = (overrides.messages as Record<string, string>)[source];
  if (target === undefined) return mFallback(message);
  return target.replace(/\{(\w+)\}/gu, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}) as unknown as M;

const params = {
  from: "a•••@example.com",
  to: "b•••@example.com",
  group: "3p",
  resetAt: "2026-12-03T05:30:00.000Z",
  signal: "SIGILL",
  code: "3",
  seconds: "90",
  label: "Gemini API key",
  version: "1.5.12",
  release: "1.5.16",
  path: "/opt/agy/agy",
  MiB: "500",
  platformArch: "linux-arm64",
};
const codes = [
  ...ANTIGRAVITY_TURN_NOTICE_CODES,
  ...ANTIGRAVITY_AUTH_NOTICE_CODES,
  ...ANTIGRAVITY_INSTALL_NOTICE_CODES,
  ...ANTIGRAVITY_PROVIDER_NOTICE_CODES,
  ...ANTIGRAVITY_SETUP_NOTICE_CODES,
];

afterEach(async () => {
  await setUiLocale("en");
});

describe("a server sentence with a code", () => {
  it.each(codes)("reads %s in Chinese, with its parts filled in", (code) => {
    const text = antigravityNoticeText({ code, params }, "ENGLISH", {
      resolve: zh,
      locale: "zh-Hans",
    });
    expect(text).not.toBe("ENGLISH");
    expect(text).toMatch(/\p{Script=Han}/u);
    expect(text).not.toMatch(/[{}]/u);
  });

  it("names the account, the quota group and the reset time in the reader's language", () => {
    const text = antigravityNoticeText({ code: "accountSwitched", params }, "ENGLISH", {
      resolve: zh,
      locale: "zh-Hans",
    });
    expect(text).toContain("a•••@example.com 用完了 Antigravity Claude 与 GPT 额度");
    expect(text).toContain("已切换到 b•••@example.com");
    expect(text).toMatch(/12月3日/u);
  });

  it("says another account in Chinese when the server had no email", () => {
    const text = antigravityNoticeText(
      { code: "accountSwitched", params: { resetAt: params.resetAt } },
      "ENGLISH",
      { resolve: zh, locale: "zh-Hans" },
    );
    expect(text).toContain("另一个账号 用完了 Antigravity 额度");
  });

  it("reads in English with no resolver", () => {
    expect(antigravityNoticeText({ code: "authCancelled" }, "ENGLISH")).toBe(
      "Google sign-in was cancelled.",
    );
  });

  it("shows the English the server sent when there is no notice, the code is new, or a part is missing", () => {
    const english = "Google sign-in was cancelled.";
    expect(antigravityNoticeText(undefined, english, { resolve: zh })).toBe(english);
    expect(serverNoticeText(null, english, zh)).toBe(english);
    expect(antigravityNoticeText({ code: "aCodeFromANewerServer" }, english, { resolve: zh })).toBe(
      english,
    );
    for (const notice of [
      { code: "accountSwitched" },
      { code: "accountSwitched", params: { from: "a•••@example.com", resetAt: "never" } },
      { code: "allAccountsExhausted", params: { group: "gemini" } },
      { code: "authExitedSignal" },
      { code: "authExitedCode", params: {} },
      { code: "providerHealthCheckTimeout" },
      { code: "providerConnectWith", params: {} },
      { code: "providerAuthUncheckedConnectWith" },
      { code: "runtimeEditorsOnlyManaged", params: { version: "1.5" } },
      { code: "runtimeEditorsOnlyCustom", params: { version: "1.5", release: "1.5.16" } },
      { code: "installNeedsSpace", params: {} },
      { code: "installNoNativeRelease" },
    ] satisfies LocalizedNotice[]) {
      expect(antigravityNoticeText(notice, english, { resolve: zh })).toBe(english);
    }
  });

  it("follows the UI language for the time in the sentence", async () => {
    const notice = { code: "allAccountsExhausted", params: { resetAt: params.resetAt } };
    const english = serverNoticeText(notice, "ENGLISH");
    expect(english).toMatch(/Dec/u);
    await setUiLocale("zh-Hans");
    expect(serverNoticeText(notice, "ENGLISH", zh)).toMatch(/12月3日/u);
  });
});
