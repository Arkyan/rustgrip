//! Creation SQL of a table or view: the DDL view, and the structure of Postgres dumps.
//! Child module of `db` (like `transfer`), so it can reach the session's pools.
//!
//! Names only go into catalog queries as bound parameters. The SQL written back uses
//! `quote_ansi` / `quote_mysql` for identifiers and `lit` for string literals; what the
//! server renders itself (`format_type`, `pg_get_constraintdef`, `pg_get_indexdef`,
//! `pg_get_viewdef`, `SHOW CREATE ...`, SQLite's stored `sql`) is already valid SQL.

use super::*;

/// SQL string literal for text we write ourselves (comments, sequence names).
/// Standard SQL: only the quote is special (Postgres has `standard_conforming_strings`
/// on by default since 9.1, so a backslash is an ordinary character).
pub(super) fn lit(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Statements as a script: one per paragraph, each ending with `;`.
pub(super) fn script(statements: &[String]) -> String {
    statements
        .iter()
        .map(|s| format!("{};\n", s.trim_end().trim_end_matches(';').trim_end()))
        .collect::<Vec<_>>()
        .join("\n")
}

/// One column, as read from `pg_attribute`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PgColumn {
    pub name: String,
    /// `format_type()`: already SQL, quoted and qualified by the server.
    pub data_type: String,
    pub not_null: bool,
    /// `pg_get_expr()` of the default, or of the generation expression.
    pub default: Option<String>,
    /// `attidentity`: `a` (always), `d` (by default) or empty.
    pub identity: String,
    /// `attgenerated`: `s` (stored), `v` (virtual, Postgres 18) or empty.
    pub generated: String,
    /// Collation other than the type's default: (schema, name).
    pub collation: Option<(String, String)>,
    pub comment: Option<String>,
}

/// A table constraint: `kind` is `contype` (p, u, c, f, x), `definition` is `pg_get_constraintdef()`.
#[derive(Debug, Clone, PartialEq)]
pub struct PgConstraint {
    pub name: String,
    pub kind: String,
    pub definition: String,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PgSeqUse {
    /// Named in a column default (`nextval(...)`), not owned by the column.
    Default,
    /// Named in a column default and owned by it (`serial`).
    Owned,
    /// Behind an identity column: created with the column itself.
    Identity,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PgSequence {
    pub column: String,
    pub schema: String,
    pub name: String,
    pub usage: PgSeqUse,
    /// Current value; `None` when never used or not readable.
    pub last_value: Option<i64>,
}

/// A table or view of a Postgres schema, read from the catalogs.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PgRelation {
    pub schema: String,
    pub name: String,
    /// `relkind`: r (table), p (partitioned table), v (view), m (materialized view), f (foreign table).
    pub kind: String,
    pub unlogged: bool,
    /// `pg_get_viewdef()` for views.
    pub view_def: Option<String>,
    pub comment: Option<String>,
    pub columns: Vec<PgColumn>,
    pub constraints: Vec<PgConstraint>,
    /// `pg_get_indexdef()` of the indexes that don't back a constraint.
    pub indexes: Vec<String>,
    /// `pg_get_triggerdef()` of the user triggers.
    pub triggers: Vec<String>,
    pub sequences: Vec<PgSequence>,
}

type Rows = Vec<Vec<Option<String>>>;

fn cell(r: &[Option<String>], i: usize) -> Option<String> {
    r.get(i).cloned().flatten()
}

impl PgRelation {
    /// Builds the relation from the rows of the catalog queries below (`PG_REL`, `PG_COLUMNS`, ...).
    #[allow(clippy::too_many_arguments)]
    pub fn from_rows(
        schema: &str,
        name: &str,
        rel: &[Option<String>],
        columns: Rows,
        constraints: Rows,
        indexes: Rows,
        triggers: Rows,
        sequences: Rows,
    ) -> Self {
        let first = |rows: Rows| rows.into_iter().filter_map(|r| cell(&r, 0)).collect();
        PgRelation {
            schema: schema.to_owned(),
            name: name.to_owned(),
            kind: cell(rel, 0).unwrap_or_else(|| "r".into()),
            unlogged: cell(rel, 1).as_deref() == Some("u"),
            comment: cell(rel, 2),
            view_def: cell(rel, 3),
            columns: columns
                .iter()
                .map(|r| PgColumn {
                    name: cell(r, 0).unwrap_or_default(),
                    data_type: cell(r, 1).unwrap_or_default(),
                    not_null: cell(r, 2).as_deref() == Some("YES"),
                    default: cell(r, 3),
                    identity: cell(r, 4).unwrap_or_default(),
                    generated: cell(r, 5).unwrap_or_default(),
                    collation: cell(r, 6).zip(cell(r, 7)),
                    comment: cell(r, 8),
                })
                .collect(),
            constraints: constraints
                .iter()
                .map(|r| PgConstraint {
                    name: cell(r, 0).unwrap_or_default(),
                    kind: cell(r, 1).unwrap_or_default(),
                    definition: cell(r, 2).unwrap_or_default(),
                })
                .collect(),
            indexes: first(indexes),
            triggers: first(triggers),
            sequences: sequences
                .iter()
                .map(|r| PgSequence {
                    column: cell(r, 0).unwrap_or_default(),
                    schema: cell(r, 1).unwrap_or_default(),
                    name: cell(r, 2).unwrap_or_default(),
                    usage: match cell(r, 3).as_deref() {
                        Some("identity") => PgSeqUse::Identity,
                        Some("owned") => PgSeqUse::Owned,
                        _ => PgSeqUse::Default,
                    },
                    // Parsed, so only a number ever reaches the SQL written with it.
                    last_value: cell(r, 4).and_then(|v| v.parse().ok()),
                })
                .collect(),
        }
    }

