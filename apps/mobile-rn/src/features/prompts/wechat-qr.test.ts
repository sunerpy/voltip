// The official account's QR code (docs/dictation.md §40) is one picture: the phone shows the app's
// copy and saves the native module's, and both are the desktop's.

describe("the official account's QR code", () => {
  it("is the same file in the app, in the native module and on the desktop", () => {
    // Jest-only: the phone app has no Node types or file-system dependency.
    interface Bytes {
      length: number;
      equals(other: Bytes): boolean;
      readUInt32BE(offset: number): number;
      toString(encoding: "latin1", start: number, end: number): string;
    }
    const fs = jest.requireActual<{ readFileSync(path: string): Bytes }>("node:fs");
    const path = jest.requireActual<{
      dirname(path: string): string;
      resolve(...parts: string[]): string;
    }>("node:path");
    // The folder of this test file, which jest knows.
    const { testPath = "" } = expect.getState();
    const here = path.dirname(testPath);
    const read = (file: string) => fs.readFileSync(path.resolve(here, file));
    const app = read("wechat-qr.png");
    // A PNG of 441 × 441.
    expect(app.toString("latin1", 1, 4)).toBe("PNG");
    expect(app.readUInt32BE(16)).toBe(441);
    expect(app.readUInt32BE(20)).toBe(441);
    const module = read(
      "../../../modules/voltip-native/android/src/main/res/raw/voltip_wechat_qr.png",
    );
    const desktop = read("../../../../desktop/src/features/prompts/wechat-qr.png");
    expect(module.equals(app)).toBe(true);
    expect(desktop.equals(app)).toBe(true);
    expect(app.length).toBeLessThan(32 * 1024);
  });
});
