//! The whole structure of a schema in a few catalog queries (not a few per table), for the
//! schema comparison: tables and views, their columns, keys, indexes, checks and view
//! definitions. The diff and the migration script are computed by the frontend (`schemaDiff.ts`).
//! Child module of `db` (like `ddl`), so it can reach the session's pools.

use std::collections::BTreeMap;

use super::*;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotIndex {
    pub name: String,
    /// `(expression)` for an expression part.
    pub columns: Vec<String>,
    pub unique: bool,
    pub primary: bool,
    /// Backs a constraint (Postgres UNIQUE / PRIMARY KEY, SQLite UNIQUE in the table definition):
    /// dropped with the constraint, not with DROP INDEX.
    pub constraint: bool,
    /// `pg_get_indexdef` on Postgres (expressions, WHERE, method), the stored `sql` on SQLite.
    pub definition: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotCheck {
    pub name: String,
    /// `CHECK (...)`.
    pub definition: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotTable {
    pub name: String,
    /// "table" or "view".
    pub kind: String,
    pub columns: Vec<ColumnInfo>,
    pub foreign_keys: Vec<ForeignKey>,
    pub indexes: Vec<SnapshotIndex>,
    pub checks: Vec<SnapshotCheck>,
    /// View: its query (Postgres, MySQL) or its `CREATE VIEW` (SQLite). SQLite table: its `CREATE TABLE`.
    pub definition: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaSnapshot {
    pub tables: Vec<SnapshotTable>,
}

type Rows = Vec<Vec<Option<String>>>;

/// The catalog rows of a schema, before they're grouped by table.
struct Raw {
    /// name, kind ("table" / "view"), definition
    tables: Rows,
    /// table, column, type, nullable (YES/NO), key (PRI/''), default, extra
    columns: Rows,
    /// as `group_foreign_keys` wants them
    fks: Rows,
    /// table, index, column, unique (YES/NO), primary (YES/NO), constraint (YES/NO), definition
    indexes: Rows,
    /// table, name, definition
    checks: Rows,
}

const PG_TABLES: &str = "SELECT c.relname::text, CASE WHEN c.relkind = 'v' THEN 'view' ELSE 'table' END, \
       CASE WHEN c.relkind = 'v' THEN pg_get_viewdef(c.oid) END \
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v') AND NOT c.relispartition ORDER BY 1";

const PG_COLUMNS: &str = "SELECT c.relname::text, a.attname::text, format_type(a.atttypid, a.atttypmod), \
       CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END, \
       CASE WHEN EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary \
         AND a.attnum = ANY(i.indkey)) THEN 'PRI' ELSE '' END, \
       pg_get_expr(d.adbin, d.adrelid), \
       CASE WHEN a.attgenerated = 's' THEN 'generated' WHEN a.attidentity = 'a' THEN 'identity always' \
         WHEN a.attidentity = 'd' THEN 'identity' END \
     FROM pg_attribute a \
     JOIN pg_class c ON c.oid = a.attrelid \
     JOIN pg_namespace n ON n.oid = c.relnamespace \
     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v') AND NOT c.relispartition \
       AND a.attnum > 0 AND NOT a.attisdropped \
     ORDER BY c.relname, a.attnum";

const PG_INDEXES: &str = "SELECT t.relname::text, i.relname::text, COALESCE(a.attname::text, '(expression)'), \
       CASE WHEN ix.indisunique THEN 'YES' ELSE 'NO' END, CASE WHEN ix.indisprimary THEN 'YES' ELSE 'NO' END, \
       CASE WHEN EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = ix.indexrelid AND k.conrelid = t.oid \
         AND k.contype IN ('p', 'u', 'x')) THEN 'YES' ELSE 'NO' END, \
       pg_get_indexdef(ix.indexrelid) \
     FROM pg_index ix \
     JOIN pg_class t ON t.oid = ix.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace \
     JOIN pg_class i ON i.oid = ix.indexrelid \
     CROSS JOIN LATERAL unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord) \
     LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND k.attnum > 0 \
     WHERE n.nspname = $1 AND t.relkind IN ('r', 'p') AND NOT t.relispartition \
       AND k.ord <= ix.indnkeyatts \
     ORDER BY 1, 2, k.ord";

const PG_CHECKS: &str = "SELECT t.relname::text, c.conname::text, pg_get_constraintdef(c.oid) \
     FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace \
     WHERE n.nspname = $1 AND c.contype = 'c' ORDER BY 1, 2";

const MY_TABLES: &str = "SELECT t.TABLE_NAME, CASE WHEN t.TABLE_TYPE LIKE '%VIEW%' THEN 'view' ELSE 'table' END, v.VIEW_DEFINITION \
     FROM information_schema.TABLES t \
     LEFT JOIN information_schema.VIEWS v ON v.TABLE_SCHEMA = t.TABLE_SCHEMA AND v.TABLE_NAME = t.TABLE_NAME \
     WHERE t.TABLE_SCHEMA = ? ORDER BY t.TABLE_NAME";

const MY_COLUMNS: &str = "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_DEFAULT, EXTRA \
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION";

const MY_INDEXES: &str = "SELECT TABLE_NAME, INDEX_NAME, COALESCE(COLUMN_NAME, '(expression)'), \
       CASE WHEN NON_UNIQUE = 0 THEN 'YES' ELSE 'NO' END, CASE WHEN INDEX_NAME = 'PRIMARY' THEN 'YES' ELSE 'NO' END, \
       CASE WHEN INDEX_NAME = 'PRIMARY' THEN 'YES' ELSE 'NO' END, NULL \
     FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX";

/// MariaDB has the table name in CHECK_CONSTRAINTS (and column checks named after their column).
const MARIADB_CHECKS: &str = "SELECT TABLE_NAME, CONSTRAINT_NAME, CONCAT('CHECK (', CHECK_CLAUSE, ')') \
     FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? ORDER BY 1, 2";
/// MySQL 8.0.16+.
const MYSQL_CHECKS: &str = "SELECT tc.TABLE_NAME, cc.CONSTRAINT_NAME, CONCAT('CHECK (', cc.CHECK_CLAUSE, ')') \
     FROM information_schema.TABLE_CONSTRAINTS tc \
     JOIN information_schema.CHECK_CONSTRAINTS cc ON cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA \
       AND cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME \
     WHERE tc.CONSTRAINT_TYPE = 'CHECK' AND tc.TABLE_SCHEMA = ? ORDER BY 1, 2";

impl Session {
    /// Every table and view of `ns` with its columns, keys, indexes, checks and definition.
    pub async fn schema_snapshot(&self, ns: &str) -> Result<SchemaSnapshot> {
        let sqlite = matches!(self.backend, Backend::Sqlite { .. });
        let raw = match &self.backend {
            Backend::Sqlite { .. } => self.sqlite_raw(ns).await?,
            Backend::MySql { .. } => {
                let checks = match self.meta_strings(MARIADB_CHECKS, &[ns]).await {
                    Ok(rows) => rows,
                    // Older servers have no CHECK_CONSTRAINTS: no checks then.
                    Err(_) => self.meta_strings(MYSQL_CHECKS, &[ns]).await.unwrap_or_default(),
                };
                Raw {
                    tables: self.meta_strings(MY_TABLES, &[ns]).await?,
                    columns: self.meta_strings(MY_COLUMNS, &[ns]).await?,
                    fks: self.meta_strings(my_fk!("k.TABLE_SCHEMA = ?"), &[ns]).await?,
                    indexes: self.meta_strings(MY_INDEXES, &[ns]).await?,
                    checks,
                }
            }
            Backend::Postgres { .. } => Raw {
                tables: self.meta_strings(PG_TABLES, &[ns]).await?,
                columns: self.meta_strings(PG_COLUMNS, &[ns]).await?,
                fks: self.meta_strings(pg_fk!("n.nspname = $1"), &[ns]).await?,
                indexes: self.meta_strings(PG_INDEXES, &[ns]).await?,
                checks: self.meta_strings(PG_CHECKS, &[ns]).await?,
            },
        };
        Ok(assemble(raw, sqlite))
    }

    async fn sqlite_raw(&self, ns: &str) -> Result<Raw> {
        // Schema names can't be bound: quoted as an identifier, and as a literal for the pragmas.
        let q = quote_ansi(ns);
        let lit = ddl::lit(ns);
        let user = "m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\'";
        let tables = self
            .meta_dynamic(format!(
                "SELECT m.name, m.type, m.sql FROM {q}.sqlite_master m WHERE m.type IN ('table', 'view') AND {user} ORDER BY m.name"
            ))
            .await?;
        // The primary key order (pk = 1, 2...) goes in `extra` for a moment: see below.
        let columns = self
            .meta_dynamic(format!(
                "SELECT m.name, p.name, p.type, CASE WHEN p.\"notnull\" = 1 THEN 'NO' ELSE 'YES' END, \
                   CASE WHEN p.pk > 0 THEN 'PRI' ELSE '' END, p.dflt_value, p.pk \
                 FROM {q}.sqlite_master m JOIN pragma_table_info(m.name, {lit}) p \
                 WHERE m.type IN ('table', 'view') AND {user} ORDER BY m.name, p.cid"
            ))
            .await?;
        let fks = self
            .meta_dynamic(format!(
                "SELECT 'fk_' || f.id, {lit}, m.name, f.\"from\", {lit}, f.\"table\", COALESCE(f.\"to\", ''), \
                   f.on_update, f.on_delete \
                 FROM {q}.sqlite_master m JOIN pragma_foreign_key_list(m.name, {lit}) f \
                 WHERE m.type = 'table' AND {user} ORDER BY m.name, f.id, f.seq"
            ))
            .await?;
        // The primary key comes from the columns (an INTEGER PRIMARY KEY has no index).
        let indexes = self
            .meta_dynamic(format!(
                "SELECT m.name, il.name, COALESCE(ii.name, '(expression)'), CASE WHEN il.\"unique\" THEN 'YES' ELSE 'NO' END, \
                   'NO', CASE WHEN il.origin = 'u' THEN 'YES' ELSE 'NO' END, s.sql \
                 FROM {q}.sqlite_master m JOIN pragma_index_list(m.name, {lit}) il \
                 JOIN pragma_index_info(il.name, {lit}) ii \
                 LEFT JOIN {q}.sqlite_master s ON s.type = 'index' AND s.name = il.name \
                 WHERE m.type = 'table' AND {user} AND il.origin <> 'pk' ORDER BY m.name, il.name, ii.seqno"
            ))
            .await?;
        Ok(Raw { tables, columns, fks, indexes, checks: vec![] })
    }
}

/// Groups the catalog rows by table. SQLite column rows carry their primary key position in
/// `extra` (MySQL / Postgres rows their real EXTRA): it becomes a PRIMARY index, then `extra` is cleared.
fn assemble(raw: Raw, sqlite: bool) -> SchemaSnapshot {
    let get = |r: &Vec<Option<String>>, i: usize| r.get(i).cloned().flatten();
    let mut tables: BTreeMap<String, SnapshotTable> = BTreeMap::new();
    for r in &raw.tables {
        let name = get(r, 0).unwrap_or_default();
        let kind = get(r, 1).unwrap_or_default();
        tables.insert(
            name.clone(),
            SnapshotTable {
                name,
                kind: if kind.contains("view") { "view".into() } else { "table".into() },
                columns: vec![],
                foreign_keys: vec![],
                indexes: vec![],
                checks: vec![],
                definition: get(r, 2),
            },
        );
    }
    // SQLite: (table, pk position, column).
    let mut sqlite_pk: Vec<(String, i64, String)> = Vec::new();
    for r in &raw.columns {
        let Some(t) = tables.get_mut(&get(r, 0).unwrap_or_default()) else { continue };
        let mut extra = get(r, 6).filter(|e| !e.is_empty());
        if sqlite {
            if let Some(pos) = extra.as_deref().and_then(|e| e.parse::<i64>().ok()).filter(|p| *p > 0) {
                sqlite_pk.push((t.name.clone(), pos, get(r, 1).unwrap_or_default()));
            }
            extra = None;
        }
        t.columns.push(ColumnInfo {
            name: get(r, 1).unwrap_or_default(),
            data_type: get(r, 2).unwrap_or_default(),
            nullable: get(r, 3).as_deref() != Some("NO"),
            primary_key: get(r, 4).as_deref() == Some("PRI"),
            default: get(r, 5),
            extra,
        });
    }
    sqlite_pk.sort();
    for (table, _, column) in sqlite_pk {
        let t = tables.get_mut(&table).expect("table of a column");
        if t.kind != "table" {
            continue;
        }
        match t.indexes.last_mut() {
            Some(ix) if ix.primary => ix.columns.push(column),
            _ => t.indexes.push(SnapshotIndex {
                name: "PRIMARY".into(),
                columns: vec![column],
                unique: true,
                primary: true,
                constraint: true,
                definition: None,
            }),
        }
    }
    for fk in group_foreign_keys(raw.fks) {
        if let Some(t) = tables.get_mut(&fk.table) {
            t.foreign_keys.push(fk);
        }
    }
    for r in &raw.indexes {
        let Some(t) = tables.get_mut(&get(r, 0).unwrap_or_default()) else { continue };
        let (name, column) = (get(r, 1).unwrap_or_default(), get(r, 2).unwrap_or_default());
        match t.indexes.last_mut() {
            Some(ix) if ix.name == name => ix.columns.push(column),
            _ => t.indexes.push(SnapshotIndex {
                name,
                columns: vec![column],
                unique: get(r, 3).as_deref() == Some("YES"),
                primary: get(r, 4).as_deref() == Some("YES"),
                constraint: get(r, 5).as_deref() == Some("YES"),
                definition: get(r, 6),
            }),
        }
    }
    for r in &raw.checks {
        if let Some(t) = tables.get_mut(&get(r, 0).unwrap_or_default()) {
            t.checks
                .push(SnapshotCheck { name: get(r, 1).unwrap_or_default(), definition: get(r, 2).unwrap_or_default() });
        }
    }
    SchemaSnapshot { tables: tables.into_values().collect() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn sqlite_snapshot() {
        let dir = std::env::temp_dir().join(format!("rustgrip-snapshot-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = Session::open(&super::super::tests::sqlite_cfg(&dir.join("t.db")), None, None).await.unwrap();
        let r = s
            .execute(
                "CREATE TABLE team (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
                 CREATE TABLE member (team_id INTEGER REFERENCES team ON DELETE CASCADE, login TEXT DEFAULT 'x',
                   PRIMARY KEY (login, team_id));
                 CREATE INDEX member_team ON member (team_id) WHERE team_id > 0;
                 CREATE VIEW teams AS SELECT name FROM team;"
                    .into(),
                None,
            )
            .await;
        assert_eq!(r.error, None);
        let snap = s.schema_snapshot("main").await.unwrap();
        let kinds: Vec<_> = snap.tables.iter().map(|t| (t.name.as_str(), t.kind.as_str())).collect();
        assert_eq!(kinds, [("member", "table"), ("team", "table"), ("teams", "view")]);

        let member = &snap.tables[0];
        assert_eq!(member.columns[1].default.as_deref(), Some("'x'"));
        assert_eq!(member.columns[1].extra, None);
        // The primary key comes from the columns, in key order.
        assert_eq!(
            member.indexes[0],
            SnapshotIndex {
                name: "PRIMARY".into(),
                columns: vec!["login".into(), "team_id".into()],
                unique: true,
                primary: true,
                constraint: true,
                definition: None,
            }
        );
        let partial = member.indexes.iter().find(|i| i.name == "member_team").unwrap();
        assert!(partial.definition.as_deref().unwrap().contains("WHERE team_id > 0"));
        assert_eq!(member.foreign_keys[0].ref_table, "team");
        assert_eq!(member.foreign_keys[0].on_delete, "CASCADE");

        let team = &snap.tables[1];
        assert_eq!(team.indexes[0].columns, ["id"]);
        let unique = &team.indexes[1];
        assert!(unique.unique && unique.constraint && !unique.primary && unique.definition.is_none());
        assert!(team.definition.as_deref().unwrap().starts_with("CREATE TABLE team"));
        assert!(snap.tables[2].definition.as_deref().unwrap().starts_with("CREATE VIEW teams"));
        s.close().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
