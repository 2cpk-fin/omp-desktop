import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { ChevronRight, CircleAlert, Folder, FolderOpen, FolderPlus, LogIn, Pencil, Plus, RefreshCw, Search, Settings, Snowflake } from "lucide-react";
import { store, useStore, type Session, type SessionInfo } from "../store";

type ProjectInfo = { path: string; name: string; sessions: number; modified: number };
type Loaded = { sessions?: SessionInfo[]; error?: string };

const OFFLINE = "omp is not running";
const FILTER_AT = 8;
const COLD_AFTER_MS = 60 * 60 * 1000;
const COLD = "Cold: nothing happened here for over an hour";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function timeAgo(ms: number) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  if (min < 1440) return `${Math.round(min / 60)}h`;
  return `${Math.round(min / 1440)}d`;
}

/** The mark for sessions that have an omp process: waiting for an answer, working, or finished out of sight. */
function liveMark(sessions: Session[]): ReactNode {
  if (sessions.some((x) => x.mark === "asking")) return <span className="dot warn" role="img" aria-label="Waiting for your answer" title="Waiting for your answer" />;
  if (sessions.some((x) => x.mark === "working")) return <span className="spinner sm" role="status" aria-label="Working" />;
  if (sessions.some((x) => x !== store.active)) return <span className="dot ok" role="img" aria-label="Finished" title="Finished" />;
  return null;
}

async function pickFolder() {
  const dir = await open({ directory: true, defaultPath: store.cwd || undefined });
  if (typeof dir === "string") await store.open(dir);
}

/** Up/Down/Home/End move focus between the rows marked `data-nav`. */
function moveFocus(e: KeyboardEvent<HTMLElement>) {
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-nav]:not(:disabled)")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
  if (next === undefined || !rows.length) return;
  e.preventDefault();
  rows[Math.max(0, Math.min(rows.length - 1, next))].focus();
}

function Rename({ initial, onDone }: { initial: string; onDone: (refocus: boolean) => void }) {
  const [name, setName] = useState(initial);
  const done = useRef(false);
  const save = async (refocus: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = name.trim();
    // omp rejects an empty name, so an empty field cancels.
    if (next && next !== initial) {
      try {
        await store.call({ type: "set_session_name", name: next });
        await Promise.all([store.refresh(), store.loadSessions()]);
      } catch (e) {
        store.toast("error", `set_session_name: ${errorText(e)}`);
      }
    }
    onDone(refocus);
  };
  return (
    <input
      className="input sm proj-rename"
      aria-label="Session name"
      value={name}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => void save(false)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          // Without this the same key press also clicks the row that takes focus back.
          e.preventDefault();
          void save(true);
        } else if (e.key === "Escape") {
          done.current = true;
          onDone(true);
        }
      }}
    />
  );
}

