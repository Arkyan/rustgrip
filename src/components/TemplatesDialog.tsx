import { useEffect, useState } from "react";
import { Plus, TextCursorInput, Trash2, X } from "lucide-react";
import { t } from "../i18n";
import { commands } from "../history";
import { ABBR, BUILTIN_TEMPLATES, saveUserTemplates, userTemplates, type LiveTemplate } from "../liveTemplates";
import "./sqlEditorTools.css";

/** The live templates editor (command palette → Live templates…): the user's own templates,
 *  edited in place and saved as they change, and the built-in ones (read-only; a template of
 *  yours with the same abbreviation replaces one). */
export function TemplatesHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => commands.on("templates:open", () => setOpen(true)), []);
  return open ? <TemplatesDialog onClose={() => setOpen(false)} /> : null;
}

type Selected = { own: number } | { builtin: number };

function TemplatesDialog({ onClose }: { onClose: () => void }) {
  const [own, setOwn] = useState<LiveTemplate[]>(userTemplates);
  const [sel, setSel] = useState<Selected>(own.length ? { own: 0 } : { builtin: 0 });

  const save = (next: LiveTemplate[]) => {
    setOwn(next);
    // Only valid templates are offered in the editor; the others stay here until fixed.
    saveUserTemplates(next);
  };
  const add = () => {
    let n = 1;
    while (own.some((x) => x.abbr === `tpl${n}`)) n++;
    const next = [...own, { abbr: `tpl${n}`, description: "", body: "SELECT $0" }];
    save(next);
    setSel({ own: next.length - 1 });
  };
  const copy = (b: LiveTemplate) => {
    const next = [...own, { ...b, description: t(b.description) }];
    save(next);
    setSel({ own: next.length - 1 });
  };
  const remove = (i: number) => {
    const next = own.filter((_, j) => j !== i);
    save(next);
    setSel(next.length ? { own: Math.min(i, next.length - 1) } : { builtin: 0 });
  };
  const edit = (i: number, patch: Partial<LiveTemplate>) => save(own.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const current = "own" in sel ? own[sel.own] : BUILTIN_TEMPLATES[sel.builtin];
  const ownIndex = "own" in sel ? sel.own : -1;
  const replaced = (abbr: string) => own.some((x) => x.abbr.toLowerCase() === abbr.toLowerCase());
  const badAbbr = ownIndex >= 0 && current && !ABBR.test(current.abbr);
  const duplicate = ownIndex >= 0 && current && own.some((x, j) => j !== ownIndex && x.abbr.toLowerCase() === current.abbr.toLowerCase());

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal templates-modal" role="dialog" aria-label={t("Live templates")} onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h2>
            <TextCursorInput size={15} className="accent" /> {t("Live templates")}
          </h2>
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="templates-layout">
            <div className="templates-list">
              <div className="templates-group">{t("Yours")}</div>
              {own.map((x, i) => (
                <button key={`o${i}`} className={`templates-item ${ownIndex === i ? "on" : ""}`} onClick={() => setSel({ own: i })}>
                  <span className="mono">{x.abbr || "…"}</span>
                  <span className="desc">{x.description}</span>
                </button>
              ))}
              <button className="btn btn-ghost" onClick={add}>
                <Plus size={14} /> {t("New template")}
              </button>
              <div className="templates-group">{t("Built-in")}</div>
              {BUILTIN_TEMPLATES.map((x, i) => (
                <button
                  key={`b${i}`}
                  className={`templates-item ${"builtin" in sel && sel.builtin === i ? "on" : ""}`}
                  onClick={() => setSel({ builtin: i })}
                  style={replaced(x.abbr) ? { opacity: 0.5 } : undefined}
                  title={replaced(x.abbr) ? t("Replaced by one of yours") : undefined}
                >
                  <span className="mono">{x.abbr}</span>
                  <span className="desc">{t(x.description)}</span>
                </button>
              ))}
            </div>
            {current && (
              <div className="templates-form">
                <label className="dialog-label">
                  {t("Abbreviation")}
                  <input
                    className="text-input"
                    value={current.abbr}
                    readOnly={ownIndex < 0}
                    spellCheck={false}
                    onChange={(e) => edit(ownIndex, { abbr: e.target.value.trim() })}
                  />
                </label>
                {badAbbr && <div className="err">{t("An abbreviation is one word: letters, digits and _")}</div>}
                {duplicate && <div className="err">{t("Another template has this abbreviation")}</div>}
                <label className="dialog-label">
                  {t("Description")}
                  <input
                    className="text-input"
                    value={ownIndex < 0 ? t(current.description) : current.description}
                    readOnly={ownIndex < 0}
                    onChange={(e) => edit(ownIndex, { description: e.target.value })}
                  />
                </label>
                <label className="dialog-label">
                  {t("Template")}
                  <textarea
                    className="templates-body"
                    value={current.body}
                    readOnly={ownIndex < 0}
                    spellCheck={false}
                    onChange={(e) => edit(ownIndex, { body: e.target.value })}
                  />
                </label>
                <div className="templates-help">
                  {t("Type the abbreviation in a console and pick it in the completion list. Tab moves between the placeholders:")} <code>$1</code>,{" "}
                  <code>{"${1:table}"}</code> {t("(with a default),")} <code>$0</code> {t("is where the cursor ends;")} <code>\$</code> {t("writes a $.")}
                </div>
                <div>
                  {ownIndex >= 0 ? (
                    <button className="btn btn-ghost" onClick={() => remove(ownIndex)}>
                      <Trash2 size={14} /> {t("Delete")}
                    </button>
                  ) : (
                    <button className="btn btn-ghost" onClick={() => copy(current)}>
                      <Plus size={14} /> {t("Copy to my templates")}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="modal-foot">
          <div className="grow" />
          <button className="btn btn-primary" onClick={onClose}>
            {t("Done")}
          </button>
        </div>
      </div>
    </div>
  );
}
