import { describe, expect, it } from "vitest";
import type { Cell } from "./api";
import { binaryOf, exactInJs, jsonValue, numericText, sqlLiteral, toCsv, toHtml, toInsert, toJson, toMarkdown, toTsv, toUpdate, tsvField, uniqueNames } from "./gridFormats";
import { parseClipboard } from "./gridPaste";

const cols = [
  { name: "id", typeName: "BIGINT" },
  { name: "name", typeName: "TEXT" },
  { name: "price", typeName: "DECIMAL(10,2)" },
  { name: "data", typeName: "BLOB" },
];
const BIG = "9007199254740993"; // 2^53 + 1: a JS number would read 9007199254740992
const rows: Cell[][] = [
  [1, "it's \"quoted\"", "12.50", "0x00FF (2 bytes)"],
  [BIG, "line\nbreak\tand tab", null, null],
];

describe("numbers", () => {
  it("reads numbers from JS numbers and from strings of numeric columns only", () => {
    expect(numericText(3.5, "TEXT")).toBe("3.5");
    expect(numericText(BIG, "BIGINT")).toBe(BIG);
    expect(numericText("12.50", "NUMERIC")).toBe("12.50");
    expect(numericText("12", "TEXT")).toBeNull();
    expect(numericText("1 day", "INTERVAL")).toBeNull();
    expect(numericText("NaN", "NUMERIC")).toBeNull();
    expect(numericText(true, "BOOLEAN")).toBeNull();
  });

  it("knows which numbers a JS reader keeps exact", () => {
    expect(exactInJs("9007199254740991")).toBe(true);
    expect(exactInJs(BIG)).toBe(false);
    expect(exactInJs("12.50")).toBe(true);
    expect(exactInJs("1234567890.123456789")).toBe(false);
    expect(exactInJs("1e400")).toBe(false);
  });

  it("reads binary cells as the grid shows them", () => {
    expect(binaryOf("0x00FF (2 bytes)")).toEqual({ hex: "00FF", complete: true, bytes: 2 });
    expect(binaryOf(`0x${"AB".repeat(32)}… (40 bytes)`)).toEqual({ hex: "AB".repeat(32), complete: false, bytes: 40 });
    expect(binaryOf("0x00FF")).toBeNull();
  });
});

describe("SQL", () => {
  it("writes literals per dialect", () => {
    const text = { name: "t", typeName: "TEXT" };
    expect(sqlLiteral("a'b\\c", text, "mysql")).toBe("'a''b\\\\c'");
    expect(sqlLiteral("a'b\\c", text, "postgres")).toBe("'a''b\\c'");
    expect(sqlLiteral(true, text, "sqlite")).toBe("1");
    expect(sqlLiteral(false, text, "postgres")).toBe("FALSE");
    expect(sqlLiteral(null, text, null)).toBe("NULL");
    expect(sqlLiteral("line\nbreak", text, "sqlite")).toBe("'line\nbreak'");
    // Binary: hex literals, never a value the grid only has the start of.
    const blob = { name: "b", typeName: "bytea" };
    expect(sqlLiteral("0x00FF (2 bytes)", blob, "postgres")).toBe("'\\x00FF'::bytea");
    expect(sqlLiteral("0x00FF (2 bytes)", { name: "b", typeName: "BLOB" }, "sqlite")).toBe("X'00FF'");
    expect(sqlLiteral(`0x${"AB".repeat(32)}… (40 bytes)`, blob, "postgres")).toBe("NULL /* 40 bytes not loaded */");
    // A text that looks like a number stays text.
    expect(sqlLiteral("007", text, "sqlite")).toBe("'007'");
  });

  it("writes one INSERT per row, into the table or a placeholder", () => {
    expect(toInsert(cols, rows, { kind: "mysql", table: "items" })).toBe(
      [
        "INSERT INTO `items` (`id`, `name`, `price`, `data`) VALUES (1, 'it''s \"quoted\"', 12.50, X'00FF');",
        `INSERT INTO \`items\` (\`id\`, \`name\`, \`price\`, \`data\`) VALUES (${BIG}, 'line\nbreak\tand tab', NULL, NULL);`,
      ].join("\n"),
    );
    expect(toInsert([cols[1]], [["x"]], { kind: null, table: null })).toBe(`INSERT INTO my_table ("name") VALUES ('x');`);
  });

  it("leaves computed columns out of INSERTs and uses the table's column names", () => {
    const out = toInsert(
      [{ name: "id", typeName: "INTEGER" }, { name: "n", typeName: "INTEGER" }, { name: "label", typeName: "TEXT" }],
      [[1, 2, "a"]],
      { kind: "postgres", table: "t", columns: ["id", null, "name"] },
    );
    expect(out).toBe(`INSERT INTO "t" ("id", "name") VALUES (1, 'a');`);
  });

  it("writes UPDATEs on the key as read, only with a key", () => {
    const target = { kind: "postgres" as const, table: "items", key: ["id"] };
    const out = toUpdate(cols.slice(0, 3), [
      { values: [1, "new", "3.00"], key: [1] },
      { values: [7, "renumbered", null], key: [5] },
      { values: [null, "no key", null], key: [null] },
    ], target)?.statements.join("\n");
    expect(out).toBe(
      [
        `UPDATE "items" SET "name" = 'new', "price" = 3.00 WHERE "id" = 1;`,
        `UPDATE "items" SET "id" = 7, "name" = 'renumbered', "price" = NULL WHERE "id" = 5;`,
      ].join("\n"),
    );
    expect(toUpdate(cols, [], { kind: "postgres", table: "items" })).toBeNull();
    expect(toUpdate(cols, [], { kind: "postgres", table: null, key: ["id"] })).toBeNull();
    // Big integer keys stay exact.
    expect(toUpdate(cols.slice(0, 2), [{ values: [BIG, "x"], key: [BIG] }], target)?.statements).toEqual([`UPDATE "items" SET "name" = 'x' WHERE "id" = ${BIG};`]);
  });

  it("never sets a binary value the grid only holds the start of", () => {
    const files = [
      { name: "id", typeName: "INTEGER" },
      { name: "name", typeName: "TEXT" },
      { name: "data", typeName: "bytea" },
    ];
    const target = { kind: "postgres" as const, table: "files", key: ["id"] };
    const cut = `0x${"AB".repeat(32)}… (1024 bytes)`;
    // Other columns are still set; the blob is left out, and a comment says so.
    expect(toUpdate(files, [{ values: [1, "a.bin", cut], key: [1] }], target)).toEqual({
      statements: [`UPDATE "files" SET "name" = 'a.bin' WHERE "id" = 1; -- not set, not loaded in full: "data" (1024 bytes)`],
      leftOut: 1,
    });
    // Nothing else to set: no statement at all (never `SET "data" = NULL`).
    expect(toUpdate(files.slice(2), [{ values: [cut], key: [1] }], { ...target, columns: ["data"] })).toEqual({ statements: [], leftOut: 1 });
    // A complete binary value is written.
    expect(toUpdate(files.slice(2), [{ values: ["0x00FF (2 bytes)"], key: [1] }], { ...target, columns: ["data"] })?.statements).toEqual([
      `UPDATE "files" SET "data" = '\\x00FF'::bytea WHERE "id" = 1;`,
    ]);
  });
});