    pub fn qualified(&self) -> String {
        format!("{}.{}", quote_ansi(&self.schema), quote_ansi(&self.name))
    }

    fn is_view(&self) -> bool {
        matches!(self.kind.as_str(), "v" | "m")
    }

    fn column_sql(c: &PgColumn) -> String {
        let mut s = format!("{} {}", quote_ansi(&c.name), c.data_type);
        if let Some((schema, name)) = &c.collation {
            s += &format!(" COLLATE {}.{}", quote_ansi(schema), quote_ansi(name));
        }
        let expr = c.default.as_deref().unwrap_or_default();
        match (c.generated.as_str(), c.identity.as_str()) {
            ("s", _) => s += &format!(" GENERATED ALWAYS AS ({expr}) STORED"),
            ("v", _) => s += &format!(" GENERATED ALWAYS AS ({expr}) VIRTUAL"),
            (_, "a") => s += " GENERATED ALWAYS AS IDENTITY",
            (_, "d") => s += " GENERATED BY DEFAULT AS IDENTITY",
            _ if !expr.is_empty() => s += &format!(" DEFAULT {expr}"),
            _ => {}
        }
        if c.not_null {
            s += " NOT NULL";
        }
        s
    }

    /// Sequences the column defaults need, each once (identity sequences come with their column).
    fn default_sequences(&self) -> Vec<&PgSequence> {
        let mut out: Vec<&PgSequence> = Vec::new();
        for s in self.sequences.iter().filter(|s| s.usage != PgSeqUse::Identity) {
            if !out.iter().any(|o| o.schema == s.schema && o.name == s.name) {
                out.push(s);
            }
        }
        out
    }

    /// CREATE statements: the sequences the defaults use, the table with its columns and
    /// constraints (foreign keys too when `with_fks`), then `OWNED BY` for serial sequences.
    /// A view is one CREATE VIEW.
    pub fn create(&self, with_fks: bool) -> Vec<String> {
        if self.is_view() {
            let def = self.view_def.as_deref().unwrap_or_default().trim().trim_end_matches(';').trim_end();
            let what = if self.kind == "m" { "MATERIALIZED VIEW" } else { "VIEW" };
            return vec![format!("CREATE {what} {} AS\n{def}", self.qualified())];
        }
        let mut out: Vec<String> = self
            .default_sequences()
            .iter()
            .map(|s| format!("CREATE SEQUENCE IF NOT EXISTS {}.{}", quote_ansi(&s.schema), quote_ansi(&s.name)))
            .collect();
        let mut lines: Vec<String> = self.columns.iter().map(Self::column_sql).collect();
        lines.extend(
            self.constraints
                .iter()
                .filter(|c| with_fks || c.kind != "f")
                .map(|c| format!("CONSTRAINT {} {}", quote_ansi(&c.name), c.definition)),
        );
        let body = if lines.is_empty() { "()".to_owned() } else { format!("(\n    {}\n)", lines.join(",\n    ")) };
        let unlogged = if self.unlogged { "UNLOGGED " } else { "" };
        out.push(format!("CREATE {unlogged}TABLE {} {body}", self.qualified()));
        out.extend(self.default_sequences().iter().filter(|s| s.usage == PgSeqUse::Owned).map(|s| {
            format!(
                "ALTER SEQUENCE {}.{} OWNED BY {}.{}",
                quote_ansi(&s.schema),
                quote_ansi(&s.name),
                self.qualified(),
                quote_ansi(&s.column)
            )
        }));
        out
    }

