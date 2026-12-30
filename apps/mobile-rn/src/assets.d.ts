// Images Metro bundles with the app: an imported file is what `Image` takes as its source (the
// asset registry's number in the app, jest-expo's `{ testUri }` under jest).
declare module "*.png" {
  import type { ImageSourcePropType } from "react-native";

  const source: ImageSourcePropType;
  export default source;
}

declare module "*.webp" {
  import type { ImageSourcePropType } from "react-native";

  const source: ImageSourcePropType;
  export default source;
}
