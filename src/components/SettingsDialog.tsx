import { useEffect, useMemo, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { Flag } from "./Flag";
import { t, LANGS, setLang, useLang, type Lang } from "../i18n";
import { THEMES, getThemePref, onThemeChange, setThemePref } from "../theme";
import { ACCENTS, DENSITIES, MONO_SIZES, RADII, ZOOMS, accentColors, installedMonoFonts, resetAppearance, setAppearance, useAppearance } from "../appearance";

/** Settings: theme, language and appearance. Every change applies at once and is saved. */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const look = useAppearance();
  const lang = useLang();
  const themePref = useSyncExternalStore(onThemeChange, getThemePref);
  // The dialog takes the focus (it opens from a shortcut, often while typing in an editor), keeps
  // Tab inside, and gives the focus back when it closes.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    return () => before?.focus();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Tab" && box.current) {
      const items = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), select:not(:disabled), input:not(:disabled)")];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === box.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const fonts = useMemo(() => {
    const list = installedMonoFonts();
    return list.includes(look.monoFont) ? list : [look.monoFont, ...list];
  }, [look.monoFont]);

  const seg = <T extends string>(items: { id: T; label: string }[], value: T, pick: (v: T) => void) => (
    <div className="segmented">
      {items.map((x) => (
        <button key={x.id} type="button" className={value === x.id ? "on" : ""} onClick={() => pick(x.id)}>
          {t(x.label)}
        </button>
      ))}
    </div>
  );

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className="modal settings-dialog" role="dialog" aria-modal="true" aria-label={t("Settings")} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="modal-head">
          <h2>{t("Settings")}</h2>
          <button className="icon-btn" onClick={onClose} title={t("Close")} aria-label={t("Close")}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body settings">
          <h3>{t("Interface")}</h3>
          <div className="settings-grid">
            <span>{t("Theme")}</span>
            {seg(THEMES, themePref, setThemePref)}

            <label htmlFor="settings-lang">{t("Language")}</label>
            <div className="settings-lang">
              <Flag lang={lang} size={21} />
              <select id="settings-lang" className="select" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
                {LANGS.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <span>{t("Accent color")}</span>
            <div className="settings-swatches" role="radiogroup" aria-label={t("Accent color")}>
              {ACCENTS.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={look.accent === a.id}
                  className={`swatch ${look.accent === a.id ? "on" : ""}`}
                  style={{ background: accentColors({ ...look, accent: a.id }).accent }}
                  title={t(a.label)}
                  aria-label={t(a.label)}
                  onClick={() => setAppearance({ accent: a.id })}
                />
              ))}
            </div>

            <span>{t("Corners")}</span>
            {seg(RADII, look.radius, (radius) => setAppearance({ radius }))}

            <span>{t("Density")}</span>
            {seg(DENSITIES, look.density, (density) => setAppearance({ density }))}

            <label htmlFor="settings-zoom">{t("Interface size")}</label>
            <select id="settings-zoom" className="select" value={look.zoom} onChange={(e) => setAppearance({ zoom: Number(e.target.value) })}>
              {ZOOMS.map((z) => (
                <option key={z} value={z}>
                  {Math.round(z * 100)} %
                </option>
              ))}
            </select>
          </div>

          <h3>{t("Editor and grid")}</h3>
          <div className="settings-grid">
            <label htmlFor="settings-font">{t("Font")}</label>
            <select id="settings-font" className="select" value={look.monoFont} onChange={(e) => setAppearance({ monoFont: e.target.value })}>
              {fonts.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>

            <label htmlFor="settings-size">{t("Font size")}</label>
            <select id="settings-size" className="select" value={look.monoSize} onChange={(e) => setAppearance({ monoSize: Number(e.target.value) })}>
              {MONO_SIZES.map((s) => (
                <option key={s} value={s}>
                  {s} px
                </option>
              ))}
            </select>
          </div>
          <pre className="settings-preview" aria-hidden>
            {"SELECT id, email, created_at\n  FROM users\n WHERE score > 10.5  -- 0O 1lI {}[]"}
          </pre>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={resetAppearance} title={t("Accent, corners, density, size and font back to their defaults")}>
            {t("Reset appearance")}
          </button>
          <span className="grow" />
          <button className="btn btn-primary" onClick={onClose}>
            {t("Done")}
          </button>
        </div>
      </div>
    </div>
  );
}
