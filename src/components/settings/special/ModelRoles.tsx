import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { store, useStore } from "../../../store";
import { errorText } from "../../../lib/ompCli";
import { useSettings } from "../../../settings/schema";
import type { SettingDef, SpecialEditorProps } from "../../../settings/types";

type Model = { provider: string; id: string; name?: string; thinking?: { efforts?: string[] } };
type Models = { list?: Model[]; error: string };
type Selector = { model: string; level: string };

/** Levels offered in the picker (`omp --thinking` minus the session-only ones). */
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Suffixes omp reads as a thinking level. */
const SUFFIXES = new Set([...LEVELS, "auto", "persistent", "inherit"]);
const LEVEL_SHAPED = new RegExp(`:(${[...SUFFIXES].join("|")})(:|$)`);

/**
 * `provider/model-id[:level]` -> parts, or null for anything else (role aliases, lists, extra suffixes), which the UI keeps verbatim.
 * A known model id that itself ends in a level-shaped `:x` stays whole, as omp does.
 */
export function parseSelector(sel: string, known: ReadonlySet<string>): Selector | null {
  if (!/^[^\s/@:,]+\/[^\s,]+$/.test(sel)) return null;
  if (known.has(sel)) return { model: sel, level: "" };
  const i = sel.lastIndexOf(":");
  const level = i > 0 && SUFFIXES.has(sel.slice(i + 1)) ? sel.slice(i + 1) : "";
  const model = level ? sel.slice(0, i) : sel;
  // A second level-shaped suffix (`x:high:fast`) is a shape this editor cannot split safely.
  if (!known.has(model) && LEVEL_SHAPED.test(model)) return null;
  return { model, level };
}

export const buildSelector = ({ model, level }: Selector) => (level ? `${model}:${level}` : model);

const ROLES: [string, string][] = [
  ["default", "The model that answers you"],
  ["smol", "Quick, cheap jobs and the hand-off after planning"],
  ["slow", "Hard problems that need the strongest model"],
  ["plan", "Plan mode"],
  ["task", "Subagents the task tool launches"],
  ["advisor", "Reviews the agent's work as it goes; falls back to Slow"],
  ["commit", "Writing commit messages"],
  ["vision", "Reading images"],
  ["tiny", "Session titles and other tiny jobs"],
  ["memory", "Saving and recalling memories; falls back to Tiny"],
  ["judge", "Yes/no checks such as tool-call rules"],
  ["image", "Generating images"],
  ["web", "Web search"],
  ["speech", "Reading text aloud"],
  ["dictation", "Turning your voice into text"],
];
const PURPOSE = new Map(ROLES);

/** Bundled subagent kinds (omp://task-agent-discovery.md). */
const AGENT_KINDS = ["task", "sonic", "scout", "reviewer", "security-reviewer"];

const asRecord = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).filter(([, s]) => typeof s === "string")) as Record<string, string>
    : {};

/** The record a write starts from: the global layer when the project overrides the key, so project values are never copied into global. */
const baseRecord = (def: SettingDef) => asRecord(def.source === "project" ? def.globalValue : def.value);

function useModels(): Models {
  const { connected } = useStore();
  const [state, setState] = useState<Models>({ error: "" });
  useEffect(() => {
    if (!connected) return;
    let stale = false;
    setState({ error: "" });
    store.call<{ models: Model[] }>({ type: "get_available_models" }).then(
      (d) => !stale && setState({ list: d.models, error: "" }),
      (e: unknown) => !stale && setState({ error: errorText(e) }),
    );
    return () => {
      stale = true;
    };
  }, [connected]);
  return connected ? state : { error: "omp is not running" };
}

