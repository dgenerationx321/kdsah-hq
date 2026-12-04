import { Component, type ReactNode } from "react";

interface Props {
  /** What to show when a part of the page could not load (the caller translates it). */
  fallback: (reload: () => void) => ReactNode;
  children: ReactNode;
}

/**
 * Catches a screen that could not load (a chunk missing after HQ was updated and restarted while this
 * tab stayed open) so the rest of the page stays, and offers a reload instead of a blank page.
 */
export class ChunkBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback(() => {
      window.location.reload();
    });
  }
}
