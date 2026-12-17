import { useEffect, useState } from "react";
import { TriangleAlert, X } from "lucide-react";
import { t } from "../i18n";

/** Promise-based confirm / prompt dialogs in the app's style (instead of window.confirm). */
type Request =
  | { kind: "confirm"; title: string; message: React.ReactNode; confirmLabel: string; danger: boolean; requireText?: string; resolve: (ok: boolean) => void }
  | { kind: "prompt"; title: string; label: string; initial: string; confirmLabel: string; resolve: (v: string | null) => void }
  | { kind: "choice"; title: string; message: React.ReactNode; choices: Choice[]; resolve: (id: string | null) => void };

/** A button of `choiceDialog`: `primary` is the default (Enter), `danger` is red. */
export interface Choice {
  id: string;
  label: string;
  style?: "primary" | "danger";
}

let push: ((r: Request) => void) | null = null;

export function confirmDialog(opts: { title: string; message: React.ReactNode; confirmLabel?: string; danger?: boolean; requireText?: string }) {
  return new Promise<boolean>((resolve) => {
    if (!push) return resolve(false);
    push({ kind: "confirm", confirmLabel: opts.confirmLabel ?? t("OK"), danger: opts.danger ?? false, ...opts, resolve });
  });
}

export function promptDialog(opts: { title: string; label: string; initial?: string; confirmLabel?: string }) {
  return new Promise<string | null>((resolve) => {
    if (!push) return resolve(null);
    push({ kind: "prompt", initial: opts.initial ?? "", confirmLabel: opts.confirmLabel ?? t("OK"), ...opts, resolve });
  });
}

/** A dialog with several answers besides Cancel: resolves to the chosen id, or null (Cancel, Escape). */
export function choiceDialog(opts: { title: string; message: React.ReactNode; choices: Choice[] }) {
  return new Promise<string | null>((resolve) => {
    if (!push) return resolve(null);
    push({ kind: "choice", ...opts, resolve });
  });
}

export function DialogHost() {
  const [req, setReq] = useState<Request | null>(null);
  const [text, setText] = useState("");

  useEffect(() => {
    push = (r) => {
      setText(r.kind === "prompt" ? r.initial : "");
      setReq(r);
    };
    return () => {
      push = null;
    };
  }, []);

  if (!req) return null;

  const close = (ok: boolean, choice?: string) => {
    setReq(null);
    if (req.kind === "confirm") req.resolve(ok);
    else if (req.kind === "choice") req.resolve(ok ? (choice ?? req.choices.find((c) => c.style === "primary")?.id ?? null) : null);
    else req.resolve(ok && text.trim() ? text.trim() : null);
  };
  const blocked = req.kind === "confirm" ? !!req.requireText && text !== req.requireText : req.kind === "prompt" && !text.trim();
  const [typeBefore, typeAfter] = t("Type {text} to confirm").split("{text}");

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close(false)}>
      <div
        className="modal small-modal"
        onKeyDown={(e) => {
          if (e.key === "Escape") close(false);
          // A choice is made with its button (Enter on the focused one).
          if (e.key === "Enter" && !blocked && req.kind !== "choice") close(true);
        }}
      >
        <div className="modal-head">
          <h2>
            {req.kind === "confirm" && req.danger && <TriangleAlert size={15} className="err" />} {req.title}
          </h2>
          <button className="icon-btn" onClick={() => close(false)} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          {req.kind === "choice" ? (
            <div className="dialog-message">{req.message}</div>
          ) : req.kind === "confirm" ? (
            <>
              <div className="dialog-message">{req.message}</div>
              {req.requireText && (
                <label className="dialog-label">
                  {typeBefore}
                  <b className="mono">{req.requireText}</b>
                  {typeAfter}
                  <input className="text-input wide-input" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
                </label>
              )}
            </>
          ) : (
            <label className="dialog-label">
              {req.label}
              <input
                className="text-input wide-input"
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                onFocus={(e) => e.target.select()}
              />
            </label>
          )}
        </div>
        <div className="modal-foot">
          <div className="grow" />
          <button className="btn btn-ghost" onClick={() => close(false)}>
            {t("Cancel")}
          </button>
          {req.kind === "choice" ? (
            req.choices.map((c) => (
              <button
                key={c.id}
                className={`btn ${c.style === "danger" ? "btn-danger" : c.style === "primary" ? "btn-primary" : ""}`}
                autoFocus={c.style === "primary"}
                onClick={() => close(true, c.id)}
              >
                {c.label}
              </button>
            ))
          ) : (
            <button
              className={`btn ${req.kind === "confirm" && req.danger ? "btn-danger" : "btn-primary"}`}
              disabled={blocked}
              autoFocus={req.kind === "confirm" && !req.requireText}
              onClick={() => close(true)}
            >
              {req.confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
