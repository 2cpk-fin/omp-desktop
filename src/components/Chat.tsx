import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, Check, ChevronRight, Copy, Square, TriangleAlert } from "lucide-react";
import { store, useStore, type Item } from "../store";
import type { Block, Message } from "../types";
import { Markdown } from "./Markdown";
import { Output, ToolCard } from "./ToolCard";

function blocksText(content: Message["content"]): string {
  if (typeof content === "string") return content;
  return (content ?? []).map((b) => (b.type === "text" ? b.text : "")).join("\n");
}

const imageSrc = (b: { mimeType: string; data: string }) => `data:${b.mimeType};base64,${b.data}`;

function timeAgo(ms: number) {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m ago`;
  if (min < 1440) return `${Math.round(min / 60)}h ago`;
  return `${Math.round(min / 1440)}d ago`;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="icon-btn sm"
      aria-label={copied ? "Copied" : "Copy message"}
      title={copied ? "Copied" : "Copy message"}
      disabled={!text}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          },
          () => store.toast("error", "Could not copy to the clipboard."),
        )
      }
    >
      {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
    </button>
  );
}

function Collapsible({ label, preview, className, children }: { label: string; preview?: string; className: string; children: ReactNode }) {
  return (
    <details className={`chat-fold ${className}`}>
      <summary>
        <ChevronRight className="chat-fold-chev" size={14} strokeWidth={1.75} />
        <span>{label}</span>
        {preview && <span className="chat-fold-preview truncate">{preview}</span>}
      </summary>
      <div className="chat-fold-body">{children}</div>
    </details>
  );
}

function AssistantBlock({ block, results }: { block: Block; results: Map<string, Message> }) {
  switch (block.type) {
    case "text":
      return block.text ? <Markdown text={block.text} /> : null;
    case "thinking":
      return block.thinking ? (
        <Collapsible label="Thought" preview={block.thinking.split("\n", 1)[0].slice(0, 120)} className="chat-thought">
          <div className="selectable">{block.thinking}</div>
        </Collapsible>
      ) : null;
    case "toolCall":
      return <ToolCard call={block} run={store.tools.get(block.id)} stored={results.get(block.id)} />;
    case "image":
      return <img className="chat-image" src={imageSrc(block)} alt="Image from the model" />;
  }
}

// Not memoized: tool cards read live tool runs. Markdown is memoized by text.
function AssistantMessage({ msg, results }: { msg: Message; results: Map<string, Message> }) {
  const blocks = Array.isArray(msg.content) ? msg.content : [];
  // Consecutive tool calls share one tight group.
  const groups: Block[][] = [];
  for (const b of blocks) {
    const last = groups[groups.length - 1];
    if (b.type === "toolCall" && last?.[0].type === "toolCall") last.push(b);
    else groups.push([b]);
  }
  const text = blocksText(msg.content).trim();
  return (
    <div className="chat-msg chat-assistant">
      {groups.map((g, i) =>
        g[0].type === "toolCall" ? (
          <div key={i} className="chat-tools">
            {g.map((b, j) => (
              <AssistantBlock key={j} block={b} results={results} />
            ))}
          </div>
        ) : (
          <AssistantBlock key={i} block={g[0]} results={results} />
        ),
      )}
      {msg.stopReason === "error" && (
        <div className="notice bad selectable" role="alert">
          <TriangleAlert size={14} strokeWidth={1.75} />
          <span>{msg.errorMessage ?? "The model returned an error."}</span>
        </div>
      )}
      {msg.stopReason === "aborted" && <div className="chat-stopped">Stopped</div>}
      {text && (
        <div className="chat-actions">
          <CopyButton text={text} />
        </div>
      )}
    </div>
  );
}

// Items are replaced on update, so identity is a safe memo key for rows that read nothing live.
const StaticMessage = memo(function StaticMessage({ item }: { item: Item }) {
  const m = item.msg;
  switch (m.role) {
    case "user": {
      const images = Array.isArray(m.content) ? m.content.filter((b) => b.type === "image") : [];
      const text = blocksText(m.content);
      return (
        <div className="chat-msg chat-user">
          <div className="chat-bubble">
            {images.length > 0 && (
              <div className="chat-thumbs">
                {images.map((b, i) => (
                  <img key={i} className="chat-thumb" src={imageSrc(b)} alt={`Attached image ${i + 1}`} />
                ))}
              </div>
            )}
            {text && <div className="chat-user-text selectable">{text}</div>}
          </div>
          <div className="chat-actions">
            <CopyButton text={text} />
          </div>
        </div>
      );
    }
    case "bashExecution":
      return (
        <div className="chat-msg chat-shell">
          <div className="chat-shell-head">
            <span className="chat-shell-prompt mono" aria-hidden>
              $
            </span>
            <span className="chat-shell-cmd mono selectable grow">{m.command}</span>
            {item.running ? (
              <>
                <span className="spinner sm" role="img" aria-label="Running" />
                <button className="btn quiet sm" title="Stop this shell command" onClick={() => void store.run({ type: "abort_bash" })}>
                  <Square size={14} strokeWidth={1.75} /> Stop
                </button>
              </>
            ) : m.exitCode ? (
              <span className="badge bad num">{m.exitCode === -1 ? "stopped" : `exit ${m.exitCode}`}</span>
            ) : null}
          </div>
          {m.output ? <Output text={m.output} /> : null}
        </div>
      );
    case "commandOutput":
      return (
        <div className="chat-msg chat-system">
          <Output text={m.output ?? ""} />
        </div>
      );
    case "compactionSummary":
    case "branchSummary":
      return (
        <Collapsible label={m.role === "compactionSummary" ? "Compacted context" : "Branch summary"} className="chat-msg chat-system">
          <Markdown text={m.summary ?? ""} />
        </Collapsible>
      );
    case "custom":
      if (m.display === false) return null;
      return (
        <Collapsible label={m.customType ?? "Extension message"} className="chat-msg chat-system">
          <Markdown text={blocksText(m.content)} />
        </Collapsible>
      );
    default:
      return null;
  }
});

export function Chat() {
  const s = useStore();
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);

  useLayoutEffect(() => {
    if (stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  });

  const results = new Map<string, Message>();
  let talked = false;
  for (const { msg } of s.items) {
    if (msg.role === "toolResult" && msg.toolCallId) results.set(msg.toolCallId, msg);
    else if (msg.role === "user" || msg.role === "assistant") talked = true;
  }
  const recent = talked ? [] : s.sessions.filter((x) => x.path !== s.state.sessionFile).slice(0, 3);

  return (
    <div className="chat">
      <div
        className="chat-scroll"
        ref={ref}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (away === stick.current) setAway(!stick.current);
        }}
      >
        <div className="chat-col">
          {s.connected && !talked && (
            <div className="chat-empty">
              <h2 className="chat-empty-title truncate" title={s.cwd}>
                {s.cwd.split("/").pop() || s.cwd}
              </h2>
              <p className="secondary">Describe a task below and omp works on it in this project.</p>
              <div className="chat-hints">
                <span>
                  <kbd className="kbd">/</kbd> commands
                </span>
                <span>
                  <kbd className="kbd">!</kbd> shell
                </span>
                <span>
                  <kbd className="kbd">Esc</kbd> stop
                </span>
              </div>
              {recent.length > 0 && (
                <div className="chat-recent">
                  <div className="section-label">Recent sessions</div>
                  {recent.map((x) => (
                    <button key={x.path} className="row" title={x.title} onClick={() => void store.openSession(store.cwd, x.path)}>
                      <span className="truncate grow">{x.title}</span>
                      <span className="muted num">{timeAgo(x.modified)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {s.items.map((item) =>
            item.msg.role === "assistant" ? (
              <AssistantMessage key={item.key} msg={item.msg} results={results} />
            ) : (
              <StaticMessage key={item.key} item={item} />
            ),
          )}
          <div className="chat-working" role="status">
            {(s.streaming || s.activity) && (
              <>
                <span className="spinner sm" />
                <span className="truncate">{s.activity || "Working"}</span>
              </>
            )}
          </div>
        </div>
      </div>
      {away && (
        <button
          className="btn sm chat-jump"
          onClick={() => {
            stick.current = true;
            setAway(false);
            if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
          }}
        >
          <ArrowDown size={14} strokeWidth={1.75} /> Jump to latest
        </button>
      )}
    </div>
  );
}