describe("text formats", () => {
  it("TSV quotes tabs, line breaks and leading quotes, and reads back", () => {
    expect(tsvField(null)).toBe("");
    expect(tsvField('say "hi"')).toBe('say "hi"');
    expect(tsvField('"quoted"')).toBe('"""quoted"""');
    expect(tsvField("a\tb")).toBe('"a\tb"');
    const tsv = toTsv(cols, rows);
    expect(tsv.split("\n")[0]).toBe("id\tname\tprice\tdata");
    expect(parseClipboard(tsv)).toEqual([
      ["id", "name", "price", "data"],
      ["1", 'it\'s "quoted"', "12.50", "0x00FF (2 bytes)"],
      [BIG, "line\nbreak\tand tab", "", ""],
    ]);
    expect(toTsv(cols, [[1, "a", null, null]], false)).toBe("1\ta\t\t");
  });

  it("CSV quotes commas, quotes and line breaks", () => {
    expect(toCsv([{ name: "a,b", typeName: "" }], [['x "y"'], ["l1\nl2"], [null]])).toBe('"a,b"\n"x ""y"""\n"l1\nl2"\n');
  });

  it("JSON keeps numbers numbers, big ones as text, NULL as null, and JSON columns as JSON", () => {
    expect(jsonValue(BIG, cols[0])).toBe(`"${BIG}"`);
    expect(jsonValue("12.50", cols[2])).toBe("12.50");
    expect(jsonValue(null, cols[1])).toBe("null");
    expect(jsonValue(true, cols[1])).toBe("true");
    expect(jsonValue("12", cols[1])).toBe('"12"');
    expect(jsonValue('{"big": 12345678901234567890}', { name: "j", typeName: "jsonb" })).toBe('{"big": 12345678901234567890}');
    expect(jsonValue("{not json", { name: "j", typeName: "json" })).toBe('"{not json"');
    const json = toJson(cols, rows);
    expect(JSON.parse(json)).toEqual([
      { id: 1, name: 'it\'s "quoted"', price: 12.5, data: "0x00FF (2 bytes)" },
      { id: BIG, name: "line\nbreak\tand tab", price: null, data: null },
    ]);
    expect(toJson(cols, [])).toBe("[]");
    expect(uniqueNames(["id", "id", "id_2", "name"])).toEqual(["id", "id_2", "id_2_2", "name"]);
  });

  it("Markdown escapes pipes and line breaks, and right-aligns numbers", () => {
    expect(toMarkdown(cols.slice(0, 2), [[1, "a|b\nc"], [null, "back\\slash"]])).toBe(
      ["| id | name |", "| ---: | --- |", "| 1 | a\\|b<br>c |", "| NULL | back\\\\slash |"].join("\n"),
    );
  });

  it("HTML escapes markup", () => {
    const out = toHtml([{ name: "<b>", typeName: "TEXT" }, { name: "n", typeName: "INTEGER" }], [['<script>"&', 2], [null, null]]);
    expect(out).toContain("<th>&lt;b&gt;</th><th>n</th>");
    expect(out).toContain('<td>&lt;script&gt;&quot;&amp;</td><td align="right">2</td>');
    expect(out).toContain("<td><i>NULL</i></td>");
  });
});
