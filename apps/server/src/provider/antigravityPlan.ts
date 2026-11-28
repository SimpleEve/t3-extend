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

const titleCase = (words: string) =>
  words
    .split(/[\s_-]+/u)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

function tierLabel(tier: typeof Tier.Type): string | undefined {
  const id = tier.id?.trim().toLowerCase();
  const known = id === undefined ? undefined : KNOWN_TIERS.get(id);
  if (known !== undefined) return known;
  // "Google AI Plus" is a Plus plan: the brand in front of it only takes room on a badge.
  const name = tier.name?.trim().replace(/^google(?:\s+ai)?\s+/iu, "");
  const label =
    name !== undefined && name !== ""
      ? name
      : id === undefined
        ? undefined
        : titleCase(id.replace(/^g1-/u, "").replace(/-tier$/u, ""));
  return label === undefined || label === "" || label.length > MAX_LENGTH ? undefined : label;
}

/** The plan to show for a `loadCodeAssist` answer: the paid tier when there is one, else the current. */
export function antigravityPlanOf(answer: CodeAssistAnswer): string | undefined {
  for (const tier of [answer.paidTier, answer.currentTier]) {
    const label = tier === undefined ? undefined : tierLabel(tier);
    if (label !== undefined) return label;
  }
  return undefined;
}