    /// Foreign keys as `ALTER TABLE ... ADD CONSTRAINT`, to run once every table exists.
    pub fn foreign_keys(&self) -> Vec<String> {
        self.constraints
            .iter()
            .filter(|c| c.kind == "f")
            .map(|c| {
                format!("ALTER TABLE {} ADD CONSTRAINT {} {}", self.qualified(), quote_ansi(&c.name), c.definition)
            })
            .collect()
    }

    /// COMMENT ON the relation and its columns.
    pub fn comments(&self) -> Vec<String> {
        let what = match self.kind.as_str() {
            "v" => "VIEW",
            "m" => "MATERIALIZED VIEW",
            "f" => "FOREIGN TABLE",
            _ => "TABLE",
        };
        let mut out: Vec<String> =
            self.comment.iter().map(|c| format!("COMMENT ON {what} {} IS {}", self.qualified(), lit(c))).collect();
        out.extend(self.columns.iter().filter_map(|col| {
            col.comment
                .as_ref()
                .map(|c| format!("COMMENT ON COLUMN {}.{} IS {}", self.qualified(), quote_ansi(&col.name), lit(c)))
        }));
        out
    }

    /// `setval` for each sequence with a value, so new rows continue after the restored ones.
    pub fn sequence_values(&self) -> Vec<String> {
        let mut out = Vec::new();
        for s in &self.sequences {
            let Some(v) = s.last_value else { continue };
            let seq = if s.usage == PgSeqUse::Identity {
                // The identity sequence gets a new name when the column is created: look it up.
                format!("pg_get_serial_sequence({}, {})", lit(&self.qualified()), lit(&s.column))
            } else {
                lit(&format!("{}.{}", quote_ansi(&s.schema), quote_ansi(&s.name)))
            };
            let sql = format!("SELECT pg_catalog.setval({seq}, {v}, true)");
            if !out.contains(&sql) {
                out.push(sql);
            }
        }
        out
    }

