//! Postgres schema dumps: what a schema holds besides its tables (extensions it uses, types,
//! functions, views, triggers), the order to create and drop it all, and the dump body.
//! Child module of `transfer`, so it streams the rows with the same formatter.
//!
//! Names only go into catalog queries as bound parameters. Identifiers written back are quoted
//! with `quote_ansi`, text with `lit`; what the server renders (`pg_get_functiondef`,
//! `format_type`, `pg_get_constraintdef`, `pg_get_expr`) is already valid SQL. Names in `-- `
//! lines go through `comment` (see `section`).

use std::collections::{HashMap, HashSet};

use super::super::ddl::{PgColumn, PgRelation, PgSeqOptions, PgSeqUse, PgSequence, lit};
use super::*;

/// Header of a Postgres dump, after the name, server version and date.
pub(super) const HEADER: &str = "\
-- Structure rebuilt from the catalogs, in this order: what the restore replaces is dropped, then the
-- extensions the schema uses, sequences, types (enums, composites, domains, ranges) and functions /
-- procedures in dependency order, the tables (partitioned tables with their partitions, inheritance)
-- each followed by its data, then foreign keys, indexes, views and materialized views in dependency
-- order, triggers and comments. Triggers are created after the data, so restoring doesn't fire them.
-- Function bodies aren't checked on restore (check_function_bodies is off): a mistake in one only
-- shows when it's called.
-- Not included: grants and owners, row-level security policies, rules, aggregates, operators,
-- base types written in C, foreign tables, publications, statistics objects, storage parameters.
-- Dropped first: the schema's views, tables, sequences, functions and types that the dump creates
-- (extensions are kept). An object outside the dump that depends on them makes the restore fail.
";

/// Identity, serial and default sequences come with their tables; these are the others.
const PG_FREE_SEQUENCES: &str = "SELECT s.relname::text, ps.last_value::text, \
       format_type(q.seqtypid, NULL), q.seqstart::text, q.seqincrement::text, \
       q.seqmin::text, q.seqmax::text, q.seqcache::text, CASE WHEN q.seqcycle THEN 'YES' ELSE 'NO' END \
     FROM pg_class s JOIN pg_namespace n ON n.oid = s.relnamespace \
     JOIN pg_sequence q ON q.seqrelid = s.oid \
     LEFT JOIN pg_sequences ps ON ps.schemaname = n.nspname AND ps.sequencename = s.relname \
     WHERE n.nspname = $1 AND s.relkind = 'S' AND NOT EXISTS (SELECT 1 FROM pg_depend d \
       WHERE d.classid = 'pg_class'::regclass AND d.objid = s.oid AND d.deptype IN ('i', 'e')) \
     ORDER BY 1";

// Objects created by an extension (`pg_depend` deptype 'e') come back with the extension.
const PG_RELATIONS: &str = "SELECT c.oid::text, c.relname::text \
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm') AND NOT EXISTS (SELECT 1 FROM pg_depend e \
       WHERE e.classid = 'pg_class'::regclass AND e.objid = c.oid AND e.deptype = 'e') \
     ORDER BY c.relname";

