import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, CircleAlert, GitCommitVertical, Undo2 } from "lucide-react";
import { commands } from "../history";
import { t, tn } from "../i18n";
import { defaultTxMode, endTx, setDefaultTxMode, setTxAsker, setTxFailureAsker, settleTransactions, subscribeDefaultTxMode, txLabel, txStore, type TxMode } from "../transactions";
import { choiceDialog, confirmDialog } from "./Dialogs";
import { openMenu } from "./ContextMenu";

// The question asked before a transaction would be lost (closing, disconnecting, quitting, Auto).
setTxAsker(async (name, info, action) => {
  const what = {
    close: t("Closing the console ends the transaction."),
    disconnect: t("Disconnecting ends the transaction."),
    quit: t("Quitting ends the transaction."),
    auto: t("Auto mode commits each statement: end this transaction first."),
  }[action];
  const choice = await choiceDialog({
    title: t("Open transaction on {name}", { name }),
    message: (
      <>
        <p>
          {info.aborted
            ? t("The transaction failed (an error aborted it): it can only be rolled back.")
            : info.statements
              ? tn(info.statements, "{n} statement ran in a transaction that isn't committed.", "{n} statements ran in a transaction that isn't committed.")
              : t("A transaction is open and not committed.")}
        </p>
        <p>{what}</p>
      </>
    ),
    choices: info.aborted
      ? [{ id: "rollback", label: t("Rollback"), style: "primary" }]
      : [
          { id: "rollback", label: t("Rollback"), style: "danger" },
          { id: "commit", label: t("Commit"), style: "primary" },
        ],
  });
  return choice === "commit" || choice === "rollback" ? choice : null;
});

// Commit or Rollback failed (the session may be gone): disconnect or quit anyway?
setTxFailureAsker((name, error, action) =>
  confirmDialog({
    title: t("Couldn't end the transaction on {name}", { name }),
    message: (
      <>
        <p>{error}</p>
        <p>{t("The connection may be lost. What wasn't committed is lost with the session.")}</p>
      </>
    ),
    confirmLabel: action === "quit" ? t("Quit anyway") : t("Disconnect anyway"),
    danger: true,
  }),
);

export const useTx = (connId: string | null | undefined) => useSyncExternalStore(txStore.subscribe, () => txStore.get(connId));

const SHORTCUT_COMMIT = "Ctrl+Alt+Enter";
const SHORTCUT_ROLLBACK = "Ctrl+Alt+Z";

/** The console toolbar's transaction controls: Auto / Manual, Commit, Rollback. SQL consoles only. */
export function TxControls(p: { connId: string | null; connName: string; mode: TxMode; onMode: (mode: TxMode) => void }) {
  const tx = useTx(p.connId);
  const [busy, setBusy] = useState(false);
  const defaultMode = useSyncExternalStore(subscribeDefaultTxMode, defaultTxMode);

  const end = async (commit: boolean) => {
    if (!p.connId || busy || !tx.open || (commit && tx.aborted)) return;
    setBusy(true);
    try {
      await endTx(p.connId, commit);
    } finally {
      setBusy(false);
    }
  };
  const setMode = async (mode: TxMode) => {
    if (mode === p.mode) return;
    // Back to Auto with a transaction open: commit or roll it back first.
    if (mode === "auto" && p.connId && tx.open && !(await settleTransactions([p.connId], () => p.connName, "auto"))) return;
    p.onMode(mode);
  };

  // Shortcuts and command palette entries act on the console shown.
  const act = useRef({ end, setMode, mode: p.mode });
  act.current = { end, setMode, mode: p.mode };
  useEffect(() => {
    const offs = [
      commands.on("tx:commit", () => act.current.end(true)),
      commands.on("tx:rollback", () => act.current.end(false)),
      commands.on("tx:toggle", () => act.current.setMode(act.current.mode === "manual" ? "auto" : "manual")),
    ];
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.altKey || e.shiftKey) return;
      if (e.key === "Enter") {
        e.preventDefault();
        act.current.end(true);
      } else if (e.key.toLowerCase() === "z") {
        e.preventDefault();
        act.current.end(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      offs.forEach((off) => off());
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const modeMenu = (e: React.MouseEvent) =>
    openMenu(e, [
      { label: t("New consoles: Auto"), hint: defaultMode === "auto" ? "✓" : undefined, run: () => setDefaultTxMode("auto") },
      { label: t("New consoles: Manual"), hint: defaultMode === "manual" ? "✓" : undefined, run: () => setDefaultTxMode("manual") },
    ]);

  return (
    <div className="tb-group tx-controls" role="group" aria-label={t("Transaction")}>
      <div
        className="segmented tx-mode"
        role="radiogroup"
        aria-label={t("Transaction mode")}
        title={t("Auto: each statement is committed. Manual: statements run in a transaction until Commit or Rollback. Right-click: the mode of new consoles")}
        onContextMenu={modeMenu}
      >
        <button className={p.mode === "auto" ? "on" : ""} role="radio" aria-checked={p.mode === "auto"} onClick={() => setMode("auto")}>
          {t("Auto")}
        </button>
        <button className={p.mode === "manual" ? "on manual" : ""} role="radio" aria-checked={p.mode === "manual"} onClick={() => setMode("manual")}>
          {t("Manual")}
        </button>
      </div>
      <button
        className="btn btn-ghost btn-icon"
        disabled={!tx.open || tx.aborted || busy}
        onClick={() => end(true)}
        title={tx.aborted ? t("The transaction failed: it can only be rolled back") : t("Commit the transaction ({shortcut})", { shortcut: SHORTCUT_COMMIT })}
        aria-label={t("Commit")}
      >
        <Check size={15} />
      </button>
      <button
        className={`btn btn-ghost btn-icon ${tx.aborted ? "tx-urgent" : ""}`}
        disabled={!tx.open || busy}
        onClick={() => end(false)}
        title={t("Roll back the transaction ({shortcut})", { shortcut: SHORTCUT_ROLLBACK })}
        aria-label={t("Rollback")}
      >
        <Undo2 size={15} />
      </button>
    </div>
  );
}

/** The console status bar's transaction item: open (with its statements), or failed. */
export function TxStatus({ connId }: { connId: string | null | undefined }) {
  const tx = useTx(connId);
  if (!connId || !tx.open) return null;
  return (
    <span className={`cs-item ${tx.aborted ? "err" : "warn"}`} title={tx.aborted ? t("The transaction failed (an error aborted it): it can only be rolled back.") : t("Not committed until Commit")}>
      {tx.aborted ? <CircleAlert size={12} /> : <GitCommitVertical size={12} />}
      <span className="cs-text">{txLabel(tx)}</span>
      {tx.aborted && (
        <button className="cs-link" onClick={() => endTx(connId, false)}>
          {t("Rollback")}
        </button>
      )}
    </span>
  );
}

/** A console tab's mark while its connection has a transaction open. */
export function TxTabMark({ connId }: { connId: string | null | undefined }) {
  const tx = useTx(connId);
  if (!connId || !tx.open) return null;
  return <span className={`tab-tx ${tx.aborted ? "aborted" : ""}`} title={txLabel(tx)} aria-label={txLabel(tx)} role="img" />;
}
