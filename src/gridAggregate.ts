import type { Cell } from "./api";
import { numericText } from "./gridFormats";

/** Aggregates of the grid's selected cells (DataGrip's status bar): count, NULLs, and over the
 *  numeric cells sum, average, min and max. Integers are summed exactly (BigInt past 2^53);
 *  decimals in floating point, compensated (Neumaier) and shown with 15 significant digits. */

export interface Aggregates {
  /** Cells looked at. */
  cells: number;
  nulls: number;
  /** Numeric cells. */
  numbers: number;
  /** Values as text, ready to show or copy; null without numbers. */
  sum: string | null;
  avg: string | null;
  min: string | null;
  max: string | null;
}

const SAFE = Number.MAX_SAFE_INTEGER;
const INT_TEXT = /^-?\d+$/;

/** Floating point result as text: 15 significant digits drop the binary noise (0.1 + 0.2 → 0.3). */
export function fmtFloat(x: number): string {
  if (!Number.isFinite(x)) return String(x);
  return String(Number(x.toPrecision(15)));
}

export class Aggregator {
  cells = 0;
  nulls = 0;
  numbers = 0;
  /** Exact integer sum: `small` while it stays a safe integer, flushed into `big`. */
  private big = 0n;
  private small = 0;
  /** Non-integer sum, compensated. */
  private float = 0;
  private comp = 0;
  private allInt = true;
  private min: { n: number; text: string } | null = null;
  private max: { n: number; text: string } | null = null;

  /** `typeName`: the column's type (strings of numeric columns are numbers). */
  add(v: Cell, typeName: string) {
    this.cells++;
    if (v === null) {
      this.nulls++;
      return;
    }
    const text = numericText(v, typeName);
    if (text === null) return;
    this.numbers++;
    const n = typeof v === "number" ? v : Number(text);
    if (typeof v === "number" ? Number.isInteger(v) && Math.abs(v) <= SAFE : INT_TEXT.test(text)) {
      if (Math.abs(n) <= SAFE) this.addSmall(n);
      else this.big += BigInt(text);
    } else {
      this.allInt = false;
      // Neumaier: keeps the low-order bits lost by each addition.
      const t = this.float + n;
      this.comp += Math.abs(this.float) >= Math.abs(n) ? this.float - t + n : n - t + this.float;
      this.float = t;
    }
    if (!this.min || n < this.min.n || (n === this.min.n && less(text, this.min.text))) this.min = { n, text };
    if (!this.max || n > this.max.n || (n === this.max.n && less(this.max.text, text))) this.max = { n, text };
  }

  private addSmall(n: number) {
    const t = this.small + n;
    if (Math.abs(t) > SAFE) {
      this.big += BigInt(this.small);
      this.small = n;
    } else this.small = t;
  }

  result(): Aggregates {
    const base = { cells: this.cells, nulls: this.nulls, numbers: this.numbers };
    if (!this.numbers) return { ...base, sum: null, avg: null, min: null, max: null };
    const ints = this.big + BigInt(this.small);
    let sum: string;
    let avg: string;
    if (this.allInt) {
      sum = ints.toString();
      // Exact when the quotient is an integer, else to 15 digits.
      avg = ints % BigInt(this.numbers) === 0n ? (ints / BigInt(this.numbers)).toString() : fmtFloat(Number(ints) / this.numbers);
    } else {
      const total = Number(ints) + this.float + this.comp;
      sum = fmtFloat(total);
      avg = fmtFloat(total / this.numbers);
    }
    return { ...base, sum, avg, min: this.min!.text, max: this.max!.text };
  }
}

/** Integers past 2^53 compare equal as numbers: compare them exactly. */
function less(a: string, b: string): boolean {
  if (!INT_TEXT.test(a) || !INT_TEXT.test(b)) return false;
  return BigInt(a) < BigInt(b);
}

/** Aggregates of a list of cells (tests, small selections). */
export function aggregate(cells: Iterable<[Cell, string]>): Aggregates {
  const a = new Aggregator();
  for (const [v, type] of cells) a.add(v, type);
  return a.result();
}
