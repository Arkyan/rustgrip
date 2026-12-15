import { useState } from "react";
import { CircleAlert, CircleCheck, CircleStop, LoaderCircle, Table } from "lucide-react";
import type { RunState } from "../App";
import { ResultGrid } from "./ResultGrid";
import { locale, t, tn } from "../i18n";

export function ResultsPanel({ run }: { run?: RunState }) {
  const [selected, setSelected] = useState(0);
  const result = run?.result;

  if (!result) {
    return (
      <div className="results-empty">
        {run?.running ? (
          <>
            <LoaderCircle size={18} className="spin" /> {t("Running…")}
          </>
        ) : (
          <span className="muted">{t("Run a query to see results here")}</span>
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
              {r.columns.length ? t("Result {n}", { n: i + 1 }) : t("{n} affected", { n: r.rowsAffected })}
            </button>
          ))}
        </div>
      )}
      {result.error && run?.cancelled ? (
        <div className="info-banner">
          <CircleStop size={15} /> {t("Query cancelled")}
          {sets.length > 0 && ` · ${tn(sets.length, "{n} statement finished before", "{n} statements finished before")}`}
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
            {tn(current.rowsAffected, "{n} row affected", "{n} rows affected")} · {fmtMs(current.elapsedMs)}
          </span>
        </div>
      )}
      {sets.length === 0 && !result.error && (
        <div className="results-empty">
          <CircleCheck size={18} className="ok" /> {t("Done")} · {fmtMs(result.elapsedMs)}
        </div>
      )}
    </div>
  );
}

export function fmtMs(ms: number) {
  // Fixed decimals with the locale's separator (no grouping, as with toFixed).
  const num = (v: number, d: number) => v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false });
  return ms < 1 ? `${num(ms * 1000, 0)} µs` : ms < 1000 ? `${num(ms, 1)} ms` : `${num(ms / 1000, 2)} s`;
}