// Enums, domains, ranges, and composite types made with CREATE TYPE (not the row types of tables).
const PG_TYPES: &str = "SELECT t.oid::text, t.typname::text, t.typtype::text, obj_description(t.oid, 'pg_type'), \
       CASE WHEN t.typtype = 'd' THEN format_type(t.typbasetype, t.typtypmod) END, \
       pg_get_expr(t.typdefaultbin, 'pg_type'::regclass), CASE WHEN t.typnotnull THEN 'YES' ELSE 'NO' END, \
       cn.nspname::text, co.collname::text \
     FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
     LEFT JOIN pg_type bt ON bt.oid = t.typbasetype \
     LEFT JOIN pg_collation co ON co.oid = t.typcollation AND t.typtype = 'd' AND t.typcollation <> bt.typcollation \
     LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace \
     WHERE n.nspname = $1 AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND EXISTS \
         (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c'))) \
       AND NOT EXISTS (SELECT 1 FROM pg_depend e \
         WHERE e.classid = 'pg_type'::regclass AND e.objid = t.oid AND e.deptype = 'e') \
     ORDER BY t.typname";

const PG_ENUM_LABELS: &str = "SELECT e.enumtypid::text, e.enumlabel::text \
     FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid JOIN pg_namespace n ON n.oid = t.typnamespace \
     WHERE n.nspname = $1 ORDER BY e.enumtypid, e.enumsortorder";

const PG_TYPE_ATTRIBUTES: &str = "SELECT t.oid::text, a.attname::text, format_type(a.atttypid, a.atttypmod), \
       cn.nspname::text, co.collname::text \
     FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
     JOIN pg_attribute a ON a.attrelid = t.typrelid JOIN pg_type at ON at.oid = a.atttypid \
     LEFT JOIN pg_collation co ON co.oid = a.attcollation AND a.attcollation <> at.typcollation \
     LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace \
     WHERE n.nspname = $1 AND t.typtype = 'c' AND a.attnum > 0 AND NOT a.attisdropped \
     ORDER BY t.oid, a.attnum";

const PG_DOMAIN_CHECKS: &str = "SELECT co.contypid::text, co.conname::text, pg_get_constraintdef(co.oid), \
       CASE WHEN co.convalidated THEN 'YES' ELSE 'NO' END \
     FROM pg_constraint co JOIN pg_type t ON t.oid = co.contypid JOIN pg_namespace n ON n.oid = t.typnamespace \
     WHERE n.nspname = $1 AND co.contype = 'c' ORDER BY co.contypid, co.conname";

// The multirange type exists from Postgres 14: read through to_jsonb so older servers work too.
const PG_RANGES: &str = "SELECT r.rngtypid::text, format_type(r.rngsubtype, NULL), \
       ocn.nspname::text, oc.opcname::text, cn.nspname::text, co.collname::text, \
       pn.nspname::text, p.proname::text, mn.nspname::text, mt.typname::text \
     FROM pg_range r JOIN pg_type t ON t.oid = r.rngtypid JOIN pg_namespace n ON n.oid = t.typnamespace \
     JOIN pg_type st ON st.oid = r.rngsubtype \
     LEFT JOIN pg_opclass oc ON oc.oid = r.rngsubopc AND NOT oc.opcdefault \
     LEFT JOIN pg_namespace ocn ON ocn.oid = oc.opcnamespace \
     LEFT JOIN pg_collation co ON co.oid = r.rngcollation AND r.rngcollation <> st.typcollation \
     LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace \
     LEFT JOIN pg_proc p ON p.oid = r.rngsubdiff LEFT JOIN pg_namespace pn ON pn.oid = p.pronamespace \
     LEFT JOIN pg_type mt ON mt.oid = (to_jsonb(r) ->> 'rngmultitypid')::oid \
     LEFT JOIN pg_namespace mn ON mn.oid = mt.typnamespace \
     WHERE n.nspname = $1";

// Functions, procedures and window functions (aggregates have no pg_get_functiondef); not the
// constructors a range type makes for itself (deptype 'i') nor extension members ('e').
const PG_FUNCTIONS: &str = "SELECT p.oid::text, p.proname::text, p.prokind::text, \
       pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid), obj_description(p.oid, 'pg_proc') \
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
     WHERE n.nspname = $1 AND p.prokind IN ('f', 'p', 'w') AND NOT EXISTS (SELECT 1 FROM pg_depend e \
       WHERE e.classid = 'pg_proc'::regclass AND e.objid = p.oid AND e.deptype IN ('e', 'i')) \
     ORDER BY p.proname, 4";

// Extensions owning something the schema's objects use (a column type, a function in a
// default, an operator class in an index...), or living in the schema. The element type stands
// for an array type. plpgsql is in every database.
const PG_EXTENSIONS: &str = "WITH ns AS (SELECT oid FROM pg_namespace WHERE nspname = $1), \
     objs(classid, objid) AS ( \
       SELECT 'pg_class'::regclass::oid, c.oid FROM pg_class c JOIN ns ON ns.oid = c.relnamespace \
       UNION ALL SELECT 'pg_type'::regclass::oid, t.oid FROM pg_type t JOIN ns ON ns.oid = t.typnamespace \
       UNION ALL SELECT 'pg_proc'::regclass::oid, p.oid FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace \
       UNION ALL SELECT 'pg_constraint'::regclass::oid, co.oid FROM pg_constraint co \
         JOIN ns ON ns.oid = co.connamespace \
       UNION ALL SELECT 'pg_attrdef'::regclass::oid, ad.oid FROM pg_attrdef ad \
         JOIN pg_class c ON c.oid = ad.adrelid JOIN ns ON ns.oid = c.relnamespace \
       UNION ALL SELECT 'pg_rewrite'::regclass::oid, rw.oid FROM pg_rewrite rw \
         JOIN pg_class c ON c.oid = rw.ev_class JOIN ns ON ns.oid = c.relnamespace \
       UNION ALL SELECT 'pg_trigger'::regclass::oid, tg.oid FROM pg_trigger tg \
         JOIN pg_class c ON c.oid = tg.tgrelid JOIN ns ON ns.oid = c.relnamespace), \
     refs(classid, objid) AS ( \
       SELECT d.refclassid, d.refobjid FROM pg_depend d \
         JOIN objs o ON o.classid = d.classid AND o.objid = d.objid \
       UNION SELECT 'pg_type'::regclass::oid, t.typelem FROM pg_depend d \
         JOIN objs o ON o.classid = d.classid AND o.objid = d.objid \
         JOIN pg_type t ON d.refclassid = 'pg_type'::regclass AND t.oid = d.refobjid AND t.typelem <> 0) \
     SELECT e.extname::text, en.nspname::text FROM refs r \
       JOIN pg_depend m ON m.classid = r.classid AND m.objid = r.objid \
         AND m.refclassid = 'pg_extension'::regclass AND m.deptype = 'e' \
       JOIN pg_extension e ON e.oid = m.refobjid JOIN pg_namespace en ON en.oid = e.extnamespace \
       WHERE e.extname <> 'plpgsql' \
     UNION SELECT e.extname::text, en.nspname::text FROM pg_extension e \
       JOIN ns ON ns.oid = e.extnamespace JOIN pg_namespace en ON en.oid = e.extnamespace \
       WHERE e.extname <> 'plpgsql' \
     ORDER BY 1";

// Dependencies between the schema's objects, each one named by what the dump creates:
// t (type, an array type stands for its element), f (function), r (table or view; a table's row
// type, a default, a constraint or a view's rule stands for its table / view).
const PG_DEPENDENCIES: &str = "WITH ns AS (SELECT oid FROM pg_namespace WHERE nspname = $1), \
     node(classid, objid, kind, node) AS ( \
       SELECT 'pg_type'::regclass::oid, t.oid, \
           CASE WHEN c.relkind IN ('r', 'p', 'v', 'm') THEN 'r' ELSE 't' END, \
           CASE WHEN c.relkind IN ('r', 'p', 'v', 'm') THEN c.oid ELSE t.oid END \
         FROM pg_type t JOIN ns ON ns.oid = t.typnamespace LEFT JOIN pg_class c ON c.oid = t.typrelid \
         WHERE NOT EXISTS (SELECT 1 FROM pg_type el WHERE el.typarray = t.oid) \
       UNION ALL SELECT 'pg_type'::regclass::oid, t.oid, \
           CASE WHEN c.relkind IN ('r', 'p', 'v', 'm') THEN 'r' ELSE 't' END, \
           CASE WHEN c.relkind IN ('r', 'p', 'v', 'm') THEN c.oid ELSE el.oid END \
         FROM pg_type t JOIN ns ON ns.oid = t.typnamespace JOIN pg_type el ON el.typarray = t.oid \
         LEFT JOIN pg_class c ON c.oid = el.typrelid \
       UNION ALL SELECT 'pg_class'::regclass::oid, c.oid, CASE WHEN c.relkind = 'c' THEN 't' ELSE 'r' END, \
           CASE WHEN c.relkind = 'c' THEN c.reltype ELSE c.oid END \
         FROM pg_class c JOIN ns ON ns.oid = c.relnamespace \
       UNION ALL SELECT 'pg_proc'::regclass::oid, p.oid, 'f', p.oid FROM pg_proc p JOIN ns ON ns.oid = p.pronamespace \
       UNION ALL SELECT 'pg_constraint'::regclass::oid, co.oid, CASE WHEN co.contypid <> 0 THEN 't' ELSE 'r' END, \
           CASE WHEN co.contypid <> 0 THEN co.contypid ELSE co.conrelid END \
         FROM pg_constraint co JOIN ns ON ns.oid = co.connamespace \
       UNION ALL SELECT 'pg_attrdef'::regclass::oid, ad.oid, 'r', ad.adrelid FROM pg_attrdef ad \
         JOIN pg_class c ON c.oid = ad.adrelid JOIN ns ON ns.oid = c.relnamespace \
       UNION ALL SELECT 'pg_rewrite'::regclass::oid, rw.oid, 'r', rw.ev_class FROM pg_rewrite rw \
         JOIN pg_class c ON c.oid = rw.ev_class JOIN ns ON ns.oid = c.relnamespace) \
     SELECT DISTINCT s.kind, s.node::text, r.kind, r.node::text FROM pg_depend d \
       JOIN node s ON s.classid = d.classid AND s.objid = d.objid \
       JOIN node r ON r.classid = d.refclassid AND r.objid = d.refobjid \
     WHERE d.deptype IN ('n', 'a', 'i') AND (s.kind <> r.kind OR s.node <> r.node)";

type Rows = Vec<Vec<Option<String>>>;
type Parts = Vec<(&'static str, Vec<String>)>;

fn cell(r: &[Option<String>], i: usize) -> Option<String> {
    r.get(i).cloned().flatten()
}

fn qualify(schema: &str, name: &str) -> String {
    format!("{}.{}", quote_ansi(schema), quote_ansi(name))
}

fn qualify_pair(p: &(String, String)) -> String {
    qualify(&p.0, &p.1)
}

/// A field of a composite type.
#[derive(Debug, Clone, PartialEq)]
pub struct PgAttribute {
    pub name: String,
    /// `format_type()`.
    pub data_type: String,
    pub collation: Option<(String, String)>,
}

/// A domain's CHECK constraint: `definition` is `pg_get_constraintdef()`.
#[derive(Debug, Clone, PartialEq)]
pub struct PgCheck {
    pub name: String,
    pub definition: String,
    /// Not validated: added after the domain with `NOT VALID` (part of `definition`).
    pub validated: bool,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PgRange {
    /// `format_type()` of the subtype.
    pub subtype: String,
    /// The subtype's operator class when it isn't the default one.
    pub opclass: Option<(String, String)>,
    pub collation: Option<(String, String)>,
    pub subdiff: Option<(String, String)>,
    pub multirange: Option<(String, String)>,
}

/// An enum, composite type, domain or range type.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PgType {
    pub oid: String,
    pub schema: String,
    pub name: String,
    /// `typtype`: e (enum), c (composite), d (domain), r (range).
    pub kind: String,
    pub comment: Option<String>,
    pub labels: Vec<String>,
    pub attributes: Vec<PgAttribute>,
    /// Domain: base type (`format_type()`), default (`pg_get_expr()`), NOT NULL, collation, checks.
    pub base: Option<String>,
    pub default: Option<String>,
    pub not_null: bool,
    pub collation: Option<(String, String)>,
    pub checks: Vec<PgCheck>,
    pub range: Option<PgRange>,
}

impl PgType {
    pub fn qualified(&self) -> String {
        qualify(&self.schema, &self.name)
    }

    fn what(&self) -> &'static str {
        if self.kind == "d" { "DOMAIN" } else { "TYPE" }
    }

    pub fn create(&self) -> Vec<String> {
        let q = self.qualified();
        match self.kind.as_str() {
            "e" => {
                let labels = self.labels.iter().map(|l| lit(l)).collect::<Vec<_>>().join(", ");
                vec![format!("CREATE TYPE {q} AS ENUM ({labels})")]
            }
            "c" => {
                let fields: Vec<String> = self
                    .attributes
                    .iter()
                    .map(|a| {
                        let collate = a.collation.as_ref().map(|c| format!(" COLLATE {}", qualify_pair(c)));
                        format!("{} {}{}", quote_ansi(&a.name), a.data_type, collate.unwrap_or_default())
                    })
                    .collect();
                let body =
                    if fields.is_empty() { "()".to_owned() } else { format!("(\n    {}\n)", fields.join(",\n    ")) };
                vec![format!("CREATE TYPE {q} AS {body}")]
            }
            "d" => {
                let mut s = format!("CREATE DOMAIN {q} AS {}", self.base.as_deref().unwrap_or("text"));
                if let Some(c) = &self.collation {
                    s += &format!(" COLLATE {}", qualify_pair(c));
                }
                if let Some(d) = &self.default {
                    s += &format!(" DEFAULT {d}");
                }
                if self.not_null {
                    s += " NOT NULL";
                }
                for c in self.checks.iter().filter(|c| c.validated) {
                    s += &format!("\n    CONSTRAINT {} {}", quote_ansi(&c.name), c.definition);
                }
                let mut out = vec![s];
                out.extend(
                    self.checks
                        .iter()
                        .filter(|c| !c.validated)
                        .map(|c| format!("ALTER DOMAIN {q} ADD CONSTRAINT {} {}", quote_ansi(&c.name), c.definition)),
                );
                out
            }
            "r" => {
                let Some(r) = &self.range else { return vec![] };
                let mut parts = vec![format!("SUBTYPE = {}", r.subtype)];
                let named = [
                    ("SUBTYPE_OPCLASS", &r.opclass),
                    ("COLLATION", &r.collation),
                    ("SUBTYPE_DIFF", &r.subdiff),
                    ("MULTIRANGE_TYPE_NAME", &r.multirange),
                ];
                parts
                    .extend(named.iter().filter_map(|(k, v)| v.as_ref().map(|v| format!("{k} = {}", qualify_pair(v)))));
                vec![format!("CREATE TYPE {q} AS RANGE ({})", parts.join(", "))]
            }
            _ => vec![],
        }
    }

    pub fn drop(&self) -> String {
        format!("DROP {} IF EXISTS {}", self.what(), self.qualified())
    }

    pub fn comment_sql(&self) -> Option<String> {
        self.comment.as_ref().map(|c| format!("COMMENT ON {} {} IS {}", self.what(), self.qualified(), lit(c)))
    }
}

/// A function or procedure, as `pg_get_functiondef` writes it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PgFunction {
    pub oid: String,
    pub schema: String,
    pub name: String,
    /// `prokind`: f (function), p (procedure), w (window function).
    pub kind: String,
    /// `pg_get_function_identity_arguments()`: the signature that names it in DROP / COMMENT.
    pub arguments: String,
    pub definition: String,
    pub comment: Option<String>,
}

