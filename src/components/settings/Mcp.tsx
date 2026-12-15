import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, FileJson, Plus, RotateCw, X } from "lucide-react";
import { useStore } from "../../store";
import { errorText, ompOut, statPaths } from "../../lib/ompCli";
import { loadMcpFiles, saveMcpChange, transportOf, type McpChange, type McpFile, type McpServer } from "../../settings/mcp";
import { nearestOmpDir } from "../../settings/instructions";
import { useSettings } from "../../settings/schema";
import { FileEditor } from "./FileEditor";
import { McpServerForm } from "./McpServerForm";
import { SettingRow } from "./SettingRow";

type Entry = { file: McpFile; name: string; server: McpServer; overriddenBy?: McpFile; off: boolean; offReason?: string };
type View =
  | { kind: "list" }
  | { kind: "form"; target: McpFile; name?: string; initial?: McpServer; copy?: boolean }
  | { kind: "json"; file: McpFile };

const originLabel = (f: McpFile) =>
  f.origin === "Claude Code" ? "Claude Code" : f.origin === "project root" ? "Project root" : f.scope === "user" ? "All projects" : "This project";
const sanitize = (name: string) => name.replace(/[^A-Za-z0-9]/g, "_");

function summary(s: McpServer): string {
  if (transportOf(s) === "stdio") return [s.command, ...(s.args ?? []).slice(0, 3)].filter(Boolean).join(" ");
  try {
    const u = new URL(s.url ?? "");
    return u.host + u.pathname;
  } catch {
    return s.url ?? "";
  }
}

function validateJson(text: string): string | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return `Not valid JSON: ${errorText(e)}`;
  }
  const isObj = (v: unknown): v is object => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObj(json)) return "The file must hold a JSON object.";
  if ("mcpServers" in json && !isObj(json.mcpServers)) return '"mcpServers" must be an object of servers.';
  return undefined;
}

