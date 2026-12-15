import { memo, useDeferredValue, useEffect, useMemo, useState } from "react";
import { RotateCw, Search, X } from "lucide-react";
import { store, useStore } from "../../store";
import { grouped, hintFor, labelFor, settings, useSettings } from "../../settings/schema";
import { TABS, tabOf } from "../../settings/curation";
import type { SettingDef } from "../../settings/types";
import { SettingRow } from "./SettingRow";
import { tabSectionId } from "./sections";

// Rows get stable def objects per snapshot, so typing in the filter skips rows whose def did not change.
const Row = memo(SettingRow);

type Hay = { label: string; key: string; all: string };
const hayCache = new WeakMap<SettingDef, Hay>();
function hay(def: SettingDef): Hay {
  let h = hayCache.get(def);
  if (!h) {
    const label = labelFor(def).toLowerCase();
    const key = def.key.toLowerCase();
    h = { label, key, all: [label, key, hintFor(def).toLowerCase(), ...(def.options ?? []).map((o) => o.toLowerCase())].join("\n") };
    hayCache.set(def, h);
  }
  return h;
}

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);
const every = (text: string, ws: string[]) => ws.every((w) => text.includes(w));

/** -1 when the def does not match; else 0 label, 1 key, 2 description or options. */
function rank(def: SettingDef, ws: string[]): number {
  const h = hay(def);
  if (!every(h.all, ws)) return -1;
  return every(h.label, ws) ? 0 : every(h.key, ws) ? 1 : 2;
}

function LoadState({ s }: { s: typeof settings }) {
  if (s.error && !s.defs)
    return (
      <div className="notice bad" role="alert">
        <div className="grow">
          <div>Could not read omp settings. {s.error}</div>
        </div>
        <button className="btn sm" disabled={s.loading} onClick={() => void s.load(store.cwd)}>
          <RotateCw size={14} strokeWidth={1.75} aria-hidden /> Retry
        </button>
      </div>
    );
  return (
    <div className="sp-state" role="status">
      <span className="spinner" aria-hidden /> Reading omp settings
    </div>
  );
}

