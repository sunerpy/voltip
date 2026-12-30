import { PERSONAL_DICTIONARY, profileProblem, type DictionaryEntry } from "@voltip/shared";
import { useBackend, useT, useUiState } from "@voltip/ui";
import { useEffect, useState } from "react";

type Snapshot = {
  id: string;
  revision: string;
  attempt: number;
  entries?: DictionaryEntry[];
  error?: string;
};

/** A destination is a snapshot, never a request to change the dictation dictionary.
 * Hide the previous book immediately, including between render and the next effect. */
export function useBookEntries(id: string) {
  const { backend } = useBackend();
  const { dictionary, dictionary_profiles: catalog } = useUiState();
  const t = useT();
  const current = (catalog?.target.id ?? PERSONAL_DICTIONARY) === id;
  const revision = catalog?.target.revision;
  const missing = !current && !catalog?.profiles.some((p) => p.id === id);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<Snapshot>();
  useEffect(() => {
    if (current || missing || !revision) return;
    let live = true;
    const source = { id, revision, attempt };
    void backend.dictionaryEntries({ id, revision }).then(
      (entries) => {
        if (live) setData({ ...source, entries });
      },
      (err: unknown) => {
        if (live) setData({ ...source, error: profileProblem(err, t) });
      },
    );
    return () => {
      live = false;
    };
  }, [attempt, backend, current, id, missing, revision, t]);
  const result =
    data?.id === id && data.revision === revision && data.attempt === attempt ? data : undefined;
  const error = missing ? t("dictionary.learn.missing") : current ? undefined : result?.error;
  const entries = current ? dictionary : missing ? undefined : result?.entries;
  return { entries, loading: !entries && !error, error, retry: () => setAttempt((n) => n + 1) };
}
