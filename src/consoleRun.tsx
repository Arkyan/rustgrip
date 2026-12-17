import type { DbKind } from "./api";
import { confirmDialog } from "./components/Dialogs";
import { askParams } from "./components/ParamsDialog";
import { t, tn } from "./i18n";
import type { Dialect } from "./sqlContext";
import { findDangers, guardsEnabled, setGuardsEnabled, type DangerKind } from "./sqlGuards";
import { bindScript, scriptParams, type BoundStatement } from "./sqlParams";

/** What a console asks before running SQL: confirmation of dangerous statements, then the values
 *  of its query parameters. */

export const dialectOfKind = (kind: DbKind | null | undefined): Dialect =>
  kind === "mysql" || kind === "mariadb" ? "mysql" : kind === "postgres" ? "postgres" : "sqlite";

const WHY: Record<DangerKind, string> = {
  delete: "DELETE without WHERE: every row of the table is deleted",
  update: "UPDATE without WHERE: every row of the table is changed",
  truncate: "TRUNCATE: every row of the table is deleted",
  drop: "DROP: the object and its data are deleted",
};

const short = (sql: string) => (sql.length > 300 ? `${sql.slice(0, 300)}…` : sql);

/** Asks before running dangerous statements (unless turned off). False: don't run. */
export async function confirmDangers(sql: string, dialect: Dialect): Promise<boolean> {
  if (!guardsEnabled()) return true;
  const dangers = findDangers(sql, dialect);
  if (!dangers.length) return true;
  let off = false;
  return confirmDialog({
    title: tn(dangers.length, "Run this statement?", "Run these {n} statements?"),
    danger: true,
    confirmLabel: t("Run anyway"),
    message: (
      <>
        <ul className="danger-list">
          {dangers.slice(0, 5).map((d) => (
            <li key={d.start}>
              <span className="danger-why">{t(WHY[d.kind])}</span>
              <pre className="danger-sql mono">{short(sql.slice(d.start, d.end))}</pre>
            </li>
          ))}
        </ul>
        {dangers.length > 5 && <div className="danger-off">{tn(dangers.length - 5, "and {n} more", "and {n} more")}</div>}
        <label className="check danger-off">
          <input type="checkbox" onChange={(e) => (off = e.target.checked)} /> {t("Don't ask again (command palette to turn it back on)")}
        </label>
      </>
    ),
  }).then((ok) => {
    if (ok && off) setGuardsEnabled(false);
    return ok;
  });
}

/** The script's statements with their parameter values, asked in the dialog. `undefined`: no
 *  parameters (run the SQL as it is); `null`: cancelled. */
export async function bindParams(sql: string, dialect: Dialect, action: "run" | "explain" = "run"): Promise<BoundStatement[] | undefined | null> {
  const { statements, keys } = scriptParams(sql, dialect);
  if (!keys.length) return undefined;
  const values = await askParams(keys, sql, action === "run" ? t("Run") : t("Explain"));
  if (!values) return null;
  return bindScript(sql, statements, values);
}

/** Before running console SQL: guards, then parameters. null: cancelled. */
export async function prepareRun(sql: string, kind: DbKind | null | undefined): Promise<{ bound?: BoundStatement[] } | null> {
  const dialect = dialectOfKind(kind);
  if (!(await confirmDangers(sql, dialect))) return null;
  const bound = await bindParams(sql, dialect);
  if (bound === null) return null;
  return bound ? { bound } : {};
}

/** Before Explain: the parameters of its one statement (several statements: the backend says so). */
export async function prepareExplain(sql: string, kind: DbKind | null | undefined): Promise<{ bound?: BoundStatement } | null> {
  const dialect = dialectOfKind(kind);
  if (scriptParams(sql, dialect).statements.length !== 1) return {};
  const bound = await bindParams(sql, dialect, "explain");
  if (bound === null) return null;
  return bound ? { bound: bound[0] } : {};
}
