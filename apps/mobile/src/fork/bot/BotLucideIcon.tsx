// fork: exact mobile mirror of desktop lucide-react BotIcon (antenna, rounded head, ears, eyes).
import type { Icon, IconProps } from "@tabler/icons-react-native/types";
import { forwardRef } from "react";
import Svg, { Path, Rect } from "react-native-svg";

export const BotLucideIcon: Icon = forwardRef<Svg, IconProps>(function BotLucideIcon(props, ref) {
  const size = props.size ?? 24;
  const color = props.color ?? "currentColor";
  const strokeWidth = props.strokeWidth ?? 2;
  return (
    <Svg
      ref={ref}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={props.style}
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
    >
      <Path d="M12 8V4H8" />
      <Rect width="16" height="12" x="4" y="8" rx="2" />
      <Path d="M2 14h2" />
      <Path d="M20 14h2" />
      <Path d="M15 13v2" />
      <Path d="M9 13v2" />
    </Svg>
  );
});
