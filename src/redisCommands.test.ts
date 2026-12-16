import { describe, expect, it } from "vitest";
import { commandLines, commandNames, commandOf, isKnownCommand, splitRedisLine, subcommands } from "./redisCommands";

const values = (line: string) => splitRedisLine(line).map((t) => t.value);

describe("splitRedisLine", () => {
  it("splits like redis-cli", () => {
    expect(values("SET  key   value")).toEqual(["SET", "key", "value"]);
    expect(values('SET k "hello world"')).toEqual(["SET", "k", "hello world"]);
    expect(values("SET k 'it\\'s'")).toEqual(["SET", "k", "it's"]);
    expect(values('SET k "a\\nb\\x41\\"q"')).toEqual(["SET", "k", 'a\nbA"q']);
    expect(values("SET k 'a\\nb'")).toEqual(["SET", "k", "a\\nb"]);
    expect(values("# comment")).toEqual([]);
    expect(values("")).toEqual([]);
  });

  it("keeps positions and marks an unclosed quote", () => {
    const t = splitRedisLine('GET "my key');
    expect(t[1]).toEqual({ value: "my key", start: 4, end: 11, open: true });
    expect(splitRedisLine("  GET k")[0]).toEqual({ value: "GET", start: 2, end: 5 });
  });

  it("lines to run leave out blanks and comments", () => {
    expect(commandLines("GET a\n\n  # note\r\nSET b 1\n")).toEqual(["GET a", "SET b 1"]);
  });
});

describe("command table", () => {
  it("finds commands and container subcommands", () => {
    expect(commandOf(["get", "k"])?.args).toBe("key");
    expect(commandOf(["client", "list"])?.name).toBe("CLIENT LIST");
    expect(commandOf(["CONFIG", "GET", "x"])?.name).toBe("CONFIG GET");
    expect(commandOf(["nope"])).toBeUndefined();
    expect(subcommands("config").map((s) => s.name)).toContain("SET");
    expect(isKnownCommand("client")).toBe(true);
    expect(isKnownCommand("hgetall")).toBe(true);
  });

  it("completion names: each head once, containers summarised", () => {
    const names = commandNames().map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("GET");
    expect(names).toContain("CLIENT");
    expect(names).not.toContain("CLIENT LIST");
    expect(commandNames().find((c) => c.name === "CONFIG")?.args).toMatch(/^GET \| SET/);
  });
});
