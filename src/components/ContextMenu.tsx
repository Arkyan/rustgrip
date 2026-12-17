import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, ClipboardCopy, ClipboardPaste, Scissors, TextSelect } from "lucide-react";
import { t } from "../i18n";

export type MenuItem =
  | {
      label: string;
      hint?: string;
      icon?: ReactNode;
      danger?: boolean;
      disabled?: boolean;
      /** The current choice of a list (a check mark on the right). */
      checked?: boolean;
      run: () => void;
    }
  | "-";

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

let show: ((m: MenuState | null) => void) | null = null;

/** Opens the app's context menu at the pointer. Falsy entries are skipped, so
 *  items can be written as `cond && {...}`; separators collapse when redundant. */
export function openMenu(e: { clientX: number; clientY: number; preventDefault: () => void }, items: (MenuItem | false | null | undefined)[]) {
  e.preventDefault();
  const clean: MenuItem[] = [];
  for (const it of items) {
    if (!it) continue;
    if (it === "-" && (clean.length === 0 || clean[clean.length - 1] === "-")) continue;
    clean.push(it);
  }
  while (clean[clean.length - 1] === "-") clean.pop();
  if (clean.length) show?.({ x: e.clientX, y: e.clientY, items: clean });
}

const isTextField = (el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement =>
  (el instanceof HTMLInputElement && /^(text|search|email|url|tel|password|number|)$/.test(el.type)) ||
  (el instanceof HTMLTextAreaElement && !el.closest(".monaco-editor"));

/** Cut / Copy / Paste / Select all for plain inputs (Monaco has its own menu). */
function textFieldItems(el: HTMLInputElement | HTMLTextAreaElement): MenuItem[] {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? 0;
  const selected = el.value.slice(start, end);
  const writable = !el.readOnly && !el.disabled;
  const isPassword = el instanceof HTMLInputElement && el.type === "password";
  const restore = () => {
    el.focus();
    el.setSelectionRange(start, end);
  };
  return [
    {
      label: t("Cut"),
      hint: "Ctrl+X",
      icon: <Scissors size={13} />,
      disabled: !selected || !writable || isPassword,
      run: async () => {
        await navigator.clipboard.writeText(selected);
        restore();
        document.execCommand("delete");
      },
    },
    {
      label: t("Copy"),
      hint: "Ctrl+C",
      icon: <ClipboardCopy size={13} />,
      disabled: !selected || isPassword,
      run: () => navigator.clipboard.writeText(selected),
    },
    {
      label: t("Paste"),
      hint: "Ctrl+V",
      icon: <ClipboardPaste size={13} />,
      disabled: !writable,
      run: async () => {
        const text = await navigator.clipboard.readText().catch(() => "");
        restore();
        // insertText keeps the native undo stack and fires React's onChange.
        if (text) document.execCommand("insertText", false, text);
      },
    },
    "-",
    { label: t("Select all"), hint: "Ctrl+A", icon: <TextSelect size={13} />, disabled: !el.value, run: () => el.select() },
  ];
}

/** Browser shortcuts that make no sense in a desktop app (reload, print, view source, devtools). */
function isBrowserShortcut(e: KeyboardEvent): boolean {
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === "F5" || e.key === "F7" || e.key === "F12") return true;
  if (mod && (k === "r" || k === "p" || k === "u")) return true;
  if (mod && e.shiftKey && (k === "i" || k === "j" || k === "c")) return true;
  return false;
}

/** Renders the menu; mounted once at the app root. Also replaces the WebView's native menu. */
export function ContextMenuHost() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [active, setActive] = useState(-1);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });

  useEffect(() => {
    show = (m) => {
      setMenu(m);
      setActive(-1);
    };
    return () => {
      show = null;
    };
  }, []);

  // Native menu off: text fields get our edit menu, everything else that didn't open its own menu gets nothing.
  useEffect(() => {
    const onContext = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      if (import.meta.env.DEV && e.shiftKey) return; // Shift+right-click keeps "Inspect" while developing
      if (isTextField(e.target)) openMenu(e, textFieldItems(e.target));
      else e.preventDefault();
    };
    // Mouse back/forward buttons and Alt+arrows would navigate the WebView away from the app.
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !(e.target as HTMLElement)?.closest?.(".monaco-editor, input, textarea"))
        e.preventDefault();
      if (e.key === "BrowserBack" || e.key === "BrowserForward") e.preventDefault();
      if (import.meta.env.PROD && isBrowserShortcut(e)) e.preventDefault();
    };
    document.addEventListener("contextmenu", onContext);
    window.addEventListener("mouseup", onMouse, true);
    window.addEventListener("mousedown", onMouse, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("contextmenu", onContext);
      window.removeEventListener("mouseup", onMouse, true);
      window.removeEventListener("mousedown", onMouse, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    if (!menu || !box.current) return;
    const r = box.current.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(menu.x, window.innerWidth - r.width - 4)),
      y: Math.max(4, menu.y + r.height > window.innerHeight - 4 ? menu.y - r.height : menu.y),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const runnable = menu.items.map((it, i) => (it !== "-" && !it.disabled ? i : -1)).filter((i) => i >= 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const cur = runnable.indexOf(active);
        const next = e.key === "ArrowDown" ? runnable[(cur + 1) % runnable.length] : runnable[(cur - 1 + runnable.length) % runnable.length];
        setActive(next ?? -1);
      } else if (e.key === "Enter" && active >= 0) {
        e.preventDefault();
        const it = menu.items[active];
        close();
        if (it !== "-") it.run();
      } else return;
      e.stopPropagation();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("wheel", close, { capture: true, passive: true });
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("wheel", close, { capture: true });
    };
  }, [menu, active]);

  if (!menu) return null;
  return (
    <div
      ref={box}
      className="ctx-menu"
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      // Keep focus where it was (e.g. a text field we're about to paste into).
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((it, i) =>
        it === "-" ? (
          <div key={i} className="ctx-sep" />
        ) : (
          <button
            key={i}
            role={it.checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={it.checked}
            className={`ctx-item ${it.danger ? "danger" : ""} ${i === active ? "active" : ""}`}
            disabled={it.disabled}
            onMouseEnter={() => setActive(i)}
            onClick={() => {
              setMenu(null);
              it.run();
            }}
          >
            <span className="ctx-icon">{it.icon}</span>
            <span className="ctx-label">{it.label}</span>
            {it.hint && <kbd>{it.hint}</kbd>}
            {it.checked && <Check size={13} className="ctx-check" aria-label="✓" />}
          </button>
        ),
      )}
    </div>
  );
}
