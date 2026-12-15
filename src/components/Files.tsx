import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { AlertCircle, AtSign, ChevronRight, File, FilePlus, Folder, FolderOpen, Plus, RefreshCw, Save, X } from "lucide-react";
import { store, useStore } from "../store";
import { MOD } from "../lib/platform";

type Entry = { name: string; path: string; dir: boolean };
/** A folder listing, or the error text when it failed. Missing key means loading. */
type Listing = Entry[] | string;
/** One open file. `saved` is the text on disk; undefined until the read succeeds. */
type Doc = { path: string; text: string; saved?: string; isNew: boolean; error: string };
type Row = { kind: "entry"; entry: Entry; depth: number } | { kind: "note"; key: string; depth: number; text: string; bad?: boolean };

const QUICK_FILES = [".env", ".env.example", "AGENTS.md", "README.md"];
const TREE = "files";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const isDirty = (d: Doc) => d.saved !== undefined && d.text !== d.saved;

function relative(path: string, cwd: string) {
  return path.startsWith(cwd + "/") ? path.slice(cwd.length + 1) : path;
}

export function Files() {
  const s = useStore();
  const cwd = s.cwd;
  const [dirs, setDirs] = useState<Record<string, Listing>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState("");
  const [docs, setDocs] = useState<Doc[]>([]);
  const [active, setActive] = useState(TREE);
  const [newPath, setNewPath] = useState("");
  const treeRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uid = useId();
  // Tab 0 is the tree; tab i is docs[i - 1].
  const tabKeys = [TREE, ...docs.map((d) => d.path)];
  const focusTab = (i: number) => requestAnimationFrame(() => document.getElementById(`${uid}-t${i}`)?.focus());

  const load = (path: string) =>
    invoke<Entry[]>("list_dir", { path }).then(
      (entries) => setDirs((d) => ({ ...d, [path]: entries })),
      (e) => setDirs((d) => ({ ...d, [path]: errorText(e) })),
    );

  const refresh = () => {
    if (!cwd) return;
    void load(cwd);
    expanded.forEach((p) => void load(p));
  };

  useEffect(() => {
    setDirs({});
    setExpanded(new Set());
    setCursor("");
    if (cwd) void load(cwd);
  }, [cwd]);

  const rows: Row[] = [];
  const walk = (path: string, depth: number) => {
    const listing = dirs[path];
    if (listing === undefined) rows.push({ kind: "note", key: `${path}:loading`, depth, text: "Loading…" });
    else if (typeof listing === "string") rows.push({ kind: "note", key: `${path}:error`, depth, text: listing, bad: true });
    else if (!listing.length) rows.push({ kind: "note", key: `${path}:empty`, depth, text: "Empty folder" });
    else
      for (const entry of listing) {
        rows.push({ kind: "entry", entry, depth });
        if (entry.dir && expanded.has(entry.path)) walk(entry.path, depth + 1);
      }
  };
  const root = cwd ? dirs[cwd] : undefined;
  if (Array.isArray(root)) walk(cwd, 0);
  const entries = rows.flatMap((r) => (r.kind === "entry" ? [r.entry] : []));
  const rootNames = new Set(Array.isArray(root) ? root.map((e) => e.name) : []);
  const focusable = cursor && entries.some((e) => e.path === cursor) ? cursor : entries[0]?.path;

  const toggle = (path: string, open = !expanded.has(path)) => {
    const next = new Set(expanded);
    if (open) {
      next.add(path);
      if (dirs[path] === undefined) void load(path);
    } else next.delete(path);
    setExpanded(next);
  };

  const openFile = (path: string) => {
    setActive(path);
    if (docs.some((d) => d.path === path)) return;
    setDocs((all) => [...all, { path, text: "", isNew: false, error: "" }]);
    invoke<string>("read_text", { path }).then(
      (text) => setDocs((all) => all.map((d) => (d.path === path ? { ...d, text, saved: text } : d))),
      (e) => {
        // A missing file opens empty and is created on save.
        const missing = errorText(e).includes("No such file");
        setDocs((all) => all.map((d) => (d.path === path ? { ...d, saved: missing ? "" : undefined, isNew: missing, error: missing ? "" : errorText(e) } : d)));
      },
    );
  };

  const save = async (doc: Doc) => {
    try {
      await invoke("write_text", { path: doc.path, content: doc.text });
      setDocs((all) => all.map((d) => (d.path === doc.path ? { ...d, saved: doc.text, isNew: false } : d)));
      if (doc.isNew) refresh();
    } catch (e) {
      store.toast("error", `Could not save ${relative(doc.path, cwd)}: ${errorText(e)}`);
    }
  };

  const close = async (doc: Doc) => {
    const name = relative(doc.path, cwd);
    if (isDirty(doc) && !(await ask(`${name} has unsaved changes. Close it and discard them?`, { title: "Unsaved changes", kind: "warning", okLabel: "Discard", cancelLabel: "Keep editing" }))) return;
    const at = docs.findIndex((d) => d.path === doc.path);
    const rest = docs.filter((d) => d.path !== doc.path);
    const next = active === doc.path ? (rest[Math.min(at, rest.length - 1)]?.path ?? TREE) : active;
    setDocs(rest);
    setActive(next);
    focusTab(next === TREE ? 0 : rest.findIndex((d) => d.path === next) + 1);
  };

  const onTabKey = (e: KeyboardEvent) => {
    const at = tabKeys.indexOf(active);
    const last = tabKeys.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      setActive(tabKeys[to]);
      focusTab(to);
    } else if ((e.key === "Delete" || e.key === "Backspace") && at > 0) {
      e.preventDefault();
      void close(docs[at - 1]);
    }
  };

  const focusRow = (path: string | undefined) => {
    if (!path) return;
    setCursor(path);
    treeRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.focus();
  };

  const onTreeKey = (e: KeyboardEvent) => {
    const at = entries.findIndex((x) => x.path === focusable);
    const cur = entries[at];
    if (!cur) return;
    const open = cur.dir && expanded.has(cur.path);
    const parent = cur.path.slice(0, cur.path.lastIndexOf("/"));
    const moves: Record<string, () => void> = {
      ArrowDown: () => focusRow(entries[at + 1]?.path),
      ArrowUp: () => focusRow(entries[at - 1]?.path),
      Home: () => focusRow(entries[0]?.path),
      End: () => focusRow(entries[entries.length - 1]?.path),
      ArrowRight: () => (cur.dir && !open ? toggle(cur.path, true) : open && entries[at + 1]?.path.startsWith(cur.path + "/") && focusRow(entries[at + 1].path)),
      ArrowLeft: () => (open ? toggle(cur.path, false) : parent !== cwd && focusRow(parent)),
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    move();
  };

  const submitPath = () => {
    const rel = newPath.trim().replace(/^(\.?\/)+/, "");
    if (!rel) return;
    openFile(`${cwd}/${rel}`);
    setNewPath("");
  };

  const startNewFile = () => {
    setActive(TREE);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const tree = !cwd ? (
    <div className="empty-state">Open a project to browse its files.</div>
  ) : root === undefined ? (
    <div className="empty-state">
      <span className="spinner" aria-hidden />
      Loading files…
    </div>
  ) : typeof root === "string" ? (
    <div className="files-pad">
      <div className="notice bad selectable" role="alert">
        <AlertCircle size={14} strokeWidth={1.75} />
        <div className="grow">
          <p>Could not list this folder: {root}</p>
          <button className="link-btn" onClick={refresh}>
            Try again
          </button>
        </div>
      </div>
    </div>
  ) : !root.length ? (
    <div className="empty-state">This folder is empty. Create a file with the field above.</div>
  ) : (
    <ul className="files-tree" role="tree" aria-label="Project files" ref={treeRef} onKeyDown={onTreeKey}>
      {rows.map((row) => {
        const guides = Array.from({ length: row.depth }, (_, i) => <span key={i} className="files-guide" aria-hidden />);
        if (row.kind === "note")
          return (
            <li key={row.key} role="none" className={`files-note ${row.bad ? "bad selectable" : "muted"}`} title={row.text}>
              {guides}
              <span className="files-twist" aria-hidden />
              <span className="truncate">{row.text}</span>
            </li>
          );
        const { entry, depth } = row;
        const open = entry.dir && expanded.has(entry.path);
        const rel = relative(entry.path, cwd);
        const Icon = entry.dir ? (open ? FolderOpen : Folder) : File;
        return (
          <li key={entry.path} role="none" className={`row row-wrap files-row ${active === entry.path ? "active" : ""}`}>
            <button
              className="files-node"
              role="treeitem"
              aria-level={depth + 1}
              aria-expanded={entry.dir ? open : undefined}
              aria-selected={active === entry.path}
              tabIndex={entry.path === focusable ? 0 : -1}
              data-path={entry.path}
              title={rel}
              onFocus={() => setCursor(entry.path)}
              onClick={() => (entry.dir ? toggle(entry.path) : openFile(entry.path))}
            >
              {guides}
              <span className="files-twist" aria-hidden>
                {entry.dir && <ChevronRight size={14} strokeWidth={1.75} className={open ? "files-chev open" : "files-chev"} />}
              </span>
              <Icon size={14} strokeWidth={1.75} className={entry.dir ? "files-icon dir" : "files-icon"} aria-hidden />
              <span className="truncate">{entry.name}</span>
            </button>
            <div className="row-actions">
              <button className="icon-btn sm" aria-label={`Add ${rel} to the message`} title="Add path to the message" onClick={() => store.appendComposer(rel)}>
                <AtSign size={14} strokeWidth={1.75} />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="files">
      <div className="pane-head files-head">
        <div className="tabs grow" role="tablist" aria-label="Files and open editors" onKeyDown={onTabKey}>
          <button
            id={`${uid}-t0`}
            className="tab"
            role="tab"
            aria-selected={active === TREE}
            aria-controls={`${uid}-p0`}
            tabIndex={active === TREE ? 0 : -1}
            onClick={() => setActive(TREE)}
          >
            Files
          </button>
          {docs.map((d, i) => {
            const rel = relative(d.path, cwd);
            const dirty = isDirty(d);
            return (
              <button
                key={d.path}
                id={`${uid}-t${i + 1}`}
                className={`tab files-tab ${dirty ? "dirty" : ""}`}
                role="tab"
                aria-selected={active === d.path}
                aria-controls={`${uid}-p${i + 1}`}
                aria-label={`${rel}${dirty ? ", unsaved" : ""}`}
                aria-keyshortcuts="Delete"
                tabIndex={active === d.path ? 0 : -1}
                title={`${rel}${dirty ? " (unsaved)" : ""}. Delete closes the tab.`}
                onClick={() => setActive(d.path)}
              >
                <span className="truncate">{baseName(d.path)}</span>
                {/* Mouse target only; keyboard users close the focused tab with Delete. */}
                <span
                  className="files-close"
                  aria-hidden
                  title="Close"
                  onClick={(e) => {
                    e.stopPropagation();
                    void close(d);
                  }}
                >
                  <span className="dot files-dirty" />
                  <X size={14} strokeWidth={1.75} />
                </span>
              </button>
            );
          })}
        </div>
        <button className="icon-btn sm" aria-label="New file" title={cwd ? "New file" : "Open a project first"} disabled={!cwd} onClick={startNewFile}>
          <FilePlus size={14} strokeWidth={1.75} />
        </button>
        <button className="icon-btn sm" aria-label="Refresh file tree" title={cwd ? "Refresh file tree" : "Open a project first"} disabled={!cwd} onClick={refresh}>
          <RefreshCw size={14} strokeWidth={1.75} />
        </button>
      </div>

      <div id={`${uid}-p0`} className="files-body" role="tabpanel" aria-labelledby={`${uid}-t0`} hidden={active !== TREE}>
        {cwd && (
          <div className="files-quick">
            <div className="files-chips">
              {QUICK_FILES.map((f) => {
                const exists = rootNames.has(f);
                return (
                  <button key={f} className={`chip files-chip ${exists ? "" : "create"}`} title={exists ? `Open ${f}` : `Create ${f}`} onClick={() => openFile(`${cwd}/${f}`)}>
                    {!exists && <Plus size={14} strokeWidth={1.75} aria-hidden />}
                    <span className="mono">{f}</span>
                    {!exists && <span className="sr-only">(create)</span>}
                  </button>
                );
              })}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitPath();
              }}
            >
              <input
                ref={inputRef}
                className="input sm mono"
                placeholder="Open or create: docs/notes.md"
                aria-label="Open or create a file by relative path"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
              />
            </form>
          </div>
        )}
        <div className="files-scroll">{tree}</div>
      </div>

      {docs.map((d, i) => {
        const rel = relative(d.path, cwd);
        const dirty = isDirty(d);
        return (
          <div key={d.path} id={`${uid}-p${i + 1}`} className="files-body files-editor" role="tabpanel" aria-labelledby={`${uid}-t${i + 1}`} hidden={active !== d.path}>
            {d.error ? (
              <div className="files-pad">
                <div className="notice bad selectable" role="alert">
                  <AlertCircle size={14} strokeWidth={1.75} />
                  <p>Could not open this file: {d.error}</p>
                </div>
              </div>
            ) : d.saved === undefined ? (
              <div className="empty-state">
                <span className="spinner" aria-hidden />
                Opening {baseName(d.path)}…
              </div>
            ) : (
              <textarea
                className="files-text"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                aria-label={`Contents of ${rel}`}
                value={d.text}
                onChange={(e) => {
                  const text = e.target.value;
                  setDocs((all) => all.map((x) => (x.path === d.path ? { ...x, text } : x)));
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "s") {
                    e.preventDefault();
                    void save(d);
                  } else if (e.key === "Tab" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
                    e.preventDefault();
                    // execCommand keeps the native undo stack, unlike setting value.
                    document.execCommand("insertText", false, "\t");
                  }
                }}
              />
            )}
            <div className="files-status">
              <span className="truncate mono secondary selectable grow" title={rel}>
                {rel}
              </span>
              {d.isNew ? (
                <span className="badge accent">New file</span>
              ) : dirty ? (
                <span className="badge warn">Unsaved</span>
              ) : (
                d.saved !== undefined && <span className="files-state muted">Saved</span>
              )}
              <button className="icon-btn sm" aria-label={`Add ${rel} to the message`} title="Add path to the message" onClick={() => store.appendComposer(rel)}>
                <AtSign size={14} strokeWidth={1.75} />
              </button>
              <button
                className={`btn sm ${dirty || d.isNew ? "primary" : "quiet"}`}
                disabled={!dirty && !d.isNew}
                title={d.isNew ? `Create the file (${MOD}S)` : dirty ? `Save (${MOD}S)` : "No changes to save"}
                onClick={() => void save(d)}
              >
                <Save size={14} strokeWidth={1.75} />
                {d.isNew ? "Create" : "Save"}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
