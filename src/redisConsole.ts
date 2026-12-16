import type { Caution, ConsoleEntry, ConsoleRun, LineCheck, Refusal } from "./redis";
import { splitRedisLine } from "./redisCommands";
import { t } from "./i18n";

/** What a Redis console shows: its commands and their replies, newest last. Kept with the tab's
 *  run state (in memory, like SQL results). */
export interface RedisLogEntry extends ConsoleEntry {
  id: number;
  /** The database the command ran in. */
  db: number;
}

export interface RedisLog {
  entries: RedisLogEntry[];
  /** A MULTI is open on the console connection. */
  multi: boolean;
}

/** Entries kept per console: older ones scroll away. */
const MAX_ENTRIES = 500;
let nextId = 1;

export function refusalText(r: Refusal): string {
  switch (r) {
    case "subscribe":
      return t("Refused: SUBSCRIBE turns the connection into a message stream, which the console doesn't show. Use redis-cli for Pub/Sub.");
    case "stream":
      return t("Refused: MONITOR and replication streams never end. Use redis-cli for them.");
    case "blockForever":
      return t("Refused: this blocking command would wait forever (timeout 0). Give it a timeout in seconds; Stop can end the wait.");
  }
}

export function cautionText(c: Caution): string {
  return c === "keys"
    ? t("KEYS walks every key while the server does nothing else: on a large database it blocks every client. The key browser lists keys with SCAN, a few at a time.")
    : t("it can delete data in bulk, stop the server or change its configuration");
}

/** The lines that need a confirmation, grouped by why. */
export function toConfirm(checks: LineCheck[]): { dangerous: string[]; keys: string[] } {
  const out = { dangerous: [] as string[], keys: [] as string[] };
  for (const c of checks) {
    if (c.check?.action === "confirm") out[c.check.reason].push(c.line);
  }
  return out;
}

/** The run's entries added to the log, each with the database it ran in (a SELECT moves the next ones). */
export function appendRun(log: RedisLog | undefined, run: ConsoleRun, startDb: number): RedisLog {
  let db = startDb;
  const added = run.entries.map((e) => {
    const entry: RedisLogEntry = { ...e, id: nextId++, db };
    const [cmd, arg] = splitRedisLine(e.command).map((x) => x.value);
    if (cmd?.toUpperCase() === "SELECT" && e.reply?.type === "simple" && !log?.multi) db = Number(arg) || 0;
    return entry;
  });
  const entries = [...(log?.entries ?? []), ...added].slice(-MAX_ENTRIES);
  return { entries, multi: run.multi };
}

/** The first problem of a run, for the history (null when everything went through). */
export function runError(run: ConsoleRun): string | null {
  for (const e of run.entries) {
    if (e.error) return e.error;
    if (e.refused) return refusalText(e.refused);
    if (e.unconfirmed) return t("Not run: {why}", { why: cautionText(e.unconfirmed) });
    if (e.reply?.type === "error") return e.reply.message;
  }
  return null;
}
