import type { ThemeId } from "@voltip/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { Keycap } from "./Keycap";

export interface ToastAction {
  label: string;
  keys?: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  message: string;
  action?: ToastAction;
  /** Milliseconds before auto-dismiss (2 000 / 3 000 / 5 000 by tone). */
  duration: number;
  tone?: "neutral" | "danger";
}

export interface ToastProps {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}

/**
 * One-line card with a 2 px drain bar shrinking over the undo window. 20 × 2.75 rem, and as wide
 * as a longer message needs, up to 40 rem or the window; only what is longer than that is cut.
 */
export function Toast({ toast, onDismiss }: ToastProps) {
  return (
    <div
      role={toast.tone === "danger" ? "alert" : "status"}
      data-tone={toast.tone ?? "neutral"}
      className="relative flex h-11 w-max min-w-80 max-w-[min(40rem,calc(100vw-4rem))] items-center justify-between gap-3 overflow-hidden rounded-float border border-raised-edge bg-raised px-4 text-body shadow-pop glass-blur">
      <span className={cx("truncate", toast.tone === "danger" ? "text-danger" : "text-fg")}>
        {toast.message}
      </span>
      {toast.action && (
        <button
          type="button"
          className="flex shrink-0 items-center gap-1.5 font-semibold text-fg hover:underline"
          onClick={() => {
            toast.action?.onClick();
            onDismiss(toast.id);
          }}>
          {toast.action.label}
          {toast.action.keys && <Keycap size="sm">{toast.action.keys}</Keycap>}
        </button>
      )}
      <span
        className="absolute bottom-0 left-0 h-0.5 bg-primary"
        style={{ animation: `vt-drain ${toast.duration}ms linear forwards` }}
      />
    </div>
  );
}

export interface ToastViewportProps {
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
  /** The toasts' own theme (`floatingTheme`: 夜空's dark glass in 澄空); the page's otherwise. */
  theme?: ThemeId;
}

/** Bottom-centre stack (Penpot 「澄空 Glass · Voltip」 board 01), newest at the bottom, max 3 visible. */
export function ToastViewport({ toasts, onDismiss, theme }: ToastViewportProps) {
  const visible = toasts.slice(-3);
  if (visible.length === 0) return null;
  return (
    <div
      data-theme={theme}
      data-testid="toast-viewport"
      className="pointer-events-none fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 flex-col items-center gap-2 bg-transparent">
      {visible.map((t) => (
        <div key={t.id} className="pointer-events-auto">
          <Toast toast={t} onDismiss={onDismiss} />
        </div>
      ))}
    </div>
  );
}

export type ToastInput = Omit<ToastItem, "id" | "duration"> & { duration?: number };

export interface ToastStore {
  toasts: ToastItem[];
  push: (input: ToastInput) => string;
  dismiss: (id: string) => void;
}

/** Queue with auto-dismiss timers; timers are cleared on unmount. */
export function useToasts(): ToastStore {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const counter = useRef(0);

  const dismiss = useCallback((id: string) => {
    const t = timers.current.get(id);
    if (t !== undefined) clearTimeout(t);
    timers.current.delete(id);
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const push = useCallback(
    (input: ToastInput) => {
      counter.current += 1;
      const id = `toast-${counter.current}`;
      const duration = input.duration ?? 3000;
      setToasts((prev) => [...prev, { ...input, id, duration }]);
      timers.current.set(
        id,
        setTimeout(() => {
          dismiss(id);
        }, duration),
      );
      return id;
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const t of map.values()) clearTimeout(t);
      map.clear();
    };
  }, []);

  return { toasts, push, dismiss };
}
