/** The Rustgrip mark: the G grips the R (its bar is the R's leg). Same drawing as the
 *  app icon (src-tauri/icons/icon.svg), in the UI's colors: orange on the dark interface,
 *  or on a tile with `tile` (dark or light, with the theme). */
export function Logo({ size = 18, tile = false }: { size?: number; tile?: boolean }) {
  // Thin strokes vanish at small sizes.
  const stroke = size <= 20 ? 5.6 : size <= 40 ? 5 : 4.5;
  return (
    <svg width={size} height={size} viewBox={tile ? "0 0 64 64" : "8 8 48 48"} role="img" aria-label="Rustgrip" className="logo">
      {tile && <rect x="2" y="2" width="60" height="60" rx="14" fill="var(--logo-tile)" stroke="var(--logo-tile-line)" strokeWidth="1.5" />}
      <g fill="none" stroke="var(--accent)" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round">
        <path d="M46 18A20 20 0 1 0 49.3 42H38" />
        <path d="M24 42V22h8a6 6 0 0 1 0 12h-8M32 34l6 8" />
      </g>
    </svg>
  );
}
