import { useEffect, useState } from "react";
import { api, errorMessage, type RebuildPlan } from "./api";
import type { DdlPlan, RebuildSpec } from "./ddl";
import { translateBackend } from "./i18n";

export interface RebuildPreview {
  plan?: RebuildPlan;
  error?: string;
  loading: boolean;
}

/** The backend's script for a SQLite table rebuild, re-planned (debounced) when the spec changes. */
export function useRebuildPreview(connId: string, namespace: string, table: string, spec?: RebuildSpec): RebuildPreview | null {
  const key = spec ? JSON.stringify(spec) : "";
  const [state, setState] = useState<{ key: string; plan?: RebuildPlan; error?: string }>({ key: "" });
  useEffect(() => {
    if (!spec) return;
    let live = true;
    const timer = setTimeout(() => {
      api.sqliteRebuild(connId, namespace, table, spec, false).then(
        (plan) => live && setState({ key, plan: { script: plan.script, warnings: plan.warnings.map(translateBackend) } }),
        (e) => live && setState({ key, error: errorMessage(e) }),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [connId, namespace, table, key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!spec) return null;
  return state.key === key ? { plan: state.plan, error: state.error, loading: false } : { loading: true };
}

/** What to show and run for a structure change: its statements, or the rebuild script. */
export function shownStatements(plan: DdlPlan, preview: RebuildPreview | null): string[] {
  return plan.rebuild ? (preview?.plan?.script ?? []) : plan.statements;
}

/** Runs a structure change: the ALTER statements, or the rebuild (planned again by the backend). */
export async function applyDdl(connId: string, namespace: string, table: string, plan: DdlPlan): Promise<number> {
  if (plan.rebuild) return (await api.sqliteRebuild(connId, namespace, table, plan.rebuild, true)).script.length;
  await api.runDdl(connId, plan.statements);
  return plan.statements.length;
}
