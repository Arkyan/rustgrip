import { describe, expect, it } from "vitest";
import {
  appendMongoRun, bsonOf, compactJson, columnsOf, docOf, idOf, mongoRunError, parseJson, prettyDoc, redactMongo, shellText, splitStatements, statementAt,
  takeUriCredentials, toConfirm, typeName, type ConsoleRun,
} from "./mongo";
import { redactSecrets } from "./redact";

// What the backend sends (mongo_shell::ejson): one line, Extended JSON v2.
const ALL =
  '{"_id": {"$oid": "65f1c0ffee00000000000001"}, "2": "integer-like key", "a": 1, "double": 5.0, "big": 1e100, ' +
  '"long": {"$numberLong": "9223372036854775807"}, "dec": {"$numberDecimal": "1234.5600"}, "nan": {"$numberDouble": "NaN"}, ' +
  '"date": {"$date": "2024-05-01T10:00:00.123Z"}, "old": {"$date": {"$numberLong": "-62135596800000"}}, ' +
  '"uuid": {"$binary": {"base64": "AAECAwQFBgcICQoLDA0ODw==", "subType": "04"}}, "bin": {"$binary": {"base64": "AP8H", "subType": "00"}}, ' +
  '"re": {"$regularExpression": {"pattern": "^a", "options": "i"}}, "ts": {"$timestamp": {"t": 5, "i": 2}}, ' +
  '"nested": {"z": 1, "a": [1, "two", {"three": null}]}, "min": {"$minKey": 1}, "undef": {"$undefined": true}, "s": "é\\n\\"q\\""}';

describe("Extended JSON in order", () => {
  it("keeps the field order and the numbers as written", () => {
    const n = parseJson(ALL);
    if (n.t !== "obj") throw new Error();
    expect(n.e.map(([k]) => k).slice(0, 4)).toEqual(["_id", "2", "a", "double"]);
    expect(n.e[3][1]).toEqual({ t: "num", raw: "5.0" });
  });

  it("prints back to the same document", () => {
    const pretty = prettyDoc(ALL);
    expect(pretty).toContain('\n  "double": 5.0,');
    expect(pretty).toContain('"_id": {"$oid": "65f1c0ffee00000000000001"}');
    // Read again, printed on one line: the same text as the backend's.
    expect(compactJson(parseJson(pretty))).toBe(ALL);
    expect(prettyDoc("not json")).toBe("not json");
  });

  it("reads the BSON types and shows them like mongosh", () => {
    const d = docOf(ALL);
    if (d.k !== "doc") throw new Error();
    const get = (k: string) => d.e.find(([x]) => x === k)![1];
    expect(shellText(get("_id"))).toBe("ObjectId('65f1c0ffee00000000000001')");
    expect(shellText(get("a"))).toBe("1");
    expect(typeName(get("a"))).toBe("int");
    expect(shellText(get("double"))).toBe("5");
    expect(typeName(get("double"))).toBe("double");
    expect(shellText(get("long"))).toBe("Long('9223372036854775807')");
    expect(shellText(get("dec"))).toBe("Decimal128('1234.5600')");
    expect(shellText(get("nan"))).toBe("NaN");
    expect(shellText(get("date"))).toBe("ISODate('2024-05-01T10:00:00.123Z')");
    expect(shellText(get("old"))).toBe("new Date(-62135596800000)");
    expect(shellText(get("uuid"))).toBe("UUID('00010203-0405-0607-0809-0a0b0c0d0e0f')");
    expect(shellText(get("bin"))).toBe("Binary.createFromBase64('AP8H', 0)");
    expect(shellText(get("re"))).toBe("/^a/i");
    expect(shellText(get("ts"))).toBe("Timestamp({ t: 5, i: 2 })");
    expect(shellText(get("min"))).toBe("MinKey()");
    expect(shellText(get("undef"))).toBe("undefined");
    expect(shellText(get("nested"))).toBe("{…} 2 fields");
    expect(shellText(get("nested"), true)).toBe("{ z: 1, a: [ 1, 'two', { three: null } ] }");
    expect(shellText(get("s"), true)).toBe("'é\\n\"q\"'");
  });

  it("query operators aren't BSON values", () => {
    expect(bsonOf(parseJson('{"$gt": 5}')).k).toBe("doc");
  });

  it("columns: _id first, then the order fields first appear", () => {
    const docs = ['{"b": 1, "_id": 1}', '{"_id": 2, "c": 1, "b": 2}'].map(docOf);
    expect(columnsOf(docs)).toEqual(["_id", "b", "c"]);
  });

  it("the _id of a document, as Extended JSON", () => {
    expect(idOf(ALL)).toBe('{"$oid": "65f1c0ffee00000000000001"}');
    expect(idOf('{"_id": {"a": 1, "b": [2]}}')).toBe('{"a": 1, "b": [2]}');
    expect(idOf('{"x": 1}')).toBeNull();
  });
});

