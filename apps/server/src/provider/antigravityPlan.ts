import * as Schema from "effect/Schema";

// fork: the subscription tier of a Google account, as Google names it. Only what the answer says is
// shown: an answer with no tier gives no label, and nothing is guessed from the sign-in method.

const Tier = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
});

/** The part of a `loadCodeAssist` answer that names the tier; every other field is ignored. */
export const CodeAssistAnswer = Schema.Struct({
  currentTier: Schema.optional(Tier),
  paidTier: Schema.optional(Tier),
});
export type CodeAssistAnswer = typeof CodeAssistAnswer.Type;

// Google's own short names for the tiers it has a plain word for.
const KNOWN_TIERS = new Map([
  ["free-tier", "Free"],
  ["legacy-tier", "Legacy"],
  ["standard-tier", "Standard"],
  ["enterprise-tier", "Enterprise"],
  ["g1-pro-tier", "Pro"],
  ["g1-ultra-tier", "Ultra"],
]);
const MAX_LENGTH = 24;

/** How long a tier is trusted without being asked again, and how soon to ask again after no answer. */
export const PLAN_REFRESH_MS = 12 * 60 * 60_000;
export const PLAN_RETRY_MS = 60 * 60_000;
/** A tier nobody has confirmed for this long is not shown: the subscription may have changed. */
export const PLAN_SHOWN_FOR_MS = 7 * 24 * 60 * 60_000;

// The names the agy binary carries for the platform enum of `loadCodeAssist`'s client metadata.
// Anything else is sent as unspecified rather than guessed.
const PLATFORMS = new Map([
  ["darwin/arm64", "DARWIN_ARM64"],
  ["darwin/x64", "DARWIN_AMD64"],
  ["linux/x64", "LINUX_AMD64"],
  ["linux/arm64", "LINUX_ARM64"],
  ["win32/x64", "WINDOWS_AMD64"],
]);

export const antigravityPlatformName = (
  platform: NodeJS.Platform,
  architecture: NodeJS.Architecture,
): string => PLATFORMS.get(`${platform}/${architecture}`) ?? "PLATFORM_UNSPECIFIED";

const titleCase = (words: string) =>
  words
    .split(/[\s_-]+/u)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

const usable = (label: string | undefined) =>
  label !== undefined && label !== "" && label.length <= MAX_LENGTH ? label : undefined;

function tierLabel(tier: typeof Tier.Type): string | undefined {
  const id = tier.id?.trim().toLowerCase() || undefined;
  const known = id === undefined ? undefined : KNOWN_TIERS.get(id);
  if (known !== undefined) return known;
  // "Google AI Plus" is a Plus plan: the brand in front of it only takes room on a badge.
  const name = tier.name?.trim().replace(/^google(?:\s+ai)?\s+/iu, "");
  return (
    usable(name) ??
    (id === undefined
      ? undefined
      : usable(titleCase(id.replace(/^g1-/u, "").replace(/-tier$/u, ""))))
  );
}

const named = (tier: typeof Tier.Type | undefined) =>
  tier !== undefined && Boolean(tier.id?.trim() || tier.name?.trim());

/**
 * The plan to show for a `loadCodeAssist` answer. A paid account reports `currentTier: free-tier` next
 * to its real `paidTier`, so once a paid tier is named the current one is never consulted, whether or
 * not the paid one has a label to show.
 */
export function antigravityPlanOf(answer: CodeAssistAnswer): string | undefined {
  if (answer.paidTier !== undefined && named(answer.paidTier)) return tierLabel(answer.paidTier);
  return answer.currentTier === undefined ? undefined : tierLabel(answer.currentTier);
}