impl PgFunction {
    fn what(&self) -> &'static str {
        if self.kind == "p" { "PROCEDURE" } else { "FUNCTION" }
    }

    fn signature(&self) -> String {
        format!("{}({})", qualify(&self.schema, &self.name), self.arguments)
    }

    pub fn drop(&self) -> String {
        format!("DROP {} IF EXISTS {}", self.what(), self.signature())
    }

    pub fn comment_sql(&self) -> Option<String> {
        self.comment.as_ref().map(|c| format!("COMMENT ON {} {} IS {}", self.what(), self.signature(), lit(c)))
    }
}

/// Something the dump creates and orders by dependencies.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Obj {
    Type(usize),
    Func(usize),
    /// A table or view, by index in `PgSchema::relations`.
    Rel(usize),
}

/// Catalog rows for `PgSchema::new`, from the queries above (all bound to the schema name).
#[derive(Debug, Default)]
pub struct PgSchemaRows {
    pub extensions: Rows,
    pub types: Rows,
    pub enum_labels: Rows,
    pub type_attributes: Rows,
    pub domain_checks: Rows,
    pub ranges: Rows,
    pub functions: Rows,
    pub sequences: Rows,
    pub dependencies: Rows,
}

/// What a dump of one Postgres schema creates.
#[derive(Debug, Default)]
pub struct PgSchema {
    pub name: String,
    /// (extension, its schema).
    pub extensions: Vec<(String, String)>,
    pub types: Vec<PgType>,
    pub functions: Vec<PgFunction>,
    /// Tables and views, with their oid.
    pub relations: Vec<(String, PgRelation)>,
    /// The schema's sequences that no table default uses (those come with their tables).
    pub sequences: Vec<PgSequence>,
    /// (dependent, referenced), each as (kind, oid): see `PG_DEPENDENCIES`.
    pub dependencies: Vec<((String, String), (String, String))>,
}

