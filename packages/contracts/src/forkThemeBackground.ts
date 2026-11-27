import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthSettingsWriteScope, EnvironmentAuthorizationError } from "./auth.ts";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { THEME_BACKGROUND_HASH_PATTERN, THEME_BACKGROUND_MAX_BYTES } from "./forkThemeLook.ts";
import { EnvironmentThemeId } from "./server.ts";

// fork: a background image chosen in the theme studio lives on the environment, so every device
// connected to it can show it. The bytes travel over HTTP to a signed, short-lived URL, the way an
// attachment does; the socket carries only the request for that URL.

export const FORK_THEME_BACKGROUND_WS_METHODS = {
  createUploadUrl: "themeBackgrounds.createUploadUrl",
  adoptPublished: "themeBackgrounds.adoptPublished",
} as const;

export const ThemeBackgroundCreateUploadUrlInput = Schema.Struct({
  sizeBytes: NonNegativeInt.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(THEME_BACKGROUND_MAX_BYTES),
  ),
});
export type ThemeBackgroundCreateUploadUrlInput = typeof ThemeBackgroundCreateUploadUrlInput.Type;

export const ThemeBackgroundCreateUploadUrlResult = Schema.Struct({
  relativeUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(4096),
    Schema.isPattern(/^\/api\/theme-backgrounds\/upload\/[\w.-]+$/u),
  ),
  expiresAt: Schema.Number,
});
export type ThemeBackgroundCreateUploadUrlResult = typeof ThemeBackgroundCreateUploadUrlResult.Type;

/** What the upload route answers with once the image is stored. */
export const ThemeBackgroundUploadResult = Schema.Struct({
  hash: Schema.String.check(Schema.isPattern(THEME_BACKGROUND_HASH_PATTERN)),
});
export type ThemeBackgroundUploadResult = typeof ThemeBackgroundUploadResult.Type;

export class ThemeBackgroundUploadSigningError extends Schema.TaggedError<ThemeBackgroundUploadSigningError>()(
  "ThemeBackgroundUploadSigningError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to prepare the background image upload.";
  }
}

/**
 * Takes the picture published beside a theme into the stored backgrounds, so a copy of the theme can
 * record its hash. The bytes never leave the server.
 */
export const ThemeBackgroundAdoptPublishedInput = Schema.Struct({
  themeId: EnvironmentThemeId,
});
export type ThemeBackgroundAdoptPublishedInput = typeof ThemeBackgroundAdoptPublishedInput.Type;

export const ThemeBackgroundAdoptPublishedResult = Schema.Struct({
  hash: Schema.String.check(Schema.isPattern(THEME_BACKGROUND_HASH_PATTERN)),
});
export type ThemeBackgroundAdoptPublishedResult = typeof ThemeBackgroundAdoptPublishedResult.Type;

export const THEME_BACKGROUND_ADOPT_REASONS = ["not-found", "full", "invalid", "failed"] as const;

export class ThemeBackgroundAdoptError extends Schema.TaggedError<ThemeBackgroundAdoptError>()(
  "ThemeBackgroundAdoptError",
  { reason: Schema.Literals(THEME_BACKGROUND_ADOPT_REASONS) },
) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The theme has no background image beside it.";
      case "full":
        return "This server already keeps as many background images as it allows.";
      case "invalid":
        return "The theme's background image is not a JPEG, PNG or WebP of up to 16 MB.";
      case "failed":
        return "Failed to store the theme's background image.";
    }
  }
}

const WsThemeBackgroundCreateUploadUrlRpc = Rpc.make(
  FORK_THEME_BACKGROUND_WS_METHODS.createUploadUrl,
  {
    payload: ThemeBackgroundCreateUploadUrlInput,
    success: ThemeBackgroundCreateUploadUrlResult,
    error: Schema.Union([ThemeBackgroundUploadSigningError, EnvironmentAuthorizationError]),
  },
);

const WsThemeBackgroundAdoptPublishedRpc = Rpc.make(
  FORK_THEME_BACKGROUND_WS_METHODS.adoptPublished,
  {
    payload: ThemeBackgroundAdoptPublishedInput,
    success: ThemeBackgroundAdoptPublishedResult,
    error: Schema.Union([ThemeBackgroundAdoptError, EnvironmentAuthorizationError]),
  },
);

export const FORK_THEME_BACKGROUND_RPCS = [
  WsThemeBackgroundCreateUploadUrlRpc,
  WsThemeBackgroundAdoptPublishedRpc,
] as const;

/** The image becomes part of the environment's themes, so it takes the grant that writing settings does. */
export const FORK_THEME_BACKGROUND_GUARDED_RPC_SCOPES = {
  [FORK_THEME_BACKGROUND_WS_METHODS.createUploadUrl]: AuthSettingsWriteScope,
  [FORK_THEME_BACKGROUND_WS_METHODS.adoptPublished]: AuthSettingsWriteScope,
} as const;
