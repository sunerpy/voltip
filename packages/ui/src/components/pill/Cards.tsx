import type { ReactNode } from "react";
import { cx } from "../../cx";
import { useT } from "../../i18n/I18nProvider";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { type PillMetrics, accentOf } from "./look";
import { FeedbackTag, NoteTag } from "./marks";

/** A home take's answer card (docs/dictation.md §36): the command as it went to Home Assistant
 *  (small, muted), then Home Assistant's sentence with what the command acted on after it (muted),
 *  all of it in full in the card's tooltip. */
export interface PillAnswer {
  /** The command, the dictionary's corrections applied. */
  command: string;
  /** Home Assistant's sentence, or the card's own words in its place. */
  speech: string;
  /** After the sentence: what the command acted on and what it could not. */
  targets?: string;
  /** Home Assistant asked something back: how to answer it, a tag after the command. */
  reply?: string;
  /** The tooltip: the command (and the transcript, when the dictionary changed it), the sentence
   *  and every target. */
  title: string;
}

/** A result card's button (docs/dictation.md §28). */
export interface PillAction {
  /** What the button does, as its label (`粘贴`). */
  label: string;
  onClick: () => void;
  /** The card's main action, drawn in colour. */
  primary?: boolean;
  /** The colour of a main action: dictation's blue, unless it is a question's own. */
  tone?: "talk" | "ask";
}

/** The part of a box that scrolls once it is taller than the room there is. */
export function ScrollText({
  size,
  children,
  className,
  testId,
  title,
}: {
  size: PillMetrics;
  children: ReactNode;
  className?: string;
  testId: string;
  title?: string;
}) {
  return (
    <span
      className={cx(
        "block max-h-(--pill-body,300px) min-w-0 overflow-y-auto break-words whitespace-pre-wrap",
        className,
      )}
      style={{ fontSize: size.text, lineHeight: `${size.line}px` }}
      title={title}
      data-pill-scroll=""
      data-testid={testId}>
      {children}
    </span>
  );
}

/** A box's last row: what there is to know about the result, then its buttons. */
export function CardFoot({
  children,
  note,
  feedback,
  actions,
}: {
  children?: ReactNode;
  note: string | undefined;
  feedback: string | undefined;
  actions: readonly PillAction[];
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {children}
        {feedback !== undefined && feedback.length > 0 ? (
          <FeedbackTag text={feedback} />
        ) : (
          <NoteTag text={note} />
        )}
      </span>
      {actions.map((action) => (
        <Button
          key={action.label}
          size="sm"
          variant={action.primary === true ? "soft" : "outline"}
          onClick={action.onClick}
          style={action.primary === true ? accentOf(action.tone ?? "talk") : undefined}>
          {action.label}
        </Button>
      ))}
    </span>
  );
}

/** A card's 关闭 (×). */
export function CloseButton({ size, onDismiss }: { size: number; onDismiss: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={t("insertCheck.card.close")}
      title={t("insertCheck.card.close")}
      onClick={onDismiss}
      style={{ width: size, height: size }}
      className="flex shrink-0 items-center justify-center rounded-full text-pill-muted transition-colors hover:bg-(--pill-soft) hover:text-pill-fg">
      <Icon name="x" size={Math.round(size * 0.5)} strokeWidth={2} />
    </button>
  );
}

/** A home take's answer: the command above, Home Assistant's sentence and the targets below. */
export function AnswerRows({ answer, size }: { answer: PillAnswer; size: PillMetrics }) {
  return (
    <span className="flex min-w-0 flex-col gap-1" title={answer.title} data-testid="pill-answer">
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-pill-muted" data-testid="pill-answer-command">
          {answer.command}
        </span>
        {answer.reply !== undefined && answer.reply.length > 0 && (
          <span
            className="shrink-0 rounded-tag bg-(--pill-soft) px-2 py-0.5 text-(--pill-ink)"
            data-testid="pill-answer-reply">
            {answer.reply}
          </span>
        )}
      </span>
      <ScrollText size={size} testId="pill-answer-line">
        <span data-testid="pill-answer-speech">{answer.speech}</span>
        {answer.targets !== undefined && answer.targets.length > 0 && (
          <span className="text-pill-muted" data-testid="pill-answer-targets">
            {` · ${answer.targets}`}
          </span>
        )}
      </ScrollText>
    </span>
  );
}
