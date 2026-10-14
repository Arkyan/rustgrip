import { useState } from "react";
import { CircleAlert, CircleCheck, CircleStop, LoaderCircle, Table } from "lucide-react";
import type { RunState } from "../App";
import { ResultGrid } from "./ResultGrid";

export function ResultsPanel({ run }: { run?: RunState }) {
  const [selected, setSelected] = useState(0);
  const result = run?.result;

  if (!result) {
    return (
      <div className="results-empty">
        {run?.running ? (
          <>
            <LoaderCircle size={18} className="spin" /> Running…
          </>
        ) : (
          <span className="muted">Run a query to see results here</span>
        )}
      </div>
    );
  }

  const sets = result.results;
  const idx = Math.min(selected, Math.max(0, sets.length - 1));
  const current = sets[idx];

  return (
    <div className="results">
      {(sets.length > 1 || result.error) && (
        <div className="result-tabs">
          {sets.map((r, i) => (
            <button key={i} className={`result-tab ${i === idx ? "active" : ""}`} onClick={() => setSelected(i)}>
              {r.columns.length ? <Table size={12} /> : <CircleCheck size={12} />}
              {r.columns.length ? `Result ${i + 1}` : `${r.rowsAffected} affected`}
            </button>
          ))}
        </div>
      )}
      {result.error && run?.cancelled ? (
        <div className="info-banner">
          <CircleStop size={15} /> Query cancelled
          {sets.length > 0 && ` · ${sets.length} statement${sets.length > 1 ? "s" : ""} finished before`}
        </div>
      ) : (
        result.error && (
          <div className="error-banner">
            <CircleAlert size={15} />
            <pre>{result.error}</pre>
          </div>
        )
      )}
      {current && current.columns.length > 0 && <ResultGrid key={idx} result={current} running={run?.running ?? false} />}
      {current && current.columns.length === 0 && !result.error && (
        <div className="results-empty">
          <CircleCheck size={18} className="ok" />
          <span>
            {current.rowsAffected} row{current.rowsAffected === 1 ? "" : "s"} affected · {fmtMs(current.elapsedMs)}
          </span>
        </div>
      )}
      {sets.length === 0 && !result.error && (
        <div className="results-empty">
          <CircleCheck size={18} className="ok" /> Done · {fmtMs(result.elapsedMs)}
        </div>
      )}
    </div>
  );
}

export function fmtMs(ms: number) {
  return ms < 1 ? `${(ms * 1000).toFixed(0)} µs` : ms < 1000 ? `${ms.toFixed(1)} ms` : `${(ms / 1000).toFixed(2)} s`;
}
