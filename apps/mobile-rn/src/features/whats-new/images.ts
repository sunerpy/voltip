// The phone's screenshots of its new features (docs/dictation.md §40), by the image id a version's
// list names: `images/<id>.webp` beside this file, each required here so that Metro bundles it
// (`{ <id>: require("./images/<id>.webp") }`). The phone's items show only these; the desktop maps
// the same ids to its own files.
import type { ImageSourcePropType } from "react-native";

export const WHATS_NEW_IMAGES: Readonly<Record<string, ImageSourcePropType>> = {};
