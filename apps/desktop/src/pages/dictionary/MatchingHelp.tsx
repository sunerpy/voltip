import { MAX_DICTIONARY_ENTRIES, MAX_HEARD_AS, MAX_TERM_CHARS } from "@voltip/shared";
import { Button, Icon, Popover, useT, useUiState } from "@voltip/ui";

/** Put the rules and an actual test next to one another. Never use a canned mapping. */
export function MatchingHelp({
  hits,
  tryWord,
}: {
  hits: ReadonlyMap<string, number>;
  tryWord: (heard: string) => void;
}) {
  const t = useT();
  const { dictionary } = useUiState();
  let word: (typeof dictionary)[number] | undefined;
  for (const entry of dictionary) {
    if (
      entry.enabled &&
      entry.heard_as.length &&
      (!word || (hits.get(entry.id) ?? 0) > (hits.get(word.id) ?? 0))
    )
      word = entry;
  }
  const example = word?.heard_as[0];
  return (
    <Popover
      label={t("dictionary.books.match")}
      panel
      align="end"
      className="dict-help"
      data-testid="dictionary-advanced"
      triggerClassName="dict-tool"
      trigger={
        <>
          <Icon name="info" size={16} />
          <span>{t("dictionary.books.match")}</span>
        </>
      }>
      {(close) => (
        <div className="dict-help-body">
          <h3>
            <Icon name="book" />
            {t("dictionary.books.match")}
          </h3>
          {word && example && (
            <div data-user-text className="dict-help-example">
              <span>{example}</span>
              <Icon name="arrowRight" size={16} />
              <b>{word.term}</b>
            </div>
          )}
          <div>
            <Icon name="wave" size={16} />
            <p data-testid="dictionary-explain">
              <b>{t("dictionary.books.before")}</b>
              {t("dictionary.explain")}
            </p>
          </div>
          <div>
            <Icon name="text" size={16} />
            <p>
              <b>{t("dictionary.books.firstMatch")}</b>
              {t("dictionary.books.boundaries")} {t("dictionary.books.order")}
            </p>
          </div>
          <div>
            <Icon name="sliders" size={16} />
            <p>
              <b>{t("dictionary.books.limit", { n: MAX_DICTIONARY_ENTRIES })}</b>
              {t("dictionary.books.variants", { forms: MAX_HEARD_AS, max: MAX_TERM_CHARS })}
            </p>
          </div>
          <footer>
            <Button size="sm" onClick={close}>
              {t("dictionary.books.done")}
            </Button>
            {example && (
              <Button
                variant="primary"
                size="sm"
                icon="play"
                onClick={() => {
                  close();
                  tryWord(example);
                }}>
                {t("dictionary.books.example")}
              </Button>
            )}
          </footer>
        </div>
      )}
    </Popover>
  );
}
