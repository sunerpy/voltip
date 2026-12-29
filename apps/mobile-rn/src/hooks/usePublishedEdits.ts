import { HISTORY_QUERY_LIMIT, type HistoryEntry } from "@voltip/shared";
import { useEffect, useState } from "react";
import { useBackend, useUiState } from "../backend/BackendProvider";

/** Only local lists use this. Never attach mutable phone-only state to a HistoryEntry. */
export function usePublishedEdits(entries: readonly HistoryEntry[]) {
  const { backend } = useBackend();
  const { history_recent: revision } = useUiState();
  const key = entries.map((e) => e.id).join(",");
  const [result, setResult] = useState<{ key: string; values: Map<string, string> }>();
  useEffect(() => {
    if (!key) return;
    let live = true;
    const read = async () => {
      const ids = key.split(",");
      const values = new Map<string, string>();
      for (let offset = 0; offset < ids.length; offset += HISTORY_QUERY_LIMIT) {
        if (!live) return;
        // Read at most one loaded page at a time, never the user's whole history on startup.
        // oxlint-disable-next-line no-await-in-loop
        const page = await backend.historyEdits(ids.slice(offset, offset + HISTORY_QUERY_LIMIT));
        for (const [id, edits] of Object.entries(page))
          if (edits.saved) values.set(id, edits.saved.text);
      }
      if (live) setResult({ key, values });
    };
    void read().catch(() => {
      if (live) setResult({ key, values: new Map() });
    });
    return () => {
      live = false;
    };
    // History events replace recent even when an edit leaves every entry id unchanged.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [backend, key, revision]);
  return result?.key === key ? result.values : undefined;
}
