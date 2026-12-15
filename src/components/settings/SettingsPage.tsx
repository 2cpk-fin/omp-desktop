// The settings page frame: section nav with search on the left, one scrolling content area on the right.
import { Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { store, useStore } from "../../store";
import { mod } from "../../lib/platform";
import { SettingsSearch } from "./OmpSettingsTab";
import { SECTION_GROUPS, findSection } from "./sections";

const ALL_SECTIONS = SECTION_GROUPS.flatMap((g) => g.sections);
const NARROW_PX = 640;

export function SettingsPage() {
  const s = useStore();
  const id = s.page?.section ?? "general";
  const section = findSection(id) ?? findSection("general");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [narrow, setNarrow] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const queryRef = useRef(query);
  queryRef.current = query;

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 150);
    return () => clearTimeout(t);
  }, [query]);

  // A ResizeObserver, not a container query: `container-type` would become the containing block of the sections' position: fixed popovers.
  useLayoutEffect(() => {
    const el = frameRef.current!;
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < NARROW_PX));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    focusRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [section?.id]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (mod(e) && !e.altKey && !e.shiftKey && e.code === "KeyF") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (store.pendingLeave) {
        e.preventDefault();
        store.confirmLeave(false);
        return;
      }
      const t = e.target instanceof Element ? e.target : null;
      // shortcut: a focused <select> always counts as open (the DOM cannot tell), so Esc there never closes the page.
      if (t?.closest("textarea, select, [data-esc-owner]")) return;
      e.preventDefault();
      if (queryRef.current) setQuery("");
      else store.closeSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const open = (sid: string) => {
    setQuery("");
    s.openSettings(sid);
  };

  const onNavKey = (e: KeyboardEvent<HTMLElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-nav-item]")];
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next].focus();
  };

  const q = query.trim().toLowerCase();
  const matches = q ? ALL_SECTIONS.filter((x) => x.label.toLowerCase().includes(q)) : [];

  const searchField = (
    <div className="sp-search">
      <Search size={14} strokeWidth={1.75} aria-hidden className="sp-search-icon" />
      <input
        ref={searchRef}
        className="input sm sp-search-input"
        type="search"
        placeholder="Search settings"
        aria-label="Search settings"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {query && (
        <button type="button" className="icon-btn sm sp-search-clear" aria-label="Clear search" title="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus(); }}>
          <X size={14} strokeWidth={1.75} aria-hidden />
        </button>
      )}
    </div>
  );
  const closeBtn = (
    <button type="button" className="icon-btn" aria-label="Close settings" title="Close settings" onClick={() => s.closeSettings()}>
      <X size={16} strokeWidth={1.75} aria-hidden />
    </button>
  );

  return (
    <div ref={frameRef} className={narrow ? "sp-frame narrow" : "sp-frame"}>
      {narrow ? (
        <div className="sp-bar">
          {searchField}
          <select className="select sp-bar-select" aria-label="Section" value={section?.id} onChange={(e) => open(e.target.value)}>
            {SECTION_GROUPS.map((g) => (
              <optgroup key={g.title} label={g.title}>
                {g.sections.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </optgroup>
            ))}
          </select>
          {closeBtn}
        </div>
      ) : (
        <nav className="sp-nav" aria-label="Settings sections" onKeyDown={onNavKey}>
          <div className="sp-nav-top">
            {searchField}
            {closeBtn}
          </div>
          <div className="sp-nav-list">
            {SECTION_GROUPS.map((g) => (
              <div key={g.title} className="sp-nav-group" role="group" aria-labelledby={`sp-nav-${g.title}`}>
                <div id={`sp-nav-${g.title}`} className="section-label">{g.title}</div>
                {g.sections.map((x) => (
                  <button key={x.id} type="button" data-nav-item className="row sp-nav-item" aria-current={!q && x.id === section?.id ? "page" : undefined} onClick={() => open(x.id)}>
                    {x.icon}
                    <span className="truncate">{x.label}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </nav>
      )}
      <div ref={mainRef} className="sp-main">
        {s.pendingLeave && (
          <div className="sp-leave" role="alertdialog" aria-labelledby="sp-leave-text">
            <span id="sp-leave-text" className="grow">You have unsaved changes. Discard them?</span>
            <button type="button" className="btn sm" autoFocus onClick={() => s.confirmLeave(false)}>Keep editing</button>
            <button type="button" className="btn sm danger" onClick={() => s.confirmLeave(true)}>Discard</button>
          </div>
        )}
        <div ref={focusRef} tabIndex={-1} className="sp-focus" aria-label="Settings">
          {q && (
            <div className="sp-results">
              {matches.length > 0 && (
                <div className="sp-section">
                  <div className="sp-group">
                    <div className="sp-group-head"><h3 className="sp-group-title">Sections</h3></div>
                    <div className="sp-rows">
                      {matches.map((x) => (
                        <button key={x.id} type="button" className="sp-match" onClick={() => open(x.id)}>
                          {x.icon}
                          <span className="truncate">{x.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              <SettingsSearch query={debounced} />
            </div>
          )}
          {/* Hidden, not unmounted, while searching so a dirty editor keeps its edits. */}
          <div key={section?.id} hidden={!!q}>{section?.render()}</div>
        </div>
      </div>
    </div>
  );
}