/** Every setting of one omp tab, in its curated groups. */
export function OmpSettingsTab({ tab }: { tab: string }) {
  const s = useSettings();
  const { page } = useStore();
  const cur = tabOf(tab);
  const [query, setQuery] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [termOpen, setTermOpen] = useState(false);
  const q = useDeferredValue(query);

  const tabDefs = useMemo(() => s.defs?.filter((d) => d.tab === tab) ?? [], [s.defs, tab]);
  const changed = useMemo(() => tabDefs.filter((d) => d.source !== "default").length, [tabDefs]);
  const shown = useMemo(() => {
    const ws = words(q);
    return tabDefs.filter((d) => (!changedOnly || d.source !== "default") && (!ws.length || rank(d, ws) >= 0));
  }, [tabDefs, q, changedOnly]);
  const groups = useMemo(() => grouped(tab, shown), [tab, shown]);
  const main = groups.filter((g) => !g.group.terminalOnly);
  const term = groups.filter((g) => g.group.terminalOnly);
  const termCount = term.reduce((n, g) => n + g.defs.length, 0);
  const filtering = q.trim() !== "" || changedOnly;

  // A filter hit inside the terminal-only block opens it.
  const termHit = q.trim() !== "" && termCount > 0;
  useEffect(() => {
    if (termHit) setTermOpen(true);
  }, [termHit]);

  // A deep link to a key in this tab must find its row present.
  const arg = page?.arg;
  useEffect(() => {
    const def = arg ? tabDefs.find((d) => d.key === arg) : undefined;
    if (!def) return;
    setQuery("");
    setChangedOnly(false);
    if (grouped(tab, [def])[0]?.group.terminalOnly) setTermOpen(true);
  }, [arg, tabDefs, tab]);

  const gid = (id: string) => `tabv-${tab}-${id}`;
  const clear = () => {
    setQuery("");
    setChangedOnly(false);
  };

  let body;
  if (!s.defs) body = <LoadState s={s} />;
  else if (!tabDefs.length) body = <div className="empty-state">omp has no settings in this tab.</div>;
  else if (!shown.length)
    body = (
      <div className="empty-state">
        <div>{q.trim() ? <>No setting here matches “{q.trim()}”{changedOnly ? " among the changed ones" : ""}.</> : "No setting in this tab is changed from its default."}</div>
        <button className="btn sm" onClick={clear}>
          Clear filter
        </button>
      </div>
    );
  else
    body = (
      <>
        {main.length > 4 && (
          <nav className="tabv-jump" aria-label="Groups in this tab">
            {main.map(({ group }) => (
              <button key={group.id} className="btn sm quiet" onClick={() => document.getElementById(gid(group.id))?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" })}>
                {group.title}
              </button>
            ))}
          </nav>
        )}
        {main.map(({ group, defs }) => (
          <section key={group.id} id={gid(group.id)} className="sp-group tabv-group" aria-labelledby={`${gid(group.id)}-t`}>
            <div className="sp-group-head">
              <h3 className="sp-group-title" id={`${gid(group.id)}-t`}>
                {group.title}
              </h3>
              {group.blurb && <p className="sp-group-blurb">{group.blurb}</p>}
            </div>
            <div className="sp-rows">
              {defs.map((d) => (
                <Row key={d.key} def={d} />
              ))}
            </div>
          </section>
        ))}
        {termCount > 0 && (
          <details className="tabv-term" open={termOpen} onToggle={(e) => setTermOpen(e.currentTarget.open)}>
            <summary className="tabv-term-summary">Terminal-only settings ({termCount})</summary>
            <p className="sp-group-blurb tabv-term-note">These change how omp looks and behaves in a terminal. They do nothing in this app.</p>
            {term.map(({ group, defs }) => (
              <section key={group.id} className="sp-group" aria-label={group.title}>
                <div className="sp-group-head">
                  <h3 className="sp-group-title">{group.title}</h3>
                  {group.blurb && <p className="sp-group-blurb">{group.blurb}</p>}
                </div>
                <div className="sp-rows">
                  {defs.map((d) => (
                    <Row key={d.key} def={d} />
                  ))}
                </div>
              </section>
            ))}
          </details>
        )}
      </>
    );

  return (
    <div className="sp-section">
      <div className="sp-head">
        <h2 className="sp-title">{cur?.title ?? tab}</h2>
        {cur?.blurb && <p className="sp-blurb">{cur.blurb}</p>}
        <p className="tabv-scope">These are omp's own settings. Changes are saved to the global config.yml and apply to omp in the terminal too.</p>
      </div>
      {s.defs && tabDefs.length > 0 && (
        <div className="sp-toolbar">
          <label className="tabv-filter">
            <Search size={14} strokeWidth={1.75} aria-hidden />
            <input
              className="input sm grow"
              type="search"
              value={query}
              placeholder="Filter this tab"
              aria-label={`Filter ${cur?.title ?? tab} settings`}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
          </label>
          <button className="chip tabv-chip" aria-pressed={changedOnly} disabled={!changed && !changedOnly} title={changed ? undefined : "Nothing in this tab is changed from its default"} onClick={() => setChangedOnly((v) => !v)}>
            Changed only <span className="badge">{changed}</span>
          </button>
          {filtering && (
            <button className="btn sm quiet" onClick={clear}>
              <X size={14} strokeWidth={1.75} aria-hidden /> Clear
            </button>
          )}
        </div>
      )}
      {body}
    </div>
  );
}

const SEARCH_CAP = 60;

/** Settings from every tab that match the query, for the page's search box. */
export function SettingsSearch({ query }: { query: string }) {
  const s = useSettings();
  const q = useDeferredValue(query.trim());

  const { groups, total } = useMemo(() => {
    const ws = words(q);
    if (!s.defs || !ws.length) return { groups: [], total: 0 };
    const order = new Map(TABS.map((t, i) => [t.tab, i]));
    const hits = s.defs
      .map((def) => ({ def, r: rank(def, ws) }))
      .filter((h) => h.r >= 0)
      .sort((a, b) => a.r - b.r || (order.get(a.def.tab) ?? 99) - (order.get(b.def.tab) ?? 99));
    const byTab = new Map<string, SettingDef[]>();
    for (const { def } of hits.slice(0, SEARCH_CAP)) {
      const list = byTab.get(def.tab);
      if (list) list.push(def);
      else byTab.set(def.tab, [def]);
    }
    return { groups: [...byTab], total: hits.length };
  }, [s.defs, q]);

  if (!s.defs)
    return (
      <div className="sp-section">
        <LoadState s={s} />
      </div>
    );

  return (
    <div className="sp-section">
      <div className="sp-head">
        <h2 className="sp-title">Search</h2>
        <p className="sp-blurb" role="status">
          {total ? `${total} ${total === 1 ? "setting matches" : "settings match"} “${q}”.` : ""}
        </p>
      </div>
      {!total ? (
        <div className="empty-state">
          <div>No setting matches “{q}”.</div>
          <div>Try the key name, like compaction.enabled.</div>
        </div>
      ) : (
        <>
          {groups.map(([tab, defs]) => {
            const title = tabOf(tab)?.title ?? tab;
            return (
              <section key={tab} className="sp-group" aria-label={title}>
                <div className="sp-group-head">
                  <h3 className="sp-group-title">{title}</h3>
                  <button className="btn sm quiet" onClick={() => store.openSettings(tabSectionId(tab), defs[0].key)}>
                    Open {title}
                  </button>
                </div>
                <div className="sp-rows">
                  {defs.map((d) => (
                    <Row key={d.key} def={d} />
                  ))}
                </div>
              </section>
            );
          })}
          {total > SEARCH_CAP && <p className="muted tabv-more">{total - SEARCH_CAP} more match. Add a word to narrow the search.</p>}
        </>
      )}
    </div>
  );
}
