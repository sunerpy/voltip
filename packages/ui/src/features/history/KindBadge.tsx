import { type TakeKind, historyKindLabel } from "@voltip/shared";
import { Badge } from "../../components/Badge";
import { Icon, type IconName } from "../../components/Icon";
import { useI18n } from "../../i18n/I18nProvider";

const KIND_ICON: Record<TakeKind, IconName> = {
  dictation: "mic",
  edit: "edit",
  home: "home",
  translate: "globe",
  ask: "chat",
};

/** What an entry's take was for (docs/dictation.md §19.5, §39): a voice edit, a translation or a
 *  question. A dictation is the usual thing and gets no badge. */
export function KindBadge({ kind, testId }: { kind: TakeKind; testId: string }) {
  const { locale } = useI18n();
  const label = historyKindLabel(kind, locale);
  if (label === undefined) return null;
  return (
    <span className="shrink-0" data-testid={testId} data-kind={kind}>
      <Badge tone="accent" className="gap-1">
        <Icon name={KIND_ICON[kind]} size={12} />
        {label}
      </Badge>
    </span>
  );
}
