// A page that throws while rendering costs that page, never the app: the header, the sidebar and the palette stay
// up, and moving to another page clears it. Ported from the hub's tools/console/web/src/components/ErrorBoundary.tsx.
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "../components/ui/button";
import { to } from "./links";

interface Props {
  resetKey: string;
  children: ReactNode;
}
interface State {
  error: Error | null;
  key: string;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.key ? null : { error: null, key: props.resetKey };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("page failed to render", error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="my-3 rounded-lg border border-critical bg-surface p-4">
        <h2 className="mb-1 font-semibold text-base">This page could not be drawn</h2>
        <p className="mb-2 text-ink-2 text-sm">
          The rest of githubai still works. The page hit an error it did not expect:
        </p>
        <pre className="mb-3 overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-panel p-2 font-mono text-xs">
          {error.message || String(error)}
        </pre>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => this.setState({ error: null })}>
            Try again
          </Button>
          <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
            Reload githubai
          </Button>
          <Button size="sm" variant="outline" asChild>
            <Link to={to.home()}>Go to Home</Link>
          </Button>
        </div>
      </div>
    );
  }
}