/// The order to create things in, and so to drop them in reverse.
struct Plan {
    /// Types and functions needed by the tables.
    early: Vec<Obj>,
    /// Tables, parents before partitions / children.
    tables: Vec<usize>,
    /// Views, and types / functions that need a table or view.
    late: Vec<Obj>,
}

/// Kahn's algorithm keeping the given order among independent items: `needs[i]` lists what `i`
/// needs first. What a cycle leaves comes last, in the given order.
fn topo(needs: &[Vec<usize>]) -> Vec<usize> {
    let n = needs.len();
    let mut done = vec![false; n];
    let mut out = Vec::with_capacity(n);
    while let Some(i) = (0..n).find(|&i| !done[i] && needs[i].iter().all(|&d| done[d] || d == i)) {
        done[i] = true;
        out.push(i);
    }
    out.extend((0..n).filter(|&i| !done[i]));
    out
}

impl PgSchema {
    pub fn new(name: &str, relations: Vec<(String, PgRelation)>, rows: PgSchemaRows) -> Self {
        let pair = |r: &Vec<Option<String>>, i: usize| cell(r, i).zip(cell(r, i + 1));
        let mut types: Vec<PgType> = rows
            .types
            .iter()
            .map(|r| PgType {
                oid: cell(r, 0).unwrap_or_default(),
                schema: name.to_owned(),
                name: cell(r, 1).unwrap_or_default(),
                kind: cell(r, 2).unwrap_or_default(),
                comment: cell(r, 3),
                base: cell(r, 4),
                default: cell(r, 5),
                not_null: cell(r, 6).as_deref() == Some("YES"),
                collation: pair(r, 7),
                ..Default::default()
            })
            .collect();
        fn by_oid(types: &mut [PgType], oid: Option<String>) -> Option<&mut PgType> {
            let oid = oid?;
            types.iter_mut().find(|t| t.oid == oid)
        }
        for r in &rows.enum_labels {
            if let (Some(t), Some(label)) = (by_oid(&mut types, cell(r, 0)), cell(r, 1)) {
                t.labels.push(label);
            }
        }
        for r in &rows.type_attributes {
            if let Some(t) = by_oid(&mut types, cell(r, 0)) {
                t.attributes.push(PgAttribute {
                    name: cell(r, 1).unwrap_or_default(),
                    data_type: cell(r, 2).unwrap_or_default(),
                    collation: pair(r, 3),
                });
            }
        }
        for r in &rows.domain_checks {
            if let Some(t) = by_oid(&mut types, cell(r, 0)) {
                t.checks.push(PgCheck {
                    name: cell(r, 1).unwrap_or_default(),
                    definition: cell(r, 2).unwrap_or_default(),
                    validated: cell(r, 3).as_deref() != Some("NO"),
                });
            }
        }
        for r in &rows.ranges {
            if let Some(t) = by_oid(&mut types, cell(r, 0)) {
                t.range = Some(PgRange {
                    subtype: cell(r, 1).unwrap_or_default(),
                    opclass: pair(r, 2),
                    collation: pair(r, 4),
                    subdiff: pair(r, 6),
                    multirange: pair(r, 8),
                });
            }
        }
        let used: HashSet<(String, String)> = relations.iter().flat_map(|(_, r)| r.default_sequence_names()).collect();
        PgSchema {
            name: name.to_owned(),
            extensions: rows.extensions.iter().filter_map(|r| pair(r, 0)).collect(),
            types,
            functions: rows
                .functions
                .iter()
                .map(|r| PgFunction {
                    oid: cell(r, 0).unwrap_or_default(),
                    schema: name.to_owned(),
                    name: cell(r, 1).unwrap_or_default(),
                    kind: cell(r, 2).unwrap_or_default(),
                    arguments: cell(r, 3).unwrap_or_default(),
                    definition: cell(r, 4).unwrap_or_default().trim_end().to_owned(),
                    comment: cell(r, 5),
                })
                .collect(),
            sequences: rows
                .sequences
                .iter()
                .filter_map(|r| {
                    let seq = cell(r, 0)?;
                    Some(PgSequence {
                        column: String::new(),
                        schema: name.to_owned(),
                        last_value: cell(r, 1).and_then(|v| v.parse().ok()),
                        options: PgSeqOptions::from_cells(r, 2),
                        usage: PgSeqUse::Default,
                        name: seq,
                    })
                })
                .filter(|s| !used.contains(&(s.schema.clone(), s.name.clone())))
                .collect(),
            relations,
            dependencies: rows.dependencies.iter().filter_map(|r| Some((pair(r, 0)?, pair(r, 2)?))).collect(),
        }
    }

