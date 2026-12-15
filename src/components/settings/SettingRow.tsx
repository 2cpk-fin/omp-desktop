import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type KeyboardEvent } from "react";
import { RotateCcw, X } from "lucide-react";
import type { SettingDef } from "../../settings/types";
import { hintFor, labelFor, resetSetting, setSetting } from "../../settings/schema";
import { errorText } from "../../lib/ompCli";
import { humanize } from "../../settings/parse";
import { store } from "../../store";
import { SPECIAL } from "./special";

const PROJECT_NOTE = "Set in this project's .omp/config.yml. Edit that file to change it here.";
const SPECIAL_PROJECT_NOTE = "This project's .omp/config.yml also sets this. Its entries win here; what you edit is the global list.";

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** One setting: label, hint, state badges, reset, and the editor for its type (or its special editor). */
export function SettingRow({ def }: { def: SettingDef }) {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const label = labelFor(def);
  const hint = hintFor(def);
  const project = def.source === "project";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<{ v: unknown } | null>(null);
  const disabled = busy || project;
  const value = pending ? pending.v : def.value;

  // Selector subscription: a row re-renders only when its own reveal state flips, not on every store change.
  const revealed = useSyncExternalStore(store.subscribe, () => store.page?.arg === def.key);
  const rowRef = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!revealed) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    rowRef.current?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
    setFlash(true);
    const t = window.setTimeout(() => setFlash(false), 1600);
    return () => window.clearTimeout(t);
  }, [revealed]);

  /** Writes to the global config; rejects with omp's message after showing it (unless `quiet`: the caller shows it). */
  const write = async (v: unknown, optimistic = false, quiet = false) => {
    setError("");
    setBusy(true);
    if (optimistic) setPending({ v });
    try {
      await setSetting(def.key, v);
    } catch (e) {
      if (!quiet) setError(errorText(e));
      throw e;
    } finally {
      setPending(null);
      setBusy(false);
    }
  };
  const commit = (v: unknown, optimistic = false) => write(v, optimistic).catch(() => {});

  const reset = async () => {
    setError("");
    setBusy(true);
    try {
      await resetSetting(def.key);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const aria = { "aria-labelledby": labelId, "aria-describedby": hint ? hintId : undefined };
  // Specials cover records and one array (`bash.patterns`), so look them up for any structured type.
  const Special = def.redacted ? undefined : SPECIAL[def.key];
  const note = Special ? SPECIAL_PROJECT_NOTE : PROJECT_NOTE;
  const why = project ? note : undefined;
  const wide = !def.redacted && (def.type === "array" || def.type === "record");

  let control;
  if (def.redacted) {
    control = <TextControl def={def} saved="" disabled={disabled} write={write} fail={setError} aria={aria} onClear={def.source === "default" ? undefined : reset} />;
  } else if (def.type === "boolean") {
    control = <button type="button" role="switch" className="switch" aria-checked={value === true} disabled={disabled} title={why} onClick={() => commit(value !== true, true)} {...aria} />;
  } else if (def.type === "enum") {
    const options = def.options ?? [];
    const seg = options.length <= 4 && options.reduce((n, o) => n + humanize(o).length, 0) <= 28;
    control = seg ? (
      <div className="seg" role="group" title={why} {...aria}>
        {options.map((o) => (
          <button key={o} type="button" aria-pressed={value === o} disabled={disabled} onClick={() => value !== o && commit(o, true)}>
            {humanize(o)}
          </button>
        ))}
      </div>
    ) : (
      <select className="select set-select" value={value == null ? "" : String(value)} disabled={disabled} title={why} onChange={(e) => commit(e.target.value, true)} {...aria}>
        {value == null && <option value="" disabled>Not set</option>}
        {options.map((o) => (
          <option key={o} value={o}>{humanize(o)}</option>
        ))}
      </select>
    );
  } else if (def.type === "number" || def.type === "string") {
    control = <TextControl def={def} saved={value == null ? "" : String(value)} disabled={disabled} write={write} fail={setError} aria={aria} />;
  } else {
    const fallback = def.type === "array" ? [] : {};
    // Writes go to the global layer, so edit what that layer holds: the resolved value drops folder-scoped entries.
    const base = def.globalValue !== undefined ? def.globalValue : def.source === "default" ? def.value : fallback;
    // Under a project override generic editors are read-only and show the effective value.
    const shown = pending ? pending.v : project ? def.value : base;
    control = (
      <div className="set-wide" role="group" title={why} {...aria}>
        {Special ? (
          <Special def={{ ...def, value: base }} disabled={busy} commit={(v) => write(v, false, true)} />
        ) : def.type === "array" && (shown == null || isStringList(shown)) ? (
          <StringListEditor value={shown ?? []} onChange={(next) => commit(next, true)} disabled={disabled} ariaLabel={label} />
        ) : (
          <JsonEditor value={shown ?? fallback} onCommit={(v) => commit(v)} expect={def.type === "array" ? "array" : "record"} disabled={disabled} ariaLabel={label} />
        )}
      </div>
    );
  }

  return (
    <div ref={rowRef} className={`set-row${wide ? " wide" : ""}${flash ? " set-flash" : ""}`} data-key={def.key}>
      <div className="set-text">
        <div className="set-label">
          <span id={labelId}>{label}</span>
          {def.source === "global" && (
            <>
              <span className="badge">Changed</span>
              <button type="button" className="icon-btn sm" aria-label={`Reset ${label} to default`} title="Reset to default" disabled={busy} onClick={reset}>
                <RotateCcw size={14} strokeWidth={1.75} />
              </button>
            </>
          )}
          {project && <span className="badge accent">Project override</span>}
        </div>
        {hint && <p id={hintId} className="set-hint">{hint}</p>}
        {project && <p className="set-hint">{note}</p>}
        <code className="set-key selectable truncate" title={def.key}>{def.key}</code>
      </div>
      <div className="set-control">
        {busy && <span className="spinner sm" aria-label="Saving" role="status" />}
        {control}
      </div>
      {error && <p className="set-error" role="alert">{error}</p>}
    </div>
  );
}

/** Number, string and credential input: commits on Enter or blur, Esc restores. */
function TextControl(props: {
  def: SettingDef;
  saved: string;
  disabled: boolean;
  write: (v: unknown) => Promise<void>;
  fail: (msg: string) => void;
  aria: { "aria-labelledby": string; "aria-describedby"?: string };
  onClear?: () => void;
}) {
  const { def, saved, disabled, write, fail, aria, onClear } = props;
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);
  const dirty = draft !== saved;
  // Disabling the focused input during the write blurs it; without this guard blur would write a second time.
  const inflight = useRef(false);

  const save = () => {
    if (!dirty || inflight.current) return;
    let v: unknown = draft;
    if (def.type === "number") {
      const n = Number(draft.trim());
      if (!draft.trim() || !Number.isFinite(n)) return fail("Enter a number.");
      v = n;
    } else if (def.redacted && def.type !== "string") {
      try {
        v = JSON.parse(draft);
      } catch {
        return fail(def.type === "record" ? 'Enter JSON, for example {"name": "value"}.' : "Enter a valid value.");
      }
    }
    // A credential field never shows what is stored, so clear the typed secret once it is written.
    inflight.current = true;
    write(v)
      .then(() => def.redacted && setDraft(""), () => {})
      .finally(() => (inflight.current = false));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") save();
    else if (e.key === "Escape" && dirty) {
      e.stopPropagation();
      setDraft(saved);
    }
  };

  return (
    <>
      <input
        className={`input sm ${def.type === "number" ? "set-num" : "set-text-input"}`}
        type={def.redacted ? "password" : def.type === "number" ? "number" : "text"}
        value={draft}
        placeholder={def.redacted && def.source !== "default" ? "Stored. Type to replace" : "Not set"}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        title={def.source === "project" ? PROJECT_NOTE : undefined}
        data-esc-owner={dirty || undefined}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onBlur={save}
        {...aria}
      />
      {onClear && (
        <button type="button" className="btn sm" disabled={disabled} onClick={onClear}>
          Clear
        </button>
      )}
    </>
  );
}

