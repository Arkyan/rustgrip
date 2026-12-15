import { useState } from "react";
import { Container, FolderOpen, LoaderCircle, ShieldCheck, X, Zap } from "lucide-react";
import {
  api, DEFAULT_PORT, KIND_LABEL, errorMessage, type ConnectionConfig, type DbKind, type DockerCandidate, type FileFilter, type Secrets, type SslMode,
} from "../api";
import { KindIcon } from "./KindIcon";
import { toast } from "./Toasts";

const KINDS: DbKind[] = ["sqlite", "mysql", "mariadb", "postgres"];
const COLORS = ["#F97316", "#EF4444", "#EAB308", "#22C55E", "#06B6D4", "#6366F1", "#A855F7", "#EC4899"];

const blank = (): ConnectionConfig => ({
  id: "",
  name: "",
  kind: "mysql",
  host: "127.0.0.1",
  port: 3306,
  user: "root",
  database: "",
  filePath: "",
  ssh: null,
  color: COLORS[0],
  dockerContainer: null,
});

interface Props {
  editing: ConnectionConfig | null;
  onClose: () => void;
  onSaved: (c: ConnectionConfig) => void;
}

export function ConnectionDialog({ editing, onClose, onSaved }: Props) {
  const [cfg, setCfg] = useState<ConnectionConfig>(() => (editing ? structuredClone(editing) : blank()));
  // undefined = keep the stored secret (only meaningful when editing)
  const [password, setPassword] = useState<string | undefined>(undefined);
  const [sshSecret, setSshSecret] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [docker, setDocker] = useState<DockerCandidate[] | null>(null);
  const [dockerLoading, setDockerLoading] = useState(false);

  const set = (patch: Partial<ConnectionConfig>) => {
    setCfg((c) => ({ ...c, ...patch }));
    setTestResult(null);
  };
  const setKind = (kind: DbKind) => {
    const portWasDefault = !cfg.port || cfg.port === DEFAULT_PORT[cfg.kind];
    set({ kind, port: portWasDefault ? DEFAULT_PORT[kind] : cfg.port, user: kind === "postgres" && cfg.user === "root" ? "postgres" : cfg.user });
  };

  const secrets = (): Secrets => ({ password, sshSecret });
  const finalCfg = (): ConnectionConfig => ({
    ...cfg,
    name: cfg.name.trim() || defaultName(cfg),
    database: cfg.database?.trim() || null,
  });

  const test = async () => {
    setBusy("test");
    setTestResult(null);
    try {
      const v = await api.testConnection(finalCfg(), secrets());
      setTestResult({ ok: true, text: v });
    } catch (e) {
      setTestResult({ ok: false, text: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    try {
      const saved = await api.saveConnection(finalCfg(), secrets());
      toast.success(`Saved "${saved.name}"`);
      onSaved(saved);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const detectDocker = async () => {
    setDockerLoading(true);
    try {
      setDocker(await api.dockerDiscover());
    } catch (e) {
      toast.error(`Docker not reachable: ${errorMessage(e)}`);
      setDocker([]);
    } finally {
      setDockerLoading(false);
    }
  };

  const pickCandidate = (d: DockerCandidate) => {
    set({
      kind: d.kind,
      name: d.name,
      host: "127.0.0.1",
      port: d.hostPort ?? DEFAULT_PORT[d.kind],
      user: d.user,
      database: d.database ?? "",
      dockerContainer: d.name,
      ssh: null,
    });
    setPassword(d.password ?? "");
    setDocker(null);
    if (!d.hostPort) toast.info("This container publishes no port to the host: add -p to reach it.");
  };

  const browseSqlite = async () => {
    const path = await browse([{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }, { name: "All files", extensions: ["*"] }]);
    if (path) set({ filePath: path, name: cfg.name || path.split(/[\\/]/).pop() || "" });
  };

  const browseKey = async () => {
    const path = await browse();
    if (path && cfg.ssh) set({ ssh: { ...cfg.ssh, auth: { type: "key", path } } });
  };

  const browseCa = async () => {
    const path = await browse([{ name: "Certificates", extensions: ["pem", "crt", "cer"] }, { name: "All files", extensions: ["*"] }]);
    if (path) set({ sslCa: path });
  };

  const ssh = cfg.ssh;
  const tls = cfg.sslMode ?? "prefer";
  const remote = !ssh && !["", "localhost", "127.0.0.1", "::1"].includes(cfg.host.trim().toLowerCase());
  const storedHint = editing ? "•••••• (stored, type to change)" : "";

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h2>{editing ? "Edit connection" : "New connection"}</h2>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          <div className="kinds">
            {KINDS.map((k) => (
              <button key={k} className={`kind ${cfg.kind === k ? "active" : ""}`} onClick={() => setKind(k)}>
                <KindIcon kind={k} size={22} />
                {KIND_LABEL[k]}
              </button>
            ))}
            {cfg.kind !== "sqlite" && (
              <button className="kind kind-docker" onClick={detectDocker} disabled={dockerLoading} title="Detect database containers">
                {dockerLoading ? <LoaderCircle size={18} className="spin" /> : <Container size={18} />}
                Docker
              </button>
            )}
          </div>

          {docker && (
            <div className="docker-list">
              {docker.length === 0 && <div className="muted small">No running MySQL / MariaDB / PostgreSQL container found.</div>}
              {docker.map((d) => (
                <button key={d.containerId} className="docker-item" onClick={() => pickCandidate(d)}>
                  <KindIcon kind={d.kind} />
                  <div className="docker-meta">
                    <strong>{d.name}</strong>
                    <span className="muted small">
                      {d.image} · {d.hostPort ? `localhost:${d.hostPort}` : "no published port"} · {d.status}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="form-grid">
            <label className="span2">
              Name
              <div className="name-row">
                <input value={cfg.name} placeholder={defaultName(cfg)} onChange={(e) => set({ name: e.target.value })} autoFocus />
                <div className="colors">
                  {COLORS.map((c) => (
                    <button key={c} className={`swatch ${cfg.color === c ? "on" : ""}`} style={{ background: c }} onClick={() => set({ color: c })} />
                  ))}
                </div>
              </div>
            </label>

            {cfg.kind === "sqlite" ? (
              <label className="span2">
                Database file
                <div className="input-btn">
                  <input value={cfg.filePath ?? ""} placeholder="C:\path\to\database.db (created if missing)" onChange={(e) => set({ filePath: e.target.value })} />
                  <button className="btn" onClick={browseSqlite}>
                    <FolderOpen size={14} /> Browse
                  </button>
                </div>
              </label>
            ) : (
              <>
                <label>
                  <span>Host {ssh && <span className="hint">(as seen from the SSH server)</span>}</span>
                  <input value={cfg.host} onChange={(e) => set({ host: e.target.value })} />
                </label>
                <label>
                  Port
                  <input type="number" value={cfg.port || ""} onChange={(e) => set({ port: Number(e.target.value) })} />
                </label>
                <label>
                  User
                  <input value={cfg.user} onChange={(e) => set({ user: e.target.value })} />
                </label>
                <label>
                  Password
                  <input type="password" value={password ?? ""} placeholder={storedHint} onChange={(e) => setPassword(e.target.value)} />
                </label>
                <label className="span2">
                  <span>Database <span className="hint">(optional)</span></span>
                  <input value={cfg.database ?? ""} placeholder={cfg.kind === "postgres" ? "postgres" : "all databases"} onChange={(e) => set({ database: e.target.value })} />
                </label>
                <label>
                  TLS
                  <select className="select" value={tls} onChange={(e) => set({ sslMode: e.target.value as SslMode })}>
                    <option value="disable">Off</option>
                    <option value="prefer">If available (certificate not checked)</option>
                    <option value="require">Required (certificate not checked)</option>
                    <option value="verify-ca">Required, verify certificate</option>
                    <option value="verify-full">Required, verify certificate + host name</option>
                  </select>
                </label>
                <label>
                  <span>CA certificate <span className="hint">(optional, PEM)</span></span>
                  <div className="input-btn">
                    <input value={cfg.sslCa ?? ""} placeholder="system roots" disabled={!tls.startsWith("verify")} onChange={(e) => set({ sslCa: e.target.value })} />
                    <button className="btn" disabled={!tls.startsWith("verify")} onClick={browseCa}>
                      <FolderOpen size={14} />
                    </button>
                  </div>
                </label>
                {remote && !tls.startsWith("verify") && (
                  <div className="warn-line span2">
                    The server's certificate isn't checked: someone on the network could intercept the connection (and the
                    password). Use a verify mode, or an SSH tunnel.
                  </div>
                )}
              </>
            )}
          </div>

          {cfg.kind !== "sqlite" && (
            <div className={`section ${ssh ? "on" : ""}`}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!ssh}
                  onChange={(e) => set({ ssh: e.target.checked ? { host: "", port: 22, user: "", auth: { type: "password" } } : null })}
                />
                <ShieldCheck size={15} /> SSH tunnel
              </label>
              {ssh && (
                <div className="form-grid">
                  <label>
                    SSH host
                    <input value={ssh.host} placeholder="server.example.com" onChange={(e) => set({ ssh: { ...ssh, host: e.target.value } })} />
                  </label>
                  <label>
                    Port
                    <input type="number" value={ssh.port} onChange={(e) => set({ ssh: { ...ssh, port: Number(e.target.value) } })} />
                  </label>
                  <label>
                    User
                    <input value={ssh.user} onChange={(e) => set({ ssh: { ...ssh, user: e.target.value } })} />
                  </label>
                  <label>
                    Auth
                    <select
                      className="select"
                      value={ssh.auth.type}
                      onChange={(e) =>
                        set({ ssh: { ...ssh, auth: e.target.value === "key" ? { type: "key", path: "~/.ssh/id_ed25519" } : { type: "password" } } })
                      }
                    >
                      <option value="password">Password</option>
                      <option value="key">Private key</option>
                    </select>
                  </label>
                  {ssh.auth.type === "key" && (
                    <label className="span2">
                      Private key
                      <div className="input-btn">
                        <input value={ssh.auth.path} onChange={(e) => set({ ssh: { ...ssh, auth: { type: "key", path: e.target.value } } })} />
                        <button className="btn" onClick={browseKey}>
                          <FolderOpen size={14} />
                        </button>
                      </div>
                    </label>
                  )}
                  <label className="span2">
                    <span>{ssh.auth.type === "key" ? "Key passphrase" : "SSH password"} <span className="hint">(stored in the OS keychain)</span></span>
                    <input type="password" value={sshSecret ?? ""} placeholder={storedHint} onChange={(e) => setSshSecret(e.target.value)} />
                  </label>
                </div>
              )}
            </div>
          )}

          {testResult && <div className={`test-result ${testResult.ok ? "ok" : "err"}`}>{testResult.ok ? `✓ Connected — ${testResult.text}` : testResult.text}</div>}
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={test} disabled={busy !== null}>
            {busy === "test" ? <LoaderCircle size={14} className="spin" /> : <Zap size={14} />} Test
          </button>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy !== null}>
            {busy === "save" && <LoaderCircle size={14} className="spin" />} Save
          </button>
        </div>
      </div>
    </div>
  );
}

function defaultName(c: ConnectionConfig) {
  if (c.kind === "sqlite") return c.filePath?.split(/[\\/]/).pop() || "SQLite";
  const where = c.ssh?.host ? `${c.ssh.host} (ssh)` : `${c.host || "localhost"}:${c.port}`;
  return `${KIND_LABEL[c.kind]} @ ${where}`;
}

/** Open dialog run by the backend; null if cancelled. */
async function browse(filters?: FileFilter[]): Promise<string | null> {
  try {
    return await api.pickFile({ save: false, filters });
  } catch (e) {
    toast.error(errorMessage(e));
    return null;
  }
}
