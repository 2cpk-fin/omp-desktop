import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, CircleAlert, MessageSquarePlus, Send, Square } from "lucide-react";
import { store, useStore, type RawFrame } from "../store";
import { Markdown } from "./Markdown";

// Shapes from omp://rpc.md, "Side questions (`/btw`)".
type BtwStatus = "running" | "complete" | "cancelled" | "error" | "interrupted";
type BtwHistoryTurn = { question: string; answer: string; status: BtwStatus; createdAt: number; updatedAt: number; error?: string };
type BtwHistoryRecord = BtwHistoryTurn & { id: string; leafId: string | null; followUps?: BtwHistoryTurn[] };

const latest = (r: BtwHistoryRecord) => r.followUps?.at(-1) ?? r;
const turns = (r: BtwHistoryRecord): BtwHistoryTurn[] => [r, ...(r.followUps ?? [])];

const STATUS: Record<BtwStatus, { label: string; tone: string }> = {
  running: { label: "Answering", tone: "accent" },
  complete: { label: "Answered", tone: "" },
  cancelled: { label: "Cancelled", tone: "warn" },
  error: { label: "Failed", tone: "bad" },
  interrupted: { label: "Interrupted", tone: "warn" },
};

/** Hides the steering block from the prose; an unclosed block is still streaming. */
function stripInject(answer: string, running: boolean) {
  const shown = answer.replace(/<inject>[\s\S]*?<\/inject>/g, "");
  return (running ? shown.replace(/<inject>[\s\S]*$/, "") : shown).trim();
}

