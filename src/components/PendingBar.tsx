import { useEffect, useRef } from "react";
import { LoaderCircle, RotateCcw, Save } from "lucide-react";
import { t } from "../i18n";

/** "3 pending · Revert · Submit", shown while a grid has unsaved changes (table tabs, console results). */
export function PendingBar({ count, saving, onRevert, onSubmit }: { count: number; saving: boolean; onRevert: () => void; onSubmit: () => void }) {
  if (count <= 0) return null;
  return (
    <>
      <span className="pending">{t("{n} pending", { n: count })}</span>
      <button className="btn btn-ghost" onClick={onRevert} disabled={saving}>
        <RotateCcw size={13} /> {t("Revert")}
      </button>
      <button className="btn btn-primary" onClick={onSubmit} disabled={saving} title="Ctrl+S">
        {saving ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />} {t("Submit")}
      </button>
    </>
  );
}

/** Ctrl+S runs the latest `submit` while mounted. */
export function useSaveShortcut(submit: () => void) {
  const ref = useRef(submit);
  ref.current = submit;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        ref.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
