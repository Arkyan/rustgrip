import { invoke } from "@tauri-apps/api/core";
import { errorMessage, type TableChanges } from "./api";
import { toast } from "./components/Toasts";
import { t, tn } from "./i18n";

/** Console transactions (see src-tauri/src/tx.rs).
 *
 *  - Each SQL console has a mode: Auto (each statement commits) or Manual (the first statement
 *    opens a transaction, kept until Commit or Rollback). It's saved with the console; new
 *    consoles take the default (a preference).
 *  - The transaction itself belongs to the connection's console session, shared by its consoles:
 *    its state is kept here per connection, as the backend reads it from the server after each
 *    run, and so is the number of statements run in it. */

export type TxMode = "auto" | "manual";

/** As the backend reads it. */
export interface TxState {
  open: boolean;
  /** Postgres: an error aborted it, only a rollback ends it. */
  aborted: boolean;
}

export interface TxInfo extends TxState {
  /** Statements run since it opened (as counted from the consoles' runs). */
  statements: number;
}

export const NO_TX: TxInfo = { open: false, aborted: false, statements: 0 };

/** The state after a run of `ran` statements. `state` null / undefined: unknown, kept as it was. */
export function nextTx(prev: TxInfo, state: TxState | null | undefined, ran: number): TxInfo {
  if (!state) return prev.open && ran ? { ...prev, statements: prev.statements + ran } : prev;
  if (!state.open) return NO_TX;
  return { open: true, aborted: state.aborted, statements: (prev.open ? prev.statements : 0) + ran };
}

/** Statements a script's run went through: its results, and the one that failed. */
export const ranStatements = (r: { results: unknown[]; error: string | null }) => r.results.length + (r.error ? 1 : 0);

let states: Record<string, TxInfo> = {};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const txStore = {
  get: (connId: string | null | undefined): TxInfo => (connId && states[connId]) || NO_TX,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** After a run (or a save) of `ran` statements on the connection's console session. */
  update(connId: string, state: TxState | null | undefined, ran = 0) {
    const next = nextTx(txStore.get(connId), state, ran);
    if (next === txStore.get(connId)) return;
    states = { ...states, [connId]: next };
    emit();
  },
  /** The session closed: its transaction went with it. */
  clear(connId: string) {
    if (!states[connId]) return;
    const { [connId]: _, ...rest } = states;
    states = rest;
    emit();
  },
  /** Connections with an open transaction. */
  open: () => Object.keys(states).filter((id) => states[id].open),
};

export const txApi = {
  state: (id: string) => invoke<TxState | null>("tx_state", { id }),
  end: (id: string, commit: boolean) => invoke<TxState | null>("end_transaction", { id, commit }),
  /** Grid edits of a console result, saved inside the console's transaction (in Manual mode, one
   *  is opened first). Without a transaction in Auto mode, they're saved on their own. */
  applyConsoleChanges: (id: string, namespace: string, table: string, changes: TableChanges, manual: boolean) =>
    invoke<number>("apply_console_changes", { id, namespace, table, changes, manual }),
};

/** Reads the state again (after Explain, paging, a cancel...). */
export async function refreshTx(connId: string) {
  try {
    txStore.update(connId, await txApi.state(connId));
  } catch {
    // No SQL session (it closed): no transaction either.
    txStore.clear(connId);
  }
}

/** Commit, Rollback and edits saved in a transaction first finish what was paused on the console
 *  connection (its result can't load more rows): the app drops those results' cursors. */
const drainListeners = new Set<(connId: string) => void>();
export const onSessionDrained = (l: (connId: string) => void) => {
  drainListeners.add(l);
  return () => void drainListeners.delete(l);
};
export const sessionDrained = (connId: string) => drainListeners.forEach((l) => l(connId));