describe("console statements", () => {
  const spans = (text: string) => splitStatements(text).map(([s, e]) => text.slice(s, e));

  it("split like the backend", () => {
    expect(spans("show dbs\nuse shop; db.a.find()\n\n")).toEqual(["show dbs", "use shop", "db.a.find()"]);
    expect(spans("db.orders.aggregate([\n  { $match: { a: 1 } },\n])\ndb.b.find()")).toEqual(["db.orders.aggregate([\n  { $match: { a: 1 } },\n])", "db.b.find()"]);
    expect(spans("db.a.find()\n  .sort({a: 1})\n  // c\n  .limit(5)\ndb.x")).toEqual(["db.a.find()\n  .sort({a: 1})\n  // c\n  .limit(5)", "db.x"]);
    expect(spans("db.a.find({s: 'a;b\\'\\n'}); db.b.find({r: /[;)]/})")).toEqual(["db.a.find({s: 'a;b\\'\\n'})", "db.b.find({r: /[;)]/})"]);
    expect(spans("// only a comment\n/* and */")).toEqual([]);
  });

  it("finds the statement under the cursor", () => {
    const text = "db.a.find()\n\ndb.b.aggregate([\n  {$match: {}}\n])\n";
    expect(statementAt(text, 3)).toEqual([0, 11]);
    const [s, e] = statementAt(text, 25)!;
    expect(text.slice(s, e)).toBe("db.b.aggregate([\n  {$match: {}}\n])");
    // On the blank line after a statement: that statement.
    expect(statementAt(text, 12)).toEqual([0, 11]);
  });

  it("asks about dangerous statements and reports the first problem", () => {
    expect(
      toConfirm([
        { statement: "db.a.find()", check: { action: "run" }, error: null },
        { statement: "db.a.drop()", check: { action: "confirm", reason: "drop" }, error: null },
      ]),
    ).toEqual([{ statement: "db.a.drop()", reason: "drop" }]);
    const run: ConsoleRun = {
      db: "x",
      cancelled: false,
      entries: [
        { statement: "db.a.find()", db: "x", reply: { type: "docs", docs: [], cursor: 3 }, refused: null, unconfirmed: null, error: null, elapsedMs: 1 },
        { statement: "db.a.drop()", db: "x", reply: null, refused: null, unconfirmed: "drop", error: null, elapsedMs: 0 },
      ],
    };
    expect(mongoRunError(run)).toContain("Not run");
    const log = appendMongoRun(undefined, run);
    expect(log.entries[0].open).toBe(true);
    expect(log.entries[1].open).toBe(false);
  });
});

describe("credentials", () => {
  it("are taken out of a pasted URI", () => {
    expect(takeUriCredentials("mongodb://ada:p%40ss@db1:27017,db2/shop?authSource=admin")).toEqual({
      uri: "mongodb://db1:27017,db2/shop?authSource=admin",
      user: "ada",
      password: "p@ss",
    });
    expect(takeUriCredentials("mongodb+srv://ada@cluster0.example.net/")).toEqual({ uri: "mongodb+srv://cluster0.example.net/", user: "ada", password: null });
    expect(takeUriCredentials("mongodb://h")).toEqual({ uri: "mongodb://h", user: null, password: null });
  });

  it("are masked in the history", () => {
    expect(redactMongo("db.createUser({ user: 'app', pwd: 's3cret', roles: ['readWrite'] })")).toBe(
      "db.createUser({ user: 'app', pwd: \"***\", roles: ['readWrite'] })",
    );
    expect(redactMongo('db.runCommand({ updateUser: "app", "pwd": "x\\"y" })')).toBe('db.runCommand({ updateUser: "app", "pwd": "***" })');
    expect(redactMongo("db.updateUser('app', { pwd: passwordPrompt() })")).toBe("db.updateUser('app', { pwd: \"***\" })");
    expect(redactMongo("db.auth('app', 'pw')")).toBe("db.auth('app', \"***\")");
    expect(redactMongo('db.runCommand({ x: "mongodb://u:pw@h:27017/db" })')).toBe('db.runCommand({ x: "mongodb://u:***@h:27017/db" })');
    expect(redactSecrets("db.a.find({ pwdHint: 1, name: 'pwd' })", "mongo")).toBe("db.a.find({ pwdHint: 1, name: 'pwd' })");
  });
});
