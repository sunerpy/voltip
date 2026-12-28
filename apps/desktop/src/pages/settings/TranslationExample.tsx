import { Button, Dialog, Icon, useT } from "@voltip/ui";
import { useRef, useState } from "react";

/** A local illustration of the two destinations. The samples never touch the microphone,
 *  selection, clipboard, translation service or history. */
export function TranslationExample() {
  const t = useT();
  const opener = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [spoken, setSpoken] = useState(false);
  const [selection, setSelection] = useState<"selected" | "preview" | "replaced">("selected");
  const close = () => {
    opener.current?.focus({ preventScroll: true });
    opener.current = null;
    setOpen(false);
  };
  const original = t("settings.hotkey.modes.example.source");
  const translation = t("settings.hotkey.modes.example.translation");
  const panel = "flex min-w-0 flex-col gap-3 rounded-panel border border-border p-4";
  const result =
    "flex min-h-36 flex-col items-start justify-center gap-2 rounded-inner bg-inset p-3";
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        icon="play"
        aria-haspopup="dialog"
        onClick={(e) => {
          opener.current = e.currentTarget;
          setSpoken(false);
          setSelection("selected");
          setOpen(true);
        }}>
        {t("settings.hotkey.modes.example.button")}
      </Button>
      <Dialog
        open={open}
        title={t("settings.hotkey.modes.example.title")}
        width={760}
        scrollBody
        onClose={close}
        hint={t("settings.hotkey.modes.example.hint")}
        actions={
          <Button size="sm" onClick={close}>
            {t("common.close")}
          </Button>
        }>
        {/* Keep the title and Close within the smallest settings window at the largest font. */}
        <div className="grid gap-3 p-1 min-[680px]:grid-cols-2">
          <section className={panel}>
            <h3 className="flex items-center gap-2 font-semibold text-fg">
              <Icon name="mic" className="text-fn-translate-icon" />
              {t("home.modes.translate.speech")}
            </h3>
            <div className={result} aria-live="polite">
              <span className="text-aux">
                {t("settings.hotkey.modes.example.said", { words: original })}
              </span>
              <span
                data-testid="example-speech"
                className="border-r-2 border-fn-translate pr-0.5 text-section font-medium text-fn-translate-text">
                {spoken ? translation : "\u00a0"}
              </span>
            </div>
            <p className="text-aux">
              {t(
                spoken
                  ? "settings.hotkey.modes.example.written"
                  : "settings.hotkey.modes.example.whenDone",
              )}
            </p>
            <Button
              size="sm"
              variant={spoken ? "outline" : "primary"}
              className="mt-auto h-auto! min-h-control-sm whitespace-normal! py-1.5"
              onClick={() => setSpoken(!spoken)}>
              {t(
                spoken
                  ? "settings.hotkey.modes.example.replay"
                  : "settings.hotkey.modes.example.stop",
              )}
            </Button>
          </section>
          <section className={panel}>
            <h3 className="flex items-center gap-2 font-semibold text-fg">
              <Icon name="text" className="text-fn-translate-icon" />
              {t("home.modes.translate.selection")}
            </h3>
            <div className={result} aria-live="polite">
              <span className="text-aux">
                {t(
                  selection === "replaced"
                    ? "settings.hotkey.modes.example.replaced"
                    : "settings.hotkey.modes.example.selected",
                )}
              </span>
              <span
                data-testid="example-selection"
                className={
                  selection === "replaced"
                    ? "text-section text-fn-translate-text"
                    : "rounded-4 bg-accent-soft px-1 text-section text-fg"
                }>
                {selection === "replaced" ? original : translation}
              </span>
              {selection === "preview" && (
                <div
                  className="flex flex-col rounded-inner border border-border bg-float px-3 py-2 text-fg shadow-pop"
                  data-testid="example-floating">
                  <span className="text-caption text-fg-muted">
                    {t("settings.hotkey.modes.example.floating")}
                  </span>
                  {original}
                </div>
              )}
            </div>
            <p className="text-aux">
              {t(
                selection === "selected"
                  ? "settings.hotkey.modes.example.silent"
                  : selection === "preview"
                    ? "settings.hotkey.modes.example.keep"
                    : "settings.hotkey.modes.example.done",
              )}
            </p>
            <Button
              size="sm"
              className="mt-auto h-auto! min-h-control-sm whitespace-normal! py-1.5"
              variant={selection === "replaced" ? "outline" : "primary"}
              onClick={() =>
                setSelection(
                  selection === "selected"
                    ? "preview"
                    : selection === "preview"
                      ? "replaced"
                      : "selected",
                )
              }>
              {t(
                selection === "selected"
                  ? "settings.hotkey.modes.example.show"
                  : selection === "preview"
                    ? "settings.hotkey.modes.example.replace"
                    : "settings.hotkey.modes.example.replay",
              )}
            </Button>
          </section>
        </div>
      </Dialog>
    </>
  );
}
