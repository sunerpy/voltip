import type { DictionaryEntry, HistoryEntry } from "@voltip/shared";
import { useBackend, useUiState } from "@voltip/ui";
import { useEffect, useMemo, useState } from "react";

/** A take may have used several books. The page only has the current primary
 * book, so fetch missing hit ids together, without reading every other book.
 * The same entries let the detail replay corrections before attributing changes
 * to the polish. A missing answer is not evidence that a term was deleted. */
export function useHistoryDictionary(entry: HistoryEntry) {
  const { backend } = useBackend();
  const { dictionary, dictionary_profiles: catalog } = useUiState();
  const primary = catalog?.target.id;
  const revision = catalog?.target.revision;
  const hits = entry.vocabulary?.corrections;
  const hasOthers = catalog?.profiles.some((book) => book.id !== primary && book.count > 0);
  // A starred row or a recording announcement can replace the state objects
  // without changing any hit ids or the revision. Keep the request stable.
  const missing = useMemo(() => {
    if (!hasOthers || !hits?.length) return "";
    const known = new Set(dictionary.map((word) => word.id));
    return [...new Set(hits.map((hit) => hit.id).filter((id) => !known.has(id)))].join(",");
  }, [dictionary, hasOthers, hits]);
  const request = useMemo(() => {
    if (!primary || !revision || !missing) return undefined;
    return { target: { id: primary, revision }, ids: missing.split(",") };
  }, [primary, revision, missing]);
  const [answer, setAnswer] = useState<{
    request: NonNullable<typeof request>;
    entries: DictionaryEntry[];
  }>();
  useEffect(() => {
    if (!request) return;
    let current = true;
    // StrictMode mounts the reader twice in development. Skip a lookup that
    // was already cancelled in the same turn.
    queueMicrotask(() => {
      if (!current) return;
      void backend.dictionaryEntries(request.target, request.ids).then(
        (entries) => {
          if (current) setAnswer({ request, entries });
        },
        () => {
          /* Keep unresolved hits neutral until the next lookup. */
        },
      );
    });
    return () => {
      current = false;
    };
  }, [backend, request]);
  const resolved = answer?.request === request ? answer : undefined;
  const entries = useMemo(() => {
    if (!resolved?.entries.length || !hits) return dictionary;
    // A scene can choose another spelling for a form also in the active book.
    // Put the terms that actually fired first, in their recorded order.
    const available = new Map([...dictionary, ...resolved.entries].map((word) => [word.id, word]));
    const fired = new Map<string, DictionaryEntry>();
    for (const hit of hits) {
      const word = available.get(hit.id);
      if (word) fired.set(hit.id, word);
    }
    return [...fired.values(), ...dictionary.filter((word) => !fired.has(word.id))];
  }, [dictionary, hits, resolved]);
  return { entries, unresolved: !!request && !resolved };
}
