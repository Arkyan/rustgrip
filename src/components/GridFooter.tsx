import { useEffect, useState } from "react";
import { LoaderCircle, Sigma } from "lucide-react";
import type { Cell } from "../api";
import { Aggregator, type Aggregates } from "../gridAggregate";
import { t, tn } from "../i18n";

/** Cells looked at per slice: a whole column of a big result is added up between frames. */
const SLICE = 150_000;

/** Aggregates of the selected cells, computed in slices (and again after a pause when the
 *  selection keeps changing), so a big selection never blocks the grid. */
export function useAggregates(rows: number[] | null, cols: number[], cell: (row: number, col: number) => Cell, types: string[]): { agg: Aggregates | null; busy: boolean } {
  const [state, setState] = useState<{ agg: Aggregates | null; busy: boolean }>({ agg: null, busy: false });
  useEffect(() => {
    if (!rows || rows.length * cols.length < 2) {
      setState({ agg: null, busy: false });
      return;
    }
    let stop = false;
    let timer = 0;
    const a = new Aggregator();
    const per = Math.max(1, Math.floor(SLICE / cols.length));
    let i = 0;
    const step = () => {
      if (stop) return;
      const end = Math.min(rows.length, i + per);
      for (; i < end; i++) {
        const r = rows[i];
        for (let k = 0; k < cols.length; k++) a.add(cell(r, cols[k]), types[k]);
      }
      if (i < rows.length) timer = window.setTimeout(step, 0);
      else setState({ agg: a.result(), busy: false });
    };
    const big = rows.length * cols.length > SLICE;
    if (big) setState((s) => ({ agg: s.agg, busy: true }));
    timer = window.setTimeout(step, big ? 60 : 0);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // `cell` and `types` change with the rows and edits, which are in the deps through `rows`'s owner.
  }, [rows, cols, cell, types]);
  return state;
}

interface Props {
  agg: Aggregates | null;
  busy: boolean;
  /** The result has more rows than loaded. */
  partial: boolean;
  onCopy: (text: string, what: string) => void;
}

/** Under the grid while several cells are selected: count, NULLs, sum, average, min, max. */
export function GridFooter({ agg, busy, partial, onCopy }: Props) {
  if (!agg && !busy) return null;
  const item = (label: string, value: string | null) =>
    value !== null && (
      <button className="agg" onClick={() => onCopy(value, label)} title={t("Copy {what}: {value}", { what: label, value })}>
        <span className="agg-label">{label}</span> <span className="agg-value">{value}</span>
      </button>
    );
  return (
    <div className="grid-foot" role="status">
      <Sigma size={13} className="muted" />
      {agg && (
        <>
          {item(t("Count"), String(agg.cells))}
          {agg.nulls > 0 && item("NULL", String(agg.nulls))}
          {agg.numbers > 0 && agg.numbers < agg.cells - agg.nulls && <span className="muted small">{tn(agg.numbers, "{n} number", "{n} numbers")}</span>}
          {item(t("Sum"), agg.sum)}
          {item(t("Avg"), agg.avg)}
          {item(t("Min"), agg.min)}
          {item(t("Max"), agg.max)}
        </>
      )}
      {busy && <LoaderCircle size={12} className="spin muted" />}
      {partial && <span className="muted small agg-note">{t("over loaded rows")}</span>}
    </div>
  );
}
