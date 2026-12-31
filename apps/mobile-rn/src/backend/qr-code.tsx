// Saving the official account's QR code (docs/dictation.md §40) through the native module: Android
// 10 and later put it into the gallery through MediaStore, which needs no storage permission;
// Android 8 and 9 hand it to the share sheet, where the user picks where it goes. Root.tsx hands in
// the module's; tests a fake; a build without the module has no 保存二维码.
import { type ReactNode, createContext, useContext } from "react";

import type { VoltipNativeModule } from "../../modules/voltip-native/src";

/** Where the code went: the gallery, or the share sheet. */
export type QrSaved = "saved" | "shared";

export type SaveQrCode = () => Promise<QrSaved>;

/** The native module's answer, which says one of the two. */
export function parseQrSaved(answer: string): QrSaved {
  if (answer === "saved" || answer === "shared") return answer;
  throw new Error(`saveWechatQr: unexpected answer ${JSON.stringify(answer)}`);
}

/** Saving through the native module's `saveWechatQr`. */
export function nativeQrSaver(native: Pick<VoltipNativeModule, "saveWechatQr">): SaveQrCode {
  return async () => parseQrSaved(await native.saveWechatQr());
}

const QrCodeContext = createContext<SaveQrCode | undefined>(undefined);

export function QrCodeProvider({
  save,
  children,
}: {
  save: SaveQrCode | undefined;
  children: ReactNode;
}) {
  return <QrCodeContext.Provider value={save}>{children}</QrCodeContext.Provider>;
}

/** The way to save the code, or `undefined` where the app has none. */
export function useSaveQrCode(): SaveQrCode | undefined {
  return useContext(QrCodeContext);
}
