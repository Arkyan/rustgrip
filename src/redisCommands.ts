/** The common Redis commands, for the console's highlighting and completion:
 *  [name, arguments, what it does] (from the command reference at redis.io/docs/latest/commands).
 *  Container commands list their subcommands as "CLIENT LIST", "CONFIG GET"... */
export type RedisCommand = [name: string, args: string, summary: string];

export const REDIS_COMMANDS: RedisCommand[] = [
  // keys
  ["DEL", "key [key ...]", "Deletes one or more keys"],
  ["UNLINK", "key [key ...]", "Deletes keys, freeing their memory in the background"],
  ["EXISTS", "key [key ...]", "How many of the keys exist"],
  ["EXPIRE", "key seconds [NX | XX | GT | LT]", "Sets a key's time to live in seconds"],
  ["PEXPIRE", "key milliseconds [NX | XX | GT | LT]", "Sets a key's time to live in milliseconds"],
  ["EXPIREAT", "key unix-time-seconds [NX | XX | GT | LT]", "Sets a key's expiry as a Unix time"],
  ["PEXPIREAT", "key unix-time-milliseconds [NX | XX | GT | LT]", "Sets a key's expiry as a Unix time in milliseconds"],
  ["EXPIRETIME", "key", "A key's expiry as a Unix time in seconds"],
  ["PERSIST", "key", "Removes a key's expiry"],
  ["TTL", "key", "Time to live in seconds (-1: none, -2: no key)"],
  ["PTTL", "key", "Time to live in milliseconds (-1: none, -2: no key)"],
  ["TYPE", "key", "The type of the value stored at a key"],
  ["RENAME", "key newkey", "Renames a key, overwriting the destination"],
  ["RENAMENX", "key newkey", "Renames a key only if the new name is free"],
  ["COPY", "source destination [DB destination-db] [REPLACE]", "Copies a key's value to another key"],
  ["MOVE", "key db", "Moves a key to another database"],
  ["DUMP", "key", "Serialized value of a key"],
  ["RESTORE", "key ttl serialized-value [REPLACE] [ABSTTL] [IDLETIME seconds] [FREQ frequency]", "Creates a key from a DUMP value"],
  ["TOUCH", "key [key ...]", "Updates the last access time of keys"],
  ["RANDOMKEY", "", "A random key of the database"],
  ["SCAN", "cursor [MATCH pattern] [COUNT count] [TYPE type]", "Iterates over the keys, a few at a time"],
  ["KEYS", "pattern", "Every key matching a pattern (blocks the server: prefer SCAN)"],
  ["SORT", "key [BY pattern] [LIMIT offset count] [GET pattern ...] [ASC | DESC] [ALPHA] [STORE destination]", "Sorts a list, set or sorted set"],
  ["OBJECT ENCODING", "key", "Internal encoding of a value"],
  ["OBJECT FREQ", "key", "Access frequency of a key (LFU policies)"],
  ["OBJECT IDLETIME", "key", "Seconds since the key was last accessed"],
  ["OBJECT REFCOUNT", "key", "Reference count of a value"],
  ["MEMORY USAGE", "key [SAMPLES count]", "Bytes a key and its value take in memory"],
  ["MEMORY STATS", "", "Memory usage details of the server"],
  ["MEMORY DOCTOR", "", "Memory problems the server reports"],
  // strings
  ["GET", "key", "The string value of a key"],
  ["SET", "key value [NX | XX] [GET] [EX seconds | PX milliseconds | EXAT unix-time | PXAT unix-time-ms | KEEPTTL]", "Sets the string value of a key"],
  ["SETNX", "key value", "Sets a key only if it doesn't exist"],
  ["SETEX", "key seconds value", "Sets a key with a time to live in seconds"],
  ["PSETEX", "key milliseconds value", "Sets a key with a time to live in milliseconds"],
  ["GETSET", "key value", "Sets a key and returns its old value"],
  ["GETDEL", "key", "Returns a key's value and deletes it"],
  ["GETEX", "key [EX seconds | PX milliseconds | EXAT unix-time | PXAT unix-time-ms | PERSIST]", "Returns a key's value and changes its expiry"],
  ["MGET", "key [key ...]", "The values of several keys"],
  ["MSET", "key value [key value ...]", "Sets several keys"],
  ["MSETNX", "key value [key value ...]", "Sets several keys, only if none exists"],
  ["APPEND", "key value", "Appends to a string"],
  ["STRLEN", "key", "Length of a string value"],
  ["GETRANGE", "key start end", "Part of a string"],
  ["SETRANGE", "key offset value", "Overwrites part of a string"],
  ["INCR", "key", "Adds 1 to an integer value"],
  ["INCRBY", "key increment", "Adds to an integer value"],
  ["INCRBYFLOAT", "key increment", "Adds to a floating point value"],
  ["DECR", "key", "Subtracts 1 from an integer value"],
  ["DECRBY", "key decrement", "Subtracts from an integer value"],
  ["LCS", "key1 key2 [LEN] [IDX] [MINMATCHLEN len] [WITHMATCHLEN]", "Longest common substring of two strings"],
  ["SETBIT", "key offset value", "Sets a bit of a string"],
  ["GETBIT", "key offset", "A bit of a string"],
  ["BITCOUNT", "key [start end [BYTE | BIT]]", "Number of set bits"],
  ["BITPOS", "key bit [start [end [BYTE | BIT]]]", "Position of the first bit set to 0 or 1"],
  ["BITOP", "AND | OR | XOR | NOT destkey key [key ...]", "Bitwise operation between strings"],
  ["BITFIELD", "key [GET encoding offset | SET encoding offset value | INCRBY encoding offset increment | OVERFLOW WRAP | SAT | FAIL ...]", "Integer fields of a string"],
  // hashes
  ["HGET", "key field", "The value of a hash field"],
  ["HSET", "key field value [field value ...]", "Sets hash fields"],
  ["HSETNX", "key field value", "Sets a hash field only if it doesn't exist"],
  ["HMGET", "key field [field ...]", "The values of several hash fields"],
  ["HMSET", "key field value [field value ...]", "Sets several hash fields (deprecated: use HSET)"],
  ["HGETALL", "key", "Every field and value of a hash"],
  ["HDEL", "key field [field ...]", "Deletes hash fields"],
  ["HEXISTS", "key field", "Whether a hash field exists"],
  ["HLEN", "key", "Number of fields of a hash"],
  ["HKEYS", "key", "The fields of a hash"],
  ["HVALS", "key", "The values of a hash"],
  ["HSTRLEN", "key field", "Length of a hash field's value"],
  ["HINCRBY", "key field increment", "Adds to an integer hash field"],
  ["HINCRBYFLOAT", "key field increment", "Adds to a floating point hash field"],
  ["HRANDFIELD", "key [count [WITHVALUES]]", "Random fields of a hash"],
  ["HSCAN", "key cursor [MATCH pattern] [COUNT count] [NOVALUES]", "Iterates over the fields of a hash"],
  ["HEXPIRE", "key seconds [NX | XX | GT | LT] FIELDS numfields field [field ...]", "Sets the time to live of hash fields"],
  ["HTTL", "key FIELDS numfields field [field ...]", "Time to live of hash fields"],
  ["HPERSIST", "key FIELDS numfields field [field ...]", "Removes the expiry of hash fields"],
  // lists
  ["LPUSH", "key element [element ...]", "Adds elements at the head of a list"],
  ["RPUSH", "key element [element ...]", "Adds elements at the tail of a list"],
  ["LPUSHX", "key element [element ...]", "Adds at the head, only if the list exists"],
  ["RPUSHX", "key element [element ...]", "Adds at the tail, only if the list exists"],
  ["LPOP", "key [count]", "Removes and returns the first elements"],
  ["RPOP", "key [count]", "Removes and returns the last elements"],
  ["LRANGE", "key start stop", "A range of elements of a list"],
  ["LINDEX", "key index", "The element at an index"],
  ["LSET", "key index element", "Sets the element at an index"],
  ["LLEN", "key", "Length of a list"],
  ["LREM", "key count element", "Removes elements equal to a value"],
  ["LTRIM", "key start stop", "Keeps only a range of a list"],
  ["LINSERT", "key BEFORE | AFTER pivot element", "Inserts an element before or after another"],
  ["LPOS", "key element [RANK rank] [COUNT num-matches] [MAXLEN len]", "Index of matching elements"],
  ["LMOVE", "source destination LEFT | RIGHT LEFT | RIGHT", "Moves an element from a list to another"],
  ["LMPOP", "numkeys key [key ...] LEFT | RIGHT [COUNT count]", "Pops elements from the first non-empty list"],
  ["BLPOP", "key [key ...] timeout", "LPOP, waiting up to timeout seconds (0 is refused here)"],
  ["BRPOP", "key [key ...] timeout", "RPOP, waiting up to timeout seconds (0 is refused here)"],
  ["BLMOVE", "source destination LEFT | RIGHT LEFT | RIGHT timeout", "LMOVE, waiting up to timeout seconds"],
  ["BLMPOP", "timeout numkeys key [key ...] LEFT | RIGHT [COUNT count]", "LMPOP, waiting up to timeout seconds"],
  // sets
  ["SADD", "key member [member ...]", "Adds members to a set"],
  ["SREM", "key member [member ...]", "Removes members from a set"],
  ["SMEMBERS", "key", "Every member of a set"],
  ["SISMEMBER", "key member", "Whether a value is a member of a set"],
  ["SMISMEMBER", "key member [member ...]", "Whether values are members of a set"],
  ["SCARD", "key", "Number of members of a set"],
  ["SPOP", "key [count]", "Removes and returns random members"],
  ["SRANDMEMBER", "key [count]", "Random members of a set"],
  ["SMOVE", "source destination member", "Moves a member to another set"],
  ["SINTER", "key [key ...]", "Intersection of sets"],
  ["SUNION", "key [key ...]", "Union of sets"],
  ["SDIFF", "key [key ...]", "Difference of sets"],
  ["SINTERSTORE", "destination key [key ...]", "Stores the intersection of sets"],
  ["SUNIONSTORE", "destination key [key ...]", "Stores the union of sets"],
  ["SDIFFSTORE", "destination key [key ...]", "Stores the difference of sets"],
  ["SINTERCARD", "numkeys key [key ...] [LIMIT limit]", "Size of the intersection of sets"],
  ["SSCAN", "key cursor [MATCH pattern] [COUNT count]", "Iterates over the members of a set"],
  // sorted sets
  ["ZADD", "key [NX | XX] [GT | LT] [CH] [INCR] score member [score member ...]", "Adds members with their scores"],
  ["ZREM", "key member [member ...]", "Removes members"],
  ["ZSCORE", "key member", "The score of a member"],
  ["ZMSCORE", "key member [member ...]", "The scores of several members"],
  ["ZINCRBY", "key increment member", "Adds to a member's score"],
  ["ZCARD", "key", "Number of members"],
  ["ZCOUNT", "key min max", "Members with a score in a range"],
  ["ZLEXCOUNT", "key min max", "Members in a lexicographical range"],
  ["ZRANGE", "key start stop [BYSCORE | BYLEX] [REV] [LIMIT offset count] [WITHSCORES]", "Members in a range of ranks, scores or names"],
  ["ZRANGESTORE", "dst src min max [BYSCORE | BYLEX] [REV] [LIMIT offset count]", "Stores a range of members"],
  ["ZREVRANGE", "key start stop [WITHSCORES]", "Members by rank, highest score first"],
  ["ZRANGEBYSCORE", "key min max [WITHSCORES] [LIMIT offset count]", "Members with a score in a range"],
  ["ZREVRANGEBYSCORE", "key max min [WITHSCORES] [LIMIT offset count]", "Members by score, highest first"],
  ["ZRANK", "key member [WITHSCORE]", "Rank of a member, lowest score first"],
  ["ZREVRANK", "key member [WITHSCORE]", "Rank of a member, highest score first"],
  ["ZREMRANGEBYRANK", "key start stop", "Removes members in a range of ranks"],
  ["ZREMRANGEBYSCORE", "key min max", "Removes members in a range of scores"],
  ["ZPOPMIN", "key [count]", "Removes and returns the lowest scores"],
  ["ZPOPMAX", "key [count]", "Removes and returns the highest scores"],
  ["ZMPOP", "numkeys key [key ...] MIN | MAX [COUNT count]", "Pops members from the first non-empty sorted set"],
  ["BZPOPMIN", "key [key ...] timeout", "ZPOPMIN, waiting up to timeout seconds"],
  ["BZPOPMAX", "key [key ...] timeout", "ZPOPMAX, waiting up to timeout seconds"],
  ["BZMPOP", "timeout numkeys key [key ...] MIN | MAX [COUNT count]", "ZMPOP, waiting up to timeout seconds"],
  ["ZRANDMEMBER", "key [count [WITHSCORES]]", "Random members"],
  ["ZUNIONSTORE", "destination numkeys key [key ...] [WEIGHTS weight ...] [AGGREGATE SUM | MIN | MAX]", "Stores the union of sorted sets"],
  ["ZINTERSTORE", "destination numkeys key [key ...] [WEIGHTS weight ...] [AGGREGATE SUM | MIN | MAX]", "Stores the intersection of sorted sets"],
  ["ZSCAN", "key cursor [MATCH pattern] [COUNT count]", "Iterates over the members and scores"],
  // streams
  ["XADD", "key [NOMKSTREAM] [MAXLEN | MINID [= | ~] threshold] * | id field value [field value ...]", "Appends an entry to a stream"],
  ["XRANGE", "key start end [COUNT count]", "Entries in a range of ids"],
  ["XREVRANGE", "key end start [COUNT count]", "Entries in a range of ids, newest first"],
  ["XLEN", "key", "Number of entries of a stream"],
  ["XDEL", "key id [id ...]", "Deletes entries"],
  ["XTRIM", "key MAXLEN | MINID [= | ~] threshold [LIMIT count]", "Trims a stream"],
  ["XREAD", "[COUNT count] [BLOCK milliseconds] STREAMS key [key ...] id [id ...]", "Reads entries after ids (BLOCK 0 is refused here)"],
  ["XREADGROUP", "GROUP group consumer [COUNT count] [BLOCK milliseconds] [NOACK] STREAMS key [key ...] id [id ...]", "Reads entries for a consumer group"],
  ["XINFO STREAM", "key [FULL [COUNT count]]", "Details of a stream"],
  ["XINFO GROUPS", "key", "Consumer groups of a stream"],
  ["XINFO CONSUMERS", "key group", "Consumers of a group"],
  ["XGROUP CREATE", "key group id | $ [MKSTREAM] [ENTRIESREAD entries-read]", "Creates a consumer group"],
  ["XGROUP DESTROY", "key group", "Deletes a consumer group"],
  ["XACK", "key group id [id ...]", "Acknowledges entries of a group"],
  ["XPENDING", "key group [[IDLE min-idle-time] start end count [consumer]]", "Pending entries of a group"],
  ["XCLAIM", "key group consumer min-idle-time id [id ...]", "Changes the owner of pending entries"],
  ["XAUTOCLAIM", "key group consumer min-idle-time start [COUNT count] [JUSTID]", "Claims idle pending entries"],
  // geo, hyperloglog
  ["GEOADD", "key [NX | XX] [CH] longitude latitude member [longitude latitude member ...]", "Adds places to a geospatial index"],
  ["GEOPOS", "key member [member ...]", "Coordinates of places"],
  ["GEODIST", "key member1 member2 [M | KM | FT | MI]", "Distance between two places"],
  ["GEOSEARCH", "key FROMMEMBER member | FROMLONLAT longitude latitude BYRADIUS radius unit | BYBOX width height unit [ASC | DESC] [COUNT count] [WITHCOORD] [WITHDIST]", "Places within an area"],
  ["PFADD", "key [element ...]", "Adds elements to a HyperLogLog"],
  ["PFCOUNT", "key [key ...]", "Approximate number of distinct elements"],
  ["PFMERGE", "destkey [sourcekey ...]", "Merges HyperLogLogs"],
  // transactions, scripting
  ["MULTI", "", "Starts a transaction: the next commands are queued"],
  ["EXEC", "", "Runs the queued commands of a transaction"],
  ["DISCARD", "", "Drops the queued commands of a transaction"],
  ["WATCH", "key [key ...]", "Makes the next EXEC fail if the keys change"],
  ["UNWATCH", "", "Forgets the watched keys"],
  ["EVAL", "script numkeys [key ...] [arg ...]", "Runs a Lua script"],
  ["EVALSHA", "sha1 numkeys [key ...] [arg ...]", "Runs a cached Lua script"],
  ["EVAL_RO", "script numkeys [key ...] [arg ...]", "Runs a read-only Lua script"],
  ["FCALL", "function numkeys [key ...] [arg ...]", "Calls a function"],
  ["SCRIPT EXISTS", "sha1 [sha1 ...]", "Whether scripts are cached"],
  ["SCRIPT LOAD", "script", "Caches a script"],
  ["SCRIPT FLUSH", "[ASYNC | SYNC]", "Empties the script cache"],
  ["FUNCTION LIST", "[LIBRARYNAME pattern] [WITHCODE]", "The function libraries"],
  ["FUNCTION LOAD", "[REPLACE] code", "Loads a function library"],
  ["FUNCTION DELETE", "library-name", "Deletes a function library"],
  ["FUNCTION FLUSH", "[ASYNC | SYNC]", "Deletes every function library"],
  // connection
  ["PING", "[message]", "Checks the connection"],
  ["ECHO", "message", "Returns the message"],
  ["SELECT", "index", "Changes the database of the connection"],
  ["AUTH", "[username] password", "Authenticates the connection"],
  ["HELLO", "[protover [AUTH username password] [SETNAME clientname]]", "Changes the protocol (RESP2 / RESP3), returns server details"],
  ["RESET", "", "Resets the connection's state"],
  ["QUIT", "", "Closes the connection"],
  ["CLIENT ID", "", "Id of the connection"],
  ["CLIENT INFO", "", "Details of the connection"],
  ["CLIENT LIST", "[TYPE NORMAL | MASTER | REPLICA | PUBSUB] [ID client-id ...]", "Every client connection"],
  ["CLIENT GETNAME", "", "Name of the connection"],
  ["CLIENT SETNAME", "connection-name", "Names the connection"],
  ["CLIENT KILL", "[ID client-id] [ADDR ip:port] [USER username] ...", "Closes client connections"],
  ["CLIENT PAUSE", "timeout [WRITE | ALL]", "Suspends the clients for some time"],
  ["CLIENT UNPAUSE", "", "Resumes paused clients"],
  ["CLIENT NO-EVICT", "ON | OFF", "Protects the connection from client eviction"],
  // server
  ["INFO", "[section [section ...]]", "Information and statistics about the server"],
  ["DBSIZE", "", "Number of keys in the database"],
  ["TIME", "", "The server's time"],
  ["LASTSAVE", "", "Unix time of the last save to disk"],
  ["SAVE", "", "Saves to disk, blocking the server"],
  ["BGSAVE", "[SCHEDULE]", "Saves to disk in the background"],
  ["BGREWRITEAOF", "", "Rewrites the append-only file in the background"],
  ["FLUSHDB", "[ASYNC | SYNC]", "Deletes every key of the database"],
  ["FLUSHALL", "[ASYNC | SYNC]", "Deletes every key of every database"],
  ["SWAPDB", "index1 index2", "Swaps two databases"],
  ["SHUTDOWN", "[NOSAVE | SAVE] [NOW] [FORCE] [ABORT]", "Stops the server"],
  ["CONFIG GET", "parameter [parameter ...]", "Configuration parameters"],
  ["CONFIG SET", "parameter value [parameter value ...]", "Changes configuration parameters"],
  ["CONFIG REWRITE", "", "Writes the configuration to its file"],
  ["CONFIG RESETSTAT", "", "Resets the statistics"],
  ["SLOWLOG GET", "[count]", "The slow log's entries"],
  ["SLOWLOG LEN", "", "Number of entries in the slow log"],
  ["SLOWLOG RESET", "", "Empties the slow log"],
  ["LATENCY LATEST", "", "Latest latency samples"],
  ["LATENCY DOCTOR", "", "Latency analysis"],
  ["COMMAND COUNT", "", "Number of commands"],
  ["COMMAND DOCS", "[command-name ...]", "Documentation of commands"],
  ["COMMAND INFO", "[command-name ...]", "Details of commands"],
  ["ACL WHOAMI", "", "The user of the connection"],
  ["ACL LIST", "", "The ACL rules"],
  ["ACL USERS", "", "The ACL users"],
  ["ACL GETUSER", "username", "Rules of an ACL user"],
  ["ACL SETUSER", "username [rule [rule ...]]", "Creates or changes an ACL user"],
  ["ACL DELUSER", "username [username ...]", "Deletes ACL users"],
  ["ACL CAT", "[category]", "Command categories"],
  ["ACL LOG", "[count | RESET]", "Recent ACL denials"],
  ["MODULE LIST", "", "Loaded modules"],
  ["ROLE", "", "Replication role of the server"],
  ["REPLICAOF", "host port | NO ONE", "Makes the server a replica of another (or stops replicating)"],
  ["DEBUG", "subcommand [arg ...]", "Debugging commands (can stop or slow the server)"],
  ["WAIT", "numreplicas timeout", "Waits for replicas to acknowledge the writes"],
  ["PUBLISH", "channel message", "Posts a message to a channel"],
  ["PUBSUB CHANNELS", "[pattern]", "Active channels"],
  ["PUBSUB NUMSUB", "[channel ...]", "Subscribers of channels"],
  ["CLUSTER INFO", "", "State of the cluster"],
  ["CLUSTER NODES", "", "Nodes of the cluster"],
  ["CLUSTER KEYSLOT", "key", "Hash slot of a key"],
];