    /// Whole creation script for the DDL view.
    pub fn ddl(&self) -> String {
        let mut all = self.create(true);
        all.extend(self.indexes.iter().cloned());
        all.extend(self.triggers.iter().cloned());
        all.extend(self.comments());
        script(&all)
    }
}

// Catalog queries for one relation: $1 = schema, $2 = name. Generated columns need Postgres 12+.
const PG_REL: &str = "SELECT c.relkind::text, c.relpersistence::text, obj_description(c.oid, 'pg_class'), \
       CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid, true) END \
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
     WHERE n.nspname = $1 AND c.relname = $2";

const PG_COLUMNS: &str = "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), \
       CASE WHEN a.attnotnull THEN 'YES' ELSE 'NO' END, pg_get_expr(d.adbin, d.adrelid), \
       a.attidentity::text, a.attgenerated::text, cn.nspname::text, co.collname::text, \
       col_description(c.oid, a.attnum) \
     FROM pg_attribute a \
     JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
     JOIN pg_type ty ON ty.oid = a.atttypid \
     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
     LEFT JOIN pg_collation co ON co.oid = a.attcollation AND a.attcollation <> ty.typcollation \
     LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace \
     WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
     ORDER BY a.attnum";

// NOT NULL comes from the columns (Postgres 18 also lists it here as 'n'); inherited ones are left out.
const PG_CONSTRAINTS: &str = "SELECT co.conname::text, co.contype::text, pg_get_constraintdef(co.oid) \
     FROM pg_constraint co \
     JOIN pg_class c ON c.oid = co.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
     WHERE n.nspname = $1 AND c.relname = $2 AND co.contype IN ('p', 'u', 'c', 'f', 'x') AND co.conislocal \
     ORDER BY CASE co.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'x' THEN 2 WHEN 'c' THEN 3 ELSE 4 END, co.conname";

// Indexes behind a primary key / unique / exclusion constraint come with the constraint.
const PG_INDEXES: &str = "SELECT pg_get_indexdef(i.indexrelid) \
     FROM pg_index i \
     JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
     JOIN pg_class ic ON ic.oid = i.indexrelid \
     WHERE n.nspname = $1 AND c.relname = $2 \
       AND NOT EXISTS (SELECT 1 FROM pg_constraint co WHERE co.conindid = i.indexrelid \
         AND co.conrelid = i.indrelid AND co.contype IN ('p', 'u', 'x')) \
     ORDER BY ic.relname";

const PG_TRIGGERS: &str = "SELECT pg_get_triggerdef(tg.oid, true) \
     FROM pg_trigger tg \
     JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
     WHERE n.nspname = $1 AND c.relname = $2 AND NOT tg.tgisinternal ORDER BY tg.tgname";

// Sequences behind the columns: named in a default (owned by the column for serial), or identity.
const PG_SEQUENCES: &str = "SELECT a.attname::text, sn.nspname::text, s.relname::text, \
       CASE WHEN EXISTS (SELECT 1 FROM pg_depend o WHERE o.classid = 'pg_class'::regclass AND o.objid = s.oid \
         AND o.refclassid = 'pg_class'::regclass AND o.refobjid = c.oid AND o.refobjsubid = a.attnum \
         AND o.deptype = 'a') THEN 'owned' ELSE 'default' END, \
       ps.last_value::text \
     FROM pg_attrdef d \
     JOIN pg_class c ON c.oid = d.adrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
     JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum \
     JOIN pg_depend dep ON dep.classid = 'pg_attrdef'::regclass AND dep.objid = d.oid \
       AND dep.refclassid = 'pg_class'::regclass \
     JOIN pg_class s ON s.oid = dep.refobjid AND s.relkind = 'S' \
     JOIN pg_namespace sn ON sn.oid = s.relnamespace \
     LEFT JOIN pg_sequences ps ON ps.schemaname = sn.nspname AND ps.sequencename = s.relname \
     WHERE n.nspname = $1 AND c.relname = $2 AND a.attgenerated = '' \
     UNION ALL \
     SELECT a.attname::text, sn.nspname::text, s.relname::text, 'identity', ps.last_value::text \
     FROM pg_attribute a \
     JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
     JOIN pg_depend dep ON dep.classid = 'pg_class'::regclass AND dep.refclassid = 'pg_class'::regclass \
       AND dep.refobjid = c.oid AND dep.refobjsubid = a.attnum AND dep.deptype = 'i' \
     JOIN pg_class s ON s.oid = dep.objid AND s.relkind = 'S' \
     JOIN pg_namespace sn ON sn.oid = s.relnamespace \
     LEFT JOIN pg_sequences ps ON ps.schemaname = sn.nspname AND ps.sequencename = s.relname \
     WHERE n.nspname = $1 AND c.relname = $2 AND a.attidentity <> '' \
     ORDER BY 1, 2, 3";

impl Session {
    /// Creation SQL of a table or view, for the DDL view.
    pub async fn table_ddl(&self, ns: &str, table: &str) -> Result<String> {
        let statements = match &self.backend {
            Backend::Sqlite { .. } => self.sqlite_ddl(ns, table).await?,
            Backend::MySql { .. } => self.mysql_ddl(ns, table).await?,
            Backend::Postgres { .. } => return Ok(self.pg_relation(ns, table).await?.ddl()),
        };
        if statements.is_empty() {
            return Err(Error::msg("No such table or view"));
        }
        Ok(script(&statements))
    }

