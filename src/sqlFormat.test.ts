import { describe, expect, it } from "vitest";
import { formatSelection, formatSql, indentRest, layoutChanges, REASONS, sameSql, type FormatDialect } from "./sqlFormat";
import type { KeywordCase } from "./formatPrefs";
import { tokenize } from "./sqlContext";

const fmt = (sql: string, dialect: FormatDialect = "postgres", keywordCase: KeywordCase = "preserve") => formatSql(sql, dialect, { keywordCase, indent: 2 });
const ok = (sql: string, dialect: FormatDialect = "postgres", keywordCase: KeywordCase = "preserve") => {
  const r = fmt(sql, dialect, keywordCase);
  if (!r.ok) throw new Error(`not formatted: ${r.reason} ${r.detail ?? ""}\n${sql}`);
  return r.text;
};
const lex = (d: FormatDialect) => (d === "mariadb" ? "mysql" : d);

/** The SQL without the whitespace outside strings and comments; comments with their blanks collapsed. */
function squeeze(sql: string, d: FormatDialect, lower = false) {
  return tokenize(sql, lex(d))
    .map((tk) => (tk.type === "comment" ? tk.text.replace(/\s+/g, " ").trim() + "\n" : tk.type === "word" && lower ? tk.text.toLowerCase() : tk.text))
    .join("");
}

