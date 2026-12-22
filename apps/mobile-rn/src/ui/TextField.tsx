// Paper's text field with the corners of the app's own controls (docs/mobile-rn.md §5). Every page
// takes `TextInput` from here; its icons and affixes are Paper's.
import type { ComponentProps } from "react";
import { TextInput as PaperTextInput } from "react-native-paper";

const CORNERS = { roundness: 11 } as const;

export function TextInput(props: ComponentProps<typeof PaperTextInput>) {
  return <PaperTextInput theme={CORNERS} {...props} />;
}

TextInput.Icon = PaperTextInput.Icon;
TextInput.Affix = PaperTextInput.Affix;
