import { useCallback, useEffect, useState } from "react";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { ArrowUpCircle, LoaderCircle, X } from "lucide-react";
import { commands } from "../history";
import { errorMessage } from "../api";
import { toast } from "./Toasts";
import { t } from "../i18n";

const EVERY = 6 * 60 * 60 * 1000;

/** Checks GitHub releases for a signed update (shortly after start, then every 6 h). */
export function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const run = useCallback(async (manual: boolean) => {
    try {
      const u = await check();
      if (u) {
        setUpdate(u);
        setDismissed(false);
      } else if (manual) toast.success(t("RustGrip is up to date"));
    } catch (e) {
      // Offline, rate-limited or no release yet: only worth mentioning when asked.
      if (manual) toast.error(t("Update check failed: {error}", { error: errorMessage(e) }));
    }
  }, []);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const first = setTimeout(() => run(false), 5000);
    const timer = setInterval(() => run(false), EVERY);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [run]);

  useEffect(() => commands.on("update:check", () => run(true)), [run]);

  const install = async () => {
    if (!update) return;
    let total = 0;
    let done = 0;
    setProgress(0);
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data.contentLength ?? 0;
        else if (e.event === "Progress") {
          done += e.data.chunkLength;
          if (total) setProgress(Math.round((done / total) * 100));
        }
      });
      await relaunch();
    } catch (e) {
      setProgress(null);
      toast.error(t("Update failed: {error}", { error: errorMessage(e) }));
    }
  };

  if (!update || dismissed) return null;
  return (
    <div className="update-banner">
      <ArrowUpCircle size={18} className="accent" />
      <div className="update-text">
        <b>RustGrip {update.version}</b> {t("is available")}
        {update.body && <div className="update-notes">{update.body.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.replace(/^[*-]\s*/, "")}</div>}
      </div>
      {progress === null ? (
        <>
          <button className="btn btn-primary" onClick={install}>
            {t("Install & restart")}
          </button>
          <button className="icon-btn" title={t("Later")} aria-label={t("Later")} onClick={() => setDismissed(true)}>
            <X size={14} />
          </button>
        </>
      ) : (
        <span className="small muted">
          <LoaderCircle size={13} className="spin" /> {progress}%
        </span>
      )}
    </div>
  );
}