/** Editable list of strings shown as removable chips with an add field. */
export function StringListEditor({ value, onChange, placeholder = "Add and press Enter", disabled, ariaLabel }: { value: string[]; onChange: (next: string[]) => void; placeholder?: string; disabled?: boolean; ariaLabel: string }) {
  const [draft, setDraft] = useState("");

  const add = (raw: string) => {
    const next = [...value];
    for (const item of raw.split(/[\n,]/)) {
      const t = item.trim();
      if (t && !next.includes(t)) next.push(t);
    }
    setDraft("");
    if (next.length !== value.length) onChange(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add(draft);
    } else if (e.key === "Escape" && draft) {
      e.stopPropagation();
      setDraft("");
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/[\n,]/.test(text)) return;
    e.preventDefault();
    add(draft + text);
  };

  return (
    <div className="set-list" role="group" aria-label={ariaLabel}>
      {value.map((item) => (
        <span key={item} className="chip set-chip">
          <span className="truncate" title={item}>{item}</span>
          <button type="button" className="set-chip-x" aria-label={`Remove ${item}`} title={`Remove ${item}`} disabled={disabled} onClick={() => onChange(value.filter((x) => x !== item))}>
            <X size={14} strokeWidth={1.75} />
          </button>
        </span>
      ))}
      <input
        className="input sm set-list-input"
        value={draft}
        placeholder={placeholder}
        aria-label={`Add to ${ariaLabel}`}
        disabled={disabled}
        data-esc-owner={draft ? true : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => draft.trim() && add(draft)}
      />
    </div>
  );
}

