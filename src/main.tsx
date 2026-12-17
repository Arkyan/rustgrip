import { restoreUiState } from "./uiState";

if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
  await import("./dev/tauriMock");
}

// The saved consoles, history and preferences go into the storage before any module reads it
// (the theme and the language read theirs as they load), hence the imports below.
await restoreUiState();

const [React, ReactDOM, { default: App }, { ErrorBoundary }, { getLang }] = await Promise.all([
  import("react"),
  import("react-dom/client"),
  import("./App"),
  import("./components/ErrorBoundary"),
  import("./i18n"),
  import("./theme"),
  import("./appearance"),
  import("./styles.css"),
]);

document.documentElement.lang = getLang();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary scope="app">
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
