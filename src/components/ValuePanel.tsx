import { useMemo } from "react";
import { Braces, ClipboardCopy, PanelRightClose, Pencil } from "lucide-react";
import type { Cell } from "../api";
import { jsonTokens, preview } from "../cellPreview";
import { t, tn } from "../i18n";

/** Characters shown; the editor (Shift+Enter) has the rest. */
const MAX_SHOWN = 100_000;

interface Props {
  column: { name: string; typeName: string } | null;
  value: Cell;
  isDefault: boolean;
  editable: boolean;
  onOpen: () => void;
  onCopy: (text: string) => void;
  onClose: () => void;
}

/** Beside the result grid: the selected cell's whole value, read-only (JSON indented and
 *  coloured, long text wrapped). Editing stays in the grid and its editor. */
export function ValuePanel({ column, value, isDefault, editable, onOpen, onCopy, onClose }: Props) {
  const p = useMemo(() => (column && !isDefault ? preview(value) : null), [column, value, isDefault]);
  const shown = p && p.text.length > MAX_SHOWN ? p.text.slice(0, MAX_SHOWN) : p?.text;
  const tokens = useMemo(() => (p?.json && shown ? jsonTokens(shown) : null), [p, shown]);
  return (
    <aside className="value-panel" aria-label={t("Value panel")}>
      <div className="vp-head">
        {column ? (
          <>
            <span className="vp-name" title={column.name}>
              {column.name}
            </span>
            {column.typeName && <span className="vp-type">{column.typeName.toLowerCase()}</span>}
          </>
        ) : (
          <span className="vp-name muted">{t("Value")}</span>
        )}
        <span className="grow" />
        <button className="icon-btn" onClick={onClose} title={t("Close the value panel")} aria-label={t("Close the value panel")}>
          <PanelRightClose size={14} />
        </button>
      </div>
      <div className="vp-body">
        {!column ? (
          <div className="vp-empty muted">{t("Select a cell to see its value here")}</div>
        ) : isDefault ? (
          <div className="vp-empty muted">DEFAULT</div>
        ) : !p ? (
          <div className="vp-empty vp-null">NULL</div>
        ) : (
          <pre className="vp-text">
            {tokens ? tokens.map((tk, i) => (tk.kind ? <span key={i} className={`vp-${tk.kind}`}>{tk.text}</span> : tk.text)) : shown}
            {p.text.length > MAX_SHOWN && <span className="vp-more">{"\n"}… {t("Open the editor to see the rest")}</span>}
          </pre>
        )}
      </div>
      {column && p && (
        <div className="vp-foot">
          {p.json && (
            <span className="vp-badge" title={t("Shown indented")}>
              <Braces size={11} /> JSON
            </span>
          )}
          <span className="muted">
            {tn(p.length, "{n} character", "{n} characters")}
            {p.lines > 1 && ` · ${tn(p.lines, "{n} line", "{n} lines")}`}
          </span>
          <span className="grow" />
          <button className="icon-btn" onClick={() => onCopy(String(value))} title={t("Copy value")} aria-label={t("Copy value")}>
            <ClipboardCopy size={13} />
          </button>
          <button className="btn btn-ghost vp-open" onClick={onOpen} title={`${editable ? t("Open in editor") : t("View value")} (Shift+Enter)`}>
            {editable ? <Pencil size={13} /> : <Braces size={13} />} {editable ? t("Open in editor") : t("View value")}
          </button>
        </div>
      )}
    </aside>
  );
}
