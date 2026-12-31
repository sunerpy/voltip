// The new features and fixes of one or more versions (docs/dictation.md §40), in the main window:
// by itself once after an update, and from 设置 › 关于与更新 › 新功能介绍. A rail on the left lists
// the items by version; the page on the right shows one with its screenshot, its sentence and the way
// to it, and the last page the fixes. Versions with fixes alone get a small dialog of one page.
import {
  type TFunction,
  type WhatsNewBlock,
  type WhatsNewEntry,
  type WhatsNewTarget,
  featuresOf,
  fixesOf,
} from "@voltip/shared";
import { Button, Dialog, Icon, cx, useI18n } from "@voltip/ui";
import { useEffect, useState } from "react";
import { useWhatsNewContent } from "./content";

type Page =
  | { kind: "feature"; version: string; entry: WhatsNewEntry<string> }
  | { kind: "fixes"; version: string };

/** Every new feature of `blocks`, newest version first, then one page of fixes if there are any. */
export function whatsNewPages(blocks: readonly WhatsNewBlock<string>[]): Page[] {
  const features = blocks.flatMap((block) =>
    featuresOf(block).map((entry): Page => ({ kind: "feature", version: block.version, entry })),
  );
  const fixed = blocks.find((block) => fixesOf(block).length > 0);
  return fixed === undefined ? features : [...features, { kind: "fixes", version: fixed.version }];
}

/** The dialog's title: 新功能介绍 from the settings; after an update the version, or since which
 *  version when there are several, and the fixes of a version that has nothing else. */
export function whatsNewTitle(
  blocks: readonly WhatsNewBlock<string>[],
  { automatic, since }: { automatic: boolean; since?: string },
  t: TFunction,
): string {
  const [only] = blocks;
  if (!automatic || only === undefined) return t("whatsNew.title.recent");
  if (blocks.length > 1 && since !== undefined)
    return t("whatsNew.title.since", { version: since });
  return featuresOf(only).length === 0
    ? t("whatsNew.title.fixes", { version: only.version })
    : t("whatsNew.title.version", { version: only.version });
}

export interface WhatsNewDialogProps {
  open: boolean;
  /** Newest first, each with this computer's items only (`dueBlocks`, `recentBlocks`). */
  blocks: readonly WhatsNewBlock<string>[];
  title: string;
  /** Versions before these had new features too: 完整更新说明 has them. */
  earlier?: boolean;
  /** It came by itself after an update: it says where it is to be found again. */
  automatic?: boolean;
  onClose: () => void;
  /** 前往查看: the page or the setting an item names. */
  onGoTo: (target: WhatsNewTarget) => void;
  /** 完整更新说明: the release page of `version`. */
  onFullNotes: (version: string) => void;
}

/** Whether a key goes to something that reads the arrows itself. */
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA")
  );
}

