import { Component, type ReactNode } from "react";

/** An error while the screens draw does not come to React Native's global handler, where
 *  `installErrorReports` waits: React hands it to the native side itself, and the app ends without a
 *  line in its log. Caught here it goes the way of every other fatal error, which ends the app as
 *  before, once it is written down. */
export class FatalErrors extends Component<
  { report: (error: unknown) => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.report(error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