describe("formatSql", () => {
  it("lays out a query with 2-space indentation and keeps the case by default", () => {
    expect(ok("select a, b from t where x = 1 and y = 2")).toBe("select\n  a,\n  b\nfrom\n  t\nwhere\n  x = 1\n  and y = 2");
    expect(ok("SELECT a FROM t")).toBe("SELECT\n  a\nFROM\n  t");
  });

  it("changes the keyword case when asked", () => {
    expect(ok("select a from t where b is null", "postgres", "upper")).toBe("SELECT\n  a\nFROM\n  t\nWHERE\n  b IS NULL");
    expect(ok("SELECT a FROM t WHERE b IS NULL", "postgres", "lower")).toBe("select\n  a\nfrom\n  t\nwhere\n  b is null");
    // Identifiers, quoted or not, and function names keep their case.
    expect(ok('select Name, "Order", count(*) from Users', "postgres", "upper")).toBe('SELECT\n  Name,\n  "Order",\n  count(*)\nFROM\n  Users');
    expect(ok("select `Order` from Users", "mysql", "upper")).toBe("SELECT\n  `Order`\nFROM\n  Users");
  });

  it("keeps the blank space around the script", () => {
    expect(ok("\n  select 1;\n\n")).toBe("\n  select\n  1;\n\n");
    expect(ok("   ")).toBe("   ");
  });

  it("keeps several statements apart", () => {
    expect(ok("select 1; select 2;")).toBe("select\n  1;\n\nselect\n  2;");
    expect(ok("insert into t values (1);update t set a = 2 where id = 1", "sqlite")).toBe(
      "insert into\n  t\nvalues\n  (1);\n\nupdate t\nset\n  a = 2\nwhere\n  id = 1",
    );
  });

  it("keeps comments", () => {
    const out = ok("select a, -- the a\n b /* inline */ from t # hash\n-- last", "mysql");
    expect(out).toContain("-- the a");
    expect(out).toContain("/* inline */");
    expect(out).toContain("# hash");
    expect(out).toContain("-- last");
    // A line comment still ends its line.
    expect(ok("select 1 -- one\n, 2")).toBe("select\n  1 -- one\n,\n  2");
    // A multi-line block comment keeps its words (its lines are re-indented).
    expect(squeeze(ok("select /* a\n      b */ 1"), "postgres")).toBe(squeeze("select /* a\n b */ 1", "postgres"));
  });

  it("never touches strings and quoted identifiers", () => {
    const cases: [FormatDialect, string, string[]][] = [
      ["postgres", `select 'it''s', "Order", E'it\\'s  ok', $$a  ;  b$$ from "My  Table"`, [`'it''s'`, `"Order"`, `E'it\\'s  ok'`, `$$a  ;  b$$`, `"My  Table"`]],
      ["mysql", "select 'a\\'b  c', `my  col`, \"dq  str\" from `t`", ["'a\\'b  c'", "`my  col`", '"dq  str"']],
      ["mariadb", "select 'x', `a``b` from t", ["`a``b`"]],
      ["sqlite", 'select [my  col], "x  y", \'z\' from [t t]', ["[my  col]", '"x  y"', "[t t]"]],
      ["postgres", "select 'multi\n    line\n  string' from t", ["'multi\n    line\n  string'"]],
    ];
    for (const [d, sql, keep] of cases) {
      const out = ok(sql, d, "upper");
      for (const k of keep) expect(out, `${d}: ${sql}`).toContain(k);
    }
  });

  it("keeps Postgres function bodies in dollar quotes as they are", () => {
    const body = "$fn$\nbegin\n  return  x + 1;\nend\n$fn$";
    const out = ok(`create function f(x int) returns int as ${body} language plpgsql; select f(1);`);
    expect(out).toContain(body);
    expect(out).toMatch(/;\n\nselect\n {2}f\(1\);$/);
    expect(ok("do $$ begin raise notice 'x;y'; end $$")).toContain("$$ begin raise notice 'x;y'; end $$");
  });

  it("keeps Postgres operators, casts and parameters", () => {
    const out = ok("select a::int, '{}'::jsonb, j->'k', j->>'k', j#>'{a,b}', j#>>'{a}', j @> '{}', j ?| array['a'], j - 'k', j #- '{a}', x!~*'a' from t where id=$1 and b = :name and c = ? and a<@b and j?'k'");
    for (const k of ["a::int", "'{}'::jsonb", "j -> 'k'", "j ->> 'k'", "j #> '{a,b}'", "j #>> '{a}'", "j @> '{}'", "j ?| array['a']", "j #- '{a}'", "x !~* 'a'", "id = $1", "b = :name", "c = ?", "a <@ b", "j ? 'k'"]) {
      expect(out).toContain(k);
    }
  });

  it("keeps MySQL variables, parameters and operators", () => {
    const out = ok("set @x := 1; select @x:=@x+1, @@session.sql_mode, a<=>b, j->'$.a', j->>'$.a' from t where a = ? and b = :name", "mysql");
    for (const k of ["@x := 1", "@x := @x + 1", "@@session.sql_mode", "a <=> b", "j -> '$.a'", "j ->> '$.a'", "a = ?", "b = :name"]) expect(out).toContain(k);
    expect(ok("select x'0A', b'01', N'abc', _utf8mb4'abc' from t", "mariadb")).toContain("N'abc'");
  });

  it("keeps SQLite parameters", () => {
    const out = ok("select * from t where a=?1 and b=:n and c=@v and d=$e and e=?", "sqlite");
    for (const k of ["a = ?1", "b = :n", "c = @v", "d = $e", "e = ?"]) expect(out).toContain(k);
  });

  it("keeps what sql-formatter would split glued, as it was typed", () => {
    // Unknown function calls: sql-formatter writes `my_func (1)`.
    expect(ok("select my_func(1), lower(x) from t", "mysql")).toBe("select\n  my_func(1),\n  lower(x)\nfrom\n  t");
    // MariaDB national strings: `N 'abc'` would be the column N aliased 'abc'.
    expect(ok("select N'abc' from t", "mariadb")).toBe("select\n  N'abc'\nfrom\n  t");
  });

  it("keeps the Postgres JSON operators ? ?| ?& (no positional ? parameter there)", () => {
    expect(ok("select j ?| array['a'], j ?& array['b'], j ? 'k', j?'k' from t where a<@b")).toBe(
      "select\n  j ?| array['a'],\n  j ?& array['b'],\n  j ? 'k',\n  j ? 'k'\nfrom\n  t\nwhere\n  a <@ b",
    );
  });

  it("leaves MySQL DELIMITER scripts unchanged", () => {
    const sql = "DELIMITER //\nCREATE PROCEDURE p()\nBEGIN\n  SELECT 1;\nEND //\nDELIMITER ;";
    expect(fmt(sql, "mysql")).toEqual({ ok: false, reason: REASONS.delimiter });
    expect(fmt(sql.toLowerCase(), "mariadb")).toEqual({ ok: false, reason: REASONS.delimiter });
    // A column or a comment named delimiter is not a DELIMITER command.
    expect(fmt("select delimiter, x from t -- DELIMITER //", "mysql").ok).toBe(true);
    expect(fmt("select\n  delimiter\nfrom t", "mysql").ok).toBe(true);
  });

  it("reports SQL it can't parse instead of throwing", () => {
    for (const [sql, d] of [
      ["select from where (((", "postgres"],
      ["select a from t where b = 1)", "postgres"],
      ["copy t from stdin;\n1\t2\n\\.", "postgres"],
    ] as [string, FormatDialect][]) {
      const r = fmt(sql, d);
      expect(r.ok, sql).toBe(false);
      if (!r.ok) {
        expect(r.reason).toBe(REASONS.parse);
        expect(r.detail).toMatch(/\S/);
        expect(r.detail).not.toContain("\n");
      }
    }
  });
});