function when(ms: number) {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function Btw() {
  const s = useStore();
  const [records, setRecords] = useState<BtwHistoryRecord[]>([]);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [injects, setInjects] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  const [inject, setInject] = useState(false);
  const [asking, setAsking] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const upsert = (rec: BtwHistoryRecord) =>
    setRecords((rs) => (rs.some((r) => r.id === rec.id) ? rs.map((r) => (r.id === rec.id ? rec : r)) : [rec, ...rs]));

  useEffect(
    () =>
      store.listen((f: RawFrame) => {
        if (f.type === "btw_record") {
          const rec = f.record as BtwHistoryRecord;
          upsert(rec);
          setInjects((m) => {
            const text = typeof f.inject === "string" ? f.inject : undefined;
            if (text) return { ...m, [rec.id]: text };
            if (!(rec.id in m)) return m;
            const { [rec.id]: _, ...rest } = m;
            return rest;
          });
        } else if (f.type === "btw_delta") {
          const id = f.recordId as string;
          const delta = f.delta as string;
          setRecords((rs) =>
            rs.map((r) => {
              if (r.id !== id) return r;
              const ups = r.followUps;
              if (!ups?.length) return { ...r, answer: r.answer + delta };
              const last = ups[ups.length - 1];
              return { ...r, followUps: [...ups.slice(0, -1), { ...last, answer: last.answer + delta }] };
            }),
          );
        }
      }),
    [],
  );

  const sessionFile = s.state.sessionFile;
  useEffect(() => {
    if (!s.connected) return;
    let live = true;
    setLoading(true);
    setLoadError("");
    setOpenId(null);
    setInjects({});
    store
      .call<{ records: BtwHistoryRecord[] }>({ type: "get_btw_history" })
      .then((r) => live && setRecords(r.records))
      .catch((e) => live && setLoadError(e instanceof Error ? e.message : String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [sessionFile, s.connected]);

  const open = records.find((r) => r.id === openId);
  const runningRec = records.find((r) => latest(r).status === "running");
  const busy = asking || !!runningRec;

  // Follow the streaming answer unless the user scrolled up to read.
  const tail = open ? latest(open).answer.length + turns(open).length : 0;
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight;
  }, [tail, openId]);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  async function ask() {
    const question = draft.trim();
    if (!question || busy || !s.connected) return;
    setAsking(true);
    const r = await store.run<{ record: BtwHistoryRecord }>({
      type: "btw",
      question,
      recordId: open?.id,
      inject: inject || undefined,
    });
    setAsking(false);
    if (!r) return;
    upsert(r.record);
    setOpenId(r.record.id);
    setDraft("");
  }

  const sendInject = async (id: string) => {
    const text = injects[id];
    setInjects(({ [id]: _, ...rest }) => rest);
    await store.active.submit(text, []);
  };

  const newTopic = () => {
    setOpenId(null);
    input.current?.focus();
  };

  const why = !s.connected
    ? "omp is not running. Open a project to ask side questions."
    : busy
      ? "One side question runs at a time. Wait for the answer or cancel it."
      : "";

  return (
    <div className="btw">
      {open && (
        <div className="btw-bar">
          <button className="icon-btn sm" aria-label="All topics" title="All topics" onClick={() => setOpenId(null)}>
            <ArrowLeft size={14} strokeWidth={1.75} />
          </button>
          <span className="btw-bar-title truncate" title={open.question}>
            {open.question}
          </span>
          <button className="btn sm quiet" onClick={newTopic}>
            <MessageSquarePlus size={14} strokeWidth={1.75} />
            New topic
          </button>
        </div>
      )}

      <div className="btw-scroll" ref={scroller}>
        {open ? (
          <div className="btw-thread">
            {turns(open).map((t, i, all) => {
              const last = i === all.length - 1;
              const running = t.status === "running";
              const answer = stripInject(t.answer, running);
              return (
                <section className="btw-turn" key={i}>
                  <p className="btw-question selectable">{t.question}</p>
                  {answer && (
                    <div className="btw-answer selectable">
                      <Markdown text={answer} />
                    </div>
                  )}
                  {running && !answer && (
                    <p className="btw-state muted">
                      <span className="spinner sm" aria-hidden />
                      Thinking over the session
                    </p>
                  )}
                  {t.status === "cancelled" && <p className="btw-state warn">Cancelled before the answer finished.</p>}
                  {t.status === "interrupted" && (
                    <p className="btw-state warn">Interrupted: the process answering this stopped. Ask again to retry.</p>
                  )}
                  {t.status === "error" && (
                    <div className="notice bad">
                      <CircleAlert size={14} strokeWidth={1.75} />
                      <span className="selectable">{t.error || "The side question failed with no error message."}</span>
                    </div>
                  )}
                  {last && injects[open.id] && (
                    <div className="btw-inject">
                      <span className="btw-inject-label">Steering prompt</span>
                      <blockquote className="btw-inject-text selectable">{injects[open.id]}</blockquote>
                      <button
                        className="btn sm primary"
                        disabled={!s.connected}
                        title={s.connected ? "Send this prompt to the main session" : "omp is not running"}
                        onClick={() => sendInject(open.id)}
                      >
                        <Send size={14} strokeWidth={1.75} />
                        Send to session
                      </button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        ) : loadError ? (
          <div className="notice bad btw-pad">
            <CircleAlert size={14} strokeWidth={1.75} />
            <span className="selectable">Could not load side questions: {loadError}</span>
          </div>
        ) : loading && !records.length ? (
          <div className="empty-state">
            <span className="spinner" aria-hidden />
            Loading side questions
          </div>
        ) : records.length ? (
          <ul className="btw-topics" aria-label="Side question topics">
            {records.map((r) => {
              const st = STATUS[latest(r).status];
              const n = turns(r).length;
              return (
                <li key={r.id}>
                  <button className="row btw-topic" onClick={() => setOpenId(r.id)} title={r.question}>
                    <span className="truncate grow">{r.question}</span>
                    {n > 1 && <span className="badge num" title={`${n} questions`}>{n}</span>}
                    {latest(r).status !== "complete" && <span className={`badge ${st.tone}`}>{st.label}</span>}
                    <span className="muted num btw-time">{when(latest(r).updatedAt)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="empty-state">
            A side question asks the model about this session without adding to the transcript, even while the agent works.
          </div>
        )}
      </div>

      <div className="btw-foot">
        <span className="sr-only" role="status">
          {busy ? `Answering${runningRec ? `: ${latest(runningRec).question}` : ""}` : ""}
        </span>
        {busy && (
          <div className="btw-running">
            <span className="spinner sm" aria-hidden />
            <span className="grow truncate secondary" aria-hidden>
              {runningRec && runningRec.id !== openId ? `Answering: ${latest(runningRec).question}` : "Answering"}
            </span>
            {runningRec && runningRec.id !== openId && (
              <button className="link-btn" onClick={() => setOpenId(runningRec.id)}>
                Show
              </button>
            )}
            <button className="btn sm quiet" onClick={() => store.run({ type: "btw_cancel", recordId: runningRec?.id })}>
              <Square size={14} strokeWidth={1.75} />
              Cancel
            </button>
          </div>
        )}
        <div className="btw-composer">
          <textarea
            ref={input}
            className="btw-input"
            rows={2}
            value={draft}
            disabled={!s.connected}
            aria-label={open ? "Follow-up question" : "Side question"}
            placeholder={open ? "Ask a follow-up" : "Ask a side question"}
            title={why || undefined}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void ask();
              }
            }}
          />
          <div className="btw-composer-row">
            <label className="btw-inject-toggle" title="Ask the model to also draft a prompt you can send to the main session">
              <button role="switch" aria-checked={inject} className="switch" onClick={() => setInject(!inject)} />
              Draft a steering prompt
            </label>
            <button
              className="icon-btn btw-send"
              aria-label="Ask"
              title={why || (open ? "Ask follow-up (Enter)" : "Ask (Enter)")}
              disabled={!!why || !draft.trim()}
              onClick={() => void ask()}
            >
              <ArrowUp size={16} strokeWidth={1.75} />
            </button>
          </div>
          {busy && s.connected && <p className="btw-hint muted">One side question runs at a time.</p>}
        </div>
      </div>
    </div>
  );
}
