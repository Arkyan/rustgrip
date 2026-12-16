/** The UI's state (consoles, history, favorites, preferences, layout) on disk.
 *
 *  The app keeps using the WebView's localStorage (`rustgrip.*` keys); this module makes a file
 *  in the config folder (ui-state.json, see src-tauri/src/ui_state.rs) the copy that counts:
 *  - at startup, before anything reads the storage, the file is loaded into it;
 *  - every change of a `rustgrip.*` key is written back to the file (grouped, shortly after).
 *  So the state survives a cleared WebView cache, and the dev build and the installed app
 *  (two WebView origins, two storages) share it.
 *
 *  The first time a storage meets the file (or when there is no file yet), they're merged:
 *  history and favorites are combined, console tabs are added, and the file wins for single
 *  values. After that the file is the reference: a storage already merged takes the file as it
 *  is, so something deleted in one build doesn't come back from another's storage. */
import { invoke } from "@tauri-apps/api/core";

export type State = Record<string, string>;

const PREFIX = "rustgrip.";
/** Local to one storage, never saved: whether it has been merged with the file already, and
 *  whether it holds changes the file may not have (the app closed before they were written). */
const SYNCED = "rustgrip.uiState.synced";
const DIRTY = "rustgrip.uiState.dirty";
const HISTORY = "rustgrip.history.v1";
const FAVORITES = "rustgrip.favorites";
const CONSOLES = "rustgrip.consoles.v1";
const HISTORY_MAX = 2000;

const saved = (key: string) => key.startsWith(PREFIX) && key !== SYNCED && key !== DIRTY;

const parse = (text: string | undefined): any => {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** History entries of both, each id once (the most recent run kept), newest first. */
function mergeHistory(a: string, b: string): string | null {
  const x = parse(a);
  const y = parse(b);
  if (!Array.isArray(x) || !Array.isArray(y)) return null;
  const byId = new Map<string, any>();
  for (const e of [...x, ...y]) {
    if (!e || typeof e.id !== "string") continue;
    const seen = byId.get(e.id);
    if (!seen || (e.at ?? 0) > (seen.at ?? 0)) byId.set(e.id, e);
  }
  const list = [...byId.values()].sort((p, q) => (q.at ?? 0) - (p.at ?? 0)).slice(0, HISTORY_MAX);
  return JSON.stringify(list);
}

/** Favorites of both; a name taken by another favorite gets " (2)", " (3)"... */
function mergeFavorites(a: string, b: string): string | null {
  const x = parse(a);
  const y = parse(b);
  if (!Array.isArray(x?.items) || !Array.isArray(y?.items) || x.version !== y.version) return null;
  const items = [...x.items];
  const ids = new Set(items.map((f: any) => f?.id));
  const names = new Set(items.map((f: any) => String(f?.name ?? "").trim().toLowerCase()));
  for (const f of y.items) {
    if (!f || ids.has(f.id)) continue;
    let name = String(f.name ?? "");
    for (let n = 2; names.has(name.trim().toLowerCase()); n++) name = `${String(f.name).trim()} (${n})`;
    names.add(name.trim().toLowerCase());
    ids.add(f.id);
    items.push({ ...f, name });
  }
  return JSON.stringify({ ...x, items });
}

/** The file's console tabs, then the storage's other ones; the file's active tab stays. */
function mergeConsoles(a: string, b: string): string | null {
  const x = parse(a);
  const y = parse(b);
  if (!Array.isArray(x?.tabs) || !Array.isArray(y?.tabs)) return null;
  const ids = new Set(x.tabs.map((t: any) => t?.id));
  return JSON.stringify({ ...x, tabs: [...x.tabs, ...y.tabs.filter((t: any) => t && !ids.has(t.id))] });
}

const MERGE: Record<string, (file: string, local: string) => string | null> = {
  [HISTORY]: mergeHistory,
  [FAVORITES]: mergeFavorites,
  [CONSOLES]: mergeConsoles,
};

/** The state the storage takes at startup: the file (`null` when there's none yet) merged with
 *  the storage's own `rustgrip.*` keys, unless this storage was merged before. A storage with
 *  changes that didn't reach the file (`dirty`) is the more recent one: it wins. */
export function startState(file: State | null, local: State, synced: boolean, dirty = false): State {
  if (file === null || (synced && dirty)) return { ...local };
  if (synced) return { ...file };
  const out: State = { ...file };
  for (const [k, v] of Object.entries(local)) {
    if (!(k in out)) out[k] = v;
    else if (out[k] !== v && MERGE[k]) out[k] = MERGE[k](out[k], v) ?? out[k];
  }
  return out;
}

function localState(): State {
  const out: State = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k !== null && saved(k)) out[k] = localStorage.getItem(k) ?? "";
  }
  return out;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let writing = false;
/** Counts changes, so a save only clears DIRTY when nothing changed while it was written. */
let changes = 0;

function saveNow() {
  if (timer) clearTimeout(timer);
  timer = null;
  const at = changes;
  invoke("save_ui_state", { data: JSON.stringify(localState()) }).then(
    () => {
      if (changes === at) localStorage.removeItem(DIRTY);
    },
    (e) => {
      // Still in the WebView's storage (and marked dirty): written with the next change or start.
      console.warn("Couldn't save the interface state", e);
    },
  );
}

function scheduleSave() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(saveNow, 400);
}

/** Loads the file into the storage, then keeps the file up to date. Call before anything reads
 *  the storage. Outside the desktop app (tests, the browser build) it does nothing. */
export async function restoreUiState(): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) return;
  let file: State | null = null;
  try {
    const text = await invoke<string | null>("load_ui_state");
    file = text === null ? null : (JSON.parse(text) as State);
  } catch (e) {
    // Unreadable: keep the storage as it is, and don't overwrite the file with it.
    console.warn("Couldn't read the interface state", e);
    return;
  }
  const local = localState();
  const next = startState(file, local, localStorage.getItem(SYNCED) === "1", localStorage.getItem(DIRTY) === "1");
  writing = true;
  try {
    for (const k of Object.keys(local)) if (!(k in next)) localStorage.removeItem(k);
    for (const [k, v] of Object.entries(next)) if (local[k] !== v) localStorage.setItem(k, v);
    localStorage.setItem(SYNCED, "1");
  } catch (e) {
    console.warn("Couldn't load the interface state", e);
  } finally {
    writing = false;
  }
  // Every later change of a saved key goes to the file too.
  const proto = Storage.prototype;
  const set = proto.setItem;
  const remove = proto.removeItem;
  const changed = () => {
    changes++;
    set.call(localStorage, DIRTY, "1");
    scheduleSave();
  };
  proto.setItem = function (this: Storage, key: string, value: string) {
    set.call(this, key, value);
    if (this === localStorage && !writing && saved(key)) changed();
  };
  proto.removeItem = function (this: Storage, key: string) {
    remove.call(this, key);
    if (this === localStorage && !writing && saved(key)) changed();
  };
  // Write what's pending when the window goes away.
  window.addEventListener("pagehide", () => timer && saveNow());
  // The file starts as the merged state (also its first version).
  if (file === null || JSON.stringify(next) !== JSON.stringify(file)) saveNow();
}
