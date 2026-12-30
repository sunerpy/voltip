// A screenshot the phone bundles is found by its id (docs/dictation.md §40).
import { bundledImage } from "./content";

jest.mock("./images", () => ({ WHATS_NEW_IMAGES: { phone: { testUri: "whats-new/phone.webp" } } }));

describe("the phone's screenshots", () => {
  it("are found by the id an item names", () => {
    expect(bundledImage("phone")).toEqual({ testUri: "whats-new/phone.webp" });
    expect(bundledImage("desktop")).toBeUndefined();
  });
});
