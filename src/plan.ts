/** Execution plans: the server's EXPLAIN output (as the backend returns it, untouched) turned
 *  into one tree shape for every dialect, with what usually matters flagged (full scans on big
 *  tables, the nodes where the cost or the time goes, estimates far from the actual rows). */

export type PlanFormat = "postgres-json" | "mysql-json" | "mysql-tree" | "mariadb-json" | "sqlite";

/** What the backend's `explain` command returns. */
export interface ExplainOutput {
  format: PlanFormat;
  analyzed: boolean;
  /** The statement sent to the server (`EXPLAIN (FORMAT JSON) ...`). */
  query: string;
  raw: string;
  elapsedMs: number;
  /** It ran inside a transaction (or savepoint) that was rolled back. */
  rolledBack: boolean;
}

export interface PlanProp {
  label: string;
  value: string;
  /** A condition (filter, join / index condition): shown in full, monospace. */
  cond?: boolean;
}

export interface PlanNode {
  /** Position in a depth-first walk, unique in the plan. */
  id: number;
  /** The operation: "Seq Scan", "Hash Join", "Index lookup", "SCAN"... */
  op: string;
  /** Why the node is there, above it: "CTE fr", "InitPlan 2", "Subquery #3". */
  label?: string;
  relation?: string;
  index?: string;
  props: PlanProp[];
  /** Estimated cost as the server reports it (Postgres / MySQL tree: the subtree's, per loop). */
  cost?: number;
  startupCost?: number;
  /** Estimated rows (per loop). */
  rows?: number;
  /** Actual rows (per loop) and loops, under ANALYZE. */
  actualRows?: number;
  loops?: number;
  /** Actual time in ms of the subtree, all loops. */
  time?: number;
  /** This node's own share, without its children's (cost units / ms). */
  selfCost?: number;
  selfTime?: number;
  /** Rows the node read to produce its output, when known (rows removed by a filter included). */
  scanned?: number;
  /** Reads the whole table. */
  fullScan?: boolean;
  /** Under ANALYZE, never ran (loops = 0). */
  neverExecuted?: boolean;
  /** Share (0..1) of the plan's total time (ANALYZE) or cost. */
  share?: number;
  /** Full scan of a big table (or one taking a big share). */
  bigScan?: boolean;
  /** Actual / estimated rows (or the inverse) when they are far apart, e.g. 200 for 200x more. */
  misestimate?: { factor: number; under: boolean };
  children: PlanNode[];
}

export interface Plan {
  roots: PlanNode[];
  analyzed: boolean;
  /** What `share` measures. */
  metric: "time" | "cost" | null;
  planningMs?: number;
  executionMs?: number;
  /** Plan-wide figures (triggers, JIT...). */
  props: PlanProp[];
}

/** A full scan reading at least this many rows is flagged. */
export const BIG_SCAN_ROWS = 1000;
/** Actual rows this many times off the estimate are flagged... */
export const MISESTIMATE_FACTOR = 10;
/** ...when they differ by at least this many rows (over all loops). */
export const MISESTIMATE_MIN_ROWS = 100;
/** A node taking this share of the plan is a hot spot. */
export const HOT_SHARE = 0.2;

/** The tree for `out`, or null when the output can't be read as one (the raw view shows it). */
export function parsePlan(out: Pick<ExplainOutput, "format" | "raw" | "analyzed">): Plan | null {
  try {
    const plan = parsers[out.format]?.(out.raw, out.analyzed) ?? null;
    if (!plan || !plan.roots.length) return null;
    return finish(plan);
  } catch {
    return null;
  }
}