/** Commit with busy and error state shared by every row of one editor. */
function useCommit(commit: SpecialEditorProps["commit"]) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const save = async (next: Record<string, string>) => {
    setBusy(true);
    setError("");
    try {
      await commit(next);
    } catch (e) {
      setError(`Could not save: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save };
}

/** Free-text selector field: saves on Enter or blur when the text changed. */
function SelectorText({ value, label, disabled, onSave }: { value: string; label: string; disabled: boolean; onSave: (s: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => {
    const t = text.trim();
    if (t && t !== value) onSave(t);
    else setText(value);
  };
  return (
    <input
      className="input sm mono mrole-text"
      aria-label={label}
      placeholder="Not set"
      spellCheck={false}
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === "Enter" && save()}
    />
  );
}

const MAX_OPTIONS = 80;

/** Searchable model combobox over omp's model list. `value` is `provider/id` without the level. */
function ModelBox({ value, models, label, disabled, onPick }: { value: string; models: Models; label: string; disabled: boolean; onPick: (model: string) => void }) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  useEffect(() => setText(value), [value]);

  const query = text === value ? "" : text.trim().toLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const matches = (models.list ?? [])
    .filter((m) => {
      const hay = `${m.provider}/${m.id} ${m.name ?? ""}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    })
    .slice(0, MAX_OPTIONS);
  const typed = text.trim();
  // Models outside the chat list (web/…, image, local/…) can still be typed in.
  const custom = query && typed.includes("/") && !matches.some((m) => `${m.provider}/${m.id}` === typed) ? typed : "";
  const options = [...matches.map((m) => ({ sel: `${m.provider}/${m.id}`, name: m.name })), ...(custom ? [{ sel: custom, name: undefined }] : [])];
  const optId = (i: number) => `${listId}-${i}`;

  useEffect(() => {
    if (open) document.getElementById(optId(active))?.scrollIntoView({ block: "nearest" });
  });

  const close = () => {
    setOpen(false);
    setText(value);
  };
  const pick = (sel: string) => {
    setOpen(false);
    if (sel === value) setText(value);
    else onPick(sel);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const d = e.key === "ArrowDown" ? 1 : -1;
      if (!open) setOpen(true);
      else setActive((a) => Math.max(0, Math.min(options.length - 1, a + d)));
    } else if (e.key === "Enter" && open && options[active]) pick(options[active].sel);
    else if (e.key === "Escape" && open) close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="mrole-box" data-esc-owner={open || undefined}>
      <input
        className="input sm mono"
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && options[active] ? optId(active) : undefined}
        placeholder="Not set"
        spellCheck={false}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onBlur={close}
        onKeyDown={onKey}
      />
      {open && (
        <div className="popover mrole-pop">
          {!models.list ? (
            <div className="sp-state">
              <span className="spinner sm" aria-hidden /> Loading models
            </div>
          ) : options.length === 0 ? (
            <div className="sp-state">No model matches. Type a full provider/model-id to use one that is not listed.</div>
          ) : null}
          <div className="mrole-list" role="listbox" id={listId} aria-label="Models">
            {options.map((o, i) => (
              <div
                key={o.sel}
                id={optId(i)}
                role="option"
                aria-selected={i === active}
                className="menu-item mrole-opt"
                title={o.sel}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setActive(i)}
                onClick={() => pick(o.sel)}
              >
                {o.name ? <span className="truncate">{o.name}</span> : <span className="truncate">Use this selector</span>}
                <span className="mono muted truncate">{o.sel}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Model + thinking level for one selector; falls back to a plain text field when the list is unavailable or the shape is unknown. */
function SelectorControl({ name, selector, models, known, disabled, onSave }: {
  name: string;
  selector: string | undefined;
  models: Models;
  known: ReadonlySet<string>;
  disabled: boolean;
  onSave: (selector: string) => void;
}) {
  const parsed = selector === undefined ? { model: "", level: "" } : parseSelector(selector, known);
  if (models.error || !parsed) return <SelectorText value={selector ?? ""} label={`Model for ${name}`} disabled={disabled} onSave={onSave} />;
  const efforts = models.list?.find((m) => `${m.provider}/${m.id}` === parsed.model)?.thinking?.efforts;
  const levels = efforts ? ["off", ...efforts.filter((l) => l !== "off")] : LEVELS;
  if (parsed.level && !levels.includes(parsed.level)) levels.push(parsed.level);
  return (
    <>
      <ModelBox value={parsed.model} models={models} label={`Model for ${name}`} disabled={disabled} onPick={(model) => onSave(buildSelector({ model, level: parsed.level }))} />
      <select
        className="select mrole-level"
        aria-label={`Thinking level for ${name}`}
        value={parsed.level}
        disabled={disabled || !parsed.model}
        title={parsed.model ? undefined : "Pick a model first"}
        onChange={(e) => onSave(buildSelector({ model: parsed.model, level: e.target.value }))}
      >
        <option value="">Model default</option>
        {levels.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </select>
    </>
  );
}

function ListError({ models }: { models: Models }) {
  if (!models.error) return null;
  return (
    <p className="notice warn mrole-msg">
      Could not load the model list ({models.error}). Type each model as provider/model-id, with an optional :level such as :high.
    </p>
  );
}

/** `modelRoles`: which model each role (default, smol, slow, plan, task, ...) uses. */
export function ModelRolesEditor({ def, disabled, commit }: SpecialEditorProps) {
  const models = useModels();
  const { busy, error, save } = useCommit(commit);
  const storage = useSettings().get("modelRoleStorage")?.value;
  const value = asRecord(def.value);
  const base = baseRecord(def);
  const known = new Set((models.list ?? []).map((m) => `${m.provider}/${m.id}`));
  const names = [...ROLES.map(([r]) => r), ...Object.keys(value).filter((r) => !PURPOSE.has(r))];
  const off = disabled || busy;

  const set = (role: string, sel: string | undefined) => {
    const next = { ...base };
    if (sel === undefined) delete next[role];
    else next[role] = sel;
    void save(next);
  };

  return (
    <div className="mrole">
      <ListError models={models} />
      <div className="mrole-rows">
        {names.map((role) => (
          <div key={role} className="mrole-row">
            <div className="mrole-name">
              <span className="set-label">{role[0].toUpperCase() + role.slice(1)}</span>
              <span className="set-hint">{PURPOSE.get(role) ?? `Custom role, used as @${role}`}</span>
            </div>
            <div className="mrole-ctl">
              <SelectorControl name={role} selector={value[role]} models={models} known={known} disabled={off} onSave={(s) => set(role, s)} />
              {role in value ? (
                <button className="btn sm quiet" disabled={off} onClick={() => set(role, undefined)}>
                  Clear
                </button>
              ) : (
                <span className="mrole-clear-gap" aria-hidden />
              )}
            </div>
          </div>
        ))}
      </div>
      {error && <p className="mrole-error" role="alert">{error}</p>}
      <p className="set-hint">
        Changes apply to new sessions and new subagents. Saved to your global config.
        {storage === "project" && " Role storage is set to project, so omp's own model picker saves roles to this project's .omp/config.yml instead."}
        {def.source === "project" && " This project's .omp/config.yml sets some roles; those win over changes here."}
      </p>
    </div>
  );
}

/** `task.agentModelOverrides`: a model per subagent kind. */
export function AgentModelsEditor({ def, disabled, commit }: SpecialEditorProps) {
  const models = useModels();
  const { busy, error, save } = useCommit(commit);
  const [kind, setKind] = useState("");
  const [kindError, setKindError] = useState("");
  const listId = useId();
  const value = asRecord(def.value);
  const base = baseRecord(def);
  const known = new Set((models.list ?? []).map((m) => `${m.provider}/${m.id}`));
  const off = disabled || busy;

  const set = (k: string, sel: string | undefined) => {
    const next = { ...base };
    if (sel === undefined) delete next[k];
    else next[k] = sel;
    void save(next);
  };
  const add = (sel: string) => {
    const k = kind.trim();
    if (!k) return setKindError("Name the subagent kind first.");
    if (k in value) return setKindError(`${k} already has an override.`);
    setKindError("");
    setKind("");
    set(k, sel);
  };

  return (
    <div className="mrole">
      <ListError models={models} />
      <div className="mrole-rows">
        {Object.entries(value).map(([k, sel]) => (
          <div key={k} className="mrole-row">
            <div className="mrole-name">
              <span className="set-label mono truncate" title={k}>
                {k}
              </span>
            </div>
            <div className="mrole-ctl">
              <SelectorControl name={k} selector={sel} models={models} known={known} disabled={off} onSave={(s) => set(k, s)} />
              <button className="icon-btn" aria-label={`Remove override for ${k}`} title="Remove override" disabled={off} onClick={() => set(k, undefined)}>
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        ))}
        <div className="mrole-row">
          <div className="mrole-name">
            <input
              className="input sm mono"
              aria-label="Subagent kind"
              aria-invalid={!!kindError}
              placeholder="Add override: subagent kind"
              list={listId}
              spellCheck={false}
              value={kind}
              disabled={off}
              onChange={(e) => {
                setKind(e.target.value);
                setKindError("");
              }}
            />
            <datalist id={listId}>
              {AGENT_KINDS.filter((k) => !(k in value)).map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
          </div>
          <div className="mrole-ctl">
            {/* Remounted after each add so the model field starts empty. */}
            <SelectorControl key={Object.keys(value).length} name="the new override" selector={undefined} models={models} known={known} disabled={off} onSave={add} />
            <span className="mrole-clear-gap" aria-hidden />
          </div>
          {kindError && <p className="mrole-error" role="alert">{kindError}</p>}
        </div>
      </div>
      {error && <p className="mrole-error" role="alert">{error}</p>}
      <p className="set-hint">Changes apply to new subagent launches. A value can also name a role, such as @smol.</p>
    </div>
  );
}
