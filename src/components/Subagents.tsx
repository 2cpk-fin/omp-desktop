import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, CircleAlert, PanelRightOpen, Send, Square } from "lucide-react";
import { store, useStore } from "../store";
import type { Message, Subagent } from "../types";
import { Markdown } from "./Markdown";
import { ToolCard } from "./ToolCard";

// Shape from omp's wire schema (SubagentMessages); `entries` is not read.
type SubagentMessages = { nextByte: number; reset: boolean; messages: Message[] };

const isLive = (a: Subagent) => a.status === "running" || a.status === "pending";
const summary = (a: Subagent) => a.description || a.task?.split("\n").find((l) => l.trim())?.trim() || a.agent;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function StatusMark({ status }: { status: string }) {
  if (status === "running") return <span className="spinner sm" role="img" aria-label="Running" />;
  const tone = { completed: "ok", finished: "ok", failed: "bad", aborted: "warn", cancelled: "warn" }[status] ?? "";
  return <span className={`dot ${tone}`} role="img" aria-label={status} title={status} />;
}

function LiveRow({ a }: { a: Subagent }) {
  const text = summary(a);
  return (
    <div className="sub-row">
      <StatusMark status={a.status} />
      <span className="badge">{a.agent}</span>
      <span className="sub-desc truncate grow" title={text}>{text}</span>
      <button className="btn quiet sm" onClick={() => store.openSheet("subagent", a.id)} title={`Open ${a.id}`}>
        <PanelRightOpen size={14} strokeWidth={1.75} /> Open
      </button>
      <button
        className="btn quiet sm"
        disabled={!store.connected}
        title={store.connected ? `Stop ${a.id}` : "omp is not connected"}
        onClick={() => void store.active.cancelSubagent(a.id)}
      >
        <Square size={14} strokeWidth={1.75} /> Cancel
      </button>
    </div>
  );
}

export function SubagentStrip() {
  const s = useStore();
  const [expanded, setExpanded] = useState(false);
  if (!s.subagents.length) return null;
  const live = s.subagents.filter(isLive);

  if (!live.length)
    return (
      <div className="sub-strip">
        <button className="sub-row sub-quiet" onClick={() => store.openSheet("subagent")}>
          <span className="dot ok" aria-hidden />
          <span className="grow">{s.subagents.length} subagent{s.subagents.length === 1 ? "" : "s"} finished</span>
          <ChevronRight size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    );

  const collapsible = live.length > 3;
  return (
    <div className="sub-strip">
      {collapsible && (
        <button className="sub-row sub-summary" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <span className="spinner sm" aria-hidden />
          <span className="grow">{live.length} subagents running</span>
          {expanded ? <ChevronDown size={14} strokeWidth={1.75} aria-hidden /> : <ChevronRight size={14} strokeWidth={1.75} aria-hidden />}
        </button>
      )}
      {(!collapsible || expanded) && live.map((a) => <LiveRow key={a.id} a={a} />)}
    </div>
  );
}

export function SubagentView({ id }: { id: string }) {
  const s = useStore();
  if (!id) return <SubagentList list={s.subagents} />;
  const sub = s.subagents.find((a) => a.id === id);
  if (!sub)
    return (
      <div className="empty-state">
        <p>Subagent {id} is no longer available. It belonged to an earlier session or omp restarted.</p>
        <button className="btn sm" onClick={() => store.openSheet("subagent")}>Show all subagents</button>
      </div>
    );
  return <Transcript sub={sub} />;
}

