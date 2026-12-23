// The app mark (packages/shared/src/logo.ts): one stroke on a rounded tile, black on white in a light
// theme and white on black in a dark one.
import { LOGO_CANVAS, LOGO_COLORS, LOGO_PATHS, LOGO_RADIUS, LOGO_TRANSFORM } from "@voltip/shared";
import Svg, { G, Path, Rect } from "react-native-svg";

import { useAppTheme } from "../theme/useAppTheme";

export function Logo({ size = 24 }: { size?: number }) {
  const colors = useAppTheme().dark ? LOGO_COLORS.dark : LOGO_COLORS.light;
  return (
    <Svg
      width={size}
      height={size}
      viewBox={`0 0 ${LOGO_CANVAS} ${LOGO_CANVAS}`}
      accessible={false}>
      <Rect width={LOGO_CANVAS} height={LOGO_CANVAS} rx={LOGO_RADIUS} fill={colors.tile} />
      <G transform={LOGO_TRANSFORM} fill={colors.mark}>
        {LOGO_PATHS.map((path) => (
          <Path key={path} d={path} />
        ))}
      </G>
    </Svg>
  );
}
