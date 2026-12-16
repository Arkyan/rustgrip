import { afterEach, describe, expect, it } from "vitest";
import { buildKeyTree, bytesOf, escaped, flattenTree, formatBytes, formatTtl, hexDump, idOf, prettyJson, replyText, type KeyEntry, type Reply } from "./redis";
import { setLang } from "./i18n";

const key = (name: string, kind = "string"): KeyEntry => ({ key: { text: name }, kind, ttlMs: -1, memory: null });

describe("key tree", () => {
  const keys = ["user:1:cart", "user:1:profile", "user:2:cart", "user:10:cart", "session:abc", "counter", "user:1"].map((k) => key(k));
  const tree = buildKeyTree(keys);

  it("groups by ':' with the count of what's loaded", () => {
    expect(tree.count).toBe(7);
    const user = tree.folders.get("user")!;
    expect(user.count).toBe(5);
    expect(user.path).toBe("user:");
    expect(user.folders.get("1")!.count).toBe(2);
    expect(user.keys.map((k) => k.label)).toEqual(["1"]);
    expect(tree.keys.map((k) => k.label)).toEqual(["counter"]);
  });

  it("flattens the open folders, folders first in natural order", () => {
    const closed = flattenTree(tree, () => false);
    expect(closed.map((r) => (r.kind === "folder" ? `${r.folder.name}/` : r.label))).toEqual(["session/", "user/", "counter"]);
    const open = flattenTree(tree, (p) => p === "user:" || p === "user:1:");
    expect(open.map((r) => `${r.depth}:${r.kind === "folder" ? `${r.folder.name}/` : r.label}`)).toEqual([
      "0:session/",
      "0:user/",
      "1:1/",
      "2:cart",
      "2:profile",
      "1:2/",
      "1:10/",
      "1:1",
      "0:counter",
    ]);
  });

  it("binary keys group by their escaped form", () => {
    const tree = buildKeyTree([{ key: { base64: btoa("bin:\x00\xff") }, kind: "string", ttlMs: -1, memory: null }]);
    expect(tree.folders.get("bin")!.keys[0].label).toBe("\\x00\\xff");
  });
});

describe("bytes", () => {
  it("decodes base64 and escapes what isn't printable", () => {
    expect([...bytesOf({ base64: "AP9B" })]).toEqual([0, 255, 65]);
    expect([...bytesOf({ text: "é" })]).toEqual([0xc3, 0xa9]);
    expect(escaped({ base64: "AP9B" })).toBe("\\x00\\xffA");
    expect(escaped({ text: "a\nb\t\\ é" })).toBe("a\\nb\\t\\\\ é");
    expect(idOf({ text: "a" })).not.toBe(idOf({ base64: "a" }));
  });

  it("hex dump", () => {
    expect(hexDump(new Uint8Array([0x48, 0x69, 0x00]))).toBe("00000000  48 69 00" + " ".repeat(39) + "  Hi.");
    expect(hexDump(new Uint8Array(40), 16).split("\n")).toHaveLength(2);
  });

  it("pretty JSON only for objects and arrays", () => {
    expect(prettyJson({ text: '{"a":1}' })).toBe('{\n  "a": 1\n}');
    expect(prettyJson({ text: "12" })).toBeNull();
    expect(prettyJson({ text: "{nope" })).toBeNull();
    expect(prettyJson({ base64: "AA==" })).toBeNull();
  });
});

describe("formatting", () => {
  afterEach(() => setLang("en", false));

  it("TTL and sizes", () => {
    expect(formatTtl(-1, "none")).toBe("none");
    expect(formatTtl(500, "")).toBe("500 ms");
    expect(formatTtl(45_000, "")).toBe("45 s");
    expect(formatTtl(125_000, "")).toBe("2 min 5 s");
    expect(formatTtl(3 * 3600_000 + 5 * 60_000, "")).toBe("3 h 5 min");
    expect(formatTtl(2 * 86400_000 + 4 * 3600_000, "")).toBe("2 d 4 h");
    setLang("fr", false);
    expect(formatTtl(2 * 86400_000, "")).toBe("2 j");
    setLang("en", false);
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5 MB");
  });

  it("replies like redis-cli", () => {
    const r: Reply = {
      type: "array",
      more: 0,
      items: [
        { type: "bulk", value: { text: 'say "hi"' }, size: 8, truncated: false },
        { type: "int", value: "42" },
        { type: "nil" },
        { type: "array", more: 0, items: [{ type: "simple", value: "OK" }, { type: "error", message: "ERR no" }] },
      ],
    };
    expect(replyText(r)).toBe('1) "say \\"hi\\""\n2) (integer) 42\n3) (nil)\n4) 1) OK\n   2) (error) ERR no');
    expect(replyText({ type: "array", items: [], more: 0 })).toBe("(empty array)");
    expect(replyText({ type: "map", more: 0, entries: [[{ type: "simple", value: "a" }, { type: "int", value: "1" }]] })).toBe("1# a => (integer) 1");
    expect(replyText({ type: "bulk", value: { base64: "AP8=" }, size: 2, truncated: false })).toBe('"\\x00\\xff"');
  });
});

describe("console log", async () => {
  const { appendRun, runError, toConfirm } = await import("./redisConsole");
  const entry = (command: string, reply: Reply | null, extra = {}) => ({ command, reply, refused: null, unconfirmed: null, error: null, elapsedMs: 1, ...extra });

  it("tracks the database of each command", () => {
    const log = appendRun(undefined, {
      entries: [entry("GET a", { type: "nil" }), entry("select 3", { type: "simple", value: "OK" }), entry("GET b", { type: "nil" })],
      db: 3,
      multi: false,
      cancelled: false,
    }, 0);
    expect(log.entries.map((e) => e.db)).toEqual([0, 0, 3]);
    expect(new Set(log.entries.map((e) => e.id)).size).toBe(3);
  });

  it("first problem and lines to confirm", () => {
    expect(runError({ entries: [entry("GET a", { type: "nil" }), entry("X", { type: "error", message: "ERR unknown" })], db: 0, multi: false, cancelled: false })).toBe("ERR unknown");
    expect(runError({ entries: [entry("GET a", { type: "nil" })], db: 0, multi: false, cancelled: false })).toBeNull();
    expect(
      toConfirm([
        { line: "FLUSHDB", check: { action: "confirm", reason: "dangerous" }, error: null },
        { line: "KEYS *", check: { action: "confirm", reason: "keys" }, error: null },
        { line: "GET a", check: { action: "run" }, error: null },
      ]),
    ).toEqual({ dangerous: ["FLUSHDB"], keys: ["KEYS *"] });
  });
});