/** The raw output, JSON indented when it is JSON (Postgres and MariaDB already are). */
export function rawText(out: Pick<ExplainOutput, "raw">): string {
  const s = out.raw.trim();
  if (!/^[[{]/.test(s)) return out.raw;
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return out.raw;
  }
}

/** Every node, depth first. */
export function walk(roots: PlanNode[]): PlanNode[] {
  const out: PlanNode[] = [];
  const go = (n: PlanNode) => {
    out.push(n);
    n.children.forEach(go);
  };
  roots.forEach(go);
  return out;
}

type Parser = (raw: string, analyzed: boolean) => Plan | null;
type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : Array.isArray(v) ? v.map(String).join(", ") : undefined;

function node(op: string, extra: Partial<PlanNode> = {}): PlanNode {
  return { id: 0, op, props: [], children: [], ...extra };
}

function prop(n: PlanNode, label: string, v: unknown, cond = false) {
  // Flags that are off, and nothing removed, are noise.
  if (v === false || (v === 0 && /^Rows Removed/.test(label))) return;
  const value = str(v);
  if (value !== undefined && value !== "") n.props.push(cond ? { label, value, cond } : { label, value });
}

// ---- Postgres ---------------------------------------------------------------

const PG_CONDS = ["Index Cond", "Recheck Cond", "Hash Cond", "Merge Cond", "Join Filter", "Filter", "One-Time Filter", "TID Cond", "Order By"];
const PG_PROPS = [
  "Sort Key",
  "Presorted Key",
  "Group Key",
  "Sort Method",
  "Rows Removed by Index Recheck",
  "Rows Removed by Join Filter",
  "Rows Removed by Filter",
  "Heap Fetches",
  "Exact Heap Blocks",
  "Lossy Heap Blocks",
  "Hash Buckets",
  "Hash Batches",
  "Peak Memory Usage",
  "Workers Planned",
  "Workers Launched",
  "Cache Key",
  "Cache Hits",
  "Cache Misses",
  "Command",
];

function pgOp(p: Json): string {
  const type = String(p["Node Type"] ?? "?");
  let op = type;
  if (type === "Aggregate") {
    op = { Hashed: "HashAggregate", Sorted: "GroupAggregate", Mixed: "MixedAggregate" }[String(p["Strategy"])] ?? "Aggregate";
  } else if (type === "SetOp" && p["Strategy"] === "Hashed") op = "HashSetOp";
  else if (type === "ModifyTable" && typeof p["Operation"] === "string") op = p["Operation"];
  const join = p["Join Type"];
  if (typeof join === "string" && join !== "Inner") op = `${op.replace(/ Join$/, "")} ${join} Join`;
  if (p["Scan Direction"] === "Backward") op += " Backward";
  if (p["Partial Mode"] === "Partial" || p["Partial Mode"] === "Finalize") op = `${p["Partial Mode"]} ${op}`;
  if (p["Parallel Aware"] === true) op = `Parallel ${op}`;
  return op;
}

function pgNode(p: Json, analyzed: boolean): PlanNode {
  const n = node(pgOp(p));
  const rel = p["Relation Name"] ?? p["CTE Name"] ?? p["Function Name"] ?? p["Table Function Name"];
  if (typeof rel === "string") {
    const schema = typeof p["Schema"] === "string" ? `${p["Schema"]}.` : "";
    const alias = typeof p["Alias"] === "string" && p["Alias"] !== rel ? ` ${p["Alias"]}` : "";
    n.relation = schema + rel + alias;
  }
  if (typeof p["Index Name"] === "string") n.index = p["Index Name"];
  if (typeof p["Subplan Name"] === "string") n.label = p["Subplan Name"];
  else if (p["Parent Relationship"] === "InitPlan" || p["Parent Relationship"] === "SubPlan") n.label = String(p["Parent Relationship"]);
  n.cost = num(p["Total Cost"]);
  n.startupCost = num(p["Startup Cost"]);
  n.rows = num(p["Plan Rows"]);
  n.fullScan = p["Node Type"] === "Seq Scan";
  for (const k of PG_CONDS) prop(n, k, p[k], true);
  for (const k of PG_PROPS) prop(n, k, p[k]);
  if (typeof p["Sort Space Used"] === "number") prop(n, "Sort Space", `${p["Sort Space Used"]} kB (${p["Sort Space Type"] ?? ""})`.replace(" ()", ""));
  const blocks = (kind: string) =>
    ["Hit", "Read", "Dirtied", "Written"]
      .map((w) => [w.toLowerCase(), num(p[`${kind} ${w} Blocks`])] as const)
      .filter(([, v]) => v)
      .map(([w, v]) => `${w}=${v}`)
      .join(" ");
  const buffers = [
    ["shared", blocks("Shared")],
    ["local", blocks("Local")],
    ["temp", blocks("Temp")],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
  if (buffers) prop(n, "Buffers", buffers);
  if (analyzed) {
    const loops = num(p["Actual Loops"]);
    n.loops = loops;
    n.actualRows = num(p["Actual Rows"]);
    if (loops === 0) n.neverExecuted = true;
    const total = num(p["Actual Total Time"]);
    if (total !== undefined && loops !== undefined) n.time = total * loops;
    if (n.actualRows !== undefined && loops) {
      const removed = (num(p["Rows Removed by Filter"]) ?? 0) + (num(p["Rows Removed by Index Recheck"]) ?? 0);
      n.scanned = (n.actualRows + removed) * loops;
    }
  }
  n.children = (Array.isArray(p["Plans"]) ? p["Plans"] : []).filter(isObj).map((c) => pgNode(c, analyzed));
  return n;
}

const parsePostgres: Parser = (raw, analyzed) => {
  const json: unknown = JSON.parse(raw);
  const items = (Array.isArray(json) ? json : [json]).filter(isObj);
  const roots = items.filter((i) => isObj(i["Plan"])).map((i) => pgNode(i["Plan"] as Json, analyzed));
  const plan: Plan = { roots, analyzed, metric: null, props: [] };
  for (const i of items) {
    plan.planningMs = sum(plan.planningMs, num(i["Planning Time"]));
    plan.executionMs = sum(plan.executionMs, num(i["Execution Time"]));
    for (const tr of Array.isArray(i["Triggers"]) ? i["Triggers"].filter(isObj) : []) {
      const name = [tr["Trigger Name"], tr["Constraint Name"]].filter(Boolean).join(" / ");
      plan.props.push({ label: `Trigger ${name}`, value: `${num(tr["Time"]) ?? "?"} ms, ${num(tr["Calls"]) ?? "?"} calls` });
    }
    if (isObj(i["JIT"])) {
      const timing = i["JIT"]["Timing"];
      const total = isObj(timing) ? num(timing["Total"]) : undefined;
      plan.props.push({ label: "JIT", value: `${num(i["JIT"]["Functions"]) ?? "?"} functions${total !== undefined ? `, ${total} ms` : ""}` });
    }
  }
  setCumulative(roots);
  return plan;
};

const sum = (a: number | undefined, b: number | undefined) => (b === undefined ? a : (a ?? 0) + b);

/** Own cost / time from subtree values: the node's minus its children's. */
function setCumulative(roots: PlanNode[]) {
  for (const n of walk(roots)) {
    const own = (k: "cost" | "time") => {
      const v = n[k];
      if (v === undefined) return undefined;
      return Math.max(0, n.children.reduce((s, c) => s - (c[k] ?? 0), v));
    };
    n.selfCost = own("cost");
    n.selfTime = own("time");
  }
}

// ---- MySQL / MariaDB JSON -----------------------------------------------------

/** Objects that stand for an operation over what they hold. */
const MY_WRAPPERS: Record<string, string> = {
  ordering_operation: "Order",
  grouping_operation: "Group",
  duplicates_removal: "Remove duplicates",
  windowing: "Window",
  filesort: "Sort",
  temporary_table: "Temporary table",
  read_sorted_file: "Read sorted file",
  "block-nl-join": "Block nested loop join",
  "range-checked-for-each-record": "Range checked for each record",
  union_result: "Union",
  except_result: "Except",
  intersect_result: "Intersect",
  materialized_from_subquery: "Materialized subquery",
  materialized: "Materialized",
  buffer_result: "Buffer result",
};

/** access_type → what it does. */
const MY_ACCESS: Record<string, string> = {
  ALL: "Full table scan",
  index: "Full index scan",
  range: "Index range scan",
  ref: "Index lookup",
  eq_ref: "Unique index lookup",
  ref_or_null: "Index lookup (or NULL)",
  const: "Constant row",
  system: "System table (one row)",
  fulltext: "Full-text index search",
  index_merge: "Index merge",
  unique_subquery: "Unique subquery lookup",
  index_subquery: "Index subquery lookup",
  hash: "Hash join",
};

/** Scalar members shown on wrappers and query blocks. */
const MY_BLOCK_PROPS: [string, string, boolean?][] = [
  ["message", "Message"],
  ["sort_key", "Sort key"],
  ["having_condition", "Having", true],
  ["outer_ref_condition", "Outer reference condition", true],
  ["attached_condition", "Condition", true],
  ["using_filesort", "Using filesort"],
  ["using_temporary_table", "Using temporary table"],
  ["join_type", "Join type"],
  ["buffer_type", "Buffer type"],
  ["buffer_size", "Buffer size"],
  ["r_buffer_size", "Buffer size used"],
  ["r_sort_mode", "Sort mode"],
  ["r_used_priority_queue", "Priority queue"],
  ["r_output_rows", "Output rows"],
  ["table_name", "Table"],
  ["dependent", "Dependent"],
  ["cacheable", "Cacheable"],
];

const MY_TABLE_PROPS: [string, string, boolean?][] = [
  ["attached_condition", "Condition", true],
  ["index_condition", "Index condition", true],
  ["ref", "Ref"],
  ["used_key_parts", "Key parts"],
  ["possible_keys", "Possible keys"],
  ["key_length", "Key length"],
  ["rows_produced_per_join", "Rows produced"],
  ["filtered", "Filtered %"],
  ["r_filtered", "Actual filtered %"],
  ["loops", "Estimated loops"],
  ["using_index", "Covering index"],
  ["using_join_buffer", "Join buffer"],
  ["using_MRR", "Multi-range read"],
  ["using_index_for_group_by", "Index for GROUP BY"],
  ["message", "Message"],
  ["partitions", "Partitions"],
];

function myProps(n: PlanNode, o: Json, list: [string, string, boolean?][]) {
  for (const [k, label, cond] of list) if (k in o && !isObj(o[k])) prop(n, label, o[k], cond);
}

function myTable(t: Json, analyzed: boolean): PlanNode {
  const access = typeof t["access_type"] === "string" ? t["access_type"] : undefined;
  const n = node(access ? (MY_ACCESS[access] ?? access) : "Table");
  if (typeof t["table_name"] === "string") n.relation = t["table_name"];
  if (typeof t["key"] === "string") n.index = t["key"];
  n.fullScan = access === "ALL";
  const costInfo = isObj(t["cost_info"]) ? t["cost_info"] : undefined;
  if (costInfo) {
    // MySQL: read + evaluation cost of this table; prefix_cost adds the tables before it.
    const own = sum(num(costInfo["read_cost"]), num(costInfo["eval_cost"]));
    n.cost = own;
    n.selfCost = own;
  } else if (num(t["cost"]) !== undefined) {
    // MariaDB: this table's cost.
    n.cost = num(t["cost"]);
    n.selfCost = n.cost;
  }
  n.rows = num(t["rows_examined_per_scan"]) ?? num(t["rows"]);
  n.scanned = n.rows;
  if (analyzed) {
    n.actualRows = num(t["r_rows"]);
    n.loops = num(t["r_loops"]);
    if (n.loops === 0) n.neverExecuted = true;
    const time = sum(num(t["r_table_time_ms"]), num(t["r_other_time_ms"]));
    n.time = time;
    n.selfTime = time;
    if (n.actualRows !== undefined && n.loops) n.scanned = n.actualRows * n.loops;
  }
  myProps(n, t, MY_TABLE_PROPS);
  const write = ["insert", "update", "delete"].find((k) => t[k] === true || t[k] === 1);
  if (write) n.props.unshift({ label: "Statement", value: write.toUpperCase() });
  n.children = myWalk(t, analyzed, true);
  return n;
}

function myBlock(b: Json, analyzed: boolean): PlanNode {
  const id = num(b["select_id"]);
  const n = node(id !== undefined ? `Query block #${id}` : "Query block");
  const costInfo = isObj(b["cost_info"]) ? b["cost_info"] : undefined;
  n.cost = num(costInfo?.["query_cost"]) ?? num(b["cost"]);
  n.selfCost = 0;
  if (analyzed) {
    n.time = num(b["r_total_time_ms"]);
    n.loops = num(b["r_loops"]);
    n.selfTime = 0;
  }
  myProps(n, b, MY_BLOCK_PROPS);
  n.children = myWalk(b, analyzed);
  return n;
}

function myWrapper(op: string, v: unknown, analyzed: boolean): PlanNode {
  const n = node(op);
  if (isObj(v)) {
    myProps(n, v, MY_BLOCK_PROPS);
    if (analyzed) {
      // A sort's own time (MariaDB filesort).
      n.time = num(v["r_total_time_ms"]);
      n.selfTime = n.time;
      n.loops = num(v["r_loops"]);
    }
  }
  n.children = myWalk(v, analyzed);
  return n;
}

/** The nodes of the operations an object (or array) holds. */
function myWalk(v: unknown, analyzed: boolean, inTable = false): PlanNode[] {
  if (Array.isArray(v)) return v.flatMap((x) => myWalk(x, analyzed));
  if (!isObj(v)) return [];
  const out: PlanNode[] = [];
  for (const [k, x] of Object.entries(v)) {
    if (k === "query_block" && isObj(x)) out.push(myBlock(x, analyzed));
    else if (k === "table" && isObj(x) && !inTable) out.push(myTable(x, analyzed));
    else if (k === "nested_loop") {
      const kids = myWalk(x, analyzed);
      if (kids.length > 1) out.push(node("Nested loop", { children: kids }));
      else out.push(...kids);
    } else if (k in MY_WRAPPERS && (isObj(x) || Array.isArray(x))) out.push(myWrapper(MY_WRAPPERS[k], x, analyzed));
    else if (/subquer(y|ies)$/.test(k) || k === "query_specifications") {
      for (const sub of Array.isArray(x) ? x : [x]) {
        for (const c of myWalk(sub, analyzed)) {
          if (k !== "query_specifications") c.label = subqueryLabel(k);
          if (isObj(sub)) myProps(c, sub, [["dependent", "Dependent"], ["cacheable", "Cacheable"]]);
          out.push(c);
        }
      }
    } else if (k !== "cost_info" && !k.startsWith("r_") && (isObj(x) || Array.isArray(x))) out.push(...myWalk(x, analyzed));
  }
  return out;
}

const SUBQUERY_LABELS: Record<string, string> = {
  attached_subqueries: "Subquery (in a condition)",
  select_list_subqueries: "Subquery (in the select list)",
  having_subqueries: "Subquery (in HAVING)",
  order_by_subqueries: "Subquery (in ORDER BY)",
  group_by_subqueries: "Subquery (in GROUP BY)",
  optimized_away_subqueries: "Subquery (optimized away)",
  update_value_subqueries: "Subquery (in SET)",
};

function subqueryLabel(key: string): string {
  return SUBQUERY_LABELS[key] ?? "Subquery";
}

/** MySQL's explain_json_format_version=2: an iterator tree (like EXPLAIN FORMAT=TREE). */
function myV2Node(o: Json): PlanNode {
  const n = node(String(o["operation"] ?? o["access_type"] ?? "?"));
  splitTreeOp(n);
  if (typeof o["table_name"] === "string") n.relation = o["alias"] && o["alias"] !== o["table_name"] ? `${o["table_name"]} ${o["alias"]}` : o["table_name"];
  if (typeof o["index_name"] === "string") n.index = o["index_name"];
  n.cost = num(o["estimated_total_cost"]);
  n.rows = num(o["estimated_rows"]);
  n.fullScan = o["access_type"] === "table" && typeof o["table_name"] === "string" && !o["table_name"].startsWith("<");
  if (n.fullScan) n.scanned = n.rows;
  n.actualRows = num(o["actual_rows"]);
  n.loops = num(o["actual_loops"]);
  const last = num(o["actual_last_row_ms"]);
  if (last !== undefined && n.loops !== undefined) n.time = last * n.loops;
  if (n.loops === 0) n.neverExecuted = true;
  if (!n.props.some((p) => p.cond)) prop(n, "Condition", o["condition"], true);
  if (!n.props.some((p) => p.cond)) prop(n, "Lookup", o["lookup_condition"], true);
  n.children = (Array.isArray(o["inputs"]) ? o["inputs"] : []).filter(isObj).map(myV2Node);
  return n;
}

const parseMyJson: Parser = (raw, analyzed) => {
  const json: unknown = JSON.parse(raw);
  if (!isObj(json)) return null;
  if (!("query_block" in json) && ("operation" in json || "inputs" in json)) {
    const roots = [myV2Node(json)];
    setCumulative(roots);
    return { roots, analyzed: analyzed || roots.some((r) => r.actualRows !== undefined), metric: null, props: [] };
  }
  const roots = myWalk(json, analyzed);
  const plan: Plan = { roots, analyzed, metric: null, props: [] };
  const opt = json["query_optimization"];
  if (isObj(opt)) plan.planningMs = num(opt["r_total_time_ms"]);
  if (analyzed && roots.length === 1) plan.executionMs = roots[0].time;
  return plan;
};

// ---- MySQL EXPLAIN ANALYZE / FORMAT=TREE ------------------------------------

const TREE_STATS = /\s*\(cost=([\d.e+-]+)(?:\.\.([\d.e+-]+))? rows=([\d.e+-]+)\)|\s*\(actual time=([\d.e+-]+)\.\.([\d.e+-]+) rows=([\d.e+-]+) loops=(\d+)\)|\s*\(never executed\)/g;

/** "Filter: (cond)" → Filter + its condition; "Index lookup on o using idx (k=v)" → relation, index, condition. */
function splitTreeOp(n: PlanNode) {
  const text = n.op;
  const colon = /^([A-Za-z][^:(]*?): (.+)$/.exec(text);
  const scan = /^(.*(?:scan|lookup|search)) on (\S+)(?: using (\S+))?(?: over)?(?: \((.*)\))?$/i.exec(text);
  const join = /^(.* join) \((.*)\)$/i.exec(text);
  if (colon) {
    n.op = colon[1];
    n.props.push({ label: /^filter$/i.test(colon[1]) ? "Condition" : "Details", value: colon[2], cond: true });
  } else if (scan) {
    n.op = scan[1];
    n.relation = scan[2];
    if (scan[3]) n.index = scan[3];
    if (scan[4]) n.props.push({ label: "Condition", value: scan[4], cond: true });
  } else if (join) {
    n.op = join[1];
    n.props.push({ label: "Condition", value: join[2], cond: true });
  }
  n.fullScan = /^table scan$/i.test(n.op) && !!n.relation && !n.relation.startsWith("<");
}

const parseMyTree: Parser = (raw) => {
  const roots: PlanNode[] = [];
  const stack: { depth: number; n: PlanNode }[] = [];
  let analyzed = false;
  for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const m = /^(\s*)-> (.*)$/.exec(line);
    if (!m) {
      // A condition spread over lines: part of the node above.
      const top = stack[stack.length - 1]?.n;
      if (top && line.trim()) {
        const last = top.props[top.props.length - 1];
        if (last) last.value += "\n" + line.trim();
        else top.op += " " + line.trim();
      }
      continue;
    }
    const depth = m[1].length;
    let text = m[2];
    const n = node("");
    for (const s of text.matchAll(TREE_STATS)) {
      if (s[1] !== undefined) {
        n.cost = num(s[2] ?? s[1]);
        if (s[2] !== undefined) n.startupCost = num(s[1]);
        n.rows = num(s[3]);
      } else if (s[4] !== undefined) {
        analyzed = true;
        n.loops = num(s[7]);
        n.actualRows = num(s[6]);
        const last = num(s[5]);
        if (last !== undefined && n.loops !== undefined) n.time = last * n.loops;
      } else {
        analyzed = true;
        n.neverExecuted = true;
        n.loops = 0;
      }
    }
    text = text.replace(TREE_STATS, "").trim();
    const sub = /^Select #(\d+) \((.*)\)$/.exec(text);
    if (sub) {
      n.op = `Subquery #${sub[1]}`;
      n.props.push({ label: "Details", value: sub[2] });
    } else {
      n.op = text;
      splitTreeOp(n);
    }
    if (n.fullScan) n.scanned = n.actualRows !== undefined && n.loops ? n.actualRows * n.loops : n.rows;
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1]?.n;
    if (parent) parent.children.push(n);
    else roots.push(n);
    stack.push({ depth, n });
  }
  // A subquery's node holds the plan of the subquery: its child.
  for (const n of walk(roots)) {
    if (/^Subquery #/.test(n.op) && n.children.length === 1 && n.cost === undefined && n.time === undefined) {
      const c = n.children[0];
      Object.assign(n, { ...c, id: 0, label: `${n.op} (${n.props[0]?.value ?? ""})`.replace(" ()", ""), props: c.props });
    }
  }
  setCumulative(roots);
  return { roots, analyzed, metric: null, props: [] };
};

// ---- SQLite -------------------------------------------------------------------

const parseSqlite: Parser = (raw) => {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim());
  const byId = new Map<number, PlanNode>();
  const roots: PlanNode[] = [];
  for (const line of lines) {
    const [id, parent, , ...rest] = line.split("\t");
    const detail = rest.join("\t");
    const i = Number(id);
    if (!Number.isInteger(i) || detail === undefined || !/^\d+$/.test(parent ?? "")) continue;
    const n = sqliteNode(detail);
    byId.set(i, n);
    const p = byId.get(Number(parent));
    if (p) p.children.push(n);
    else roots.push(n);
  }
  return { roots, analyzed: false, metric: null, props: [] };
};

