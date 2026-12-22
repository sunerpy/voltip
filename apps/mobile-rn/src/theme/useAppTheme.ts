import { useTheme } from "react-native-paper";

import type { AppTheme } from "./themes";

export const useAppTheme = () => useTheme<AppTheme>();