    fn plan(&self) -> Plan {
        let mut index: HashMap<(&str, &str), Obj> = HashMap::new();
        for (i, t) in self.types.iter().enumerate() {
            index.insert(("t", &t.oid), Obj::Type(i));
        }
        for (i, f) in self.functions.iter().enumerate() {
            index.insert(("f", &f.oid), Obj::Func(i));
        }
        for (i, (oid, _)) in self.relations.iter().enumerate() {
            index.insert(("r", oid), Obj::Rel(i));
        }
        let edges: Vec<(Obj, Obj)> = self
            .dependencies
            .iter()
            .filter_map(|((k1, o1), (k2, o2))| {
                Some((*index.get(&(k1.as_str(), o1.as_str()))?, *index.get(&(k2.as_str(), o2.as_str()))?))
            })
            .filter(|(a, b)| a != b)
            .collect();

        // Types and functions that need a table or view (`RETURNS SETOF table`, a SQL-standard
        // body reading a table) wait until the tables exist, like the views.
        let mut late: HashSet<Obj> = HashSet::new();
        loop {
            let more: Vec<Obj> = edges
                .iter()
                .filter(|(a, _)| !matches!(a, Obj::Rel(_)) && !late.contains(a))
                .filter(|(_, b)| matches!(b, Obj::Rel(_)) || late.contains(b))
                .map(|(a, _)| *a)
                .collect();
            if more.is_empty() {
                break;
            }
            late.extend(more);
        }
        let views = self.relations.iter().enumerate().filter(|(_, (_, r))| r.is_view()).map(|(i, _)| Obj::Rel(i));
        let candidates: Vec<Obj> =
            (0..self.types.len()).map(Obj::Type).chain((0..self.functions.len()).map(Obj::Func)).chain(views).collect();
        let sorted = |set: Vec<Obj>| -> Vec<Obj> {
            let pos: HashMap<Obj, usize> = set.iter().enumerate().map(|(i, o)| (*o, i)).collect();
            let mut needs = vec![Vec::new(); set.len()];
            for (a, b) in &edges {
                if let (Some(&i), Some(&j)) = (pos.get(a), pos.get(b)) {
                    needs[i].push(j);
                }
            }
            topo(&needs).into_iter().map(|i| set[i]).collect()
        };
        let (late_objs, early_objs): (Vec<Obj>, Vec<Obj>) =
            candidates.into_iter().partition(|o: &Obj| matches!(o, Obj::Rel(_)) || late.contains(o));

        let tables: Vec<usize> = (0..self.relations.len()).filter(|&i| !self.relations[i].1.is_view()).collect();
        let needs: Vec<Vec<usize>> = tables
            .iter()
            .map(|&i| {
                let r = &self.relations[i].1;
                let parents: Vec<&(String, String)> = r.partition_of.iter().chain(&r.inherits).collect();
                tables
                    .iter()
                    .enumerate()
                    .filter(|&(_, &j)| {
                        let p = &self.relations[j].1;
                        parents.iter().any(|(s, n)| *s == p.schema && *n == p.name)
                    })
                    .map(|(k, _)| k)
                    .collect()
            })
            .collect();
        Plan {
            early: sorted(early_objs),
            tables: topo(&needs).into_iter().map(|k| tables[k]).collect(),
            late: sorted(late_objs),
        }
    }

    fn create(&self, o: Obj) -> Vec<String> {
        match o {
            Obj::Type(i) => self.types[i].create(),
            Obj::Func(i) => vec![self.functions[i].definition.clone()],
            // A materialized view's indexes come with it.
            Obj::Rel(i) => {
                let r = &self.relations[i].1;
                let mut out = r.create(false);
                out.extend(r.indexes.iter().cloned());
                out
            }
        }
    }

    fn drop(&self, o: Obj) -> String {
        match o {
            Obj::Type(i) => self.types[i].drop(),
            Obj::Func(i) => self.functions[i].drop(),
            Obj::Rel(i) => {
                let r = &self.relations[i].1;
                let what = if r.kind == "m" { "MATERIALIZED VIEW" } else { "VIEW" };
                format!("DROP {what} IF EXISTS {}", r.qualified())
            }
        }
    }

