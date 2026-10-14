/** Native picker to use when editing a column, from its SQL type name. */
export type PickerKind = "date" | "datetime" | "time" | null;

export function pickerKind(typeName: string): PickerKind {
  const t = typeName.toLowerCase();
  if (/^date$/.test(t)) return "date";
  if (/datetime|timestamp/.test(t)) return "datetime";
  if (/^time(tz| with(out)? time zone|\(\d\))?$/.test(t)) return "time";
  return null;
}

/** Postgres timestamptz / timetz values are shown and saved in UTC. */
const withZone = (typeName: string) => /tz|with time zone/i.test(typeName);

const pad = (n: number) => String(n).padStart(2, "0");

/** DB text ("2024-01-02 10:00:00", RFC 3339...) -> value of an <input type=date|datetime-local|time>. */
export function toPickerValue(kind: PickerKind, v: string): string {
  if (kind === "date") return v.slice(0, 10);
  if (kind === "time") return v.slice(0, 8);
  if (kind === "datetime") return v.replace(" ", "T").slice(0, 19);
  return v;
}

/** Picker value -> text the database accepts for that column. */
export function fromPickerValue(kind: PickerKind, v: string, typeName: string): string {
  if (!v) return v;
  const withSeconds = (s: string) => (/^\d\d:\d\d$/.test(s) ? `${s}:00` : s);
  if (kind === "time") return withSeconds(v);
  if (kind === "datetime") {
    const [d, t = "00:00:00"] = v.split("T");
    return `${d} ${withSeconds(t)}${withZone(typeName) ? "+00:00" : ""}`;
  }
  return v;
}

/** Current date/time in picker format (UTC for zoned types). */
export function nowFor(kind: PickerKind, typeName: string): string {
  const d = new Date();
  if (withZone(typeName)) {
    const iso = d.toISOString();
    return kind === "date" ? iso.slice(0, 10) : kind === "time" ? iso.slice(11, 19) : iso.slice(0, 19);
  }
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return kind === "date" ? date : kind === "time" ? time : `${date}T${time}`;
}