describe("sameSql", () => {
  const same = (a: string, b: string, d: FormatDialect = "postgres", ignoreCase = false) => sameSql(a, b, lex(d), ignoreCase);

  it("accepts layout changes", () => {
    expect(same("select a,b from t where x=1", "select\n  a,\n  b\nfrom\n  t\nwhere\n  x = 1")).toBe(true);
    expect(same("select -a, x=-1, j->-1, 'a'||'b'", "select - a, x = -1, j -> -1, 'a' || 'b'")).toBe(true);
    expect(same("select _utf8mb4'x'", "select _utf8mb4 'x'", "mysql")).toBe(true);
    expect(same("select 1 -- c\n", "select\n  1 -- c")).toBe(true);
    expect(same("select a<@b, j?'k', a::int, x=$1, y=:n", "select a <@ b, j ? 'k', a:: int, x = $1, y = :n")).toBe(true);
    expect(same("select x=@v, y=?, z=?1, w=:n, @a:=1", "select x = @v, y = ?, z = ?1, w = :n, @a := 1", "sqlite")).toBe(true);
  });

  it("rejects anything that changes the SQL", () => {
    // Words, strings, quoted identifiers, comments.
    expect(same("select a from t", "select b from t")).toBe(false);
    expect(same("select 'a  b'", "select 'a b'")).toBe(false);
    expect(same('select "a  b"', 'select "a b"')).toBe(false);
    expect(same("select 1 -- a", "select 1 -- b")).toBe(false);
    expect(same("select 1 /* a */", "select 1")).toBe(false);
    // Case, unless allowed.
    expect(same("select a", "SELECT a")).toBe(false);
    expect(same("select a", "SELECT a", "postgres", true)).toBe(true);
    expect(same("select 'a'", "select 'A'", "postgres", true)).toBe(false);
    // Tokens glued or split apart.
    expect(same("select a - -1", "select a--1")).toBe(false);
    expect(same("select a < > b", "select a <> b")).toBe(false);
    expect(same("set @x := 1", "set @x : = 1", "mysql")).toBe(false);
    expect(same("select @x", "select @ x", "mysql")).toBe(false);
    expect(same("select $1", "select $ 1")).toBe(false);
    expect(same("select :name", "select : name")).toBe(false);
    expect(same("select E'x'", "select E 'x'")).toBe(false);
    expect(same("select N'x'", "select N 'x'", "mysql")).toBe(false);
    expect(same('select U&"x"', 'select U & "x"')).toBe(false);
    expect(same("select j #- '{a}'", "select j # - '{a}'")).toBe(false);
    expect(same("select a @-@ b", "select a @ - @ b")).toBe(false);
    expect(same("select a->>'k'", "select a-> >'k'")).toBe(false);
    expect(same("select j ?| a", "select j ? | a")).toBe(false);
    expect(same("select a::int", "select a: :int")).toBe(false);
    expect(same("select a<@b", "select a< @b")).toBe(false);
    expect(same("select @@global.x", "select @ @global.x", "mysql")).toBe(false);
    // Statement separators.
    expect(same("select 1; select 2", "select 1 select 2")).toBe(false);
  });
});

