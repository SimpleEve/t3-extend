import type { LocalizedNotice } from "@t3tools/contracts";
import { antigravityNoticeText } from "@t3tools/shared/fork/antigravityNoticeCopy";
import { mFallback } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { getUiLocale } from "../../i18n/store.ts";

// fork: one place web and mobile turn a server sentence that came with a code into the UI language.

/**
 * The sentence in the UI language, or `fallback` (the English the server sent) when it came with no
 * code, an older server sent it, or this build has no copy for the code. Times in it follow the
 * language too.
 */
export function serverNoticeText(
  notice: LocalizedNotice | null | undefined,
  fallback: string,
  resolve: MFunctionType = mFallback,
): string {
  return antigravityNoticeText(notice ?? undefined, fallback, {
    resolve,
    locale: getUiLocale()?.startsWith("zh") ? "zh-Hans" : undefined, // fork: "zh" and "zh-Hans" both translate
  });
}
