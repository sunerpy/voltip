// The card of the official account FirLab (docs/dictation.md §40): its code to scan, the name to
// search for, and that following changes nothing in the app. By itself it comes in a Chinese
// interface only and offers 以后再说 and 已关注; 关于与更新 shows it on request, without either.
import { Button, Dialog, Keycap, useI18n } from "@voltip/ui";
import qr from "./wechat-qr.png";

/** The code's side on screen; the file has twice as many pixels for a sharp code. */
const QR_PX = 184;

export interface WechatCardProps {
  open: boolean;
  /** `prompt`: it came by itself; `about`: 关于与更新's 显示二维码. */
  mode: "prompt" | "about";
  /** 以后再说, Esc, a press beside it. */
  onClose: () => void;
  /** 已关注. */
  onFollowed?: () => void;
}

export function WechatCard({ open, mode, onClose, onFollowed }: WechatCardProps) {
  const { t } = useI18n();
  const asked = mode === "prompt";
  return (
    <Dialog
      open={open}
      title={t("prompts.wechat.title")}
      width={400}
      onClose={onClose}
      hint={
        asked ? undefined : (
          <>
            <Keycap size="sm">Esc</Keycap> {t("shell.prompts.escClose")}
          </>
        )
      }
      actions={
        asked ? (
          <>
            <Button size="sm" variant="ghost" data-autofocus onClick={onClose}>
              {t("prompts.wechat.later")}
            </Button>
            <Button size="sm" variant="primary" icon="check" onClick={onFollowed}>
              {t("prompts.wechat.followed")}
            </Button>
          </>
        ) : null
      }>
      <div
        className="flex flex-col items-center gap-3 text-center"
        data-testid="wechat-card"
        data-mode={mode}>
        <p>{t("prompts.wechat.lede")}</p>
        <img
          src={qr}
          alt={t("prompts.wechat.qr")}
          width={QR_PX}
          height={QR_PX}
          draggable={false}
          className="rounded-panel border border-line bg-white p-1"
        />
        <div className="flex flex-col gap-1">
          <p className="text-body font-medium text-fg">{t("prompts.wechat.scan")}</p>
          <p>{t("prompts.wechat.search")}</p>
          <p className="text-caption text-fg-subtle">{t("prompts.wechat.free")}</p>
        </div>
      </div>
    </Dialog>
  );
}
