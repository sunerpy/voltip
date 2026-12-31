import type { Backend, ProbeReport, ProviderId, ServiceKind } from "@voltip/shared";
import { useBackend } from "../../backend/BackendProvider";
import { useCallback, useState, useSyncExternalStore } from "react";

/** 测试连接 for a provider card, shared by the desktop's engines pane and the phone's settings.
 *  How long the card waits for a `provider_probe` answer before it says the test timed out (the
 *  core's own request deadline is 10 s, so an answer normally comes first). */
export const PROBE_WAIT_MS = 20_000;

/** The form's values a 测试连接 sends; a blank or missing one means the saved one. */
export interface ProbeDraft {
  baseUrl?: string | undefined;
  key?: string | undefined;
  model?: string | undefined;
}

export interface ProviderProbe {
  /** A test is in flight. */
  pending: boolean;
  /** The last answer for this provider and service. */
  report: ProbeReport | undefined;
  /** Ask the core to list the provider's models with the form's values (`undefined` = saved). */
  run: (draft: ProbeDraft) => void;
}

// Answers have a provider and a service, but no request id. A drawer can
// replace the saved row (and vice versa) while its test is still running.
// Keep a single listener until the last answer or deadline, and retain no draft.
function probeQueue(backend: Backend) {
  type Finish = (report: ProbeReport) => void;
  const pending = new Map<string, Finish>();
  const listeners = new Set<() => void>();
  let off: (() => void) | undefined;

  function unsubscribeIfIdle() {
    if (!listeners.size && !pending.size) {
      off?.();
      off = undefined;
    }
  }

  function changed() {
    for (const notify of listeners) notify();
    unsubscribeIfIdle();
  }

  function subscribe(notify: () => void) {
    listeners.add(notify);
    off ??= backend.on((event) => {
      if (event.type !== "provider_probe") return;
      const { type: _type, ...answer } = event;
      pending.get(`${event.provider}/${event.kind}`)?.(answer);
    });
    return () => {
      listeners.delete(notify);
      unsubscribeIfIdle();
    };
  }

  function start(provider: ProviderId, kind: ServiceKind, receive: Finish) {
    const id = `${provider}/${kind}`;
    if (pending.has(id)) return;
    const finish: Finish = (report) => {
      // A rejection may arrive after an answer or timeout.
      if (pending.get(id) !== finish) return;
      clearTimeout(timer);
      pending.delete(id);
      receive(report);
      changed();
    };
    const timer = setTimeout(() => {
      finish({ provider, kind, result: "failed", reason: "timeout" });
    }, PROBE_WAIT_MS);
    pending.set(id, finish);
    changed();
    return finish;
  }

  return { subscribe, start, has: (id: string) => pending.has(id) };
}

const queues = new WeakMap<Backend, ReturnType<typeof probeQueue>>();

function probesFor(backend: Backend) {
  let queue = queues.get(backend);
  if (!queue) {
    queue = probeQueue(backend);
    queues.set(backend, queue);
  }
  return queue;
}

/** Only the form that started this test receives the answer. All buttons
 *  for this service share its busy state, including ones mounted later. */
export function useProviderProbe(provider: ProviderId, kind: ServiceKind): ProviderProbe {
  const { backend } = useBackend();
  const queue = probesFor(backend);
  const pending = useSyncExternalStore(queue.subscribe, () => queue.has(`${provider}/${kind}`));
  const [report, setReport] = useState<ProbeReport>();

  const run = useCallback(
    (draft: ProbeDraft) => {
      const finish = queue.start(provider, kind, setReport);
      if (!finish) return;
      void backend
        .invoke("provider_probe", {
          provider,
          kind,
          baseUrl: draft.baseUrl?.trim() || null,
          key: draft.key?.trim() || null,
          model: draft.model?.trim() || null,
        })
        .catch(() => {
          finish({ provider, kind, result: "failed", reason: "unsupported" });
        });
    },
    [backend, provider, kind, queue],
  );

  return {
    pending,
    report: report?.provider === provider && report.kind === kind ? report : undefined,
    run,
  };
}
