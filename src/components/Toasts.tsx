import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { t as tr } from "../i18n";

interface Toast {
  id: number;
  kind: "error" | "success" | "info";
  text: string;
}

type Listener = (t: Toast) => void;
const listeners = new Set<Listener>();
let seq = 0;

function push(kind: Toast["kind"], text: string) {
  const t = { id: ++seq, kind, text };
  listeners.forEach((l) => l(t));
}

export const toast = {
  error: (text: string) => push("error", text),
  success: (text: string) => push("success", text),
  info: (text: string) => push("info", text),
};

export function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);

  useEffect(() => {
    const l: Listener = (t) => {
      setItems((s) => [...s.slice(-3), t]);
      setTimeout(() => setItems((s) => s.filter((x) => x.id !== t.id)), t.kind === "error" ? 8000 : 3500);
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);

  return (
    <div className="toasts">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <span>{t.text}</span>
          <button className="icon-btn" onClick={() => setItems((s) => s.filter((x) => x.id !== t.id))} title={tr("Close")} aria-label={tr("Close")}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
