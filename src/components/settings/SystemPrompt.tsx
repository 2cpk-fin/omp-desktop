import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Copy, RefreshCw } from "lucide-react";
import { store, useStore } from "../../store";
import { errorText, ompOut } from "../../lib/ompCli";

type Entry = { label: string; title?: string; at: number; level: 0 | 1 };

/** Top-level `#`/`##` headings and XML-like blocks (plus every `<file path>`), skipping fenced code. `at` is the char offset of the line. */
function outline(text: string): Entry[] {
  const out: Entry[] = [];
  const stack: string[] = [];
  // An open tag only starts a block when a matching close line exists, so a stray `<tag>` line cannot swallow the rest.
  const closes = new Map<string, number>();
  for (const m of text.matchAll(/^<\/([\w-]+)>\s*$/gm)) closes.set(m[1], (closes.get(m[1]) ?? 0) + 1);
  let fence = "";
  let at = 0;
  for (const line of text.split("\n")) {
    const t = line.trimEnd();
    const f = /^\s*(`{3,}|~{3,})/.exec(t);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = "";
    } else if (f) fence = f[1];
    else {
      const open = /^<([a-zA-Z][\w-]*)(\s[^>]*)?>$/.exec(t);
      const close = /^<\/([\w-]+)>$/.exec(t);
      if (open && (closes.get(open[1]) ?? 0) > stack.filter((n) => n === open[1]).length) {
        const path = open[1] === "file" ? /path="([^"]*)"/.exec(open[2] ?? "")?.[1] : undefined;
        if (path) out.push({ label: path.split(/[\\/]/).pop() || path, title: path, at, level: stack.length ? 1 : 0 });
        else if (!stack.length) out.push({ label: `<${open[1]}>`, at, level: 0 });
        stack.push(open[1]);
      } else if (close) {
        closes.set(close[1], (closes.get(close[1]) ?? 1) - 1);
        const i = stack.lastIndexOf(close[1]);
        if (i >= 0) stack.length = i;
      } else if (!stack.length) {
        const h = /^(#{1,2}) (.+)/.exec(t);
        if (h) out.push({ label: h[2], at, level: h[1].length === 1 ? 0 : 1 });
      }
    }
    at += line.length + 1;
  }
  return out;
}

function findAll(text: string, query: string): number[] {
  if (!query) return [];
  const hay = text.toLowerCase();
  const q = query.toLowerCase();
  const out: number[] = [];
  // shortcut: stops at 5000 matches to keep the DOM small; raise if someone needs more.
  for (let i = hay.indexOf(q); i >= 0 && out.length < 5000; i = hay.indexOf(q, i + q.length)) out.push(i);
  return out;
}

export function SystemPrompt() {
  const s = useStore();
  const [view, setView] = useState<"prompt" | "tools">("prompt");
  const [project, setProject] = useState(true);
  const [skills, setSkills] = useState(true);
  const [rules, setRules] = useState(true);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cache = useRef(new Map<string, string>());
  const req = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);

  const cwd = s.cwd;
  const folder = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() || cwd : "your home folder";
  const flags = view === "tools" ? ["--tool-prompts"] : [...(project ? [] : ["--no-project"]), ...(skills ? [] : ["--no-skills"]), ...(rules ? [] : ["--no-rules"])];
  const key = `${cwd}\n${flags.join(" ")}`;

  function load(force: boolean) {
    const id = ++req.current;
    const hit = force ? undefined : cache.current.get(key);
    setError(null);
    if (hit !== undefined) return setText(hit);
    setText(null);
    ompOut(["render-system", ...flags], cwd || undefined).then(
      (out) => {
        cache.current.set(key, out);
        if (id === req.current) setText(out);
      },
      (e) => {
        if (id === req.current) setError(errorText(e));
      },
    );
  }

  useEffect(() => {
    load(false);
    return () => void ++req.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const entries = useMemo(() => (text ? outline(text) : []), [text]);
  const matches = useMemo(() => (text ? findAll(text, query) : []), [text, query]);
  const lines = useMemo(() => (text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0), [text]);

  // Text nodes split only at outline anchors and search matches.
  const body = useMemo(() => {
    if (!text) return null;
    const nodes: ReactNode[] = [];
    let pos = 0;
    let ai = 0;
    const flushTo = (end: number) => {
      for (; ai < entries.length && entries[ai].at <= end; ai++) {
        const at = Math.max(pos, entries[ai].at);
        if (at > pos) nodes.push(text.slice(pos, at));
        pos = at;
        nodes.push(<span key={`a${ai}`} data-anchor={ai} />);
      }
      if (end > pos) nodes.push(text.slice(pos, end));
      pos = Math.max(pos, end);
    };
    matches.forEach((m, i) => {
      flushTo(m);
      nodes.push(<mark key={`m${i}`} className="sysp-mark" data-match={i}>{text.slice(m, m + query.length)}</mark>);
      pos = m + query.length;
    });
    flushTo(text.length);
    return nodes;
  }, [text, entries, matches, query.length]);

  useEffect(() => setActive(0), [matches]);

  useEffect(() => {
    const box = scroller.current;
    if (!box || !matches.length) return;
    box.querySelector(".sysp-mark.on")?.classList.remove("on");
    const el = box.querySelector<HTMLElement>(`[data-match="${active}"]`);
    if (!el) return;
    el.classList.add("on");
    box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 });
  }, [active, body, matches.length]);

  const step = (d: number) => matches.length && setActive((a) => (a + d + matches.length) % matches.length);

  function jump(i: number) {
    const box = scroller.current;
    const el = box?.querySelector<HTMLElement>(`[data-anchor="${i}"]`);
    if (box && el) box.scrollTo({ top: el.offsetTop });
  }

  function copy() {
    if (text === null) return;
    navigator.clipboard.writeText(text).then(
      () => store.toast("info", "Copied the system prompt"),
      (e) => store.toast("error", `Could not copy: ${errorText(e)}`),
    );
  }

  const toggle = (label: string, on: boolean, set: (v: boolean) => void) => (
    <button type="button" className="chip sysp-chip" aria-pressed={on} onClick={() => set(!on)}>
      {label}
    </button>
  );

  return (
    <div className="sp-section wide">
      <div className="sp-head">
        <h2 className="sp-title">System prompt</h2>
        <p className="sp-blurb">
          This is what a new session in <span className="mono">{folder}</span> sends before your first message, built from omp's own prompt, your settings, skills, instruction files and MCP tools.
        </p>
      </div>

      <div className="sp-toolbar">
        <div className="seg" role="group" aria-label="Show">
          <button type="button" aria-pressed={view === "prompt"} onClick={() => setView("prompt")}>Prompt</button>
          <button type="button" aria-pressed={view === "tools"} onClick={() => setView("tools")}>Tool prompts</button>
        </div>
        {view === "prompt" && (
          <>
            <span className="muted sysp-include">Include:</span>
            {toggle("Project files", project, setProject)}
            {toggle("Skills", skills, setSkills)}
            {toggle("Rules", rules, setRules)}
          </>
        )}
        <div className="grow" />
        <button type="button" className="btn sm" onClick={copy} disabled={text === null}>
          <Copy size={14} strokeWidth={1.75} /> Copy
        </button>
        <button type="button" className="btn sm" onClick={() => load(true)} disabled={text === null && !error}>
          <RefreshCw size={14} strokeWidth={1.75} /> Refresh
        </button>
      </div>

      <div className="sp-toolbar">
        <input
          className="input sm sysp-search"
          type="search"
          placeholder="Search the prompt"
          aria-label="Search the prompt"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
        />
        {query && <span className="muted sysp-count" aria-live="polite">{matches.length ? `${active + 1} of ${matches.length}` : "No matches"}</span>}
        <button type="button" className="icon-btn" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!matches.length} onClick={() => step(-1)}>
          <ChevronUp size={16} strokeWidth={1.75} />
        </button>
        <button type="button" className="icon-btn" aria-label="Next match" title="Next match (Enter)" disabled={!matches.length} onClick={() => step(1)}>
          <ChevronDown size={16} strokeWidth={1.75} />
        </button>
        {text !== null && (
          <span className="muted sysp-facts">
            {text.length.toLocaleString()} characters · {lines.toLocaleString()} lines · about {Math.round(text.length / 4).toLocaleString()} tokens (approximate: characters ÷ 4)
          </span>
        )}
      </div>

      {error ? (
        <div className="notice bad sysp-error">
          <span className="grow">Could not render the system prompt: {error}</span>
          <button type="button" className="btn sm" onClick={() => load(true)}>Retry</button>
        </div>
      ) : text === null ? (
        <div className="sp-state">
          <span className="spinner" /> Asking omp for the prompt. This takes a second or two.
        </div>
      ) : !text.trim() ? (
        <div className="empty-state">
          omp returned an empty prompt.
          <button type="button" className="btn sm" onClick={() => load(true)}>Refresh</button>
        </div>
      ) : (
        <div className="sysp-wrap">
        <div className="sysp-body">
          <nav className="sysp-outline" aria-label="Outline">
            {entries.map((e, i) => (
              <button key={i} type="button" className={`sysp-item truncate${e.level ? " sub" : ""}`} title={e.title ?? e.label} onClick={() => jump(i)}>
                {e.label}
              </button>
            ))}
          </nav>
          <div className="sysp-text" ref={scroller}>
            <pre className="mono selectable">{body}</pre>
          </div>
        </div>
        </div>
      )}

      <div className="sp-toolbar sysp-sources">
        <span className="muted">Where it comes from:</span>
        <button type="button" className="btn sm quiet" onClick={() => store.openSettings("skills")}>Skills</button>
        <button type="button" className="btn sm quiet" onClick={() => store.openSettings("instructions")}>Instructions</button>
        <button type="button" className="btn sm quiet" onClick={() => store.openSettings("mcp")}>MCP servers</button>
      </div>
    </div>
  );
}
