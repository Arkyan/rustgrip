import { useState } from "react";
import { FolderOpen, LoaderCircle, ShieldCheck, X, Zap } from "lucide-react";
import {
  api, DEFAULT_PORT, KIND_LABEL, errorMessage, type ConnectionConfig, type DbKind, type DockerCandidate, type FileFilter, type JumpHost, type Secrets,
  type SshAuth, type SslMode,
} from "../api";
import { t } from "../i18n";
import { DockerIcon, KindIcon } from "./KindIcon";
import { toast } from "./Toasts";

const KINDS: DbKind[] = ["sqlite", "mysql", "mariadb", "postgres", "redis"];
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
  folder: null,
});

interface Props {
  editing: ConnectionConfig | null;
  /** Starting values for a new connection: a folder, or a copy of another connection. */
  preset?: Partial<ConnectionConfig>;
  /** Existing folders, offered in the folder field. */
  folders: string[];
  onClose: () => void;
  onSaved: (c: ConnectionConfig) => void;
}

export function ConnectionDialog({ editing, preset, folders, onClose, onSaved }: Props) {
  const [cfg, setCfg] = useState<ConnectionConfig>(() => (editing ? structuredClone(editing) : { ...blank(), ...structuredClone(preset ?? {}), id: "" }));
  // undefined = keep the stored secret (only meaningful when editing)
  const [password, setPassword] = useState<string | undefined>(undefined);
  const [sshSecret, setSshSecret] = useState<string | undefined>(undefined);
  const [jumpSecret, setJumpSecret] = useState<string | undefined>(undefined);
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
    // Default users follow the kind; Redis has none (its ACL user is optional) and no "prefer" TLS
    // (no negotiation: a Redis port is either plain or TLS).
    const defaultUser = (k: DbKind) => (k === "postgres" ? "postgres" : k === "redis" ? "" : "root");
    const userWasDefault = ["", "root", "postgres"].includes(cfg.user);
    set({
      kind,
      port: portWasDefault ? DEFAULT_PORT[kind] : cfg.port,
      user: userWasDefault ? defaultUser(kind) : cfg.user,
      ...(kind === "redis" && (cfg.sslMode ?? "prefer") === "prefer" ? { sslMode: "disable" as SslMode } : {}),
    });
  };

  const secrets = (): Secrets => {
    // A stored secret the SSH setup no longer uses (now agent auth, jump host removed) is deleted from the keychain.
    const had = (a?: SshAuth | null) => !!a && a.type !== "agent";
    const uses = (a?: SshAuth | null) => !!cfg.ssh && had(a);
    return {
      password,
      sshSecret: had(editing?.ssh?.auth) && !uses(cfg.ssh?.auth) ? "" : sshSecret,
      jumpSecret: had(editing?.ssh?.jump?.auth) && !uses(cfg.ssh?.jump?.auth) ? "" : jumpSecret,
    };
  };
  const finalCfg = (): ConnectionConfig => ({
    ...cfg,
    name: cfg.name.trim() || defaultName(cfg),
    database: cfg.database?.trim() || null,
    folder: cfg.folder?.trim() || null,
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
      toast.success(t("Saved “{name}”", { name: saved.name }));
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
      toast.error(t("Docker not reachable: {error}", { error: errorMessage(e) }));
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
    if (!d.hostPort) toast.info(t("This container publishes no port to the host: add -p to reach it."));
  };

  const allFiles = () => ({ name: t("All files"), extensions: ["*"] });

  const browseSqlite = async () => {
    const path = await browse([{ name: "SQLite", extensions: ["db", "sqlite", "sqlite3", "db3"] }, allFiles()]);
    if (path) set({ filePath: path, name: cfg.name || path.split(/[\\/]/).pop() || "" });
  };

  const browseCa = async () => {
    const path = await browse([{ name: t("Certificates"), extensions: ["pem", "crt", "cer"] }, allFiles()]);
    if (path) set({ sslCa: path });
  };

  const browseClient = async (field: "sslCert" | "sslKey") => {
    const extensions = field === "sslCert" ? ["pem", "crt", "cer"] : ["pem", "key"];
    const path = await browse([{ name: field === "sslCert" ? t("Certificates") : t("Private keys"), extensions }, allFiles()]);
    if (path) set(field === "sslCert" ? { sslCert: path } : { sslKey: path });
  };

  const ssh = cfg.ssh;
  const jump = ssh?.jump ?? null;
  const setJump = (patch: Partial<JumpHost>) => ssh && jump && set({ ssh: { ...ssh, jump: { ...jump, ...patch } } });
  const redis = cfg.kind === "redis";
  // Redis has no "if available": a Redis connection still set to it (picked from a Docker
  // container while another kind was selected, an older config) connects in clear, so it shows "Off".
  const tls = redis && (cfg.sslMode ?? "prefer") === "prefer" ? "disable" : (cfg.sslMode ?? "prefer");
  const remote = !ssh && !["", "localhost", "127.0.0.1", "::1"].includes(cfg.host.trim().toLowerCase());
  const storedHint = editing ? t("•••••• (stored, type to change)") : "";

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="modal-head">
          <h2>{editing ? t("Edit connection") : t("New connection")}</h2>
          <button className="icon-btn" onClick={onClose} title={t("Close")}>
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
              <button className="kind kind-docker" onClick={detectDocker} disabled={dockerLoading} title={t("Detect database containers")}>
                {dockerLoading ? <LoaderCircle size={22} className="spin" /> : <DockerIcon size={22} />}
                Docker
              </button>
            )}
          </div>

          {docker && (
            <div className="docker-list">
              {docker.length === 0 && <div className="muted small">{t("No running MySQL / MariaDB / PostgreSQL / Redis container found.")}</div>}
              {docker.map((d) => (
                <button key={d.containerId} className="docker-item" onClick={() => pickCandidate(d)}>
                  <KindIcon kind={d.kind} />
                  <div className="docker-meta">
                    <strong>{d.name}</strong>
                    <span className="muted small">
                      {d.image} · {d.hostPort ? `localhost:${d.hostPort}` : t("no published port")} · {d.status}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="form-grid">
            <label className="span2">
              {t("Name")}
              <div className="name-row">
                <input value={cfg.name} placeholder={defaultName(cfg)} onChange={(e) => set({ name: e.target.value })} autoFocus />
                <div className="colors">
                  {COLORS.map((c) => (
                    <button key={c} className={`swatch ${cfg.color === c ? "on" : ""}`} style={{ background: c }} onClick={() => set({ color: c })} />
                  ))}
                </div>
              </div>
            </label>
            <label className="span2">
              <span>
                {t("Folder")} <span className="hint">{t("(project, optional)")}</span>
              </span>
              <input list="rg-folders" value={cfg.folder ?? ""} placeholder={t("No folder")} onChange={(e) => set({ folder: e.target.value })} />
              <datalist id="rg-folders">
                {folders.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </label>

            {cfg.kind === "sqlite" ? (
              <label className="span2">
                {t("Database file")}
                <div className="input-btn">
                  <input
                    value={cfg.filePath ?? ""}
                    placeholder={t("C:\\path\\to\\database.db (created if missing)")}
                    onChange={(e) => set({ filePath: e.target.value })}
                  />
                  <button className="btn" onClick={browseSqlite}>
                    <FolderOpen size={14} /> {t("Browse")}
                  </button>
                </div>
              </label>
            ) : (
              <>
                <label>
                  <span>
                    {t("Host")} {ssh && <span className="hint">{t("(as seen from the SSH server)")}</span>}
                  </span>
                  <input value={cfg.host} onChange={(e) => set({ host: e.target.value })} />
                </label>
                <label>
                  {t("Port")}
                  <input type="number" value={cfg.port || ""} onChange={(e) => set({ port: Number(e.target.value) })} />
                </label>
                <label>
                  {redis ? (
                    <span>
                      {t("ACL user")} <span className="hint">{t("(optional)")}</span>
                    </span>
                  ) : (
                    t("User")
                  )}
                  <input value={cfg.user} placeholder={redis ? "default" : undefined} onChange={(e) => set({ user: e.target.value })} />
                </label>
                <label>
                  {t("Password")}
                  <input type="password" value={password ?? ""} placeholder={storedHint} onChange={(e) => setPassword(e.target.value)} />
                </label>
                {redis ? (
                  <label className="span2">
                    <span>
                      {t("Database number")} <span className="hint">{t("(opened first, 0 by default)")}</span>
                    </span>
                    <input inputMode="numeric" value={cfg.database ?? ""} placeholder="0" onChange={(e) => set({ database: e.target.value })} />
                  </label>
                ) : (
                  <label className="span2">
                    <span>
                      {t("Database")} <span className="hint">{t("(optional)")}</span>
                    </span>
                    <input
                      value={cfg.database ?? ""}
                      placeholder={cfg.kind === "postgres" ? "postgres" : t("all databases")}
                      onChange={(e) => set({ database: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  TLS
                  <select className="select" value={tls} onChange={(e) => set({ sslMode: e.target.value as SslMode })}>
                    <option value="disable">{t("Off")}</option>
                    {!redis && <option value="prefer">{t("If available (certificate not checked)")}</option>}
                    <option value="require">{t("Required (certificate not checked)")}</option>
                    <option value="verify-ca">{t("Required, verify certificate")}</option>
                    <option value="verify-full">{t("Required, verify certificate + host name")}</option>
                  </select>
                </label>
                <label>
                  <span>
                    {t("CA certificate")} <span className="hint">{t("(optional, PEM)")}</span>
                  </span>
                  <div className="input-btn">
                    <input value={cfg.sslCa ?? ""} placeholder={t("system roots")} readOnly disabled={!tls.startsWith("verify")} title={cfg.sslCa || undefined} />
                    {cfg.sslCa && (
                      <button className="btn" disabled={!tls.startsWith("verify")} onClick={() => set({ sslCa: null })} title={t("Clear")}>
                        <X size={14} />
                      </button>
                    )}
                    <button className="btn" disabled={!tls.startsWith("verify")} onClick={browseCa} title={t("Browse")}>
                      <FolderOpen size={14} />
                    </button>
                  </div>
                </label>
                {(["sslCert", "sslKey"] as const).map((field) => (
                  <label key={field}>
                    <span>
                      {field === "sslCert" ? t("Client certificate") : t("Client key")}{" "}
                      <span className="hint">{field === "sslCert" ? t("(optional, PEM)") : t("(PEM, no passphrase)")}</span>
                    </span>
                    <div className="input-btn">
                      <input
                        value={cfg[field] ?? ""}
                        placeholder={t("not set")}
                        readOnly
                        disabled={tls === "disable"}
                        title={
                          cfg[field] ||
                          t("For servers that authenticate clients by certificate (mutual TLS). Keys protected by a passphrase aren't supported.")
                        }
                      />
                      {cfg[field] && (
                        <button
                          className="btn"
                          onClick={() => set(field === "sslCert" ? { sslCert: null } : { sslKey: null })}
                          title={t("Clear")}
                        >
                          <X size={14} />
                        </button>
                      )}
                      <button className="btn" disabled={tls === "disable"} onClick={() => browseClient(field)} title={t("Browse")}>
                        <FolderOpen size={14} />
                      </button>
                    </div>
                  </label>
                ))}
                {remote && !tls.startsWith("verify") && (
                  <div className="warn-line span2">
                    {t(
                      "The server's certificate isn't checked: someone on the network could intercept the connection (and the password). Use a verify mode, or an SSH tunnel.",
                    )}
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
                <ShieldCheck size={15} /> {t("SSH tunnel")}
              </label>
              {ssh && (
                <div className="form-grid">
                  <label>
                    {t("SSH host")}
                    <input value={ssh.host} placeholder="server.example.com" onChange={(e) => set({ ssh: { ...ssh, host: e.target.value } })} />
                  </label>
                  <label>
                    {t("Port")}
                    <input type="number" value={ssh.port} onChange={(e) => set({ ssh: { ...ssh, port: Number(e.target.value) } })} />
                  </label>
                  <label>
                    {t("User")}
                    <input value={ssh.user} onChange={(e) => set({ ssh: { ...ssh, user: e.target.value } })} />
                  </label>
                  <SshAuthFields
                    auth={ssh.auth}
                    onAuth={(auth) => set({ ssh: { ...ssh, auth } })}
                    secret={sshSecret}
                    onSecret={setSshSecret}
                    storedHint={storedHint}
                  />
                </div>
              )}
              {ssh && (
                <div className={`section ${jump ? "on" : ""}`}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!jump}
                      onChange={(e) => set({ ssh: { ...ssh, jump: e.target.checked ? { host: "", port: 22, user: ssh.user, auth: { type: "password" } } : null } })}
                    />
                    {t("Jump host")} <span className="hint">{t("(reach the SSH server through another one)")}</span>
                  </label>
                  {jump && (
                    <div className="form-grid">
                      <label>
                        {t("Host")}
                        <input value={jump.host} placeholder="bastion.example.com" onChange={(e) => setJump({ host: e.target.value })} />
                      </label>
                      <label>
                        {t("Port")}
                        <input type="number" value={jump.port} onChange={(e) => setJump({ port: Number(e.target.value) })} />
                      </label>
                      <label>
                        {t("User")}
                        <input value={jump.user} onChange={(e) => setJump({ user: e.target.value })} />
                      </label>
                      <SshAuthFields
                        auth={jump.auth}
                        onAuth={(auth) => setJump({ auth })}
                        secret={jumpSecret}
                        onSecret={setJumpSecret}
                        storedHint={storedHint}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {testResult && (
            <div className={`test-result ${testResult.ok ? "ok" : "err"}`}>
              {testResult.ok ? `✓ ${t("Connected — {version}", { version: testResult.text })}` : testResult.text}
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={test} disabled={busy !== null}>
            {busy === "test" ? <LoaderCircle size={14} className="spin" /> : <Zap size={14} />} {t("Test")}
          </button>
          <div className="grow" />
          <button className="btn btn-ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy !== null}>
            {busy === "save" && <LoaderCircle size={14} className="spin" />} {t("Save")}
          </button>
        </div>
      </div>
    </div>
  );
}

interface SshAuthProps {
  auth: SshAuth;
  onAuth: (auth: SshAuth) => void;
  /** undefined = keep the stored secret */
  secret: string | undefined;
  onSecret: (s: string) => void;
  storedHint: string;
}

/** Authentication of one SSH hop (the server or its jump host): method, key file, secret. The agent needs no secret. */
function SshAuthFields({ auth, onAuth, secret, onSecret, storedHint }: SshAuthProps) {
  const pick = (type: string) => onAuth(type === "key" ? { type: "key", path: "~/.ssh/id_ed25519" } : type === "agent" ? { type: "agent" } : { type: "password" });
  const browseKey = async () => {
    const path = await browse();
    if (path) onAuth({ type: "key", path });
  };
  return (
    <>
      <label>
        {t("Authentication")}
        <select className="select" value={auth.type} onChange={(e) => pick(e.target.value)}>
          <option value="password">{t("Password")}</option>
          <option value="key">{t("Private key")}</option>
          <option value="agent">{t("SSH agent")}</option>
        </select>
      </label>
      {auth.type === "key" && (
        <label className="span2">
          {t("Private key")}
          <div className="input-btn">
            <input value={auth.path} onChange={(e) => onAuth({ type: "key", path: e.target.value })} />
            <button className="btn" onClick={browseKey} title={t("Browse")}>
              <FolderOpen size={14} />
            </button>
          </div>
        </label>
      )}
      {auth.type === "agent" ? (
        <div className="muted small span2">{t("Uses the keys loaded in your SSH agent (OpenSSH agent or Pageant on Windows, SSH_AUTH_SOCK elsewhere).")}</div>
      ) : (
        <label className="span2">
          <span>
            {auth.type === "key" ? t("Key passphrase") : t("SSH password")} <span className="hint">{t("(stored in the OS keychain)")}</span>
          </span>
          <input type="password" value={secret ?? ""} placeholder={storedHint} onChange={(e) => onSecret(e.target.value)} />
        </label>
      )}
    </>
  );
}

/** Includes the user, so two connections to the same server with different accounts read apart. */
function defaultName(c: ConnectionConfig) {
  if (c.kind === "sqlite") return c.filePath?.split(/[\\/]/).pop() || "SQLite";
  const user = c.user.trim() ? `${c.user.trim()}@` : "";
  const where = c.ssh?.host ? `${c.host || "localhost"} (ssh ${c.ssh.host})` : `${c.host || "localhost"}:${c.port}`;
  return `${KIND_LABEL[c.kind]} · ${user}${where}${c.database?.trim() ? `/${c.database.trim()}` : ""}`;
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
