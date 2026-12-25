// fork: shared subscription colors, retaining the theme's Ultra variants.
import { planColors } from "@t3tools/client-runtime/fork/subscriptionPlan";
import { useGT } from "gt-react";
import type { CSSProperties } from "react";

import { Badge } from "../components/ui/badge";

export function PlanBadge({ plan }: { readonly plan: string | null | undefined }) {
  const gt = useGT();
  if (!plan) return null;
  const variant = plan === "Ultra Lite" ? "info" : plan === "Ultra" ? "gold" : "tint";
  const { light, dark } = planColors(plan);
  return (
    <Badge
      size="sm"
      variant={variant}
      style={{ "--tint-light": light, "--tint-dark": dark } as CSSProperties}
      className="max-w-[min(8rem,100%)] min-w-0 justify-start overflow-hidden"
      title={gt`Subscription plan: ${{ plan }}`}
    >
      <span className="truncate">{plan}</span>
    </Badge>
  );
}