/** Commit or Rollback: null when done, else the error. */
async function tryEndTx(connId: string, commit: boolean): Promise<string | null> {
  sessionDrained(connId);
  try {
    txStore.update(connId, (await txApi.end(connId, commit)) ?? { open: false, aborted: false });
    toast.success(commit ? t("Transaction committed") : t("Transaction rolled back"));
    return null;
  } catch (e) {
    await refreshTx(connId);
    return errorMessage(e);
  }
}

/** Commit or Rollback. False if it failed (said in a toast). */
export async function endTx(connId: string, commit: boolean): Promise<boolean> {
  const error = await tryEndTx(connId, commit);
  if (error !== null) toast.error(error);
  return error === null;
}

// ---- the mode -------------------------------------------------------------

const DEFAULT_KEY = "rustgrip.txDefault";
const modeListeners = new Set<() => void>();

/** The mode new consoles start in. */
export function defaultTxMode(): TxMode {
  try {
    return localStorage.getItem(DEFAULT_KEY) === "manual" ? "manual" : "auto";
  } catch {
    return "auto";
  }
}

export function setDefaultTxMode(mode: TxMode) {
  try {
    localStorage.setItem(DEFAULT_KEY, mode);
  } catch {
    /* ignore */
  }
  modeListeners.forEach((l) => l());
}

export const subscribeDefaultTxMode = (l: () => void) => {
  modeListeners.add(l);
  return () => void modeListeners.delete(l);
};

// ---- guards ---------------------------------------------------------------

export type SettleChoice = "commit" | "rollback" | null;
/** Asks what to do with an open transaction (the dialog lives in Dialogs.tsx). */
let ask: ((connName: string, info: TxInfo, action: "close" | "disconnect" | "quit" | "auto") => Promise<SettleChoice>) | null = null;
export const setTxAsker = (f: typeof ask) => {
  ask = f;
};

/** Commit or Rollback failed before disconnecting or quitting (the session may be gone, a
 *  network drop): asks whether to go on anyway, losing what isn't committed (Dialogs.tsx). */
let askAnyway: ((connName: string, error: string, action: "disconnect" | "quit") => Promise<boolean>) | null = null;
export const setTxFailureAsker = (f: typeof askAnyway) => {
  askAnyway = f;
};

/** Before closing a console, disconnecting or quitting: for each connection with an open
 *  transaction, asks to Commit or Roll back (or Cancel). False: cancelled, or it failed.
 *  Disconnecting or quitting ends the session anyway: when Commit or Rollback fails, the user can
 *  go on (the transaction is then forgotten here), so a broken session never keeps the app open. */
export async function settleTransactions(connIds: string[], nameOf: (id: string) => string, action: "close" | "disconnect" | "quit" | "auto"): Promise<boolean> {
  for (const id of [...new Set(connIds)]) {
    const info = txStore.get(id);
    if (!info.open) continue;
    const choice = ask ? await ask(nameOf(id), info, action) : null;
    if (!choice) return false;
    const error = await tryEndTx(id, choice === "commit");
    if (error === null) continue;
    // It ended anyway (the session closed, or the server rolled it back): nothing left to lose.
    if (!txStore.get(id).open) {
      toast.error(error);
      continue;
    }
    if (action !== "disconnect" && action !== "quit") {
      toast.error(error);
      return false;
    }
    if (!(askAnyway && (await askAnyway(nameOf(id), error, action)))) return false;
    txStore.clear(id);
  }
  return true;
}

/** Before deleting a connection or applying its new settings: disconnects it if connected.
 *  False: it stays connected (the user cancelled settling its transaction), so stop there. */
export async function disconnectFirst(connected: boolean, disconnect: () => Promise<boolean>): Promise<boolean> {
  return !connected || (await disconnect());
}

/** What the status bar says about a transaction. */
export function txLabel(info: TxInfo): string {
  if (info.aborted) return t("Transaction failed: roll back");
  return info.statements
    ? `${t("Transaction open")} · ${tn(info.statements, "{n} statement", "{n} statements")}`
    : t("Transaction open");
}
