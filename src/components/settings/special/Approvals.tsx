import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import type { SpecialEditorProps } from "../../../settings/types";
import { useStore } from "../../../store";
import { errorText } from "../../../lib/ompCli";
import { JsonEditor, StringListEditor } from "../SettingRow";

const POLICIES = ["allow", "prompt", "deny"] as const;
type Policy = (typeof POLICIES)[number];
const POLICY_LABEL: Record<Policy, string> = { allow: "Allow", prompt: "Ask", deny: "Block" };
const PATH_KEYS = ["path", "paths", "pathPrefix", "pathPrefixes"];

type Obj = Record<string, unknown>;
type SimpleRule = { match: string; approval: Policy; env?: string[] };

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isPolicy = (v: unknown): v is Policy => (POLICIES as readonly unknown[]).includes(v);

/** A rule this editor can edit without losing anything: only match, approval and an optional env name list. */
function isSimple(v: unknown): v is SimpleRule {
  if (!isObj(v) || typeof v.match !== "string" || !isPolicy(v.approval)) return false;
  if (v.env !== undefined && !(Array.isArray(v.env) && v.env.every((e) => typeof e === "string"))) return false;
  return Object.keys(v).every((k) => k === "match" || k === "approval" || k === "env");
}

/** Paths of a path-scoped entry; empty when the entry is not scoped (omp treats a path key without strings as unscoped). */
function scopePaths(v: unknown): string[] {
  if (!isObj(v)) return [];
  return PATH_KEYS.flatMap((k) => {
    const p = v[k];
    return typeof p === "string" ? [p] : Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  });
}

