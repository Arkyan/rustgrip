/** Live templates (snippets) of the SQL editor, like DataGrip's: type the abbreviation, pick it in
 *  the completion list, Tab goes from one placeholder to the next. A few are built in; the user's
 *  own are saved with the other preferences (localStorage `rustgrip.*`, see uiState.ts), and one
 *  with the abbreviation of a built-in replaces it. Bodies use Monaco's snippet syntax: `$1`,
 *  `${1:table}`, `$0` for the final cursor, `\$` for a literal dollar. */

export interface LiveTemplate {
  abbr: string;
  description: string;
  body: string;
}

export const BUILTIN_TEMPLATES: LiveTemplate[] = [
  { abbr: "sel", description: "SELECT * FROM …", body: "SELECT * FROM $0" },
  { abbr: "selw", description: "SELECT * FROM … WHERE …", body: "SELECT * FROM ${1:table} WHERE $0" },
  { abbr: "cnt", description: "Count the rows of a table", body: "SELECT count(*) FROM ${1:table}$0" },
  { abbr: "grp", description: "Count rows by value", body: "SELECT ${2:column}, count(*)\nFROM ${1:table}\nGROUP BY ${2:column}\nORDER BY count(*) DESC$0" },
  { abbr: "ins", description: "INSERT INTO … VALUES …", body: "INSERT INTO ${1:table} (${2:columns}) VALUES (${3:values})$0" },
  { abbr: "upd", description: "UPDATE … SET … WHERE …", body: "UPDATE ${1:table} SET ${2:column} = ${3:value} WHERE $0" },
  { abbr: "del", description: "DELETE FROM … WHERE …", body: "DELETE FROM ${1:table} WHERE $0" },
  { abbr: "j", description: "JOIN … ON …", body: "JOIN ${1:table} ON $0" },
  { abbr: "lj", description: "LEFT JOIN … ON …", body: "LEFT JOIN ${1:table} ON $0" },
  { abbr: "cte", description: "WITH … AS (…) SELECT", body: "WITH ${1:name} AS (\n  $2\n)\nSELECT * FROM ${1:name}$0" },
];

const KEY = "rustgrip.liveTemplates";

export const ABBR = /^[A-Za-z_][\w$]*$/;

export function userTemplates(): LiveTemplate[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is LiveTemplate => !!x && typeof x.abbr === "string" && typeof x.body === "string").map((x) => ({
      abbr: x.abbr,
      description: typeof x.description === "string" ? x.description : "",
      body: x.body,
    }));
  } catch {
    return [];
  }
}

export function saveUserTemplates(list: LiveTemplate[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* no storage */
  }
}

/** Every template in effect: the user's, then the built-ins they don't replace. */
export function allTemplates(): (LiveTemplate & { builtin: boolean })[] {
  const own = userTemplates().filter((x) => ABBR.test(x.abbr));
  const taken = new Set(own.map((x) => x.abbr.toLowerCase()));
  return [...own.map((x) => ({ ...x, builtin: false })), ...BUILTIN_TEMPLATES.filter((x) => !taken.has(x.abbr.toLowerCase())).map((x) => ({ ...x, builtin: true }))];
}

/** The templates offered for the word being typed (its start, case ignored). */
export function matchingTemplates(prefix: string): (LiveTemplate & { builtin: boolean })[] {
  if (!prefix || !ABBR.test(prefix)) return [];
  const p = prefix.toLowerCase();
  return allTemplates().filter((x) => x.abbr.toLowerCase().startsWith(p));
}

/** The body as text, placeholders shown by their default (for the completion's preview). */
export function preview(body: string): string {
  return body
    .replace(/\$\{\d+:([^}]*)\}/g, "$1")
    .replace(/\$\d+/g, "")
    .replace(/\\\$/g, "$");
}
