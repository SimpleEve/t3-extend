import {
  ThemeBackgroundAdoptError,
  type ThemeBackgroundAdoptPublishedInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ServerConfig from "../../config.ts";
import { adoptPublishedThemeBackground } from "./ThemeBackgroundStore.ts";

// fork: the studio copies a theme that has a picture beside its file; the copy records the stored
// picture's hash. Reading and hashing happen here, so the picture is not downloaded and sent back.

export const adoptPublishedThemeBackgroundRpc = Effect.fn("ThemeBackgroundAdopt.adopt")(function* (
  input: ThemeBackgroundAdoptPublishedInput,
) {
  const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
  const adopted = yield* Effect.sync(() =>
    adoptPublishedThemeBackground(environmentThemesDir, input.themeId),
  );
  if (!adopted.ok) return yield* new ThemeBackgroundAdoptError({ reason: adopted.reason });
  return { hash: adopted.hash };
});
