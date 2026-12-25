import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** What stands in the place of what could not be drawn. */
  fallback: ReactNode;
  /** What was thrown and where, for the log. */
  onError?: (message: string) => void;
  /** What is drawn is tried again once this changes. */
  resetKey?: string | number;
}

interface State {
  failed: boolean;
  resetKey: ErrorBoundaryProps["resetKey"];
}

/** Keeps an error in one part of a page from taking the whole page with it. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  override state: State = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: State): Partial<State> | null {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey };
  }

  override componentDidCatch(error: unknown, { componentStack }: ErrorInfo): void {
    this.props.onError?.(`${String(error)}${componentStack ?? ""}`);
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
