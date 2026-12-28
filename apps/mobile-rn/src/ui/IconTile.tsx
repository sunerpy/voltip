// The tinted block with a glyph that leads a row or names a part (docs/mobile-rn.md §5), as on the
// desktop: what the app does in the colour of that function, everything else in the accent. It is
// soft, never a solid block of colour, and says nothing the text beside it does not.
import { View } from "react-native";
import { Icon } from "react-native-paper";

import type { FunctionHue } from "../theme/functions";
import type { AppTheme } from "../theme/themes";
import { useAppTheme } from "../theme/useAppTheme";

export type TileHue = FunctionHue | "accent";

/** The block and the glyph on it. */
export function tileColours(theme: AppTheme, hue: TileHue): { soft: string; icon: string } {
  return hue === "accent"
    ? { soft: theme.colors.primaryContainer, icon: theme.colors.primary }
    : theme.voltip.fn[hue];
}

export function IconTile({
  icon,
  hue = "accent",
  size = 36,
  testID,
}: {
  icon: string;
  hue?: TileHue | undefined;
  size?: number;
  testID?: string;
}) {
  const theme = useAppTheme();
  const colours = tileColours(theme, hue);
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: Math.min(theme.voltip.radius.inner, Math.round(size * 0.3)),
        backgroundColor: colours.soft,
        alignItems: "center",
        justifyContent: "center",
      }}>
      <Icon source={icon} size={Math.round(size * 0.55)} color={colours.icon} />
    </View>
  );
}

/** A tile at the start of a list row. */
export function RowTile({ icon, hue }: { icon: string; hue?: TileHue | undefined }) {
  return (
    <View style={{ marginLeft: ROW_START, alignSelf: "center" }}>
      <IconTile icon={icon} hue={hue} />
    </View>
  );
}

const ROW_START = 16;
/** Where the text of a row with a tile starts: the line above such a row starts there too. */
export const TILE_ROW_TEXT = ROW_START + 36 + 16;