export function WhatsNewDialog({
  open,
  blocks,
  title,
  earlier = false,
  automatic = false,
  onClose,
  onGoTo,
  onFullNotes,
}: WhatsNewDialogProps) {
  const { t } = useI18n();
  const pages = whatsNewPages(blocks);
  const [at, setAt] = useState(0);
  const index = Math.min(at, Math.max(0, pages.length - 1));
  const last = index >= pages.length - 1;
  const page = pages[index];
  const compact = !pages.some((p) => p.kind === "feature");

  useEffect(() => {
    if (!open || compact) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return;
      if (e.key === "ArrowLeft") setAt((n) => Math.max(0, Math.min(n, pages.length - 1) - 1));
      else if (e.key === "ArrowRight") setAt((n) => Math.min(pages.length - 1, n + 1));
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [open, compact, pages.length]);

  const footer = (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      {page !== undefined && (
        <Button
          size="sm"
          variant="text"
          icon="external"
          data-testid="whats-new-notes"
          onClick={() => {
            onFullNotes(page.version);
          }}>
          {t("whatsNew.fullNotes")}
        </Button>
      )}
      {automatic && <span data-testid="whats-new-later">{t("whatsNew.laterHint")}</span>}
    </span>
  );

  if (compact) {
    return (
      <Dialog
        open={open}
        title={title}
        width={480}
        scrollBody
        onClose={onClose}
        hint={footer}
        actions={
          <Button size="sm" variant="primary" data-autofocus onClick={onClose}>
            {t("whatsNew.done")}
          </Button>
        }>
        <div data-testid="whats-new" data-compact="">
          {pages.length === 0 ? (
            <p data-testid="whats-new-empty">{t("whatsNew.empty")}</p>
          ) : (
            <Fixes blocks={blocks} headings={blocks.length > 1} />
          )}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      title={title}
      width={820}
      scrollBody
      onClose={onClose}
      hint={footer}
      actions={
        <>
          <span className="tabular-nums text-caption text-fg-subtle" data-testid="whats-new-page">
            {t("whatsNew.page", { n: index + 1, total: pages.length })}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={index === 0}
            onClick={() => {
              setAt(index - 1);
            }}>
            {t("whatsNew.previous")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            data-autofocus
            data-testid="whats-new-next"
            onClick={() => {
              if (last) onClose();
              else setAt(index + 1);
            }}>
            {last ? t("whatsNew.done") : t("whatsNew.next")}
          </Button>
        </>
      }>
      <div
        className="grid grid-cols-[13rem_minmax(0,1fr)] gap-6 text-fg-muted"
        data-testid="whats-new">
        <Rail
          blocks={blocks}
          pages={pages}
          index={index}
          earlier={earlier}
          onPick={setAt}
          label={t("shell.prompts.contents")}
        />
        <section aria-live="polite" className="min-w-0">
          {page?.kind === "feature" ? (
            <Feature entry={page.entry} version={page.version} onGoTo={onGoTo} />
          ) : (
            <div className="flex flex-col gap-3">
              <h3 className="text-section font-semibold text-fg">{t("whatsNew.fixesHeading")}</h3>
              <Fixes blocks={blocks} headings={blocks.length > 1} />
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}

function Rail({
  blocks,
  pages,
  index,
  earlier,
  onPick,
  label,
}: {
  blocks: readonly WhatsNewBlock<string>[];
  pages: readonly Page[];
  index: number;
  earlier: boolean;
  onPick: (index: number) => void;
  label: string;
}) {
  const { t } = useI18n();
  const content = useWhatsNewContent();
  const item = (at: number, name: string) => (
    <li key={at}>
      <button
        type="button"
        aria-current={at === index ? "step" : undefined}
        className={cx(
          "w-full truncate rounded-row px-2.5 py-1.5 text-left text-aux transition-colors",
          at === index
            ? "bg-accent-soft font-medium text-accent-text"
            : "text-fg-muted hover:bg-inset hover:text-fg",
        )}
        title={name}
        onClick={() => {
          onPick(at);
        }}>
        {name}
      </button>
    </li>
  );
  const fixes = pages.findIndex((p) => p.kind === "fixes");
  return (
    <nav aria-label={label} className="flex min-w-0 flex-col gap-3" data-testid="whats-new-rail">
      {blocks
        .filter((block) => featuresOf(block).length > 0)
        .map((block) => (
          <div key={block.version} className="flex flex-col gap-1">
            <p className="px-2.5 text-caption font-medium text-fg-subtle">
              {t("whatsNew.versionHeading", { version: block.version })}
            </p>
            <ul className="flex flex-col gap-0.5">
              {featuresOf(block).map((entry) =>
                item(
                  pages.findIndex((p) => p.kind === "feature" && p.entry === entry),
                  content.text(entry.id, t).title,
                ),
              )}
            </ul>
          </div>
        ))}
      {fixes >= 0 && <ul>{item(fixes, t("whatsNew.fixesHeading"))}</ul>}
      {earlier && (
        <p className="px-2.5 text-caption text-fg-subtle" data-testid="whats-new-earlier">
          {t("whatsNew.earlier")}
        </p>
      )}
    </nav>
  );
}

function Feature({
  entry,
  version,
  onGoTo,
}: {
  entry: WhatsNewEntry<string>;
  version: string;
  onGoTo: (target: WhatsNewTarget) => void;
}) {
  const { t, locale } = useI18n();
  const content = useWhatsNewContent();
  const { title, body } = content.text(entry.id, t);
  const image = entry.image === undefined ? undefined : content.image(entry.image, locale);
  const { goTo } = entry;
  return (
    <article className="flex flex-col gap-3" data-testid="whats-new-item" data-item={entry.id}>
      {image === undefined ? (
        <div
          aria-hidden
          className="flex aspect-[1104/622] w-full items-center justify-center rounded-panel bg-accent-soft text-accent-text">
          <Icon name="wand" size={40} />
        </div>
      ) : (
        <img
          src={image}
          alt=""
          className="aspect-[1104/622] w-full rounded-panel border border-line object-cover"
        />
      )}
      <p className="text-caption text-fg-subtle">
        {t("whatsNew.versionHeading", { version })} · {t("whatsNew.kind.feature")}
      </p>
      <h3 className="text-section font-semibold text-fg">{title}</h3>
      <p className="text-body text-fg-muted">{body}</p>
      {goTo !== undefined && (
        <Button
          size="sm"
          variant="soft"
          className="self-start"
          data-testid="whats-new-go"
          onClick={() => {
            onGoTo(goTo);
          }}>
          {t("whatsNew.goTo")}
          <Icon name="arrowRight" size={14} />
        </Button>
      )}
    </article>
  );
}

/** The fixes, under their versions' headings when there are several. */
function Fixes({
  blocks,
  headings,
}: {
  blocks: readonly WhatsNewBlock<string>[];
  headings: boolean;
}) {
  const { t } = useI18n();
  const content = useWhatsNewContent();
  return (
    <div className="flex flex-col gap-4" data-testid="whats-new-fixes">
      {blocks
        .filter((block) => fixesOf(block).length > 0)
        .map((block) => (
          <div key={block.version} className="flex flex-col gap-2">
            {headings && (
              <p className="text-caption font-medium text-fg-subtle">
                {t("whatsNew.versionHeading", { version: block.version })}
              </p>
            )}
            <ul className="flex flex-col gap-2">
              {fixesOf(block).map((entry) => {
                const { title, body } = content.text(entry.id, t);
                return (
                  <li key={entry.id} className="flex flex-col gap-0.5">
                    <span className="text-body font-medium text-fg">{title}</span>
                    <span className="text-aux text-fg-muted">{body}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
    </div>
  );
}
