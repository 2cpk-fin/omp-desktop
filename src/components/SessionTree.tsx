import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Bot, CornerDownLeft, GitBranch, GitFork, Layers, RotateCw, Tag, Terminal, User, X } from "lucide-react";
import { store, useStore } from "../store";

// Shapes seen in a real `get_tree` probe (omp 19.6.1). `label` is absent on unlabeled nodes.
type RawBlock = { type: string; text?: string };
type RawEntry = {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  message?: { role: string; content?: string | RawBlock[]; stopReason?: string; command?: string };
};
type RawNode = { entry: RawEntry; children: RawNode[]; label?: string | null };
type TreeData = { tree: RawNode[]; leafId: string | null };

type Kind = "user" | "turn" | "bash" | "compaction" | "summary";
type Node = {
  /** Entry that Go here, Fork and Label act on: the last entry of a merged assistant turn. */
  id: string;
  ids: string[];
  kind: Kind;
  text: string;
  tools: number;
  error: boolean;
  label: string;
  /** Entry carrying `label`, so editing it replaces that label instead of adding a second one. */
  labelId: string;
  ts: string;
  children: Node[];
};
type Row = { node: Node; depth: number; branch: boolean; onPath: boolean };
type Filter = "all" | "user" | "labeled";

const firstLine = (content: string | RawBlock[] | undefined) => {
  const text = typeof content === "string" ? content : (content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
  return text.trim().split("\n", 1)[0] ?? "";
};

function kindOf(e: RawEntry): Kind | null {
  if (e.type === "compaction") return "compaction";
  if (e.type === "branch_summary") return "summary";
  if (e.type !== "message" || !e.message) return null;
  switch (e.message.role) {
    case "user":
      return "user";
    case "assistant":
    case "toolResult":
      return "turn";
    case "bashExecution":
      return "bash";
  }
  return null;
}

/** Drops bookkeeping entries (their children move up to the nearest shown ancestor) and merges each linear assistant run into one turn. */
function project(data: TreeData) {
  const roots: Node[] = [];
  const parentOf = new Map<string, string | null>();
  const stack: [RawNode, Node | null][] = data.tree.map((n) => [n, null] as [RawNode, Node | null]).reverse();
  while (stack.length) {
    const [raw, parent] = stack.pop()!;
    const e = raw.entry;
    parentOf.set(e.id, e.parentId);
    const kind = kindOf(e);
    let next = parent;
    if (kind) {
      const m = e.message;
      next = {
        id: e.id,
        ids: [e.id],
        kind,
        text: kind === "bash" ? `$ ${m?.command ?? ""}` : kind === "compaction" ? "Context compacted" : kind === "summary" ? "Branch summary" : m?.role === "toolResult" ? "" : firstLine(m?.content),
        tools: m?.role === "assistant" && Array.isArray(m.content) ? m.content.filter((b) => b.type === "toolCall").length : 0,
        error: m?.role === "assistant" && m.stopReason !== undefined && m.stopReason !== "stop" && m.stopReason !== "toolUse",
        label: raw.label ?? "",
        labelId: e.id,
        ts: e.timestamp,
        children: [],
      };
      (parent ? parent.children : roots).push(next);
    }
    for (let i = raw.children.length - 1; i >= 0; i--) stack.push([raw.children[i], next]);
  }

  const path = new Set<string>();
  for (let id = data.leafId; id; id = parentOf.get(id) ?? null) path.add(id);

  const all: Node[] = [...roots];
  for (let i = 0; i < all.length; i++) {
    const n = all[i];
    // Hidden parents can splice children from different depths into one list.
    n.children.sort((a, b) => a.ts.localeCompare(b.ts));
    while (n.kind === "turn" && n.children.length === 1 && n.children[0].kind === "turn") {
      const c = n.children[0];
      n.id = c.id;
      n.ids.push(...c.ids);
      n.text ||= c.text;
      n.tools += c.tools;
      n.error ||= c.error;
      if (!n.label && c.label) [n.label, n.labelId] = [c.label, c.labelId];
      n.children = c.children.sort((a, b) => a.ts.localeCompare(b.ts));
    }
    all.push(...n.children);
  }
  return { roots, path };
}

/** As omp's /tree: at a fork the branch holding the leaf (else the newest) goes on at the same depth; the others nest one level deeper above it. */
function flatten(roots: Node[], path: Set<string>) {
  const rows: Row[] = [];
  const onPath = (n: Node) => n.ids.some((id) => path.has(id));
  const stack: Omit<Row, "onPath">[] = roots.map((node) => ({ node, depth: 0, branch: roots.length > 1 })).reverse();
  while (stack.length) {
    const row = stack.pop()!;
    rows.push({ ...row, onPath: onPath(row.node) });
    const kids = row.node.children;
    if (kids.length === 1) {
      stack.push({ node: kids[0], depth: row.depth, branch: false });
    } else if (kids.length > 1) {
      const main = kids.find(onPath) ?? kids[kids.length - 1];
      stack.push({ node: main, depth: row.depth, branch: false });
      const side = kids.filter((k) => k !== main);
      for (let i = side.length - 1; i >= 0; i--) stack.push({ node: side[i], depth: row.depth + 1, branch: true });
    }
  }
  return rows;
}

const ICONS = { user: User, turn: Bot, bash: Terminal, compaction: Layers, summary: Layers };

export function SessionTree() {
  const s = useStore();
  const [data, setData] = useState<TreeData | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [summarize, setSummarize] = useState(false);
  const [busy, setBusy] = useState<"" | "navigate" | "summarize" | "fork" | "label">("");
  const [active, setActive] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const seq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const sessionFile = s.state.sessionFile;

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const d = await store.call<TreeData>({ type: "get_tree" });
      if (mine !== seq.current) return;
      setData(d);
      setError("");
    } catch (e) {
      if (mine === seq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (s.connected) void load();
  }, [s.connected, sessionFile, load]);

  useEffect(
    () =>
      store.listen((f) => {
        if (f.type === "agent_end" || f.type === "session_settled") void load();
      }),
    [load],
  );

  const rows = useMemo(() => {
    if (!data) return [];
    const { roots, path } = project(data);
    return flatten(roots, path);
  }, [data]);
  const leafRow = useMemo(() => rows.findLastIndex((r) => r.onPath), [rows]);
  const shown = useMemo(
    () =>
      rows
        .map((row, i) => ({ row, leaf: i === leafRow }))
        .filter(({ row }) => filter === "all" || (filter === "user" ? row.node.kind === "user" : !!row.node.label)),
    [rows, leafRow, filter],
  );

  // Start on the current position whenever a fresh tree arrives.
  useEffect(() => {
    const at = shown.findIndex((x) => x.leaf);
    setActive(at < 0 ? Math.max(0, shown.length - 1) : at);
  }, [shown]);

  // Enter or Esc in the label editor hands focus back to its row.
  useEffect(() => {
    if (editing !== null || !refocus.current) return;
    refocus.current = false;
    listRef.current?.querySelectorAll<HTMLButtonElement>(".tree-main")[active]?.focus();
  }, [editing, active]);

  const blocked = !s.connected ? "omp is not running" : s.streaming ? "omp is working; tree actions come back when the run ends" : busy ? "Another tree action is running" : "";

  async function goHere(node: Node) {
    const withSummary = summarize;
    setBusy(withSummary ? "summarize" : "navigate");
    const r = await store.run<{ cancelled: boolean; aborted?: true; editorText?: string }>({ type: "navigate_tree", entryId: node.id, summarize: withSummary || undefined });
    setBusy("");
    if (!r) return;
    if (r.aborted) return store.toast("info", "Summary cancelled. Nothing moved.");
    if (r.cancelled) return store.toast("info", "An extension cancelled the move. Nothing moved.");
    if (r.editorText) store.setComposer(r.editorText);
    await Promise.all([store.loadHistory(), store.refresh(), load()]);
  }

  async function fork(node: Node) {
    setBusy("fork");
    const r = await store.run<{ cancelled: boolean }>({ type: "fork", entryId: node.id });
    setBusy("");
    if (!r) return;
    if (r.cancelled) return store.toast("info", "An extension cancelled the fork.");
    await Promise.all([store.loadHistory(), store.refresh(), store.loadSessions()]);
    store.toast("info", "Forked into a new session");
  }

  async function saveLabel(node: Node, value: string) {
    setEditing(null);
    const label = value.trim();
    if (label === node.label) return;
    setBusy("label");
    await store.run({ type: "set_label", entryId: node.labelId, label: label || undefined });
    setBusy("");
    await load();
  }

  function onListKey(e: KeyboardEvent) {
    if (editing || !shown.length) return;
    const last = shown.length - 1;
    const to = { ArrowDown: active >= last ? 0 : active + 1, ArrowUp: active <= 0 ? last : active - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setActive(to);
    listRef.current?.querySelectorAll<HTMLButtonElement>(".tree-main")[to]?.focus();
  }

  const head = (
    <div className="tree-head">
      <div className="seg" role="group" aria-label="Show">
        {(
          [
            ["all", "All messages"],
            ["user", "User only"],
            ["labeled", "Labeled"],
          ] as const
        ).map(([f, name]) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {name}
          </button>
        ))}
      </div>
      <button className="icon-btn sm" aria-label="Reload tree" title="Reload tree" disabled={!s.connected} onClick={() => void load()}>
        <RotateCw size={14} strokeWidth={1.75} />
      </button>
    </div>
  );

  if (!s.connected) return <div className="empty-state">omp is not running. Open a project to see its session tree.</div>;
  if (error && !data)
    return (
      <div className="tree-state">
        <div className="notice bad selectable" role="alert">
          <span className="grow">Could not load the session tree: {error}</span>
        </div>
        <button className="btn sm" onClick={() => void load()}>
          <RotateCw size={14} strokeWidth={1.75} /> Try again
        </button>
      </div>
    );
  if (!data)
    return (
      <div className="empty-state" role="status">
        <span className="spinner" /> Loading the session tree…
      </div>
    );

  return (
    <div className="tree">
      {head}
      <label className="tree-option">
        <input type="checkbox" checked={summarize} disabled={!!busy} onChange={(e) => setSummarize(e.target.checked)} />
        <span>Summarize the branch I leave when I go to another point</span>
      </label>
      {busy === "summarize" ? (
        <div className="notice tree-notice" role="status">
          <span className="spinner" />
          <span className="grow">Summarizing the branch you are leaving…</span>
          <button className="btn sm" onClick={() => void store.run({ type: "abort_branch_summary" })}>
            <X size={14} strokeWidth={1.75} /> Cancel
          </button>
        </div>
      ) : s.streaming ? (
        <div className="notice tree-notice" role="status">
          <span className="grow">omp is working. Go here, Fork and Label come back when the run ends.</span>
        </div>
      ) : null}
      {error && (
        <div className="notice bad tree-notice selectable" role="alert">
          <span className="grow">Reload failed: {error}</span>
        </div>
      )}

      {!rows.length ? (
        <div className="empty-state">This session has no messages yet</div>
      ) : !shown.length ? (
        <div className="empty-state">{filter === "labeled" ? "No labeled messages. Hover a message and choose Label to bookmark it." : "No user messages yet"}</div>
      ) : (
        <div className="tree-list" role="list" aria-label="Session messages" ref={listRef} onKeyDown={onListKey}>
          {shown.map(({ row, leaf }, i) => {
            const n = row.node;
            const Icon = row.branch ? GitBranch : ICONS[n.kind];
            const marker = n.kind === "compaction" || n.kind === "summary";
            const text = n.text || (n.tools ? `Used ${n.tools} tool${n.tools === 1 ? "" : "s"}` : "(no text)");
            return (
              <div
                key={n.id}
                role="listitem"
                className={`row-wrap tree-row${row.onPath ? " on-path" : ""}${leaf ? " leaf" : ""}${marker ? " marker" : ""}`}
                style={{ paddingLeft: `calc(${row.depth} * var(--s-4))` }}
              >
                {Array.from({ length: row.depth }, (_, d) => (
                  <span key={d} className="tree-guide" style={{ left: `calc(${d} * var(--s-4) + var(--s-2) + 7px)` }} />
                ))}
                {editing === n.id ? (
                  <div className="tree-edit">
                    <Tag size={14} strokeWidth={1.75} className="muted" />
                    <input
                      className="input sm"
                      autoFocus
                      defaultValue={n.label}
                      placeholder="Label (empty clears it)"
                      aria-label="Label for this message"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          // Without this the same key press also clicks the row that takes focus back.
                          e.preventDefault();
                          refocus.current = true;
                          void saveLabel(n, e.currentTarget.value);
                        }
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          refocus.current = true;
                          setEditing(null);
                        }
                      }}
                      onBlur={() => setEditing(null)}
                    />
                  </div>
                ) : (
                  <>
                    <button
                      className="tree-main"
                      tabIndex={i === active ? 0 : -1}
                      aria-current={leaf ? "true" : undefined}
                      title={text}
                      onFocus={() => setActive(i)}
                      onClick={() => !blocked && void goHere(n)}
                    >
                      <Icon size={14} strokeWidth={1.75} className="tree-icon" />
                      <span className={`truncate grow${n.kind === "user" ? "" : " secondary"}${n.kind === "bash" ? " mono" : ""}`}>{text}</span>
                      {n.label && (
                        <span className="badge accent tree-label truncate" title={n.label}>
                          {n.label}
                        </span>
                      )}
                      {n.error && <span className="badge bad">Error</span>}
                      {n.tools > 0 && !!n.text && <span className="badge num" title={`${n.tools} tool calls`}>{n.tools} tools</span>}
                      {leaf && <span className="badge ok">Current</span>}
                    </button>
                    <div className="row-actions">
                      <button
                        className="icon-btn sm"
                        aria-label="Go here"
                        title={blocked || (summarize ? "Go here and summarize the branch you leave" : "Go here (Enter)")}
                        disabled={!!blocked}
                        onClick={() => void goHere(n)}
                      >
                        <CornerDownLeft size={14} strokeWidth={1.75} />
                      </button>
                      {!marker && (
                        <button
                          className="icon-btn sm"
                          aria-label="Fork from here"
                          title={blocked || "Fork from here into a new session"}
                          disabled={!!blocked}
                          onClick={() => void fork(n)}
                        >
                          <GitFork size={14} strokeWidth={1.75} />
                        </button>
                      )}
                      <button
                        className="icon-btn sm"
                        aria-label="Label"
                        title={blocked || (n.label ? "Edit label" : "Add label")}
                        disabled={!!blocked}
                        onClick={() => {
                          setActive(i);
                          setEditing(n.id);
                        }}
                      >
                        <Tag size={14} strokeWidth={1.75} />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