function SubagentList({ list }: { list: Subagent[] }) {
  if (!list.length) return <div className="empty-state">No subagents in this session yet. They appear here when the agent starts a task.</div>;
  return (
    <ul className="sub-list">
      {list.map((a) => {
        const text = summary(a);
        return (
          <li key={a.id}>
            <button className="row sub-list-row" onClick={() => store.openSheet("subagent", a.id)}>
              <StatusMark status={a.status} />
              <span className="badge">{a.agent}</span>
              <span className="truncate grow" title={text}>{text}</span>
              <span className="sub-status">{a.status}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Transcript({ sub }: { sub: Subagent }) {
  const { id } = sub;
  const live = isLive(sub);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);

  useEffect(() => {
    let next = 0;
    let busy = false;
    let again = false;
    let alive = true;
    let timer: number | undefined;
    const load = async () => {
      if (busy) return void (again = true);
      busy = true;
      try {
        const from = next;
        const r = await store.call<SubagentMessages>({ type: "get_subagent_messages", subagentId: id, fromByte: from });
        if (!alive) return;
        next = r.nextByte;
        setError("");
        if (r.reset || from === 0) setMessages(r.messages);
        else if (r.messages.length) setMessages((m) => [...(m ?? []), ...r.messages]);
        else setMessages((m) => m ?? []);
      } catch (e) {
        if (alive) setError(errorText(e));
      }
      busy = false;
      if (again && alive) {
        again = false;
        void load();
      }
    };
    void load();
    const stop = store.listen((f) => {
      if (f.type !== "subagent_progress" && f.type !== "subagent_lifecycle") return;
      const p = f.payload as { id?: string; index?: number } | undefined;
      // Progress payloads carry no id, only the registry index.
      if (p?.id !== id && !(f.type === "subagent_progress" && p?.index === sub.index)) return;
      timer ??= window.setTimeout(() => {
        timer = undefined;
        void load();
      }, 1000);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      stop();
    };
    // Reruns when the subagent ends, so the final transcript is read from the start once more.
  }, [id, sub.index, live]);

  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const results = new Map<string, Message>();
  for (const m of messages ?? []) if (m.role === "toolResult" && m.toolCallId) results.set(m.toolCallId, m);

  const steer = async () => {
    const message = draft.trim();
    if (!message || sending) return;
    setSending(true);
    try {
      await store.call({ type: "steer_subagent", subagentId: id, message });
      setDraft("");
      stuck.current = true;
    } catch (e) {
      store.toast("error", `Steer ${id}: ${errorText(e)}`);
    }
    setSending(false);
  };

  const steerBlock =
    !store.connected ? "omp is not connected" : sub.status === "pending" ? "The subagent has not started yet" : !live ? `The subagent ${sub.status}` : "";

  return (
    <div className="sub-view">
      <div className="sub-head">
        <button className="link-btn sub-back" onClick={() => store.openSheet("subagent")}>
          <ArrowLeft size={14} strokeWidth={1.75} aria-hidden /> All subagents
        </button>
        <div className="cluster">
          <StatusMark status={sub.status} />
          <span className="badge">{sub.agent}</span>
          <span className="mono secondary truncate grow selectable" title={id}>{id}</span>
          <span className="sub-status">{sub.status}</span>
        </div>
        {sub.description && <p className="sub-title selectable">{sub.description}</p>}
        {sub.task && (
          <details className="sub-task">
            <summary>
              <ChevronRight size={14} strokeWidth={1.75} aria-hidden /> Task
            </summary>
            <pre className="selectable">{sub.task}</pre>
          </details>
        )}
      </div>

      <div
        className="sub-log"
        ref={logRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {error && (
          <div className="notice bad selectable" role="alert">
            <CircleAlert size={14} strokeWidth={1.75} />
            <span>Could not read the transcript: {error}</span>
          </div>
        )}
        {messages === null && !error && (
          <div className="empty-state">
            <span className="spinner" aria-hidden /> Loading transcript…
          </div>
        )}
        {messages?.length === 0 && <div className="empty-state">No messages yet</div>}
        {messages?.map((m, i) => <Entry key={i} m={m} results={results} />)}
        {live && messages && messages.length > 0 && (
          <div className="sub-working muted">
            <span className="spinner sm" aria-hidden /> {sub.status === "pending" ? "Waiting to start" : "Working"}
          </div>
        )}
      </div>

      <form
        className="sub-steer"
        onSubmit={(e) => {
          e.preventDefault();
          void steer();
        }}
      >
        <input
          className="input"
          aria-label="Message to the subagent"
          placeholder={steerBlock ? `Steering unavailable: ${steerBlock.toLowerCase()}` : "Steer this subagent"}
          title={steerBlock}
          value={draft}
          disabled={!!steerBlock}
          readOnly={sending}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button className="icon-btn" type="submit" aria-label="Send" title={steerBlock || "Send (Enter)"} disabled={!!steerBlock || sending || !draft.trim()}>
          {sending ? <span className="spinner sm" aria-hidden /> : <Send size={16} strokeWidth={1.75} />}
        </button>
        <button
          className="btn sm"
          type="button"
          disabled={!live || !store.connected}
          title={!store.connected ? "omp is not connected" : live ? `Stop ${id}` : `The subagent ${sub.status}`}
          onClick={() => void store.active.cancelSubagent(id)}
        >
          <Square size={14} strokeWidth={1.75} /> Cancel
        </button>
      </form>
    </div>
  );
}

function Entry({ m, results }: { m: Message; results: Map<string, Message> }) {
  if (m.role !== "user" && m.role !== "assistant") return null;
  const blocks = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : (m.content ?? []);
  return (
    <div className={`sub-msg sub-${m.role}`}>
      {blocks.map((b, i) =>
        b.type === "text" ? (
          b.text.trim() ? <Markdown key={i} text={b.text} /> : null
        ) : b.type === "toolCall" ? (
          <ToolCard key={i} call={b} stored={results.get(b.id)} />
        ) : null,
      )}
      {m.errorMessage && (
        <div className="notice bad selectable">
          <CircleAlert size={14} strokeWidth={1.75} />
          <span>{m.errorMessage}</span>
        </div>
      )}
    </div>
  );
}