    /// Drops what the dump creates, so it restores over an earlier restore: views and what needs
    /// tables (reverse order), the tables in one statement (foreign keys and partitions between
    /// them don't block it), the schema's sequences, then types and functions (reverse order).
    fn drops(&self, plan: &Plan) -> Vec<String> {
        let mut out: Vec<String> = plan.late.iter().rev().map(|&o| self.drop(o)).collect();
        if !plan.tables.is_empty() {
            let names: Vec<String> = plan.tables.iter().map(|&i| self.relations[i].1.qualified()).collect();
            out.push(format!("DROP TABLE IF EXISTS {}", names.join(", ")));
        }
        let mut all: Vec<(String, String)> =
            self.relations.iter().flat_map(|(_, r)| r.default_sequence_names()).collect();
        all.extend(self.sequences.iter().map(|s| (s.schema.clone(), s.name.clone())));
        let mut seqs: Vec<String> = Vec::new();
        for (s, n) in all.iter().filter(|(s, _)| *s == self.name) {
            let q = qualify(s, n);
            if !seqs.contains(&q) {
                seqs.push(q);
            }
        }
        if !seqs.is_empty() {
            out.push(format!("DROP SEQUENCE IF EXISTS {}", seqs.join(", ")));
        }
        out.extend(plan.early.iter().rev().map(|&o| self.drop(o)));
        out
    }

    fn comments(&self) -> Vec<String> {
        let mut out: Vec<String> = self.types.iter().filter_map(PgType::comment_sql).collect();
        out.extend(self.functions.iter().filter_map(PgFunction::comment_sql));
        out.extend(self.relations.iter().flat_map(|(_, r)| r.comments()));
        out
    }

    fn sequence_values(&self) -> Vec<String> {
        self.sequences
            .iter()
            .filter_map(|s| {
                let v = s.last_value?;
                Some(format!("SELECT pg_catalog.setval({}, {v}, true)", lit(&s.qualified())))
            })
            .collect()
    }

    /// The dump in order: parts (title, statements) before the tables, the tables (index in
    /// `relations`, each written with its data), the parts after them.
    fn parts(&self) -> (Parts, Vec<usize>, Parts) {
        let plan = self.plan();
        let mut schema = vec![format!("CREATE SCHEMA IF NOT EXISTS {}", quote_ansi(&self.name))];
        schema.extend(self.drops(&plan));
        let before = vec![
            ("Schema, and what this dump recreates dropped first", schema),
            (
                "Extensions",
                self.extensions
                    .iter()
                    .map(|(e, s)| {
                        format!("CREATE EXTENSION IF NOT EXISTS {} WITH SCHEMA {}", quote_ansi(e), quote_ansi(s))
                    })
                    .collect(),
            ),
            ("Sequences", self.sequences.iter().map(PgSequence::create).collect()),
            ("Types and functions", plan.early.iter().flat_map(|&o| self.create(o)).collect()),
        ];
        let tables: Vec<&PgRelation> = plan.tables.iter().map(|&i| &self.relations[i].1).collect();
        let after = vec![
            ("Sequence values", self.sequence_values()),
            ("Foreign keys", tables.iter().flat_map(|r| r.foreign_keys()).collect()),
            ("Indexes", tables.iter().flat_map(|r| r.indexes.clone()).collect()),
            ("Views", plan.late.iter().flat_map(|&o| self.create(o)).collect()),
            ("Triggers", self.relations.iter().flat_map(|(_, r)| r.triggers.clone()).collect()),
            ("Comments", self.comments()),
        ];
        (before, plan.tables, after)
    }
}

/// Types the exporter reads exactly in the binary format sqlx receives.
const NATIVE_TYPES: [&str; 18] = [
    "boolean",
    "smallint",
    "integer",
    "bigint",
    "real",
    "double precision",
    "numeric",
    "text",
    "character varying",
    "character",
    "uuid",
    "timestamp without time zone",
    "timestamp with time zone",
    "date",
    "time without time zone",
    "json",
    "jsonb",
    "bytea",
];

/// A column in the SELECT that reads a table's rows for the dump. Other types (enums, domains,
/// composites, ranges, arrays, intervals, network types...) are read in their text form, which
/// the INSERT gives back to the same type as an untyped literal.
fn select_column(c: &PgColumn) -> String {
    let name = quote_ansi(&c.name);
    let base = c.data_type.split('(').next().unwrap_or_default().trim_end();
    if NATIVE_TYPES.contains(&base) && !c.data_type.ends_with("[]") { name } else { format!("{name}::text AS {name}") }
}

async fn write_part(w: &mut BufWriter<File>, title: &str, statements: &[String]) -> Result<()> {
    if statements.is_empty() {
        return Ok(());
    }
    w.write_all(section(title).as_bytes()).await?;
    for s in statements {
        w.write_all(format!("{s};\n").as_bytes()).await?;
    }
    w.write_all(b"\n").await?;
    Ok(())
}

impl Session {
    /// Reads what a dump of the schema creates.
    async fn pg_schema(&self, ns: &str) -> Result<PgSchema> {
        let b = [ns];
        let mut relations = Vec::new();
        for r in self.meta_strings(PG_RELATIONS, &b).await? {
            let (Some(oid), Some(name)) = (cell(&r, 0), cell(&r, 1)) else { continue };
            relations.push((oid, self.pg_relation(ns, &name).await?));
        }
        let rows = PgSchemaRows {
            extensions: self.meta_strings(PG_EXTENSIONS, &b).await?,
            types: self.meta_strings(PG_TYPES, &b).await?,
            enum_labels: self.meta_strings(PG_ENUM_LABELS, &b).await?,
            type_attributes: self.meta_strings(PG_TYPE_ATTRIBUTES, &b).await?,
            domain_checks: self.meta_strings(PG_DOMAIN_CHECKS, &b).await?,
            ranges: self.meta_strings(PG_RANGES, &b).await?,
            functions: self.meta_strings(PG_FUNCTIONS, &b).await?,
            sequences: self.meta_strings(PG_FREE_SEQUENCES, &b).await?,
            dependencies: self.meta_strings(PG_DEPENDENCIES, &b).await?,
        };
        Ok(PgSchema::new(ns, relations, rows))
    }