describe("indentRest", () => {
  it("indents the lines after the first, not those inside a string or comment", () => {
    expect(indentRest("select\n  a,\n  'x\ny'\n\nfrom t /* c\nd */", "    ", "postgres")).toBe("select\n      a,\n      'x\ny'\n\n    from t /* c\nd */");
    expect(indentRest("select 1", "  ", "postgres")).toBe("select 1");
  });
});

// Property: on a corpus, formatting changes only the layout, and a second pass changes nothing.
const fixtures = import.meta.glob<string>("./fixtures/schemaCompare/*.sql", { eager: true, query: "?raw", import: "default" });

const corpus: [FormatDialect, string][] = [
  ...Object.entries(fixtures).map(([path, sql]): [FormatDialect, string] => [path.includes("pg-") ? "postgres" : path.includes("mariadb-") ? "mariadb" : "mysql", sql]),
  ["postgres", "with recursive r(n) as (select 1 union all select n+1 from r where n<10) select * from r order by n desc nulls last limit 5 offset 1"],
  ["postgres", "select * from t1 join t2 using (id) left join lateral (select 1) s on true where t1.a in (select b from t3) and exists (select 1)"],
  ["postgres", "select count(*) filter (where x > 1) over (partition by y order by z rows between unbounded preceding and current row) from t group by 1 having count(*) > 2"],
  ["postgres", "insert into t (a, b) values (1, 'x'), (2, E'y\\'s') on conflict (a) do update set b = excluded.b returning *"],
  ["postgres", "select U&\"d\\0061t\", B'101', X'1f', a[1], a[1:2], '{1}'::int[], x !~* 'a', a <-> b, r && s, interval '1 day', a is distinct from b from t"],
  ["postgres", "create table \"Order\" (id serial primary key, total numeric(10, 2) not null default 0, note text check (note <> ''), created_at timestamptz default now())"],
  ["postgres", "alter table t add column c int; create index on t (lower(name)); comment on table t is 'it''s';"],
  ["postgres", "update t set a = a * -1, b = b || '-' where c between 1 and 2 and d similar to 'x%' and e ilike 'y'"],
  ["postgres", "delete from t where id = any($1::int[]) and j @> '{\"a\": 1}'::jsonb and j ?| array['a'] and j #>> '{a,b}' = 'x'"],
  ["mysql", "select a, b from t where x = 'it''s' and `Order` = 1 # hash\n-- dash\n/* block */;\nselect @x := 1, @@global.max_connections;"],
  ["mysql", "insert into t (a) values (1) on duplicate key update a = values(a); replace into t set a = 2;"],
  ["mysql", "create table `t` (`id` int unsigned not null auto_increment, `name` varchar(50) collate utf8mb4_bin default 'x', primary key (`id`), key `k` (`name`)) engine=InnoDB default charset=utf8mb4"],
  ["mysql", "select /*+ MAX_EXECUTION_TIME(1000) */ * from t /*!50001 where 1 */ limit 10, 20"],
  ["mysql", "select j->'$.a', j->>'$.b', a div 2, a mod 3, a not regexp 'x', a <=> b, x'0A', _utf8mb4'abc' from t lock in share mode"],
  ["mariadb", "select * from t where a = ? and b in (1, 2, 3) order by c desc limit 5 returning *"],
  ["sqlite", "select [x], \"y\" from t where a = ?1 and b = :n and c = @v and d = $e and e glob 'x*' and f like 'a' escape '\\'"],
  ["sqlite", "insert into t values (1, 'a') on conflict(id) do update set x = excluded.x returning *; pragma table_info(t);"],
  ["sqlite", "create trigger tr after insert on t begin update t set x = 1 where id = new.id; insert into log values (1); end;"],
  ["sqlite", "create table t (id integer primary key autoincrement, name text not null collate nocase, data blob) without rowid"],
];

