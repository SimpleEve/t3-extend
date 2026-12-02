import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// fork: the subscription tier of a Google account, as the agent names it. agy puts it in the answer
// to `session/new` (and `session/load`) as `_meta.antigravity.tier`, so no request of T3's own is
// needed. Only what the answer says is shown: no tier gives no label, and nothing is guessed.

const Tier = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
});

/** The part of a session's `_meta` that names the tier; every other field is ignored. */
const SessionMeta = Schema.Struct({
  antigravity: Schema.Struct({ tier: Tier }),
});
const decodeSessionMeta = Schema.decodeUnknownOption(SessionMeta);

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

/** A tier nobody has confirmed for this long is not shown: the subscription may have changed. */
export const PLAN_SHOWN_FOR_MS = 7 * 24 * 60 * 60_000;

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

/** The plan to show for the `_meta` of a session answer, or undefined when it names no tier. */
export function antigravityPlanOfSessionMeta(meta: unknown): string | undefined {
  const decoded = decodeSessionMeta(meta);
  return Option.isSome(decoded) ? tierLabel(decoded.value.antigravity.tier) : undefined;
}
