import { useEffect, useState } from "react";
import { FileUp, LoaderCircle, X } from "lucide-react";
import { api, errorMessage, type ColumnInfo, type CsvPreview } from "../api";
import { schema } from "../schema";
import { registerImportHost, type ImportTarget } from "../transfer";
import { toast } from "./Toasts";

const DELIMITERS: [string, string][] = [
  [",", "Comma ,"],
  [";", "Semicolon ;"],
  ["\t", "Tab"],
  ["|", "Pipe |"],
];

/** Mounted once; `importCsv(target)` from transfer.ts opens it. */
export function ImportHost() {
  const [target, setTarget] = useState<ImportTarget | null>(null);
  useEffect(() => {
    registerImportHost(setTarget);
    return () => {
      registerImportHost(null);
    };
  }, []);
  return target ? <ImportDialog target={target} onClose={() => setTarget(null)} /> : null;
}

function ImportDialog({ target, onClose }: { target: ImportTarget; onClose: () => void }) {
  const { connId, namespace, table } = target;
  const [path, setPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [cols, setCols] = useState<ColumnInfo[]>([]);
  const [header, setHeader] = useState(true);
  const [emptyAsNull, setEmptyAsNull] = useState(true);
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [busy, setBusy] = useState(false);

  // Pick the file right away; cancelling the picker closes the dialog.
  useEffect(() => {
    (async () => {
      let picked: string | null;
      try {
        picked = await api.pickFile({ save: false, filters: [{ name: "CSV", extensions: ["csv", "tsv", "txt"] }] });
      } catch (e) {
        toast.error(errorMessage(e));
        return onClose();
      }
      if (!picked) return onClose();
      setPath(picked);
      try {
        const [p, c] = await Promise.all([api.previewCsv(picked, null), schema.columns(connId, namespace, table)]);
        setCols(c);
        applyPreview(p, c);
      } catch (e) {
        toast.error(errorMessage(e));
        onClose();
      }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Auto-map by header name (case-insensitive), else by position. */
  const applyPreview = (p: CsvPreview, c: ColumnInfo[]) => {
    setPreview(p);
    const first = p.rows[0] ?? [];
    const byName = new Map(c.map((x) => [x.name.toLowerCase(), x.name]));
    const looksLikeHeader = first.some((v) => byName.has(v.trim().toLowerCase()));
    setHeader(looksLikeHeader);
    setMapping(first.map((v, i) => (looksLikeHeader ? (byName.get(v.trim().toLowerCase()) ?? null) : (c[i]?.name ?? null))));
  };

  const changeDelimiter = async (d: string) => {
    if (!path) return;
    try {
      applyPreview(await api.previewCsv(path, d), cols);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const run = async () => {
    if (!path || !preview) return;
    setBusy(true);
    try {
      const n = await api.importCsv(connId, { namespace, table, path, delimiter: preview.delimiter, header, mapping, emptyAsNull });
      toast.success(`Imported ${n.toLocaleString()} row${n === 1 ? "" : "s"} into ${table}`);
      // Views showing this table reload on invalidation.
      schema.invalidate(connId, namespace, table);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (!preview)
    return path ? (
      <div className="modal-backdrop">
        <div className="results-empty">
          <LoaderCircle size={18} className="spin" /> Reading file…
        </div>
      </div>
    ) : null;

  const width = Math.max(...preview.rows.map((r) => r.length), 0);
  const body = preview.rows.slice(header ? 1 : 0, (header ? 1 : 0) + 6);
  const mapped = mapping.filter(Boolean).length;
  const dupes = mapping.filter((m, i) => m && mapping.indexOf(m) !== i);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal import-dialog">
        <div className="modal-head">
          <h2>
            <FileUp size={15} className="accent" /> Import into <span className="mono">{table}</span>
          </h2>
          <button className="icon-btn" onClick={onClose} disabled={busy}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="import-opts">
            <span className="mono small muted ellipsis" title={path ?? ""}>
              {path?.split(/[\\/]/).pop()}
            </span>
            <div className="grow" />
            <select className="select" value={preview.delimiter} onChange={(e) => changeDelimiter(e.target.value)}>
              {DELIMITERS.map(([d, label]) => (
                <option key={label} value={d}>
                  {label}
                </option>
              ))}
            </select>
            <label className="check small">
              <input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> First row is a header
            </label>
            <label className="check small">
              <input type="checkbox" checked={emptyAsNull} onChange={(e) => setEmptyAsNull(e.target.checked)} /> Empty = NULL
            </label>
          </div>
          <div className="import-table-wrap">
            <table className="import-table">
              <thead>
                <tr>
                  {Array.from({ length: width }, (_, i) => (
                    <th key={i}>
                      <div className="muted small">{header ? preview.rows[0]?.[i] : `Column ${i + 1}`}</div>
                      <select
                        className={`select ${mapping[i] ? "" : "skip"}`}
                        value={mapping[i] ?? ""}
                        onChange={(e) => setMapping((m) => Object.assign([...m], { [i]: e.target.value || null }))}
                      >
                        <option value="">— skip —</option>
                        {cols.map((c) => (
                          <option key={c.name} value={c.name}>
                            → {c.name}
                          </option>
                        ))}
                      </select>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {body.map((r, ri) => (
                  <tr key={ri}>
                    {Array.from({ length: width }, (_, i) => (
                      <td key={i} className={mapping[i] ? "" : "skip"}>
                        {r[i] === "" || r[i] === undefined ? <span className="muted">{emptyAsNull ? "NULL" : "''"}</span> : r[i]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {dupes.length > 0 && <div className="warn-line">Column {dupes[0]} is mapped twice.</div>}
          <p className="hint small">All rows are inserted in one transaction: if one fails, nothing is imported.</p>
        </div>
        <div className="modal-foot">
          <span className="small muted">
            {mapped} of {width} columns mapped
          </span>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={run} disabled={busy || !mapped || dupes.length > 0}>
            {busy && <LoaderCircle size={13} className="spin" />} Import
          </button>
        </div>
      </div>
    </div>
  );
}
