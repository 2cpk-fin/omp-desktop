import { useId, useRef, useState, type KeyboardEvent } from "react";
import { Eye, EyeOff, Plus, X } from "lucide-react";
import { errorText } from "../../lib/ompCli";
import { transportOf, validateServer, type McpServer } from "../../settings/mcp";
import { StringListEditor } from "./SettingRow";

type Transport = "stdio" | "http" | "sse";
type Pair = { id: number; key: string; value: string; shown: boolean };
type Problem = { field: string; msg: string };

const TRANSPORTS: { id: Transport; label: string }[] = [
  { id: "stdio", label: "Command" },
  { id: "http", label: "URL" },
  { id: "sse", label: "SSE (legacy)" },
];
const NAME_RE = /^[A-Za-z0-9_.:-]+( [A-Za-z0-9_.:-]+)*$/;

let seq = 0;
const toPairs = (rec: unknown): Pair[] =>
  rec && typeof rec === "object" ? Object.entries(rec as Record<string, unknown>).map(([key, value]) => ({ id: ++seq, key, value: String(value), shown: false })) : [];
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Every field the form shows, as editable strings. */
function fieldsOf(s: McpServer) {
  return {
    transport: transportOf(s),
    command: typeof s.command === "string" ? s.command : "",
    args: Array.isArray(s.args) ? s.args.map(String) : [],
    cwd: typeof s.cwd === "string" ? s.cwd : "",
    env: toPairs(s.env),
    url: typeof s.url === "string" ? s.url : "",
    headers: toPairs(s.headers),
    timeout: typeof s.timeout === "number" ? String(s.timeout) : "",
    enabled: s.enabled !== false,
  };
}

/** A bare server object or a `{ mcpServers: { name: {...} } }` snippet; throws a readable message otherwise. */
function parsePasted(text: string): { name?: string; server: McpServer } {
  const v: unknown = JSON.parse(text);
  if (!isRecord(v)) throw new Error('Paste a JSON object: one server, or { "mcpServers": { ... } }.');
  if ("mcpServers" in v) {
    if (!isRecord(v.mcpServers)) throw new Error('"mcpServers" must be an object of servers.');
    const first = Object.entries(v.mcpServers)[0];
    if (!first) throw new Error('"mcpServers" has no servers in it.');
    if (!isRecord(first[1])) throw new Error(`Server "${first[0]}" is not an object.`);
    return { name: first[0], server: first[1] as McpServer };
  }
  if (!("command" in v) && !("url" in v)) throw new Error('That object has no "command" or "url".');
  return { server: v as McpServer };
}

function pairProblems(rows: Pair[], prefix: string, noun: string): Problem | undefined {
  const seen = new Set<string>();
  for (const r of rows) {
    const k = r.key.trim();
    if (!k) return { field: `${prefix}:${r.id}`, msg: `Give every ${noun} a name, or remove the empty row.` };
    if (seen.has(k)) return { field: `${prefix}:${r.id}`, msg: `${k} is listed twice. Keep one.` };
    seen.add(k);
  }
}

