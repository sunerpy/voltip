import { loneTalkKey, takeKeys } from "@voltip/shared";
import { Banner, Button, useBackend, useI18n, useUiState } from "@voltip/ui";
import { useRouter } from "../../app/router";

/** Home's notice of the keys an update gave (docs/dictation.md §39.5): the lone key records where it
 *  did nothing before, so the page names it, the keys that join it and what a press does, until the
 *  notice is closed.
 *  更改按键 leads to where they are set, and closes it as well. */
export function KeysNotice() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  if (state.settings.keys_notice !== true) return null;
  const keys = takeKeys(state, t);
  const press = state.settings.activation === "toggle";
  // No key starts or ends a take: there is nothing to tell yet, and the notice waits.
  if (keys.talk === undefined) return null;
  // None of the keys the update gave works (macOS before its permission, or the lone key was turned
  // off): only the shortcut from before is left. Where it records the way it did, that is nothing
  // new and the notice waits. Where a press now starts and ends a take, letting go of that shortcut
  // no longer ends one either, and the notice says so.
  if (
    !press &&
    loneTalkKey(state, t) === undefined &&
    keys.translate === undefined &&
    keys.ask === undefined &&
    keys.translateSelection === undefined
  )
    return null;
  const list = (["talk", "translate", "translateSelection", "ask"] as const).flatMap((mode) => {
    const caps = keys[mode];
    return caps === undefined ? [] : [t(`home.keysNotice.${mode}`, { keys: caps.join(" + ") })];
  });
  const close = () => {
    void backend.invoke("keys_notice_dismiss");
  };
  return (
    <Banner
      tone="info"
      marker="bar"
      title={t("home.keysNotice.title")}
      actions={
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            close();
            navigate({ name: "settings", section: "speak", anchor: "solo_key" });
          }}>
          {t("home.keysNotice.change")}
        </Button>
      }
      onDismiss={close}>
      <span data-testid="keys-notice">
        {t(`home.keysNotice.body.${press ? "press" : "kept"}`, {
          list: list.join(t("home.keysNotice.join")),
          key: keys.talk.join(" + "),
        })}
      </span>
    </Banner>
  );
}