export interface CommandInfo {
  name: string;
  args: string;
  summary: string;
}

const byName = new Map(REDIS_COMMANDS.map(([name, args, summary]) => [name, { name, args, summary }]));

/** Commands with subcommands ("CLIENT", "CONFIG"...), and their subcommands. */
const containers = new Map<string, CommandInfo[]>();
for (const [name, args, summary] of REDIS_COMMANDS) {
  const [head, sub] = name.split(" ");
  if (!sub) continue;
  if (!containers.has(head)) containers.set(head, []);
  containers.get(head)!.push({ name: sub, args, summary });
}

/** Top-level names for completion: commands, and container commands as "CLIENT subcommand". */
export function commandNames(): CommandInfo[] {
  const out: CommandInfo[] = [];
  const seen = new Set<string>();
  for (const [name, args, summary] of REDIS_COMMANDS) {
    const head = name.split(" ")[0];
    if (seen.has(head)) continue;
    seen.add(head);
    const subs = containers.get(head);
    out.push(subs && !byName.has(head) ? { name: head, args: `${subs.map((s) => s.name).join(" | ")} ...`, summary: "" } : { name, args, summary });
  }
  return out;
}

export const subcommands = (head: string) => containers.get(head.toUpperCase()) ?? [];

/** The command a line starts with ("CLIENT LIST" before "CLIENT"), if it's in the table. */
export function commandOf(words: string[]): CommandInfo | undefined {
  const [a, b] = words.map((w) => w.toUpperCase());
  return (b !== undefined ? byName.get(`${a} ${b}`) : undefined) ?? byName.get(a);
}

