import { type TakeKind, historyKindLabel } from "@voltip/shared";
import { cx } from "../../cx";
import { Badge } from "../../components/Badge";
import { FUNCTION_ICONS, type FunctionKind } from "../../components/FunctionIcon";
import { Icon } from "../../components/Icon";
import { useI18n } from "../../i18n/I18nProvider";

/** The function a take used, for its icon and its colour. */
export const TAKE_FUNCTIONS: Readonly<Record<TakeKind, FunctionKind>> = {
  dictation: "talk",
  translate: "translate",
  ask: "ask",
  edit: "edit",
  home: "home",
  translate_selection: "translate",
};

/** A voice edit is a part of asking: a question's colour, its own name and icon. */
const TINT: Readonly<Record<TakeKind, string>> = {
  dictation: "bg-fn-talk-soft! text-fn-talk-text!",
  translate: "bg-fn-translate-soft! text-fn-translate-text!",
  ask: "bg-fn-ask-soft! text-fn-ask-text!",
  edit: "bg-fn-ask-soft! text-fn-ask-text!",
  home: "bg-fn-warn-soft! text-fn-warn-text!",
  translate_selection: "bg-fn-translate-soft! text-fn-translate-text!",
};

/** What an entry's take was for (docs/dictation.md §19.5, §39): a voice edit, a translation or a
 *  question, in the colour and with the icon of that function. A dictation is the usual thing and
 *  gets no badge. */
export function KindBadge({ kind, testId }: { kind: TakeKind; testId: string }) {
  const { locale } = useI18n();
  const label = historyKindLabel(kind, locale);
  if (label === undefined) return null;
  return (
    <span className="shrink-0" data-testid={testId} data-kind={kind}>
      <Badge tone="accent" className={cx("gap-1", TINT[kind])}>
        <Icon name={FUNCTION_ICONS[TAKE_FUNCTIONS[kind]]} size={12} />
        {label}
      </Badge>
    </span>
  );
}
