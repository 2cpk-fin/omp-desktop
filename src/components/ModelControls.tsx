import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Brain, Check, ChevronDown, Search, Zap } from "lucide-react";
import { store, useStore } from "../store";
import type { ModelRow } from "../types";

type PickerRow = ModelRow & { overContext?: boolean };
type Picker = { rows: PickerRow[]; recent: number; total: number };

const LIMIT = 60;
const OFFLINE = "omp is not running";

/** Open state for a popover that opens upward from its trigger and stays inside the window. */
function usePopover() {
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const t = trigger.current?.getBoundingClientRect();
      const p = pop.current;
      if (!t || !p) return;
      p.style.bottom = `${innerHeight - t.top + 6}px`;
      p.style.maxHeight = `${Math.min(480, t.top - 14)}px`;
      p.style.left = `${Math.max(8, Math.min(t.left, innerWidth - p.offsetWidth - 8))}px`;
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return { trigger, pop, open, setOpen, close };
}

function ModelPicker({ popRef, onClose }: { popRef: RefObject<HTMLDivElement | null>; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [data, setData] = useState<Picker | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pick, setPick] = useState(0);
  const listId = useId();
  const rows = data?.rows ?? [];

  useEffect(() => {
    let stale = false;
    setLoading(true);
    const t = setTimeout(() => {
      store
        .call<Picker>({ type: "get_model_picker", query, limit: LIMIT })
        .then((d) => {
          if (stale) return;
          setData(d);
          setError("");
          setPick(0);
        })
        .catch((e: unknown) => !stale && setError(e instanceof Error ? e.message : String(e)))
        .finally(() => !stale && setLoading(false));
    }, 80);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query]);

  useEffect(() => document.getElementById(`${listId}-${pick}`)?.scrollIntoView({ block: "nearest" }), [pick, listId]);

  const choose = (row: ModelRow) => {
    onClose();
    void store.active.setModel(row);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") setPick((p) => Math.min(p + 1, rows.length - 1));
    else if (e.key === "ArrowUp") setPick((p) => Math.max(p - 1, 0));
    else if (e.key === "Enter" && rows[pick]) choose(rows[pick]);
    else if (e.key === "Escape" || e.key === "Tab") onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const noProviders = !query.trim() && data?.total === 0;
  const recent = query.trim() ? 0 : (data?.recent ?? 0);

  return (
    <div ref={popRef} className="popover model-pop model-picker" role="dialog" aria-label="Choose a model">
      <div className="model-search">
        <Search size={14} strokeWidth={1.75} aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-label="Search models"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={rows[pick] ? `${listId}-${pick}` : undefined}
          placeholder="Search models, provider/ to filter, @role for roles"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
        />
        {loading && <span className="spinner sm" role="img" aria-label="Loading models" />}
      </div>
      {error ? (
        <div className="notice bad model-state selectable">Could not load models: {error}</div>
      ) : noProviders ? (
        <div className="empty-state">
          No models are available. Log in to a provider to use one.
          <button
            className="btn sm"
            onClick={() => {
              onClose();
              store.openSettings("accounts");
            }}
          >
            Open settings
          </button>
        </div>
      ) : !data ? (
        <div className="empty-state">Loading models</div>
      ) : rows.length === 0 ? (
        <div className="empty-state">No models match "{query}". Try a provider name or a shorter query.</div>
      ) : (
        <div className="model-list" role="listbox" id={listId} aria-label="Models">
          {(recent > 0 && recent < rows.length
            ? [{ label: "Recent", from: 0, to: recent }, { label: "All models", from: recent, to: rows.length }]
            : [{ label: recent > 0 ? "Recent" : "", from: 0, to: rows.length }]
          ).map((g) => (
            <div key={g.label} className="model-section" role="group" aria-label={g.label || "Models"}>
              {g.label && (
                <div className="model-group" aria-hidden>
                  {g.label}
                </div>
              )}
              {rows.slice(g.from, g.to).map((r, k) => {
                const i = g.from + k;
                return (
                  <button
                    key={`${i}:${r.role ?? ""}:${r.provider}/${r.id}`}
                    id={`${listId}-${i}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === pick}
                    className="row model-row"
                    title={`${r.provider}/${r.id}`}
                    onMouseMove={() => setPick(i)}
                    onClick={() => choose(r)}
                  >
                    <span className="model-row-text">
                      <span className="model-row-name truncate">{r.name ?? r.id}</span>
                      <span className="model-row-provider truncate">{r.provider}</span>
                    </span>
                    <span className="model-row-badges">
                      {r.role && <span className="badge accent">@{r.role}</span>}
                      {r.roles?.map((x) => (
                        <span key={x.role} className="badge">
                          {x.label}
                        </span>
                      ))}
                      {r.overContext && (
                        <span className="badge warn" title="This session's context is larger than this model's window">
                          Context too large
                        </span>
                      )}
                    </span>
                    <span className="model-row-check">{r.current && <Check size={14} strokeWidth={1.75} aria-label="Current model" />}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {data && rows.length > 0 && rows.length < data.total && (
        <div className="model-foot num">
          {rows.length} of {data.total} models. Type to narrow the list.
        </div>
      )}
    </div>
  );
}

function ThinkingMenu({ popRef, levels, current, onClose }: { popRef: RefObject<HTMLDivElement | null>; levels: string[]; current?: string; onClose: () => void }) {
  useEffect(() => {
    const items = popRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]");
    (popRef.current?.querySelector<HTMLButtonElement>("[aria-checked=true]") ?? items?.[0])?.focus();
  }, [popRef]);
  const onKey = (e: KeyboardEvent) => {
    const items = [...(popRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") items[(at + 1) % items.length]?.focus();
    else if (e.key === "ArrowUp") items[(at - 1 + items.length) % items.length]?.focus();
    else if (e.key === "Home") items[0]?.focus();
    else if (e.key === "End") items[items.length - 1]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div ref={popRef} className="popover menu model-pop model-think-menu" role="menu" aria-label="Thinking level" onKeyDown={onKey}>
      {levels.map((l) => (
        <button
          key={l}
          role="menuitemradio"
          aria-checked={l === current}
          className="menu-item"
          onClick={() => {
            onClose();
            void store.active.setThinking(l);
          }}
        >
          <span className="grow">{l}</span>
          {l === current && <Check size={14} strokeWidth={1.75} aria-hidden />}
        </button>
      ))}
    </div>
  );
}

export function ModelControls() {
  const s = useStore();
  const model = usePopover();
  const think = usePopover();
  const levels = s.state.thinkingLevels ?? [];
  const level = s.state.configuredThinkingLevel ?? s.state.thinkingLevel;
  const name = s.state.model ? (s.state.model.name ?? s.state.model.id) : "No model";
  const fast = !!s.state.fastModeEnabled;

  return (
    <div className="model-controls">
      <button
        ref={model.trigger}
        className="model-pill model-current"
        disabled={!s.connected}
        aria-haspopup="dialog"
        aria-expanded={model.open}
        aria-label={`Model: ${name}`}
        title={s.connected ? (s.state.model ? `${s.state.model.provider}/${s.state.model.id}` : "Choose a model") : OFFLINE}
        onClick={() => (model.open ? model.close() : model.setOpen(true))}
      >
        <span className="truncate">{name}</span>
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
      </button>
      {model.open && s.connected && (
        <>
          <div className="backdrop" onMouseDown={model.close} />
          <ModelPicker popRef={model.pop} onClose={model.close} />
        </>
      )}

      {levels.length > 0 && (
        <>
          <button
            ref={think.trigger}
            className="model-pill"
            disabled={!s.connected}
            aria-haspopup="menu"
            aria-expanded={think.open}
            aria-label={`Thinking level: ${level ?? "default"}`}
            title={s.connected ? "Thinking level" : OFFLINE}
            onClick={() => (think.open ? think.close() : think.setOpen(true))}
          >
            <Brain size={14} strokeWidth={1.75} aria-hidden />
            <span>{level ?? "default"}</span>
          </button>
          {think.open && s.connected && (
            <>
              <div className="backdrop" onMouseDown={think.close} />
              <ThinkingMenu popRef={think.pop} levels={levels} current={level} onClose={think.close} />
            </>
          )}
        </>
      )}

      <button
        className="icon-btn sm"
        disabled={!s.connected}
        aria-pressed={fast}
        aria-label="Fast mode"
        title={s.connected ? `Fast mode is ${fast ? "on" : "off"}: requests use the provider's priority tier for faster responses` : OFFLINE}
        onClick={() => void store.active.toggleFast()}
      >
        <Zap size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
}
