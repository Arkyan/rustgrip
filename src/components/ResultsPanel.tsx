import { useEffect, useMemo, useState } from "react";
import { ChevronsDown, CircleAlert, CircleCheck, CircleStop, ListEnd, LoaderCircle, Table } from "lucide-react";
import type { RunState } from "../App";
import type { StatementResult } from "../api";
import type { Paging } from "../paging";
import { ResultGrid } from "./ResultGrid";
import { EditableResult, type ConsoleEditing } from "./ResultEditing";
import { PlanView } from "./PlanView";
import { statementsOf } from "../resultEdit";
import { locale, t, tn } from "../i18n";

interface Props {
  run?: RunState;
  paging?: Paging;
  /** Console results can be edited in place when they come from one table. */
  editing?: ConsoleEditing;
  /** Explain the same statement again, with or without ANALYZE. */
  onExplainAgain?: (analyze: boolean) => void;
  canAnalyze?: boolean;
}

export function ResultsPanel({ run, paging, editing, onExplainAgain, canAnalyze }: Props) {
  const [selected, setSelected] = useState(0);
  const result = run?.result;
  const count = result?.results.length ?? 0;
  const statements = useMemo(() => statementsOf(run?.sql, count), [run?.sql, count]);

  if (run?.explain && !run.running) {
    return <PlanView key={`${run.explain.query}\n${run.explain.elapsedMs}`} out={run.explain} onExplainAgain={onExplainAgain} canAnalyze={canAnalyze} />;
  }
  if (!result || (run?.running && run.explaining)) {
    return (
      <div className="results-empty">
        {run?.running ? (
          <>
            <LoaderCircle size={18} className="spin" />{" "}
            {run.explaining ? (run.explaining.analyze ? t("Running the statement for its plan…") : t("Getting the plan…")) : t("Running…")}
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
      {current && current.columns.length > 0 &&
        (editing ? (
          <EditableResult key={idx} result={current} index={idx} statement={statements?.[idx] ?? null} running={run?.running ?? false} editing={editing} />
        ) : (
          <ResultGrid key={idx} result={current} running={run?.running ?? false} />
        ))}
      {current && current.cursor != null && paging && !run?.running && <PagingBar result={current} loading={run?.loading} paging={paging} />}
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

/** Under a result that stopped at the row cap: load the next page, or all the rest. */
function PagingBar({ result, loading, paging }: { result: StatementResult; loading?: "more" | "all"; paging: Paging }) {
  const n = result.rows.length;
  return (
    <div className="paging-bar">
      {loading ? (
        <>
          <LoaderCircle size={13} className="spin" />
          <span>{tn(n, "{n} row loaded, loading more…", "{n} rows loaded, loading more…")}</span>
          {loading === "all" && (
            <button className="btn btn-ghost" onClick={paging.onStop} title={t("Stop after the page being read; the rest stays available")}>
              <CircleStop size={13} /> {t("Stop")}
            </button>
          )}
        </>
      ) : (
        <>
          <span>{tn(n, "{n} row loaded, more available", "{n} rows loaded, more available")}</span>
          <button className="btn btn-ghost" onClick={() => paging.onLoadMore(false)} title={t("Fetch the next rows of this result")}>
            <ChevronsDown size={13} /> {t("Load more")}
          </button>
          <button className="btn btn-ghost" onClick={() => paging.onLoadMore(true)} title={t("Fetch every remaining row, page by page")}>
            <ListEnd size={13} /> {t("Load all")}
          </button>
        </>
      )}
    </div>
  );
}

export function fmtMs(ms: number) {
  // Fixed decimals with the locale's separator (no grouping, as with toFixed).
  const num = (v: number, d: number) => v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false });
  return ms < 1 ? `${num(ms * 1000, 0)} µs` : ms < 1000 ? `${num(ms, 1)} ms` : `${num(ms / 1000, 2)} s`;
}

/** Live "12.3 s" counter while a query runs. */
export function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, []);
  if (!since) return null;
  const s = (now - since) / 1000;
  return <span className="elapsed">{s < 60 ? `${s.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s` : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`}</span>;
}
