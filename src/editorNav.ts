/** Go to definition from the SQL editor (Ctrl+click, Ctrl+B): the editor asks to open a table's
 *  tab (its data, or its structure with a column picked out); the app opens it, and the
 *  Structure tab highlights the column. Kept apart from monaco.ts so the app doesn't import it. */

export interface OpenRequest {
  connId: string;
  namespace: string;
  table: string;
  /** Open the Structure tab with this column highlighted. */
  column?: string;
}

const openers = new Set<(r: OpenRequest) => void>();
const focusers = new Set<() => void>();
let focus: { key: string; column: string } | null = null;

const keyOf = (connId: string, namespace: string, table: string) => `${connId}\u0000${namespace}\u0000${table}`;

export const editorNav = {
  open(r: OpenRequest) {
    if (r.column) {
      focus = { key: keyOf(r.connId, r.namespace, r.table), column: r.column };
      focusers.forEach((l) => l());
    }
    openers.forEach((l) => l(r));
  },
  onOpen(l: (r: OpenRequest) => void) {
    openers.add(l);
    return () => {
      openers.delete(l);
    };
  },
  /** The column to highlight in this table's Structure tab (taken once). */
  takeFocus(connId: string, namespace: string, table: string): string | null {
    if (!focus || focus.key !== keyOf(connId, namespace, table)) return null;
    const column = focus.column;
    focus = null;
    return column;
  },
  onFocus(l: () => void) {
    focusers.add(l);
    return () => {
      focusers.delete(l);
    };
  },
};