    /// Postgres dump body (see `HEADER`): returns the number of rows written.
    pub(super) async fn dump_postgres(&self, ns: &str, include_data: bool, w: &mut BufWriter<File>) -> Result<u64> {
        let schema = self.pg_schema(ns).await?;
        let (before, tables, after) = schema.parts();
        // Function bodies can name tables created later.
        w.write_all(b"SET LOCAL check_function_bodies = false;\n\n").await?;
        for (title, statements) in &before {
            write_part(w, title, statements).await?;
        }

        let mut total = 0;
        for i in tables {
            let rel = &schema.relations[i].1;
            write_part(w, &rel.name, &rel.create(false)).await?;
            if !include_data {
                continue;
            }
            // Generated columns can't be inserted into: the server computes them again.
            let columns: Vec<String> =
                rel.columns.iter().filter(|c| c.generated.is_empty()).map(select_column).collect();
            // A partitioned table holds no rows (they're in its partitions), only its sequences.
            if !columns.is_empty() && rel.kind != "p" {
                let mut f = Formatter {
                    format: ExportFormat::Sql,
                    dialect: Dialect::Postgres,
                    target: rel.qualified(),
                    columns: vec![],
                    batch: vec![],
                    first: true,
                    overriding: rel.columns.iter().any(|c| c.identity == "a"),
                    csv_safe: false,
                };
                // ONLY: an inheritance parent's rows, without its children's (dumped with them).
                let sql = format!("SELECT {} FROM ONLY {}", columns.join(", "), rel.qualified());
                total += self.stream_rows(sql, vec![], &mut f, w).await?;
            }
            for s in rel.sequence_values() {
                w.write_all(format!("{s};\n").as_bytes()).await?;
            }
            w.write_all(b"\n").await?;
        }

        for (title, statements) in &after {
            if *title == "Sequence values" && !include_data {
                continue;
            }
            write_part(w, title, statements).await?;
        }
        Ok(total)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(cells: &[Option<&str>]) -> Vec<Option<String>> {
        cells.iter().map(|c| c.map(str::to_owned)).collect()
    }

    fn rel(name: &str, kind: &str) -> PgRelation {
        PgRelation { schema: "app".into(), name: name.into(), kind: kind.into(), populated: true, ..Default::default() }
    }

    /// app: enum mood, domain good_mood over it, composite a_price using the domain (listed out
    /// of order), function is_even (in good_mood's CHECK), count_happy (reads view happy),
    /// procedure stamp; table item, materialized view big on view happy on item; partitioned
    /// event with a partition; base and its child.
    fn schema() -> PgSchema {
        let mut item = rel("item", "r");
        item.triggers =
            vec!["CREATE TRIGGER t BEFORE INSERT ON app.item FOR EACH ROW EXECUTE FUNCTION app.stamp()".into()];
        item.sequences = vec![PgSequence {
            column: "n".into(),
            schema: "app".into(),
            name: "item_n_seq".into(),
            usage: PgSeqUse::Owned,
            last_value: Some(3),
            options: None,
        }];
        let mut happy = rel("happy", "v");
        happy.view_def = Some(" SELECT 1;".into());
        let mut big = rel("big", "m");
        big.view_def = Some(" SELECT 2".into());
        big.indexes = vec!["CREATE INDEX big_i ON app.big USING btree (x)".into()];
        let mut event = rel("event", "p");
        event.partition_key = Some("RANGE (at)".into());
        let mut part = rel("a_event_2025", "r");
        part.partition_of = Some(("app".into(), "event".into()));
        part.partition_bound = Some("FOR VALUES FROM ('2025-01-01') TO ('2026-01-01')".into());
        let mut child = rel("a_child", "r");
        child.inherits = vec![("app".into(), "base".into())];
        let relations = vec![
            ("10".into(), child),
            ("11".into(), part),
            ("12".into(), rel("base", "r")),
            ("13".into(), big),
            ("14".into(), event),
            ("15".into(), happy),
            ("16".into(), item),
        ];
        let dep = |a: &str, b: &str, c: &str, d: &str| row(&[Some(a), Some(b), Some(c), Some(d)]);
        let int_seq = [Some("integer"), Some("1"), Some("1"), Some("1"), Some("2147483647"), Some("1"), Some("NO")];
        PgSchema::new(
            "app",
            relations,
            PgSchemaRows {
                extensions: vec![row(&[Some("citext"), Some("public")])],
                types: vec![
                    row(&[
                        Some("1"),
                        Some("good_mood"),
                        Some("d"),
                        None,
                        Some("app.mood"),
                        Some("'ok'::app.mood"),
                        Some("YES"),
                    ]),
                    row(&[Some("2"), Some("mood"), Some("e"), Some("How it feels")]),
                    row(&[Some("3"), Some("a_price"), Some("c")]),
                ],
                enum_labels: vec![row(&[Some("2"), Some("sad")]), row(&[Some("2"), Some("it's ok")])],
                type_attributes: vec![
                    row(&[Some("3"), Some("amount"), Some("numeric")]),
                    row(&[Some("3"), Some("feel"), Some("app.good_mood"), Some("pg_catalog"), Some("C")]),
                ],
                domain_checks: vec![
                    row(&[Some("1"), Some("even"), Some("CHECK (app.is_even(length(VALUE::text)))"), Some("YES")]),
                    row(&[Some("1"), Some("late"), Some("CHECK (VALUE <> 'sad'::app.mood) NOT VALID"), Some("NO")]),
                ],
                functions: vec![
                    row(&[Some("20"), Some("count_happy"), Some("f"), Some(""), Some("CREATE FUNCTION count_happy\n")]),
                    row(&[
                        Some("21"),
                        Some("is_even"),
                        Some("f"),
                        Some("n integer"),
                        Some("CREATE FUNCTION is_even\n"),
                    ]),
                    row(&[
                        Some("22"),
                        Some("stamp"),
                        Some("p"),
                        Some("x text"),
                        Some("CREATE PROCEDURE stamp"),
                        Some("it's"),
                    ]),
                ],
                sequences: vec![
                    row(&[Some("item_n_seq"), Some("3")]),
                    row(&[&[Some("ticket"), Some("7")][..], &int_seq[..]].concat()),
                ],
                dependencies: vec![
                    dep("t", "1", "t", "2"),
                    dep("t", "1", "f", "21"),
                    dep("t", "3", "t", "1"),
                    dep("f", "20", "r", "15"),
                    dep("r", "15", "r", "16"),
                    dep("r", "13", "r", "15"),
                    dep("r", "16", "t", "1"),
                    dep("t", "99", "t", "1"),
                ],
                ..Default::default()
            },
        )
    }

    fn statements(parts: &Parts, title: &str) -> Vec<String> {
        parts.iter().find(|(t, _)| *t == title).map(|(_, s)| s.clone()).unwrap_or_default()
    }

    #[test]
    fn types_and_functions_come_in_dependency_order() {
        let s = schema();
        let (before, tables, after) = s.parts();
        assert_eq!(
            statements(&before, "Types and functions"),
            [
                "CREATE TYPE \"app\".\"mood\" AS ENUM ('sad', 'it''s ok')",
                "CREATE FUNCTION is_even",
                "CREATE DOMAIN \"app\".\"good_mood\" AS app.mood DEFAULT 'ok'::app.mood NOT NULL\n    \
                 CONSTRAINT \"even\" CHECK (app.is_even(length(VALUE::text)))",
                "ALTER DOMAIN \"app\".\"good_mood\" ADD CONSTRAINT \"late\" CHECK (VALUE <> 'sad'::app.mood) NOT VALID",
                "CREATE TYPE \"app\".\"a_price\" AS (\n    \"amount\" numeric,\n    \
                 \"feel\" app.good_mood COLLATE \"pg_catalog\".\"C\"\n)",
                "CREATE PROCEDURE stamp",
            ]
        );
        // Parents first; the views (on views) and the function reading one come after the data.
        let names: Vec<&str> = tables.iter().map(|&i| s.relations[i].1.name.as_str()).collect();
        assert_eq!(names, ["base", "a_child", "event", "a_event_2025", "item"]);
        assert_eq!(
            statements(&after, "Views"),
            [
                "CREATE VIEW \"app\".\"happy\" AS\nSELECT 1",
                "CREATE FUNCTION count_happy",
                "CREATE MATERIALIZED VIEW \"app\".\"big\" AS\nSELECT 2",
                "CREATE INDEX big_i ON app.big USING btree (x)",
            ]
        );
        assert_eq!(statements(&after, "Triggers").len(), 1);
        assert!(statements(&after, "Indexes").is_empty(), "the view's index comes with it");
        assert_eq!(
            statements(&before, "Extensions"),
            ["CREATE EXTENSION IF NOT EXISTS \"citext\" WITH SCHEMA \"public\""]
        );
        // The serial sequence comes with its table; the free one on its own, with its value.
        assert_eq!(statements(&before, "Sequences"), ["CREATE SEQUENCE IF NOT EXISTS \"app\".\"ticket\" AS integer"]);
        assert_eq!(statements(&after, "Sequence values"), ["SELECT pg_catalog.setval('\"app\".\"ticket\"', 7, true)"]);
        assert_eq!(
            statements(&after, "Comments"),
            [
                "COMMENT ON TYPE \"app\".\"mood\" IS 'How it feels'",
                "COMMENT ON PROCEDURE \"app\".\"stamp\"(x text) IS 'it''s'",
            ]
        );
    }

    #[test]
    fn drops_run_in_reverse_order() {
        let (before, _, _) = schema().parts();
        assert_eq!(
            statements(&before, "Schema, and what this dump recreates dropped first"),
            [
                "CREATE SCHEMA IF NOT EXISTS \"app\"",
                "DROP MATERIALIZED VIEW IF EXISTS \"app\".\"big\"",
                "DROP FUNCTION IF EXISTS \"app\".\"count_happy\"()",
                "DROP VIEW IF EXISTS \"app\".\"happy\"",
                "DROP TABLE IF EXISTS \"app\".\"base\", \"app\".\"a_child\", \"app\".\"event\", \
                 \"app\".\"a_event_2025\", \"app\".\"item\"",
                "DROP SEQUENCE IF EXISTS \"app\".\"item_n_seq\", \"app\".\"ticket\"",
                "DROP PROCEDURE IF EXISTS \"app\".\"stamp\"(x text)",
                "DROP TYPE IF EXISTS \"app\".\"a_price\"",
                "DROP DOMAIN IF EXISTS \"app\".\"good_mood\"",
                "DROP FUNCTION IF EXISTS \"app\".\"is_even\"(n integer)",
                "DROP TYPE IF EXISTS \"app\".\"mood\"",
            ]
        );
    }

    #[test]
    fn ranges_and_hostile_names() {
        let t = PgType {
            schema: "s\"x".into(),
            name: "r'; DROP".into(),
            kind: "r".into(),
            range: Some(PgRange {
                subtype: "double precision".into(),
                subdiff: Some(("pg_catalog".into(), "float8mi".into())),
                multirange: Some(("s\"x".into(), "r_multirange".into())),
                ..Default::default()
            }),
            comment: Some("a\n-- b".into()),
            ..Default::default()
        };
        assert_eq!(
            t.create(),
            ["CREATE TYPE \"s\"\"x\".\"r'; DROP\" AS RANGE (SUBTYPE = double precision, \
              SUBTYPE_DIFF = \"pg_catalog\".\"float8mi\", MULTIRANGE_TYPE_NAME = \"s\"\"x\".\"r_multirange\")"]
        );
        assert_eq!(t.drop(), "DROP TYPE IF EXISTS \"s\"\"x\".\"r'; DROP\"");
        assert_eq!(t.comment_sql().unwrap(), "COMMENT ON TYPE \"s\"\"x\".\"r'; DROP\" IS 'a\n-- b'");
        let e = PgType { kind: "e".into(), labels: vec!["x'); DROP TABLE t; --".into()], ..t.clone() };
        assert_eq!(e.create(), ["CREATE TYPE \"s\"\"x\".\"r'; DROP\" AS ENUM ('x''); DROP TABLE t; --')"]);
        assert!(PgType { range: None, ..t }.create().is_empty());
    }

    #[test]
    fn cycles_still_list_everything() {
        assert_eq!(topo(&[vec![1], vec![0], vec![]]), [2, 0, 1]);
        assert_eq!(topo(&[vec![2], vec![], vec![1]]), [1, 2, 0]);
    }
}