/** "MCP servers": every server omp would load for the open project, where it comes from, and its on/off state. */
export function Mcp() {
  const store = useStore();
  const settings = useSettings();
  const [files, setFiles] = useState<McpFile[]>();
  const [loadError, setLoadError] = useState("");
  /** Tool ids (`mcp__server_tool`) from `omp render-system`; null when it cannot be told. */
  const [tools, setTools] = useState<string[] | null>(null);
  const [view, setView] = useState<View>({ kind: "list" });
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  /** The parent folder whose `.omp/` a new `<cwd>/.omp` would shadow, while the user decides. */
  const [shadow, setShadow] = useState<string>();
  const cwd = store.cwd;
  const projectConfigOff = settings.get("mcp.enableProjectConfig")?.value === false;

  const reload = () =>
    loadMcpFiles(cwd).then(
      (f) => {
        setFiles(f);
        setLoadError("");
      },
      (e) => setLoadError(errorText(e)),
    );

  useEffect(() => {
    setFiles(undefined);
    setTools(null);
    void reload();
    let live = true;
    ompOut(["render-system"], cwd).then(
      (out) => {
        if (live) setTools([...new Set(Array.from(out.matchAll(/`(mcp__[A-Za-z0-9_]+)`/g), (m) => m[1]))]);
      },
      () => live && setTools(null),
    );
    return () => {
      live = false;
    };
  }, [cwd]);

  const userFile = files?.find((f) => f.scope === "user" && f.writable);
  const entries = useMemo(() => {
    const out: Entry[] = [];
    const first: Record<string, McpFile> = {};
    for (const file of files ?? []) {
      if (!file.exists || file.error) continue;
      for (const [name, server] of Object.entries(file.servers)) {
        if (projectConfigOff && file.scope === "project") {
          out.push({ file, name, server, off: true, offReason: "The setting mcp.enableProjectConfig is off, so omp skips project files." });
          continue;
        }
        const denied = userFile?.disabledServers.includes(name) ?? false;
        const allowed = userFile?.enabledServers.includes(name) ?? false;
        out.push({ file, name, server, overriddenBy: first[name], off: denied || (server.enabled === false && !allowed) });
        first[name] ??= file;
      }
    }
    return out;
  }, [files, userFile, projectConfigOff]);

  // Longest server name wins, so "a" does not claim the tools of "a_b".
  const toolCount = useMemo(() => {
    if (!tools) return null;
    const names = [...new Set(entries.map((e) => sanitize(e.name)))].sort((a, b) => b.length - a.length);
    const counts: Record<string, number> = {};
    for (const id of tools) {
      const owner = names.find((n) => id.startsWith(`mcp__${n}_`));
      if (owner) counts[owner] = (counts[owner] ?? 0) + 1;
    }
    return counts;
  }, [tools, entries]);

  /** Applies each file's changes to the file as it is on disk now, then reloads. Rejects with the write error. */
  async function save(writes: { path: string; changes: McpChange[] }[]) {
    setBusy(true);
    try {
      for (const w of writes) if (w.changes.length) await saveMcpChange(w.path, ...w.changes);
      setChanged(true);
    } finally {
      await reload();
      setBusy(false);
    }
  }

  const saveOrToast = (writes: { path: string; changes: McpChange[] }[]) =>
    save(writes).catch((e) => store.toast("error", `Could not save the MCP config: ${errorText(e)}`));

  function toggle(e: Entry) {
    if (!userFile) return;
    const on = e.off;
    const userChanges: McpChange[] = [];
    const list = (l: "disabledServers" | "enabledServers", present: boolean): McpChange => ({ kind: "list", list: l, name: e.name, present });
    if (on && userFile.disabledServers.includes(e.name)) userChanges.push(list("disabledServers", false));
    if (e.file.writable) {
      if (!on && userFile.enabledServers.includes(e.name)) userChanges.push(list("enabledServers", false));
      const own: McpChange = { kind: "enabled", name: e.name, on };
      if (e.file.path === userFile.path) userChanges.unshift(own);
      else return void saveOrToast([{ path: e.file.path, changes: [own] }, { path: userFile.path, changes: userChanges }]);
    } else if (on) {
      if (e.server.enabled === false) userChanges.push(list("enabledServers", true));
    } else {
      userChanges.push(list("disabledServers", true), list("enabledServers", false));
    }
    void saveOrToast([{ path: userFile.path, changes: userChanges }]);
  }

  function remove(e: Entry) {
    setConfirm("");
    void saveOrToast([{ path: e.file.path, changes: [{ kind: "remove", name: e.name }] }]);
  }

  // Errors reach the form, which shows them and keeps what the user typed.
  async function submitForm(target: McpFile, name: string, server: McpServer) {
    await save([{ path: target.path, changes: [{ kind: "set", name, server }] }]);
    setView({ kind: "list" });
  }

  async function addToProject(target: McpFile) {
    setAdding(false);
    const [omp] = await statPaths([`${cwd}/.omp`]);
    const parent = omp.exists ? undefined : await nearestOmpDir(cwd).catch(() => undefined);
    if (parent && parent !== cwd) setShadow(parent);
    else setView({ kind: "form", target });
  }

  if (view.kind === "json") {
    const f = view.file;
    return (
      <div className="sp-section">
        <FileEditor
          path={f.path}
          title={`${originLabel(f)} · ${f.path.split("/").pop()}`}
          language="json"
          template={'{\n\t"$schema": "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json",\n\t"mcpServers": {}\n}\n'}
          readOnly={!f.writable}
          readOnlyReason={f.writable ? undefined : "omp only reads this file. Copy a server to your own servers to change it."}
          validate={validateJson}
          onSaved={() => {
            setChanged(true);
            void reload();
          }}
          onClose={() => setView({ kind: "list" })}
        />
      </div>
    );
  }

  if (view.kind === "form") {
    const t = view.target;
    return (
      <div className="sp-section">
        <div className="sp-toolbar">
          <button className="btn sm quiet" onClick={() => setView({ kind: "list" })}>
            <ChevronLeft size={14} strokeWidth={1.75} /> MCP servers
          </button>
          <span className="badge">{originLabel(t)}</span>
          <span className="muted truncate mcp-target" title={t.path}>
            {view.copy ? "Copy saved to " : "Saved to "}
            <span className="mono">{t.path}</span>
          </span>
        </div>
        <McpServerForm
          name={view.name}
          initial={view.initial}
          taken={Object.keys(t.servers).filter((n) => n !== view.name)}
          onSubmit={(name, server) => submitForm(t, name, server)}
          onCancel={() => setView({ kind: "list" })}
        />
      </div>
    );
  }

  const projectFile = files?.find((f) => f.scope === "project" && f.origin === "omp" && f.writable);
  const shownFiles = files?.filter((f) => f.exists || f.writable && f.origin === "omp") ?? [];
  const broken = files?.filter((f) => f.error) ?? [];
  const mcpDefs = settings.defs?.filter((d) => d.key.startsWith("mcp.") && d.description) ?? [];
  const restartReason = store.streaming ? "Wait for the current reply to finish." : undefined;

  const addChooser = (
    <div className="mcp-add">
      {adding ? (
        <>
          <span className="muted">Add for</span>
          {userFile && (
            <button className="btn sm" disabled={busy} onClick={() => (setAdding(false), setView({ kind: "form", target: userFile }))}>
              All projects
            </button>
          )}
          {projectFile && (
            <button className="btn sm" disabled={busy} onClick={() => void addToProject(projectFile).catch((e) => store.toast("error", errorText(e)))}>
              This project
            </button>
          )}
          <button className="btn sm quiet" onClick={() => setAdding(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button className="btn sm" disabled={busy || !files} onClick={() => setAdding(true)}>
          <Plus size={14} strokeWidth={1.75} /> Add server
        </button>
      )}
    </div>
  );

  return (
    <div className="sp-section">
      <div className="sp-head">
        <h2 className="sp-title">MCP servers</h2>
        <p className="sp-blurb">
          Servers give omp extra tools. This list reads omp's own mcp.json files, Claude Code's project files and mcp.json in the project root. Servers from
          Codex, OpenCode and plugins are not shown here.
        </p>
      </div>

      {shadow && projectFile && (
        <div className="notice warn mcp-notice" role="alertdialog" aria-label="Create a project .omp folder">
          <span className="grow">
            Creating <span className="mono">.omp</span> in this folder makes omp stop reading{" "}
            <span className="mono">{shadow}/.omp/AGENTS.md</span> and <span className="mono">RULES.md</span> here.
          </span>
          <button className="btn sm" onClick={() => setShadow(undefined)}>
            Cancel
          </button>
          <button
            className="btn sm"
            onClick={() => {
              setShadow(undefined);
              setView({ kind: "form", target: projectFile });
            }}
          >
            Create anyway
          </button>
        </div>
      )}

      {changed && (
        <div className="notice mcp-notice" role="status">
          <span className="grow">omp loads MCP servers when it starts.</span>
          <button
            className="btn sm"
            disabled={!!restartReason}
            title={restartReason ?? "Restart omp to load the changed servers"}
            onClick={() => void store.restart().then(() => setChanged(false))}
          >
            <RotateCw size={14} strokeWidth={1.75} /> Restart omp
          </button>
          <button className="icon-btn sm" aria-label="Dismiss" title="Dismiss" onClick={() => setChanged(false)}>
            <X size={14} strokeWidth={1.75} />
          </button>
        </div>
      )}

      {broken.map((f) => (
        <div key={f.path} className="notice bad mcp-notice">
          <span className="grow">
            <span className="mono">{f.path}</span> is not valid JSON, so omp skips it: {f.error}
          </span>
          <button className="btn sm" onClick={() => setView({ kind: "json", file: f })}>
            Edit JSON
          </button>
        </div>
      ))}

      {loadError ? (
        <div className="notice bad mcp-notice">
          <span className="grow">Could not read the MCP config: {loadError}</span>
          <button className="btn sm" onClick={() => void reload()}>
            Retry
          </button>
        </div>
      ) : !files ? (
        <div className="sp-state">
          <span className="spinner" /> Reading MCP config…
        </div>
      ) : (
        <>
          <section className="sp-group">
            <div className="sp-group-head">
              <h3 className="sp-group-title">Servers</h3>
              <span className="sp-group-blurb">The first file that names a server wins.</span>
              <span className="grow" />
              {entries.length > 0 && addChooser}
            </div>
            {entries.length === 0 ? (
              <div className="sp-rows">
                <div className="empty-state">
                  No MCP servers yet. Add one to give omp more tools.
                  {addChooser}
                </div>
              </div>
            ) : (
              <div className="sp-rows">
                {entries.map((e) => {
                  const key = `${e.file.path}\n${e.name}`;
                  const open = !!expanded[key];
                  const n = toolCount?.[sanitize(e.name)];
                  const state = e.overriddenBy ? "overridden" : e.off ? "off" : "on";
                  return (
                    <div key={key} className="mcp-item">
                      <div className="mcp-row">
                        <button
                          className="mcp-main"
                          aria-expanded={open}
                          onClick={() => setExpanded((x) => ({ ...x, [key]: !open }))}
                          title={`${e.name}: show details`}
                        >
                          {open ? <ChevronDown size={14} strokeWidth={1.75} /> : <ChevronRight size={14} strokeWidth={1.75} />}
                          <span className="mcp-text">
                            <span className="mcp-name truncate" title={e.name}>
                              {e.name}
                            </span>
                            <span className="mcp-summary mono truncate" title={summary(e.server)}>
                              {summary(e.server)}
                            </span>
                          </span>
                        </button>
                        <span className="mcp-meta">
                          <span className="badge">{originLabel(e.file)}</span>
                          {state === "overridden" ? (
                            <span className="badge warn" title={`${originLabel(e.overriddenBy!)} defines a server with the same name in ${e.overriddenBy!.path}`}>
                              Overridden by {originLabel(e.overriddenBy!)}
                            </span>
                          ) : e.offReason ? (
                            <span className="muted mcp-tools" title={e.offReason}>
                              Project servers off
                            </span>
                          ) : (
                            n !== undefined && state === "on" && <span className="muted mcp-tools">{n === 1 ? "1 tool" : `${n} tools`}</span>
                          )}
                        </span>
                        <span className="mcp-actions">
                          {state !== "overridden" && (
                            <button
                              role="switch"
                              aria-checked={!e.off}
                              aria-label={`${e.name} on`}
                              className="switch"
                              disabled={busy || !userFile || !!e.offReason}
                              title={e.offReason ?? (e.off ? `Turn ${e.name} on` : `Turn ${e.name} off`)}
                              onClick={() => toggle(e)}
                            />
                          )}
                          {e.file.writable ? (
                            <>
                              <button className="btn sm quiet" disabled={busy} onClick={() => setView({ kind: "form", target: e.file, name: e.name, initial: e.server })}>
                                Edit
                              </button>
                              <button className="btn sm quiet" disabled={busy} onClick={() => setConfirm(key)}>
                                Remove
                              </button>
                            </>
                          ) : (
                            userFile &&
                            !(e.name in userFile.servers) && (
                              <button
                                className="btn sm quiet"
                                disabled={busy}
                                title={`${originLabel(e.file)} owns this file; edit a copy in your own servers`}
                                onClick={() => setView({ kind: "form", target: userFile, name: e.name, initial: e.server, copy: true })}
                              >
                                Copy to my servers
                              </button>
                            )
                          )}
                        </span>
                      </div>
                      {confirm === key && (
                        <div className="mcp-confirm" role="alertdialog" aria-label={`Remove ${e.name}`}>
                          <span className="grow">
                            Remove {e.name} from <span className="mono">{e.file.path.split("/").slice(-2).join("/")}</span>?
                          </span>
                          <button className="btn sm" onClick={() => setConfirm("")}>
                            Cancel
                          </button>
                          <button className="btn sm danger" disabled={busy} onClick={() => remove(e)}>
                            Remove
                          </button>
                        </div>
                      )}
                      {open && (
                        <dl className="mcp-details">
                          <dt>File</dt>
                          <dd className="mono truncate" title={e.file.path}>
                            {e.file.path}
                          </dd>
                          <dt>Transport</dt>
                          <dd>{transportOf(e.server)}</dd>
                          {e.server.command && (
                            <>
                              <dt>Command</dt>
                              <dd className="mono selectable mcp-wrap">{[e.server.command, ...(e.server.args ?? [])].join(" ")}</dd>
                            </>
                          )}
                          {e.server.url && (
                            <>
                              <dt>URL</dt>
                              <dd className="mono selectable mcp-wrap">{e.server.url}</dd>
                            </>
                          )}
                          {e.server.cwd && (
                            <>
                              <dt>Working folder</dt>
                              <dd className="mono truncate" title={e.server.cwd}>
                                {e.server.cwd}
                              </dd>
                            </>
                          )}
                          {e.server.timeout !== undefined && (
                            <>
                              <dt>Timeout</dt>
                              <dd>{e.server.timeout === 0 ? "None" : `${e.server.timeout} ms`}</dd>
                            </>
                          )}
                          {(["env", "headers"] as const).map((field) => {
                            const vars = Object.entries(e.server[field] ?? {});
                            if (!vars.length) return null;
                            return (
                              <div key={field} className="mcp-vars">
                                <dt>{field === "env" ? "Environment" : "Headers"}</dt>
                                <dd>
                                  {vars.map(([k, v]) => {
                                    const id = `${key}\n${field}\n${k}`;
                                    const shown = !!revealed[id];
                                    return (
                                      <div key={k} className="mcp-var">
                                        <span className="mono truncate" title={k}>
                                          {k}
                                        </span>
                                        <span className={`mono grow ${shown ? "selectable mcp-wrap" : "mcp-mask"}`}>{shown ? v : "••••••••"}</span>
                                        <button
                                          className="btn sm quiet"
                                          aria-label={`${shown ? "Hide" : "Show"} ${k}`}
                                          onClick={() => setRevealed((x) => ({ ...x, [id]: !shown }))}
                                        >
                                          {shown ? "Hide" : "Show"}
                                        </button>
                                      </div>
                                    );
                                  })}
                                </dd>
                              </div>
                            );
                          })}
                        </dl>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="sp-group">
            <div className="sp-group-head">
              <h3 className="sp-group-title">Files</h3>
              <span className="sp-group-blurb">Where servers are defined, highest priority first.</span>
            </div>
            <div className="sp-rows">
              {shownFiles.map((f) => (
                <div key={f.path} className="set-row">
                  <div className="set-text">
                    <span className="set-label">
                      {originLabel(f)}
                      {!f.writable && <span className="badge">Read-only</span>}
                      {f.error && <span className="badge bad">Invalid JSON</span>}
                    </span>
                    <span className="set-key truncate" title={f.path}>
                      {f.path}
                    </span>
                    <span className="set-hint">
                      {f.exists ? `${Object.keys(f.servers).length} server${Object.keys(f.servers).length === 1 ? "" : "s"}` : "Not created yet"}
                    </span>
                  </div>
                  <div className="set-control">
                    <button className="btn sm" disabled={busy} onClick={() => setView({ kind: "json", file: f })}>
                      <FileJson size={14} strokeWidth={1.75} /> {f.writable ? "Edit JSON" : "View JSON"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {mcpDefs.length > 0 && (
        <section className="sp-group">
          <div className="sp-group-head">
            <h3 className="sp-group-title">Options</h3>
          </div>
          <div className="sp-rows">
            {mcpDefs.map((def) => (
              <SettingRow key={def.key} def={def} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