    /// The stored `sql` of a SQLite table or view, then its indexes and triggers.
    pub(super) async fn sqlite_ddl(&self, ns: &str, table: &str) -> Result<Vec<String>> {
        let Backend::Sqlite { pool, .. } = &self.backend else { return Ok(vec![]) };
        // Schema names can't be bound, so quote them as identifiers; the table name is bound.
        let sql = format!(
            "SELECT sql FROM {}.sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL \
             ORDER BY CASE type WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 0 END, rowid",
            quote_ansi(ns)
        );
        Ok(sqlx::query_scalar(AssertSqlSafe(sql)).bind(table).fetch_all(pool).await?)
    }

    /// `SHOW CREATE TABLE` / `SHOW CREATE VIEW`.
    async fn mysql_ddl(&self, ns: &str, table: &str) -> Result<Vec<String>> {
        let kind = self
            .meta_strings(
                "SELECT TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
                &[ns, table],
            )
            .await?;
        let Some(kind) = kind.into_iter().next().and_then(|r| r.into_iter().next().flatten()) else {
            return Ok(vec![]);
        };
        let what = if kind.to_uppercase().contains("VIEW") { "VIEW" } else { "TABLE" };
        // SHOW takes no parameters: the name is quoted as an identifier.
        let rows = self.meta_dynamic(format!("SHOW CREATE {what} {}", self.qualified(ns, table))).await?;
        Ok(rows.into_iter().next().and_then(|r| r.into_iter().nth(1).flatten()).into_iter().collect())
    }

