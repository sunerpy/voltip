import { Button, EmptyState, ErrorBoundary, useBackend, useT } from "@voltip/ui";
import { withoutOrigin } from "@voltip/shared";
import type { ReactNode } from "react";
import { placeOf } from "../app/error-reports";
import { PAGE_MARGINS } from "./page-margins";

export interface PageBoundaryProps {
  /** The place on screen; another one is drawn afresh after an error. */
  at: string;
  children: ReactNode;
  /** 发送反馈; left out where the dialog cannot open. */
  onFeedback?: () => void;
  onReload?: () => void;
}

/** One render error takes React's whole tree away, and the window with it. This keeps it to the
 *  page: a line says what happened, with a reload and the way to the feedback, while the sidebar
 *  around it goes on working. What was thrown, and where, goes into the app's log. */
export function PageBoundary({ at, children, onFeedback, onReload }: PageBoundaryProps) {
  const { backend } = useBackend();
  return (
    <ErrorBoundary
      resetKey={at}
      fallback={<BrokenPage onFeedback={onFeedback} onReload={onReload} />}
      onError={(message) => {
        const said = withoutOrigin(message, window.location.origin);
        void backend.pageError(`${placeOf(at)}: ${said}`).catch(() => undefined);
      }}>
      {children}
    </ErrorBoundary>
  );
}

function BrokenPage({
  onFeedback,
  onReload = () => {
    window.location.reload();
  },
}: Pick<PageBoundaryProps, "onFeedback" | "onReload">) {
  const t = useT();
  return (
    <div role="alert" className={`mx-auto w-full max-w-[1440px] ${PAGE_MARGINS}`}>
      <EmptyState
        title={t("shell.broken.title")}
        icon="alert"
        actions={
          <>
            <Button variant="primary" size="sm" onClick={onReload}>
              {t("shell.broken.reload")}
            </Button>
            {onFeedback !== undefined && (
              <Button size="sm" onClick={onFeedback}>
                {t("shell.broken.feedback")}
              </Button>
            )}
          </>
        }>
        {t("shell.broken.body")}
      </EmptyState>
    </div>
  );
}
