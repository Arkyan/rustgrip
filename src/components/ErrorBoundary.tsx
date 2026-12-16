import { Component, Fragment, type ErrorInfo, type ReactNode } from "react";
import { Check, ClipboardCopy, RotateCcw, TriangleAlert } from "lucide-react";
import { t } from "../i18n";

interface Props {
  /** "tab": a tab's content, reloaded in place. "app": the whole window, reloaded. */
  scope: "tab" | "app";
  children: ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string;
  copied: boolean;
  /** Bumped by "Reload this tab" to mount the content afresh. */
  generation: number;
}

/** Shows the error instead of a blank window when a component throws while rendering. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: "", copied: false, generation: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)), copied: false };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? "" });
    console.error(error);
  }

  details() {
    const e = this.state.error!;
    return [`${e.name}: ${e.message}`, e.stack ?? "", this.state.componentStack.trim() && `Component stack:${this.state.componentStack}`, `User agent: ${navigator.userAgent}`]
      .filter(Boolean)
      .join("\n\n");
  }

  copy = () => {
    navigator.clipboard.writeText(this.details()).then(
      () => this.setState({ copied: true }),
      () => {},
    );
  };

  reload = () => {
    if (this.props.scope === "app") window.location.reload();
    else this.setState((s) => ({ error: null, componentStack: "", copied: false, generation: s.generation + 1 }));
  };

  render() {
    const { error, generation, copied } = this.state;
    if (!error) return <Fragment key={generation}>{this.props.children}</Fragment>;
    const app = this.props.scope === "app";
    return (
      <div className={`crash ${app ? "crash-app" : ""}`} role="alert">
        <TriangleAlert size={30} className="crash-icon" />
        <h2>{app ? t("RustGrip ran into an error") : t("This tab ran into an error")}</h2>
        <pre className="crash-message">{error.message || error.name}</pre>
        <div className="crash-actions">
          <button className="btn btn-primary" onClick={this.reload}>
            <RotateCcw size={14} /> {app ? t("Reload") : t("Reload this tab")}
          </button>
          <button className="btn" onClick={this.copy}>
            {copied ? <Check size={14} /> : <ClipboardCopy size={14} />} {copied ? t("Copied") : t("Copy details")}
          </button>
        </div>
      </div>
    );
  }
}