/** Add or edit one MCP server. `name` is set when editing. `onSubmit` receives the validated entry. */
export function McpServerForm(props: {
  name?: string;
  initial?: McpServer;
  /** Names already taken in the target file, to reject duplicates. */
  taken: string[];
  onSubmit: (name: string, server: McpServer) => void | Promise<void>;
  onCancel: () => void;
}) {
  const { name: editing, taken, onSubmit, onCancel } = props;
  const uid = useId();
  const rootRef = useRef<HTMLFormElement>(null);
  const [base, setBase] = useState<McpServer>(() => props.initial ?? {});
  const [f, setF] = useState(() => fieldsOf(props.initial ?? {}));
  const [name, setName] = useState(editing ?? "");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState("");

  const set = <K extends keyof typeof f>(key: K, value: (typeof f)[K]) => {
    setF((p) => ({ ...p, [key]: value }));
    setTouched(true);
    setSubmitError("");
  };

  const build = (): McpServer => {
    const out: McpServer = { ...base };
    // Empty values are dropped, unless the original held that same empty value (keeps an unedited entry identical).
    const put = (key: string, value: unknown, empty: boolean) => {
      if (!empty) out[key] = value;
      else if (JSON.stringify(base[key]) !== JSON.stringify(value)) delete out[key];
    };
    const rec = (rows: Pair[]) => Object.fromEntries(rows.map((r) => [r.key.trim(), r.value]));
    out.type = f.transport;
    if (f.transport === "stdio") {
      delete out.url;
      delete out.headers;
      out.command = f.command;
      put("args", f.args, f.args.length === 0);
      put("cwd", f.cwd, f.cwd === "");
      put("env", rec(f.env), f.env.length === 0);
    } else {
      delete out.command;
      delete out.args;
      delete out.cwd;
      delete out.env;
      out.url = f.url;
      put("headers", rec(f.headers), f.headers.length === 0);
    }
    if (f.timeout.trim() === "") delete out.timeout;
    else out.timeout = Number(f.timeout.trim());
    if (!f.enabled) out.enabled = false;
    else if (base.enabled !== true) delete out.enabled;
    return out;
  };

  const problem = (): Problem | undefined => {
    if (!editing) {
      const n = name;
      if (!n.trim()) return { field: "name", msg: "Give the server a name." };
      if (n.length > 100) return { field: "name", msg: "Use at most 100 characters." };
      if (!NAME_RE.test(n)) return { field: "name", msg: "Use letters, digits, _ - . : and single spaces between words." };
      if (taken.includes(n)) return { field: "name", msg: `A server named ${n} already exists here. Pick another name.` };
    }
    if (f.transport === "stdio") {
      if (!f.command.trim()) return { field: "command", msg: "Enter the command that starts the server, for example npx." };
      const p = pairProblems(f.env, "env", "variable");
      if (p) return p;
    } else {
      let ok = false;
      try {
        const u = new URL(f.url.trim());
        ok = u.protocol === "http:" || u.protocol === "https:";
      } catch {}
      if (!ok) return { field: "url", msg: "Enter a full address starting with http:// or https://." };
      const p = pairProblems(f.headers, "header", "header");
      if (p) return p;
    }
    if (f.timeout.trim() !== "" && !/^\d+$/.test(f.timeout.trim())) return { field: "timeout", msg: "Enter a whole number of milliseconds, or 0 for no timeout." };
    const msg = validateServer(editing ?? name, build());
    if (msg) return { field: "form", msg };
  };

  const blocking = problem();
  const shown = touched || editing ? blocking : undefined;
  const errFor = (field: string) =>
    shown?.field === field ? (
      <p className="set-error" role="alert">
        {shown.msg}
      </p>
    ) : null;

  const focusProblem = (p: Problem) => {
    setTouched(true);
    rootRef.current?.querySelector<HTMLElement>(`[data-field="${p.field}"]`)?.focus();
  };

  const submit = async (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    if (busy) return;
    if (blocking) return focusProblem(blocking);
    setBusy(true);
    setSubmitError("");
    try {
      await onSubmit(editing ?? name, build());
    } catch (err) {
      setSubmitError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (!busy) onCancel();
    } else if (e.key === "Enter" && blocking && e.target instanceof HTMLInputElement) {
      // Submit is disabled while invalid, so Enter would do nothing: point at the reason instead.
      e.preventDefault();
      focusProblem(blocking);
    }
  };

  const paste = (text: string) => {
    setPasteText(text);
    if (!text.trim()) return setPasteError("");
    try {
      const got = parsePasted(text);
      setBase({ ...(props.initial ?? {}), ...got.server });
      setF(fieldsOf(got.server));
      if (!editing && got.name) setName(got.name);
      setTouched(true);
      setPasteError("");
    } catch (err) {
      setPasteError(errorText(err));
    }
  };

  const pairs = (key: "env" | "headers", prefix: string, noun: string, addLabel: string) => {
    const rows = f[key];
    const update = (id: number, patch: Partial<Pair>) => set(key, rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    return (
      <div className="mcpf-pairs">
        {rows.length > 0 && (
          <div className="mcpf-pair mcpf-pair-head" aria-hidden>
            <span>Name</span>
            <span>Value</span>
            <span className="mcpf-pair-gap" />
            <span className="mcpf-pair-gap" />
          </div>
        )}
        {rows.map((r, i) => (
          <div key={r.id} className="mcpf-pair">
            <input
              className="input sm mono"
              data-field={`${prefix}:${r.id}`}
              aria-label={`${noun} ${i + 1} name`}
              value={r.key}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => update(r.id, { key: e.target.value })}
            />
            <input
              className="input sm mono"
              type={r.shown ? "text" : "password"}
              aria-label={`${noun} ${i + 1} value`}
              value={r.value}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => update(r.id, { value: e.target.value })}
            />
            <button
              type="button"
              className="icon-btn sm"
              aria-pressed={r.shown}
              aria-label={r.shown ? "Hide value" : "Show value"}
              title={r.shown ? "Hide value" : "Show value"}
              onClick={() => update(r.id, { shown: !r.shown })}
            >
              {r.shown ? <EyeOff size={14} strokeWidth={1.75} /> : <Eye size={14} strokeWidth={1.75} />}
            </button>
            <button
              type="button"
              className="icon-btn sm"
              aria-label={`Remove ${noun} ${r.key || i + 1}`}
              title="Remove"
              onClick={() => set(key, rows.filter((x) => x.id !== r.id))}
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>
        ))}
        <div>
          <button type="button" className="btn sm quiet" onClick={() => set(key, [...rows, { id: ++seq, key: "", value: "", shown: true }])}>
            <Plus size={14} strokeWidth={1.75} />
            {addLabel}
          </button>
        </div>
        {shown && rows.some((r) => shown.field === `${prefix}:${r.id}`) && errFor(shown.field)}
      </div>
    );
  };

  const id = (s: string) => `${uid}-${s}`;
  const remote = f.transport !== "stdio";

  return (
    <form ref={rootRef} className="mcpf" data-esc-owner onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <fieldset className="mcpf-fieldset" disabled={busy}>
        <h3 className="sp-group-title truncate" title={editing}>
          {editing ? `Edit ${editing}` : "Add server"}
        </h3>

        <details className="mcpf-paste">
          <summary>Paste a config</summary>
          <div className="mcpf-paste-body">
            <label className="set-hint" htmlFor={id("paste")}>
              Paste a server object or a whole {"{ \"mcpServers\": … }"} snippet from another MCP client to fill the form.
            </label>
            <textarea id={id("paste")} className="textarea mono" rows={5} spellCheck={false} value={pasteText} onChange={(e) => paste(e.target.value)} />
            {pasteError && (
              <p className="set-error" role="alert">
                {pasteError}
              </p>
            )}
          </div>
        </details>

        <div className="sp-rows">
          <div className="set-row">
            <div className="set-text">
              <label className="set-label" htmlFor={id("name")}>
                Name
              </label>
              <span className="set-hint">{editing ? "The name cannot change here." : "How tools from this server are prefixed, e.g. mcp__name_tool."}</span>
            </div>
            <div className="set-control mcpf-control">
              <input
                id={id("name")}
                className="input sm"
                data-field="name"
                value={name}
                readOnly={!!editing}
                maxLength={100}
                spellCheck={false}
                autoComplete="off"
                autoFocus={!editing}
                onChange={(e) => {
                  setName(e.target.value);
                  setTouched(true);
                }}
              />
            </div>
            {errFor("name")}
          </div>

          <div className="set-row">
            <div className="set-text">
              <span className="set-label" id={id("transport")}>
                Connects with
              </span>
              <span className="set-hint">{remote ? "omp connects to a server running at an address." : "omp starts the server as a local program."}</span>
            </div>
            <div className="set-control">
              <div className="seg" role="group" aria-labelledby={id("transport")}>
                {TRANSPORTS.map((t) => (
                  <button key={t.id} type="button" aria-pressed={f.transport === t.id} onClick={() => set("transport", t.id)}>
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {!remote ? (
            <>
              <div className="set-row">
                <div className="set-text">
                  <label className="set-label" htmlFor={id("command")}>
                    Command
                  </label>
                  <span className="set-hint">The program to run, e.g. npx or docker.</span>
                </div>
                <div className="set-control mcpf-control">
                  <input
                    id={id("command")}
                    className="input sm mono"
                    data-field="command"
                    value={f.command}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => set("command", e.target.value)}
                  />
                </div>
                {errFor("command")}
              </div>
              <div className="set-row wide">
                <div className="set-text">
                  <span className="set-label">Arguments</span>
                  <span className="set-hint">One per entry, passed in this order.</span>
                </div>
                <div className="set-control">
                  <StringListEditor value={f.args} onChange={(next) => set("args", next)} placeholder="Add an argument" disabled={busy} ariaLabel="Arguments" />
                </div>
              </div>
              <div className="set-row">
                <div className="set-text">
                  <label className="set-label" htmlFor={id("cwd")}>
                    Working directory
                  </label>
                  <span className="set-hint">Optional. Empty runs it in the open project.</span>
                </div>
                <div className="set-control mcpf-control">
                  <input id={id("cwd")} className="input sm mono" value={f.cwd} spellCheck={false} autoComplete="off" onChange={(e) => set("cwd", e.target.value)} />
                </div>
              </div>
              <div className="set-row wide">
                <div className="set-text">
                  <span className="set-label">Environment variables</span>
                  <span className="set-hint">Values may reference your own variables as {"${NAME}"}.</span>
                </div>
                {pairs("env", "env", "Variable", "Add variable")}
              </div>
            </>
          ) : (
            <>
              <div className="set-row">
                <div className="set-text">
                  <label className="set-label" htmlFor={id("url")}>
                    URL
                  </label>
                  <span className="set-hint">{f.transport === "sse" ? "Only for servers that still use the older SSE protocol." : "The server's address."}</span>
                </div>
                <div className="set-control mcpf-control">
                  <input
                    id={id("url")}
                    className="input sm mono"
                    data-field="url"
                    type="url"
                    placeholder="https://"
                    value={f.url}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => set("url", e.target.value)}
                  />
                </div>
                {errFor("url")}
              </div>
              <div className="set-row wide">
                <div className="set-text">
                  <span className="set-label">Headers</span>
                  <span className="set-hint">Sent with every request, e.g. Authorization. Values may reference {"${NAME}"}.</span>
                </div>
                {pairs("headers", "header", "Header", "Add header")}
              </div>
            </>
          )}

          <div className="set-row">
            <div className="set-text">
              <label className="set-label" htmlFor={id("timeout")}>
                Timeout
              </label>
              <span className="set-hint">Milliseconds to wait for a reply. Empty uses omp's default; 0 means no timeout.</span>
            </div>
            <div className="set-control">
              <input
                id={id("timeout")}
                className="input sm num mcpf-timeout"
                data-field="timeout"
                inputMode="numeric"
                value={f.timeout}
                autoComplete="off"
                onChange={(e) => set("timeout", e.target.value)}
              />
            </div>
            {errFor("timeout")}
          </div>

          <div className="set-row">
            <div className="set-text">
              <span className="set-label" id={id("enabled")}>
                On
              </span>
              <span className="set-hint">When off, omp skips this server.</span>
            </div>
            <div className="set-control">
              <button type="button" role="switch" className="switch" aria-checked={f.enabled} aria-labelledby={id("enabled")} onClick={() => set("enabled", !f.enabled)} />
            </div>
          </div>
        </div>

        {errFor("form")}
        {submitError && (
          <p className="set-error" role="alert">
            Could not save: {submitError}
          </p>
        )}

        <div className="sp-toolbar mcpf-actions">
          <button type="button" className="btn quiet" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!!blocking || busy} title={blocking?.msg}>
            {busy && <span className="spinner sm" />}
            {editing ? "Save" : "Add server"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
