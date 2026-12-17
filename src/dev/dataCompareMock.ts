// Data compare in the fake backend of `npm run dev`: the target is a copy of the demo table
// with a few rows changed, missing or added, so every part of the view can be seen.

type Row = (string | number | null)[];
type Table = { columns: { name: string }[]; rows: Row[] };

interface Job {
  table: string;
  target: string;
  columns: string[];
  different: { source: Row; target: Row; changed: number[] }[];
  onlySource: Row[];
  onlyTarget: Row[];
}

const jobs = new Map<number, Job>();
const progress = new Map<number, number>();
const cancelled = new Set<number>();

/** The target's version of a row: every 37th changes, every 53rd is missing. */
function targetRows(rows: Row[]): Row[] {
  const out: Row[] = [];
  rows.forEach((r, i) => {
    if (i % 53 === 7) return;
    if (i % 37 === 3) {
      const c = [...r];
      if (typeof c[1] === "string") c[1] = c[1].replace(/@/, "+old@");
      if (typeof c[3] === "number") c[3] = c[3] + 1;
      else if (c.length > 3) c[3] = null;
      out.push(c);
    } else out.push(r);
  });
  const last = Number(rows[rows.length - 1]?.[0] ?? 0);
  for (let k = 1; k <= 3; k++) out.push(rows[0].map((v, i) => (i === 0 ? last + k * 10 : typeof v === "string" ? `stale ${k}` : v)));
  return out;
}

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const lit = (v: string | number | null) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`);

export function dataCompareHandlers(tables: Record<string, Table>): Record<string, (a: any) => unknown> {
  return {
    data_compare: async ({ request }) => {
      const t = tables[request.source.table];
      if (!t) throw `Table ${request.source.namespace}.${request.source.table} not found`;
      const columns = t.columns.map((c) => c.name).filter((c) => !request.exclude.includes(c));
      const keep = (r: Row) => t.columns.flatMap((c, i) => (request.exclude.includes(c.name) ? [] : [r[i]]));
      const tgt = targetRows(t.rows);
      const byId = new Map(tgt.map((r) => [r[0], r]));
      const srcIds = new Set(t.rows.map((r) => r[0]));
      const job: Job = { table: request.source.table, target: request.target.table, columns, different: [], onlySource: [], onlyTarget: [] };
      let identical = 0;
      for (const [n, r] of t.rows.entries()) {
        if (n % 200 === 0) {
          progress.set(request.job, n);
          await new Promise((res) => setTimeout(res, 40));
          if (cancelled.has(request.job)) throw "Comparison cancelled";
        }
        const o = byId.get(r[0]);
        if (!o) job.onlySource.push(keep(r));
        else {
          const a = keep(r);
          const b = keep(o);
          const changed = a.flatMap((v, i) => (i > 0 && v !== b[i] ? [i] : []));
          if (changed.length) job.different.push({ source: a, target: b, changed });
          else identical++;
        }
      }
      job.onlyTarget = tgt.filter((r) => !srcIds.has(r[0])).map(keep);
      jobs.set(request.job, job);
      return {
        key: request.key,
        columns: columns.filter((c) => !request.key.includes(c)),
        excluded: request.exclude,
        onlySourceColumns: [],
        onlyTargetColumns: request.source.table === "users" ? ["legacy_code"] : [],
        sourceRows: t.rows.length,
        targetRows: tgt.length,
        counts: { identical, different: job.different.length, onlySource: job.onlySource.length, onlyTarget: job.onlyTarget.length },
        different: job.different,
        onlySource: job.onlySource,
        onlyTarget: job.onlyTarget,
        complete: true,
        elapsedMs: 420,
      };
    },
    data_compare_progress: ({ job }) => (progress.has(job) ? { sourceRows: progress.get(job), targetRows: progress.get(job) } : null),
    data_compare_cancel: ({ job }) => {
      cancelled.add(job);
    },
    data_compare_release: ({ jobs: ids }) => ids.forEach((id: number) => jobs.delete(id)),
    data_compare_script: ({ jobs: ids, options, header }) => {
      const lines: string[] = header.map((h: string) => `-- ${h}`);
      let n = 0;
      const sections: string[][] = [[], [], []];
      for (const id of ids as number[]) {
        const j = jobs.get(id);
        if (!j) throw "This comparison is no longer available: compare again";
        const target = `"main".${q(j.target)}`;
        if (options.delete) sections[0].push(...j.onlyTarget.map((r) => `DELETE FROM ${target} WHERE "id" = ${lit(r[0])};`));
        if (options.update)
          sections[1].push(...j.different.map((d) => `UPDATE ${target} SET ${d.changed.map((i) => `${q(j.columns[i])} = ${lit(d.source[i])}`).join(", ")} WHERE "id" = ${lit(d.source[0])};`));
        if (options.insert) sections[2].push(...j.onlySource.map((r) => `INSERT INTO ${target} (${j.columns.map(q).join(", ")}) VALUES (${r.map(lit).join(", ")});`));
      }
      n = sections.reduce((a, s) => a + s.length, 0);
      if (n) lines.push("", "BEGIN;", ...sections.flatMap((s, i) => (s.length ? ["", `-- ${["DELETE", "UPDATE", "INSERT"][i]}: ${s.length}`, ...s] : [])), "", "COMMIT;");
      return { sql: lines.join("\n") + "\n", statements: n };
    },
    data_compare_apply: ({ jobs: ids, options }) => {
      console.info("[mock] apply sync", ids, options);
      return ids.reduce((a: number, id: number) => {
        const j = jobs.get(id)!;
        return a + (options.insert ? j.onlySource.length : 0) + (options.update ? j.different.length : 0) + (options.delete ? j.onlyTarget.length : 0);
      }, 0);
    },
    data_compare_save: ({ path }) => {
      console.info("[mock] save full sync script", path);
      return 0;
    },
  };
}
