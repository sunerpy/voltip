import { Button, EmptyState, useT } from "@voltip/ui";
import { Component, type ErrorInfo, type ReactNode } from "react";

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
 *  around it goes on working. The error itself goes to the console. */
export class PageBoundary extends Component<PageBoundaryProps, { at: string; failed: boolean }> {
  override state = { at: this.props.at, failed: false };

  static getDerivedStateFromProps({ at }: PageBoundaryProps, state: { at: string }) {
    return at === state.at ? null : { at, failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`The interface failed at ${this.props.at}`, error, info.componentStack);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return <BrokenPage onFeedback={this.props.onFeedback} onReload={this.props.onReload} />;
  }
}

function BrokenPage({
  onFeedback,
  onReload = () => {
    window.location.reload();
  },
}: Pick<PageBoundaryProps, "onFeedback" | "onReload">) {
  const t = useT();
  return (
    <div role="alert" className="mx-auto w-full max-w-[1440px] p-6">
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