export const isKnownCommand = (word: string) => byName.has(word.toUpperCase()) || containers.has(word.toUpperCase());

// ---- line splitting ---------------------------------------------------------------

export interface Token {
  /** The argument after quotes and escapes. */
  value: string;
  start: number;
  end: number;
  /** Quotes weren't closed (the line is being typed). */
  open?: boolean;
}

/** Splits one console line like redis-cli (the backend does the same to run it): spaces separate
 *  arguments, "double quotes" take `\n`, `\xHH`... escapes, 'single quotes' only `\'`.
 *  Lenient: an unclosed quote ends the line. `#` first makes the line a comment (no tokens). */
export function splitRedisLine(line: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = line.length;
  for (;;) {
    while (i < n && /\s/.test(line[i])) i++;
    if (i >= n || (!tokens.length && line[i] === "#")) return tokens;
    const start = i;
    let value = "";
    let open = false;
    while (i < n && !/\s/.test(line[i])) {
      const c = line[i];
      if (c === '"' || c === "'") {
        i++;
        let closed = false;
        while (i < n) {
          const d = line[i];
          if (d === "\\" && c === '"' && i + 1 < n) {
            const e = line[i + 1];
            if (e === "x" && /^[0-9a-fA-F]{2}$/.test(line.slice(i + 2, i + 4))) {
              value += String.fromCharCode(parseInt(line.slice(i + 2, i + 4), 16));
              i += 4;
            } else {
              value += { n: "\n", r: "\r", t: "\t", b: "\b", a: "\x07" }[e] ?? e;
              i += 2;
            }
          } else if (d === "\\" && c === "'" && line[i + 1] === "'") {
            value += "'";
            i += 2;
          } else if (d === c) {
            i++;
            closed = true;
            break;
          } else {
            value += d;
            i++;
          }
        }
        if (!closed) open = true;
      } else {
        value += c;
        i++;
      }
    }
    tokens.push({ value, start, end: i, ...(open ? { open } : {}) });
  }
}

/** Lines to run from a console text: one command per line, blank lines and comments left out. */
export const commandLines = (text: string) => text.split(/\r?\n/).filter((l) => splitRedisLine(l).length > 0);