// Queries written in the other tests (completion, statement splitting): many are partial (a
// cursor in the middle), so these must only never throw, and when formatted, keep their tokens.
const tests = import.meta.glob<string>(["./sql.test.ts", "./sqlContext.test.ts"], { eager: true, query: "?raw", import: "default" });
const fromTests = Object.values(tests).flatMap((src) =>
  [...src.matchAll(/"((?:select|insert|update|delete|with|create|alter)\b(?:[^"\\]|\\.)*)"/gi)].map((m) => JSON.parse(`"${m[1]}"`).replace("|", "") as string),
);

describe("formatting the queries of the other tests", () => {
  it("never throws, and only changes the layout", () => {
    expect(fromTests.length).toBeGreaterThan(100);
    let formatted = 0;
    for (const sql of fromTests) {
      for (const d of ["postgres", "mysql", "sqlite"] as FormatDialect[]) {
        const r = fmt(sql, d);
        if (!r.ok) continue;
        formatted++;
        expect(squeeze(r.text, d), sql).toBe(squeeze(sql, d));
        expect(ok(r.text, d), sql).toBe(r.text);
      }
    }
    expect(formatted).toBeGreaterThan(fromTests.length);
  });
});

describe("formatting a corpus", () => {
  for (const [d, sql] of corpus) {
    for (const kc of ["preserve", "upper"] as KeywordCase[]) {
      it(`${d} / ${kc}: ${sql.replace(/\s+/g, " ").slice(0, 70)}`, () => {
        const once = ok(sql, d, kc);
        expect(once).not.toBe(sql);
        expect(squeeze(once, d, kc !== "preserve")).toBe(squeeze(sql, d, kc !== "preserve"));
        expect(ok(once, d, kc)).toBe(once);
      });
    }
  }
});

describe("formatSelection", () => {
  const sel = (text: string, before: string) => {
    const r = formatSelection(text, before, "postgres", { keywordCase: "preserve", indent: 2 });
    return r.ok ? r.text : r.reason;
  };

  it("indents the formatted lines like the selection's first line", () => {
    expect(sel("select a from t", "")).toBe("select\n  a\nfrom\n  t");
    expect(sel("select a from t", "    ")).toBe("select\n      a\n    from\n      t");
    expect(sel("  select a from t\n", "")).toBe("  select\n    a\n  from\n    t\n");
    expect(sel("\n  select a from t", "x = (")).toBe("\n  select\n    a\n  from\n    t");
    // After code on the line: the line's own indentation.
    expect(sel("select a from t", "  x in (")).toBe("select\n    a\n  from\n    t");
    // Never inside a string.
    expect(sel("select 'a\nb' from t", "  ")).toBe("select\n    'a\nb'\n  from\n    t");
  });

  it("reports parse errors at the editor's line", () => {
    const r = formatSql("\n\nselect from where (((", "postgres", { keywordCase: "preserve", indent: 2, firstLine: 10 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.detail).toMatch(/line 12\b/);
  });
});

describe("layoutChanges", () => {
  const apply = (a: string, cs: { start: number; end: number; text: string }[]) =>
    [...cs].reverse().reduce((s, c) => s.slice(0, c.start) + c.text + s.slice(c.end), a);

  it("changes only the blanks (and recased words), and rebuilds the formatted text", () => {
    const a = "select a, b from t where x = 'it''s' -- note\n;select 2";
    const b = ok(a, "postgres", "upper");
    const cs = layoutChanges(a, b, "postgres");
    expect(apply(a, cs)).toBe(b);
    for (const c of cs) expect(/^\s*$/.test(a.slice(c.start, c.end)) || /^[a-z]+$/i.test(a.slice(c.start, c.end))).toBe(true);
    // The tokens themselves (here `x` and the string) are not part of any change.
    const x = a.indexOf("x =");
    expect(cs.some((c) => c.start <= x && x < c.end)).toBe(false);
    expect(layoutChanges(a, a, "postgres")).toEqual([]);
  });
});