function sqliteNode(detail: string): PlanNode {
  // SCAN t / SCAN TABLE t (before 3.36) / SEARCH t USING INDEX i (a=?) / SCAN t USING COVERING INDEX i
  const m = /^(SCAN|SEARCH)(?: TABLE)? (\S+)(?: AS (\S+))?(.*)$/.exec(detail);
  if (!m) return node(detail);
  const [, verb, table, alias, rest] = m;
  const n = node(verb);
  n.relation = alias ? `${table} ${alias}` : table;
  const using = /^ USING ((?:AUTOMATIC )?(?:PARTIAL )?(?:COVERING )?INDEX|INTEGER PRIMARY KEY|PRIMARY KEY)(?: ([^\s(]\S*))?(?: \((.*)\))?(.*)$/.exec(rest);
  if (using) {
    const [, kind, idx, cond, tail] = using;
    n.index = idx ?? (/KEY$/.test(kind) ? kind : kind.toLowerCase());
    if (/COVERING/.test(kind)) n.props.push({ label: "Covering index", value: "true" });
    if (cond) n.props.push({ label: "Condition", value: cond, cond: true });
    if (tail.trim()) n.props.push({ label: "Details", value: tail.trim() });
  } else if (rest.trim()) n.props.push({ label: "Details", value: rest.trim() });
  n.fullScan = verb === "SCAN" && !using && table !== "CONSTANT";
  return n;
}

const parsers: Record<PlanFormat, Parser> = {
  "postgres-json": parsePostgres,
  "mysql-json": parseMyJson,
  "mariadb-json": parseMyJson,
  "mysql-tree": parseMyTree,
  sqlite: parseSqlite,
};

// ---- shared -------------------------------------------------------------------

/** Numbers the nodes, and sets shares and flags. */
function finish(plan: Plan): Plan {
  const nodes = walk(plan.roots);
  nodes.forEach((n, i) => (n.id = i));
  const total = (k: "selfTime" | "selfCost") => nodes.reduce((s, n) => s + (n[k] ?? 0), 0);
  const time = plan.analyzed ? total("selfTime") : 0;
  const cost = total("selfCost");
  plan.metric = time > 0 ? "time" : cost > 0 ? "cost" : null;
  for (const n of nodes) {
    if (plan.metric) n.share = ((plan.metric === "time" ? n.selfTime : n.selfCost) ?? 0) / (plan.metric === "time" ? time : cost);
    if (n.fullScan) n.bigScan = (n.scanned ?? n.rows ?? 0) >= BIG_SCAN_ROWS || (n.share ?? 0) >= HOT_SHARE;
    if (plan.analyzed && n.rows !== undefined && n.actualRows !== undefined && n.loops && !n.neverExecuted) {
      const est = n.rows;
      const act = n.actualRows;
      const factor = Math.max(est, act) / Math.max(Math.min(est, act), 1);
      if (factor >= MISESTIMATE_FACTOR && Math.abs(act - est) * n.loops >= MISESTIMATE_MIN_ROWS) {
        n.misestimate = { factor, under: act > est };
      }
    }
  }
  return plan;
}
