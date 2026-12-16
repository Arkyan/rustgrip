import { useEffect, useRef, useState } from "react";
import { Braces, X } from "lucide-react";
import { t } from "../i18n";
import "./sqlEditorTools.css";

/** The query parameters dialog: one field per parameter (`:id`, `?1`, `$1`...), typed as text,
 *  with a NULL switch. Values are remembered per parameter for the session. */

export type ParamValues = Record<string, string | null>;

interface Request {
  keys: string[];
  /** The SQL, for context (first lines). */
  sql: string;
  confirmLabel: string;
  resolve: (v: ParamValues | null) => void;
}

/** Last values entered, by parameter. */
const remembered = new Map<string, { text: string; isNull: boolean }>();

let push: ((r: Request) => void) | null = null;

export function askParams(keys: string[], sql: string, confirmLabel: string): Promise<ParamValues | null> {
  return new Promise((resolve) => {
    if (!push) return resolve(null);
    push({ keys, sql, confirmLabel, resolve });
  });
}

const preview = (sql: string) => {
  const lines = sql.trim().split("\n");
  const head = lines.slice(0, 4).join("\n");
  return lines.length > 4 || head.length > 400 ? `${head.slice(0, 400)}…` : head;
};

export function ParamsHost() {
  const [req, setReq] = useState<Request | null>(null);
  const [rows, setRows] = useState<{ key: string; text: string; isNull: boolean }[]>([]);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => {
    push = (r) => {
      setRows(r.keys.map((key) => ({ key, text: remembered.get(key)?.text ?? "", isNull: remembered.get(key)?.isNull ?? false })));
      setReq(r);
    };
    return () => {
      push = null;
    };
  }, []);

  useEffect(() => {
    if (req) setTimeout(() => first.current?.select(), 0);
  }, [req]);

  if (!req) return null;

  const close = (ok: boolean) => {
    setReq(null);
    if (!ok) return req.resolve(null);
    const out: ParamValues = {};
    for (const r of rows) {
      remembered.set(r.key, { text: r.text, isNull: r.isNull });
      out[r.key] = r.isNull ? null : r.text;
    }
    req.resolve(out);
  };
  const update = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
      <div
        className="modal small-modal params-modal"
        role="dialog"
        aria-label={t("Query parameters")}
        onKeyDown={(e) => {
          if (e.key === "Escape") close(false);
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            close(true);
          }
        }}
      >
        <div className="modal-head">
          <h2>
            <Braces size={15} className="accent" /> {t("Query parameters")}
          </h2>
          <button className="icon-btn" onClick={() => close(false)} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <pre className="params-sql mono">{preview(req.sql)}</pre>
          <div className="params-grid">
            {rows.map((r, i) => (
              <div className="params-row" key={r.key}>
                <label className="params-name mono" htmlFor={`param-${i}`}>
                  {r.key}
                </label>
                <input
                  id={`param-${i}`}
                  ref={i === 0 ? first : undefined}
                  className="text-input mono"
                  value={r.isNull ? "" : r.text}
                  placeholder={r.isNull ? "NULL" : ""}
                  disabled={r.isNull}
                  spellCheck={false}
                  onChange={(e) => update(i, { text: e.target.value })}
                />
                <label className="check params-null" title={t("Send NULL instead of a value")}>
                  <input type="checkbox" checked={r.isNull} onChange={(e) => update(i, { isNull: e.target.checked })} />
                  NULL
                </label>
              </div>
            ))}
          </div>
          <div className="params-hint">{t("Values are sent as text and bound as parameters: the database converts them to the column's type.")}</div>
        </div>
        <div className="modal-foot">
          <div className="grow" />
          <button className="btn btn-ghost" onClick={() => close(false)}>
            {t("Cancel")}
          </button>
          <button className="btn btn-primary" onClick={() => close(true)}>
            {req.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