    /// Reads a Postgres table or view from the catalogs.
    pub(super) async fn pg_relation(&self, ns: &str, table: &str) -> Result<PgRelation> {
        let binds = [ns, table];
        let rel = self.meta_strings(PG_REL, &binds).await?;
        let Some(rel) = rel.into_iter().next() else { return Err(Error::msg("No such table or view")) };
        Ok(PgRelation::from_rows(
            ns,
            table,
            &rel,
            self.meta_strings(PG_COLUMNS, &binds).await?,
            self.meta_strings(PG_CONSTRAINTS, &binds).await?,
            self.meta_strings(PG_INDEXES, &binds).await?,
            self.meta_strings(PG_TRIGGERS, &binds).await?,
            self.meta_strings(PG_SEQUENCES, &binds).await?,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(cells: &[Option<&str>]) -> Vec<Option<String>> {
        cells.iter().map(|c| c.map(str::to_owned)).collect()
    }

    /// Catalog rows as the queries above return them for:
    /// CREATE TABLE app."Order" (id bigint GENERATED ALWAYS AS IDENTITY, n serial, customer_id int NOT NULL
    ///   REFERENCES app.customer, label text COLLATE "C" DEFAULT 'x', total numeric(10,2),
    ///   doubled numeric GENERATED ALWAYS AS (total * 2) STORED, CHECK (total >= 0));
    fn order_table() -> PgRelation {
        PgRelation::from_rows(
            "app",
            "Order",
            &row(&[Some("r"), Some("p"), Some("Customer's orders"), None]),
            vec![
                row(&[Some("id"), Some("bigint"), Some("YES"), None, Some("a"), Some(""), None, None, None]),
                row(&[
                    Some("n"),
                    Some("integer"),
                    Some("YES"),
                    Some("nextval('app.\"Order_n_seq\"'::regclass)"),
                    Some(""),
                    Some(""),
                    None,
                    None,
                    None,
                ]),
                row(&[Some("customer_id"), Some("integer"), Some("YES"), None, Some(""), Some(""), None, None, None]),
                row(&[
                    Some("label"),
                    Some("text"),
                    Some("NO"),
                    Some("'x'::text"),
                    Some(""),
                    Some(""),
                    Some("pg_catalog"),
                    Some("C"),
                    Some("Shown on the invoice"),
                ]),
                row(&[Some("total"), Some("numeric(10,2)"), Some("NO"), None, Some(""), Some(""), None, None, None]),
                row(&[
                    Some("doubled"),
                    Some("numeric"),
                    Some("NO"),
                    Some("(total * (2)::numeric)"),
                    Some(""),
                    Some("s"),
                    None,
                    None,
                    None,
                ]),
            ],
            vec![
                row(&[Some("Order_pkey"), Some("p"), Some("PRIMARY KEY (id)")]),
                row(&[Some("Order_total_check"), Some("c"), Some("CHECK ((total >= (0)::numeric))")]),
                row(&[
                    Some("Order_customer_id_fkey"),
                    Some("f"),
                    Some("FOREIGN KEY (customer_id) REFERENCES app.customer(id) ON DELETE CASCADE"),
                ]),
            ],
            vec![row(&[Some("CREATE INDEX order_label ON app.\"Order\" USING btree (label)")])],
            vec![],
            vec![
                row(&[Some("id"), Some("app"), Some("Order_id_seq"), Some("identity"), Some("42")]),
                row(&[Some("n"), Some("app"), Some("Order_n_seq"), Some("owned"), Some("7")]),
            ],
        )
    }

    #[test]
    fn pg_create_table() {
        let t = order_table();
        assert_eq!(
            t.create(true),
            [
                "CREATE SEQUENCE IF NOT EXISTS \"app\".\"Order_n_seq\"",
                "CREATE TABLE \"app\".\"Order\" (\n    \
                 \"id\" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,\n    \
                 \"n\" integer DEFAULT nextval('app.\"Order_n_seq\"'::regclass) NOT NULL,\n    \
                 \"customer_id\" integer NOT NULL,\n    \
                 \"label\" text COLLATE \"pg_catalog\".\"C\" DEFAULT 'x'::text,\n    \
                 \"total\" numeric(10,2),\n    \
                 \"doubled\" numeric GENERATED ALWAYS AS ((total * (2)::numeric)) STORED,\n    \
                 CONSTRAINT \"Order_pkey\" PRIMARY KEY (id),\n    \
                 CONSTRAINT \"Order_total_check\" CHECK ((total >= (0)::numeric)),\n    \
                 CONSTRAINT \"Order_customer_id_fkey\" FOREIGN KEY (customer_id) REFERENCES app.customer(id) ON DELETE CASCADE\n)",
                "ALTER SEQUENCE \"app\".\"Order_n_seq\" OWNED BY \"app\".\"Order\".\"n\"",
            ]
        );
        // For dumps: foreign keys come later, as ALTER TABLE.
        assert!(!t.create(false)[1].contains("FOREIGN KEY"));
        assert_eq!(
            t.foreign_keys(),
            ["ALTER TABLE \"app\".\"Order\" ADD CONSTRAINT \"Order_customer_id_fkey\" FOREIGN KEY (customer_id) \
              REFERENCES app.customer(id) ON DELETE CASCADE"]
        );
    }

    #[test]
    fn pg_comments_and_sequence_values() {
        let t = order_table();
        assert_eq!(
            t.comments(),
            [
                "COMMENT ON TABLE \"app\".\"Order\" IS 'Customer''s orders'",
                "COMMENT ON COLUMN \"app\".\"Order\".\"label\" IS 'Shown on the invoice'",
            ]
        );
        assert_eq!(
            t.sequence_values(),
            [
                "SELECT pg_catalog.setval(pg_get_serial_sequence('\"app\".\"Order\"', 'id'), 42, true)",
                "SELECT pg_catalog.setval('\"app\".\"Order_n_seq\"', 7, true)",
            ]
        );
    }

    #[test]
    fn pg_full_ddl_script() {
        let ddl = order_table().ddl();
        assert!(ddl.starts_with("CREATE SEQUENCE IF NOT EXISTS \"app\".\"Order_n_seq\";\n\nCREATE TABLE"));
        assert!(ddl.contains(";\n\nCREATE INDEX order_label ON app.\"Order\" USING btree (label);\n"));
        assert!(ddl.ends_with("IS 'Shown on the invoice';\n"));
    }

    #[test]
    fn pg_hostile_names_stay_quoted() {
        let t = PgRelation::from_rows(
            "s\"; DROP SCHEMA x; --",
            "t'\"",
            &row(&[Some("r"), Some("p"), Some("it's\n-- fine"), None]),
            vec![row(&[Some("c\"x"), Some("text"), Some("NO"), None, Some(""), Some(""), None, None, None])],
            vec![],
            vec![],
            vec![],
            vec![row(&[Some("c\"x"), Some("s'q"), Some("q\"s"), Some("default"), Some("1; DROP TABLE x")])],
        );
        assert_eq!(
            t.create(true),
            [
                "CREATE SEQUENCE IF NOT EXISTS \"s'q\".\"q\"\"s\"",
                "CREATE TABLE \"s\"\"; DROP SCHEMA x; --\".\"t'\"\"\" (\n    \"c\"\"x\" text\n)",
            ]
        );
        assert_eq!(t.comments(), ["COMMENT ON TABLE \"s\"\"; DROP SCHEMA x; --\".\"t'\"\"\" IS 'it''s\n-- fine'"]);
        assert!(t.sequence_values().is_empty(), "a value that isn't a number is dropped");
    }

    #[test]
    fn pg_views_and_empty_tables() {
        let view = PgRelation::from_rows(
            "public",
            "v",
            &row(&[Some("v"), Some("p"), None, Some(" SELECT 1 AS one;")]),
            vec![],
            vec![],
            vec![],
            vec![],
            vec![],
        );
        assert_eq!(view.ddl(), "CREATE VIEW \"public\".\"v\" AS\nSELECT 1 AS one;\n");
        let mat = PgRelation { kind: "m".into(), ..view };
        assert!(mat.ddl().starts_with("CREATE MATERIALIZED VIEW \"public\".\"v\" AS\n"));

        let empty = PgRelation {
            schema: "public".into(),
            name: "e".into(),
            kind: "r".into(),
            unlogged: true,
            ..Default::default()
        };
        assert_eq!(empty.ddl(), "CREATE UNLOGGED TABLE \"public\".\"e\" ();\n");
    }

    #[test]
    fn pg_identity_by_default_and_virtual_columns() {
        let col = |identity: &str, generated: &str, default: Option<&str>| {
            PgRelation::column_sql(&PgColumn {
                name: "c".into(),
                data_type: "integer".into(),
                identity: identity.into(),
                generated: generated.into(),
                default: default.map(Into::into),
                ..Default::default()
            })
        };
        assert_eq!(col("d", "", None), "\"c\" integer GENERATED BY DEFAULT AS IDENTITY");
        assert_eq!(col("", "v", Some("(a + 1)")), "\"c\" integer GENERATED ALWAYS AS ((a + 1)) VIRTUAL");
        assert_eq!(col("", "", Some("0")), "\"c\" integer DEFAULT 0");
        assert_eq!(col("", "", None), "\"c\" integer");
    }

    #[test]
    fn scripts_end_each_statement_once() {
        assert_eq!(script(&["CREATE TABLE a (x int)".into(), "CREATE INDEX i ON a (x);  ".into()]), {
            "CREATE TABLE a (x int);\n\nCREATE INDEX i ON a (x);\n"
        });
    }

    #[tokio::test]
    async fn sqlite_ddl_has_table_indexes_and_triggers() {
        let dir = std::env::temp_dir().join(format!("rustgrip-ddl-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Session::open(&super::super::tests::sqlite_cfg(&dir.join("d.db")), None, None).await.unwrap();
        let r = s
            .execute(
                "CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT UNIQUE, price REAL);
                 CREATE INDEX item_price ON item (price);
                 CREATE TRIGGER item_touch AFTER UPDATE ON item BEGIN SELECT 1; END;
                 CREATE TABLE other (id INTEGER);
                 CREATE VIEW cheap AS SELECT * FROM item WHERE price < 1;"
                    .into(),
                None,
            )
            .await;
        assert_eq!(r.error, None);

        let ddl = s.table_ddl("main", "item").await.unwrap();
        assert_eq!(
            ddl,
            "CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT UNIQUE, price REAL);\n\n\
             CREATE INDEX item_price ON item (price);\n\n\
             CREATE TRIGGER item_touch AFTER UPDATE ON item BEGIN SELECT 1; END;\n",
            "no autoindex (no sql), nothing from the other table"
        );
        assert_eq!(
            s.table_ddl("main", "cheap").await.unwrap(),
            "CREATE VIEW cheap AS SELECT * FROM item WHERE price < 1;\n"
        );
        // A quote in the name is just data: bound, not spliced into the query.
        assert_eq!(s.table_ddl("main", "x' OR '1'='1").await.unwrap_err().to_string(), "No such table or view");
        assert!(s.table_ddl("nope\"", "item").await.is_err(), "unknown schema");

        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
