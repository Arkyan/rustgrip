import type { CopyFormat } from "./gridFormats";

/** Command palette → the result grid focused last that is still on screen. */

export type GridCommand =
  | { kind: "view"; mode: "record" | "transpose" }
  | { kind: "copy"; format: CopyFormat }
  | { kind: "paste" }
  | { kind: "selectAll" };

interface Grid {
  el: () => HTMLElement | null;
  run: (c: GridCommand) => void;
}
const stack: Grid[] = [];
/** On screen: mounted, and not in a hidden tab. */
const shown = (g: Grid) => {
  const el = g.el();
  return !!el && el.isConnected && el.getClientRects().length > 0;
};
const top = () => [...stack].reverse().find(shown);

export const gridCommands = {
  /** The grid that took the focus gets the commands until another one does. */
  focus(g: Grid) {
    gridCommands.remove(g);
    stack.push(g);
  },
  remove(g: Grid) {
    const i = stack.indexOf(g);
    if (i >= 0) stack.splice(i, 1);
  },
  available: () => !!top(),
  run(c: GridCommand) {
    top()?.run(c);
  },
};
