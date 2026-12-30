// Saving the official account's QR code through the native module (docs/dictation.md §40): the
// call `saveWechatQr` takes no arguments and answers where the code went.
import { nativeQrSaver, parseQrSaved } from "./qr-code";

describe("saving the QR code through the native module", () => {
  it("calls saveWechatQr with nothing and passes on where the code went", async () => {
    const native = { saveWechatQr: jest.fn(() => Promise.resolve("saved")) };
    const save = nativeQrSaver(native);
    await expect(save()).resolves.toBe("saved");
    expect(native.saveWechatQr).toHaveBeenCalledWith();
    native.saveWechatQr.mockResolvedValueOnce("shared");
    await expect(save()).resolves.toBe("shared");
  });

  it("refuses an answer it does not know, and passes on the module's failure", async () => {
    expect(() => parseQrSaved("gallery")).toThrow('saveWechatQr: unexpected answer "gallery"');
    const native = { saveWechatQr: jest.fn(() => Promise.resolve("")) };
    await expect(nativeQrSaver(native)()).rejects.toThrow("unexpected answer");
    native.saveWechatQr.mockRejectedValueOnce(new Error("MediaStore refused"));
    await expect(nativeQrSaver(native)()).rejects.toThrow("MediaStore refused");
  });
});
