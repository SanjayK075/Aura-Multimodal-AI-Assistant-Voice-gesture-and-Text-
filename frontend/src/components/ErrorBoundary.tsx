import { Component, type ReactNode } from "react";

interface Props {
  /** Shown in place of the broken part. Call `retry` to draw it again. */
  fallback: (retry: () => void) => ReactNode;
  /** When this changes (the page, for example) the part is given another chance. */
  resetKey?: string;
  children: ReactNode;
}

/** Contains a crash to one part of the screen. Without this, one bad value blanks the whole app. */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    console.error("A part of the page failed to draw.", error);
  }

  componentDidUpdate(previous: Props): void {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render(): ReactNode {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
  }
}