/** JSON text area that commits only valid JSON; shows the parse error otherwise. */
export function JsonEditor({ value, onCommit, expect, disabled, ariaLabel }: { value: unknown; onCommit: (next: unknown) => void | Promise<void>; expect?: "array" | "record"; disabled?: boolean; ariaLabel: string }) {
  const saved = useMemo(() => JSON.stringify(value ?? null, null, 2), [value]);
  const [text, setText] = useState(saved);
  const [applying, setApplying] = useState(false);
  const [commitError, setCommitError] = useState("");
  useEffect(() => setText(saved), [saved]);
  const changed = text !== saved;
  const errId = useId();

  const parsed = useMemo((): { ok: true; v: unknown } | { ok: false; error: string } => {
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch (e) {
      return { ok: false, error: errorText(e) };
    }
    if (expect === "array" && !Array.isArray(v)) return { ok: false, error: "Expected a list" };
    if (expect === "record" && (v === null || typeof v !== "object" || Array.isArray(v))) return { ok: false, error: "Expected an object" };
    return { ok: true, v };
  }, [text, expect]);

  const apply = async () => {
    if (!parsed.ok) return;
    setCommitError("");
    setApplying(true);
    try {
      await onCommit(parsed.v);
    } catch (e) {
      setCommitError(errorText(e));
    } finally {
      setApplying(false);
    }
  };

  const message = changed && !parsed.ok ? parsed.error : commitError;

  return (
    <div className="set-json" data-esc-owner>
      <textarea
        className="textarea mono set-json-text"
        value={text}
        rows={Math.min(16, Math.max(3, text.split("\n").length))}
        spellCheck={false}
        aria-label={ariaLabel}
        aria-invalid={changed && !parsed.ok}
        aria-describedby={message ? errId : undefined}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          setCommitError("");
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.stopPropagation();
          setText(saved);
          setCommitError("");
        }}
      />
      <div className="set-json-bar">
        <button type="button" className="btn sm primary" disabled={!changed || !parsed.ok || disabled || applying} onClick={apply}>
          Apply
        </button>
        {applying && <span className="spinner sm" aria-label="Saving" role="status" />}
        {message && (
          <span id={errId} className="set-json-error" role="alert">
            {message}
          </span>
        )}
      </div>
    </div>
  );
}
