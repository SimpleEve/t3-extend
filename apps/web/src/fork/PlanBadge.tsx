// fork: a small badge naming the subscription tier Google reports for an Antigravity account.
import { useGT } from "gt-react";

import { Badge } from "../components/ui/badge";

/** Nothing for an account Google named no tier for: a tier is never guessed. */
export function PlanBadge({ plan }: { readonly plan: string | null | undefined }) {
  const gt = useGT();
  if (!plan) return null;
  return (
    <Badge
      size="sm"
      variant="outline"
      className="max-w-24 min-w-0 justify-start overflow-hidden"
      title={gt("Subscription plan: {plan}", { plan })}
    >
      <span className="truncate">{plan}</span>
    </Badge>
  );
}