export function Projects() {
  const s = useStore();
  const [projects, setProjects] = useState<ProjectInfo[]>();
  const [listError, setListError] = useState("");
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState(false);
  // Ages and the cold mark move with the clock, not with omp.
  const [, setNow] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const loadProjects = () =>
    invoke<ProjectInfo[]>("list_projects").then(
      (list) => {
        setProjects(list);
        setListError("");
      },
      (e) => setListError(errorText(e)),
    );

  useEffect(() => void loadProjects(), [s.cwd, s.sessions]);
  // Another project's cached sessions go stale once omp moves to it and back, so
  // the other projects collapse and reload when opened again.
  useEffect(() => {
    setLoaded({});
    setToggled({});
  }, [s.cwd]);

  const loadSessions = (path: string) => {
    setLoaded((l) => ({ ...l, [path]: {} }));
    invoke<SessionInfo[]>("list_sessions", { cwd: path }).then(
      (sessions) => setLoaded((l) => ({ ...l, [path]: { sessions } })),
      (e) => setLoaded((l) => ({ ...l, [path]: { error: errorText(e) } })),
    );
  };

  const toggle = (path: string, isOpen: boolean, want = !isOpen) => {
    if (want === isOpen) return;
    setToggled((t) => ({ ...t, [path]: want }));
    if (want && path !== s.cwd && !loaded[path]?.sessions) loadSessions(path);
  };

  const all = projects ?? [];
  const list =
    s.cwd && !all.some((p) => p.path === s.cwd)
      ? [{ path: s.cwd, name: s.cwd.split("/").filter(Boolean).pop() ?? s.cwd, sessions: 0, modified: Date.now() }, ...all]
      : all;

  // The current session has no file entry until omp writes its first message.
  const current = s.state.sessionFile;
  const unsaved = s.connected && current && !s.sessions.some((x) => x.path === current);
  const currentSessions: SessionInfo[] = unsaved
    ? [{ path: current, id: s.state.sessionId ?? "", title: "", modified: Date.now() }, ...s.sessions]
    : s.sessions;

  const q = query.trim().toLowerCase();
  const hit = (text: string) => text.toLowerCase().includes(q);
  // shortcut: the filter only sees sessions of the current project and expanded ones; load all lists if users expect a global search.
  const rows = list.flatMap((p) => {
    const isCurrent = p.path === s.cwd;
    const state: Loaded = isCurrent ? { sessions: currentSessions } : (loaded[p.path] ?? {});
    const nameHit = !q || hit(p.name) || hit(p.path);
    const sessions = nameHit ? state.sessions : state.sessions?.filter((x) => hit(x.title || "New session"));
    if (!nameHit && !sessions?.length) return [];
    const isOpen = !nameHit || (toggled[p.path] ?? isCurrent);
    return [{ p, isCurrent, isOpen, state: { ...state, sessions } }];
  });
  const rowCount = list.length + rows.reduce((n, r) => n + (r.isOpen ? (r.state.sessions?.length ?? 0) : 0), 0);
  const showFilter = rowCount > FILTER_AT || !!query;

  const status = !s.cwd
    ? { dot: "", text: "No folder open" }
    : s.connected
      ? s.streaming
        ? { dot: "busy", text: "Working" }
        : { dot: "ok", text: "Connected" }
      : s.startError
        ? { dot: "bad", text: "Not running" }
        : { dot: "busy", text: "Starting omp" };

  return (
    <div className="proj">
      <div className="proj-head">
        <h2 className="proj-title">Projects</h2>
        <button
          className="icon-btn sm"
          aria-label="Open folder"
          title="Open folder"
          onClick={() => void pickFolder()}
        >
          <FolderPlus size={14} strokeWidth={1.75} />
        </button>
      </div>

      <div className="proj-actions">
        <button
          className="btn primary wide"
          disabled={!s.connected}
          title={s.connected ? "Start a new session in this project" : OFFLINE}
          onClick={() => void s.newSession()}
        >
          <Plus size={14} strokeWidth={1.75} />
          New session
        </button>
        {showFilter && (
          <label className="proj-filter">
            <Search size={14} strokeWidth={1.75} aria-hidden />
            <input
              className="proj-filter-input"
              type="search"
              placeholder="Filter projects and sessions"
              aria-label="Filter projects and sessions"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            />
          </label>
        )}
      </div>

      <div className="proj-list" onKeyDown={moveFocus}>
        {listError && (
          <div className="notice bad proj-notice selectable" role="alert">
            <CircleAlert size={14} strokeWidth={1.75} />
            <div className="grow">
              <p>Could not read saved projects: {listError}</p>
              <button className="link-btn" onClick={() => void loadProjects()}>
                Try again
              </button>
            </div>
          </div>
        )}
        {!projects && !listError && (
          <div className="proj-hint">
            <span className="spinner sm" aria-hidden />
            Loading projects
          </div>
        )}
        {projects && !list.length && (
          <div className="empty-state">
            <FolderOpen size={20} strokeWidth={1.75} />
            <p>No projects yet. Open a folder to start a session in it.</p>
            <button className="btn sm" onClick={() => void pickFolder()}>
              Open folder
            </button>
          </div>
        )}
        {projects && list.length > 0 && !rows.length && <p className="proj-hint">Nothing matches "{query.trim()}".</p>}

        <ul className="proj-tree">
          {rows.map(({ p, isCurrent, isOpen, state }) => (
            <li key={p.path}>
              <div className="proj-item row-wrap">
                <button
                  className={`row proj-row${isCurrent ? " current" : ""}`}
                  data-nav
                  aria-expanded={isOpen}
                  title={`${p.path}\n${p.sessions} saved session${p.sessions === 1 ? "" : "s"}`}
                  onClick={() => toggle(p.path, isOpen)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                      e.preventDefault();
                      toggle(p.path, isOpen, e.key === "ArrowRight");
                    }
                  }}
                >
                  <ChevronRight className="proj-chevron" size={14} strokeWidth={1.75} aria-hidden />
                  <Folder size={14} strokeWidth={1.75} aria-hidden />
                  <span className="truncate grow">{p.name}</span>
                  {(!isCurrent && liveMark(s.live.filter((x) => x.cwd === p.path))) || (
                    <span className="proj-meta num">{isCurrent ? "Open" : timeAgo(p.modified)}</span>
                  )}
                </button>
                {!isCurrent && (
                  <div className="row-actions">
                    <button
                      className="icon-btn sm"
                      aria-label={`Switch to ${p.name}`}
                      title={`Switch to ${p.name}`}
                      onClick={() => void s.open(p.path)}
                    >
                      <LogIn size={14} strokeWidth={1.75} />
                    </button>
                  </div>
                )}
              </div>

              {isOpen && (
                <ul className="proj-sessions">
                  {state.error && (
                    <li className="proj-hint bad selectable">
                      <span className="truncate grow" title={state.error}>
                        {state.error}
                      </span>
                      <button className="icon-btn sm" aria-label="Retry" title="Retry" onClick={() => loadSessions(p.path)}>
                        <RefreshCw size={14} strokeWidth={1.75} />
                      </button>
                    </li>
                  )}
                  {!state.sessions && !state.error && (
                    <li className="proj-hint">
                      <span className="spinner sm" aria-hidden />
                      Loading sessions
                    </li>
                  )}
                  {state.sessions?.length === 0 && <li className="proj-hint">No saved sessions yet</li>}
                  {state.sessions?.map((x) => {
                    const isActive = isCurrent && x.path === current;
                    const title = (isActive && s.state.sessionName) || x.title || "New session";
                    const cold = Date.now() - x.modified > COLD_AFTER_MS;
                    if (isActive && renaming)
                      return (
                        <li key={x.path} className="proj-session-edit">
                          <Rename
                            initial={title}
                            onDone={(refocus) => {
                              setRenaming(false);
                              // The row remounts after this render, so focus it on the next frame.
                              if (refocus) requestAnimationFrame(() => document.querySelector<HTMLElement>(".proj-session[aria-current]")?.focus());
                            }}
                          />
                        </li>
                      );
                    return (
                      <li key={x.path} className="proj-item row-wrap">
                        <button
                          className="row proj-session"
                          data-nav
                          aria-current={isActive || undefined}
                          title={title}
                          onClick={() => void s.openSession(p.path, x.path)}
                        >
                          <span className="truncate grow">{title}</span>
                          {liveMark(s.live.filter((l) => l.state.sessionFile === x.path)) || (
                            <span className="proj-meta num" title={cold ? COLD : undefined}>
                              {cold && <Snowflake size={12} strokeWidth={1.75} aria-label="Cold" />}
                              {x.title ? timeAgo(x.modified) : "Unsaved"}
                            </span>
                          )}
                        </button>
                        {isActive && s.connected && (
                          <div className="row-actions">
                            <button className="icon-btn sm" aria-label="Rename session" title="Rename session" onClick={() => setRenaming(true)}>
                              <Pencil size={14} strokeWidth={1.75} />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="proj-foot">
        <button className="btn quiet sm" onClick={() => s.openSettings()}>
          <Settings size={14} strokeWidth={1.75} />
          Settings
        </button>
        <span className="proj-status" role="status" title={s.startError || status.text}>
          <span className={`dot ${status.dot}`} aria-hidden />
          <span className="truncate">{status.text}</span>
        </span>
      </div>
    </div>
  );
}