/** Runs one whole-value commit at a time and keeps its error for inline display. */
function useCommitter(commit: (v: unknown) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flight = useRef(false);
  const run = async (next: unknown): Promise<boolean> => {
    if (flight.current) return false;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      await commit(next);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      flight.current = false;
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function PolicySeg({ value, onPick, disabled, label }: { value: unknown; onPick: (p: Policy) => void; disabled: boolean; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {POLICIES.map((p) => (
        <button key={p} type="button" aria-pressed={value === p} disabled={disabled} onClick={() => value !== p && onPick(p)}>
          {POLICY_LABEL[p]}
        </button>
      ))}
    </div>
  );
}

/** Text field that commits on blur or Enter, and keeps the typed text when the commit fails. */
function CommitInput({ value, onCommit, ariaLabel, disabled, placeholder, autoFocus }: {
  value: string; onCommit: (text: string) => void; ariaLabel: string; disabled: boolean; placeholder?: string; autoFocus?: boolean;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const fire = () => text !== value && onCommit(text);
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") fire();
    else if (e.key === "Escape" && text !== value) {
      e.stopPropagation();
      setText(value);
    }
  };
  return (
    <input
      className="input sm mono appr-match"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={fire}
      onKeyDown={onKey}
      aria-label={ariaLabel}
      title={text}
      placeholder={placeholder}
      disabled={disabled}
      autoFocus={autoFocus}
      spellCheck={false}
      autoComplete="off"
    />
  );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled: boolean; children: ReactNode }) {
  return (
    <button type="button" className="icon-btn sm" aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

/** Tool names omp reported in `get_state.dumpTools`; the field is not part of the typed State. */
function useToolNames(): string[] {
  const store = useStore();
  const raw = (store.state as Obj).dumpTools;
  const names = new Set<string>(["computer.control"]);
  if (Array.isArray(raw)) {
    for (const t of raw) {
      const n = typeof t === "string" ? t : isObj(t) && typeof t.name === "string" ? t.name : null;
      if (n) names.add(n);
    }
  }
  return [...names].sort();
}

/** `tools.approval`: allow, prompt or deny per tool. */
export function ToolApprovalEditor({ def, disabled, commit }: SpecialEditorProps) {
  const rec: Obj = isObj(def.value) ? def.value : {};
  const { busy, error, setError, run } = useCommitter(commit);
  const tools = useToolNames();
  const listId = useId();
  const [name, setName] = useState("");
  const [policy, setPolicy] = useState<Policy>("prompt");
  const [addError, setAddError] = useState<string | null>(null);
  const off = disabled || busy;
  const entries = Object.entries(rec);

  const remove = (key: string) => {
    const next = { ...rec };
    delete next[key];
    void run(next);
  };
  const add = async () => {
    const n = name.trim();
    if (!n) return setAddError("Type a tool name.");
    if (Object.hasOwn(rec, n)) return setAddError(`${n} already has a rule. Change it in the list above.`);
    setAddError(null);
    if (await run({ ...rec, [n]: policy })) setName("");
  };

  return (
    <div className="appr">
      <p className="appr-note">
        The approval mode decides for every tool by how risky it is. A tool listed here ignores the mode and always gets its own answer. A tool's built-in block or safety prompt still applies.
      </p>
      {entries.length > 0 ? (
        <ul className="sp-rows appr-list">
          {entries.map(([tool, p]) => (
            <li key={tool} className="appr-row">
              <span className="mono truncate appr-name" title={tool}>{tool}</span>
              <PolicySeg value={p} disabled={off} label={`Policy for ${tool}`} onPick={(v) => void run({ ...rec, [tool]: v })} />
              <IconBtn label={`Remove ${tool}`} onClick={() => remove(tool)} disabled={off}>
                <X size={14} strokeWidth={1.75} />
              </IconBtn>
            </li>
          ))}
        </ul>
      ) : (
        <p className="appr-note">No tool has its own rule. Every tool follows the approval mode.</p>
      )}
      <form
        className="appr-row appr-add"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          className="input sm mono appr-name"
          list={listId}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setAddError(null);
            setError(null);
          }}
          placeholder="Tool name, e.g. bash"
          aria-label="Tool name to add"
          disabled={off}
          spellCheck={false}
          autoComplete="off"
        />
        <datalist id={listId}>
          {tools.filter((t) => !Object.hasOwn(rec, t)).map((t) => <option key={t} value={t} />)}
        </datalist>
        <PolicySeg value={policy} disabled={off} label="Policy for the new tool" onPick={setPolicy} />
        <button type="submit" className="btn sm" disabled={off}>Add tool</button>
      </form>
      {(addError ?? error) && <p className="appr-error" role="alert">{addError ?? error}</p>}
    </div>
  );
}

/** `bash.patterns`: ordered command rules, first match wins. */
export function BashPatternsEditor({ def, disabled, commit }: SpecialEditorProps) {
  const list: unknown[] = Array.isArray(def.value) ? def.value : [];
  const { busy, error, setError, run } = useCommitter(commit);
  const [json, setJson] = useState(false);
  const [draft, setDraft] = useState<{ approval: Policy } | null>(null);
  const off = disabled || busy;

  const move = (i: number, by: -1 | 1) => {
    const next = list.slice();
    [next[i], next[i + by]] = [next[i + by], next[i]];
    void run(next);
  };
  const editRule = (i: number, rule: SimpleRule) => void run(list.with(i, rule));
  const setMatch = (i: number, rule: SimpleRule, match: string) => {
    if (!match.trim()) return setError(`Rule ${i + 1} needs a command pattern. Type one, or remove the rule.`);
    editRule(i, { ...rule, match });
  };
  const setEnv = (i: number, rule: SimpleRule, env: string[]) => {
    const { env: _old, ...rest } = rule;
    editRule(i, env.length ? { ...rest, env } : rest);
  };
  const addDraft = async (match: string) => {
    if (!match.trim()) return;
    if (draft && (await run([...list, { match, approval: draft.approval }]))) setDraft(null);
  };

  return (
    <div className="appr">
      <p className="appr-note">
        These rules decide whether a shell command may run without asking. They do not sandbox it: an allowed command can still touch any file or the network.
      </p>
      <div className="appr-bar">
        <p className="appr-note">
          <code>*</code> matches anything, any run of spaces matches any whitespace, and the first rule that matches wins.
        </p>
        <button type="button" className="btn sm quiet" aria-pressed={json} onClick={() => { setJson(!json); setError(null); }}>
          {json ? "Edit as list" : "Edit as JSON"}
        </button>
      </div>
      {json ? (
        <JsonEditor
          value={list}
          expect="array"
          disabled={off}
          ariaLabel="Bash command rules as JSON"
          onCommit={async (v) => {
            if (!(await run(v))) throw new Error("Not saved");
          }}
        />
      ) : (
        <>
          {list.length > 0 || draft ? (
            <ol className="sp-rows appr-list">
              {list.map((entry, i) => {
                const n = i + 1;
                const simple = isSimple(entry);
                const paths = simple ? [] : scopePaths(entry);
                return (
                  <li key={i} className="appr-row">
                    <span className="appr-num" aria-hidden>{n}</span>
                    {simple ? (
                      <>
                        <CommitInput value={entry.match} disabled={off} ariaLabel={`Command pattern for rule ${n}`} onCommit={(t) => setMatch(i, entry, t)} />
                        <PolicySeg value={entry.approval} disabled={off} label={`Approval for rule ${n}`} onPick={(p) => editRule(i, { ...entry, approval: p })} />
                      </>
                    ) : (
                      <span className="truncate appr-custom" title={JSON.stringify(entry)}>
                        {paths.length ? `Path-scoped rules for ${paths.join(", ")}` : "Custom entry"}
                        <span className="muted"> (edit as JSON)</span>
                      </span>
                    )}
                    <span className="appr-actions">
                      <IconBtn label={`Move rule ${n} up`} onClick={() => move(i, -1)} disabled={off || i === 0}>
                        <ArrowUp size={14} strokeWidth={1.75} />
                      </IconBtn>
                      <IconBtn label={`Move rule ${n} down`} onClick={() => move(i, 1)} disabled={off || i === list.length - 1}>
                        <ArrowDown size={14} strokeWidth={1.75} />
                      </IconBtn>
                      <IconBtn label={`Remove rule ${n}`} onClick={() => void run(list.filter((_, j) => j !== i))} disabled={off}>
                        <X size={14} strokeWidth={1.75} />
                      </IconBtn>
                    </span>
                    {simple && (
                      <details className="appr-env" open={!!entry.env?.length}>
                        <summary>Allow env vars{entry.env?.length ? ` (${entry.env.length})` : ""}</summary>
                        <StringListEditor
                          value={entry.env ?? []}
                          onChange={(env) => setEnv(i, entry, env)}
                          placeholder="Variable name, e.g. CARGO_TARGET_DIR"
                          disabled={off}
                          ariaLabel={`Environment variables allowed before rule ${n}`}
                        />
                      </details>
                    )}
                  </li>
                );
              })}
              {draft && (
                <li className="appr-row">
                  <span className="appr-num" aria-hidden>{list.length + 1}</span>
                  <CommitInput value="" autoFocus disabled={off} placeholder="Command pattern, e.g. git status*" ariaLabel={`Command pattern for rule ${list.length + 1}`} onCommit={(t) => void addDraft(t)} />
                  <PolicySeg value={draft.approval} disabled={off} label={`Approval for rule ${list.length + 1}`} onPick={(p) => setDraft({ approval: p })} />
                  <span className="appr-actions">
                    <IconBtn label={`Discard new rule ${list.length + 1}`} onClick={() => setDraft(null)} disabled={busy}>
                      <X size={14} strokeWidth={1.75} />
                    </IconBtn>
                  </span>
                </li>
              )}
            </ol>
          ) : (
            <p className="appr-note">No rules yet. Shell commands follow the approval mode.</p>
          )}
          <div className="sp-toolbar">
            <button type="button" className="btn sm" disabled={off || !!draft} onClick={() => setDraft({ approval: "allow" })}>Add rule</button>
          </div>
        </>
      )}
      {error && <p className="appr-error" role="alert">{error}</p>}
    </div>
  );
}
