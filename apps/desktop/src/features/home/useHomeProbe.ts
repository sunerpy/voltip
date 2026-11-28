import type { HomeProbeReport } from "@voltip/shared";
import { PROBE_WAIT_MS, useBackend } from "@voltip/ui";
import { useCallback, useEffect, useRef, useState } from "react";

/** The form's values a 测试连接 sends (docs/dictation.md §36); a blank one means the saved one. */
export interface HomeProbeDraft {
  url: string;
  token: string;
  pipeline: string;
}

export interface HomeProbe {
  /** A test is in flight. */
  pending: boolean;
  /** The last answer. */
  report: HomeProbeReport | undefined;
  /** Ask the core to sign in to Home Assistant with the form's values. */
  run: (draft: HomeProbeDraft) => void;
}

/** A blank value is the saved one (`null` on the wire). */
function orSaved(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** 测试连接 for the 智能家居 pane: sends `home_probe` and listens for the `home_probe` event that
 *  answers it, as the provider cards' test does — the same wait (`PROBE_WAIT_MS`, longer than the
 *  core's own deadlines together), after which the test reads as timed out. The token typed goes
 *  out with this one request only. */
export function useHomeProbe(): HomeProbe {
  const { backend } = useBackend();
  const [pending, setPending] = useState(false);
  const [report, setReport] = useState<HomeProbeReport | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () =>
      backend.on((event) => {
        if (event.type !== "home_probe") return;
        const { type: _type, ...answer } = event;
        clearTimeout(timer.current);
        setPending(false);
        setReport(answer);
      }),
    [backend],
  );
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  const run = useCallback(
    (draft: HomeProbeDraft) => {
      setPending(true);
      setReport(undefined);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        setPending(false);
        setReport({ result: "failed", reason: "timeout" });
      }, PROBE_WAIT_MS);
      backend
        .invoke("home_probe", {
          url: orSaved(draft.url),
          token: orSaved(draft.token),
          pipeline: orSaved(draft.pipeline),
        })
        .catch(() => {
          clearTimeout(timer.current);
          setPending(false);
          setReport({ result: "failed", reason: "unsupported" });
        });
    },
    [backend],
  );

  return { pending, report, run };
}
