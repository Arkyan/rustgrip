import { useId } from "react";
import type { Lang } from "../i18n";

/** A small flag for each language, drawn here: Windows has no flag emoji (it shows the letters).
 *  English is shown with the Union Jack. */
export function Flag({ lang, size = 16 }: { lang: Lang; size?: number }) {
  // useId gives characters that url(#...) would need escaped.
  const clip = `flag-${useId().replace(/[^\w-]/g, "")}`;
  const h = Math.round((size * 2) / 3);
  const stripes = (colors: string[], vertical: boolean) => (
    <svg className="flag" width={size} height={h} viewBox="0 0 3 2" preserveAspectRatio="none" aria-hidden>
      {colors.map((c, i) => (vertical ? <rect key={i} x={i} y={0} width={1} height={2} fill={c} /> : <rect key={i} x={0} y={(i * 2) / 3} width={3} height={2 / 3} fill={c} />))}
    </svg>
  );
  switch (lang) {
    case "fr":
      return stripes(["#002654", "#ffffff", "#ce1126"], true);
    case "it":
      return stripes(["#009246", "#ffffff", "#ce2b37"], true);
    case "de":
      return stripes(["#000000", "#dd0000", "#ffce00"], false);
    case "es":
      return (
        <svg className="flag" width={size} height={h} viewBox="0 0 3 2" preserveAspectRatio="none" aria-hidden>
          <rect width={3} height={2} fill="#aa151b" />
          <rect y={0.5} width={3} height={1} fill="#f1bf00" />
        </svg>
      );
    case "en":
      return (
        <svg className="flag" width={size} height={h} viewBox="0 0 60 30" preserveAspectRatio="xMidYMid slice" aria-hidden>
          <clipPath id={clip}>
            <path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" />
          </clipPath>
          <rect width={60} height={30} fill="#012169" />
          <path d="M0,0 L60,30 M60,0 L0,30" stroke="#ffffff" strokeWidth={6} />
          <path d="M0,0 L60,30 M60,0 L0,30" clipPath={`url(#${clip})`} stroke="#c8102e" strokeWidth={4} />
          <path d="M30,0 v30 M0,15 h60" stroke="#ffffff" strokeWidth={10} />
          <path d="M30,0 v30 M0,15 h60" stroke="#c8102e" strokeWidth={6} />
        </svg>
      );
  }
}
