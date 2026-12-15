import { useEffect, useRef, useState } from "react";
import { ArrowUp, ArrowUpToLine, CornerDownRight, ImagePlus, ListEnd, Square, SquareTerminal, X } from "lucide-react";
import { useStore } from "../store";
import type { ImageBlock } from "../types";
import { ModelControls } from "./ModelControls";

type Ghost = { text: string; suffix: string };

function readImage(file: File): Promise<ImageBlock> {
  const { promise, resolve, reject } = Promise.withResolvers<ImageBlock>();
  const reader = new FileReader();
  reader.onload = () => resolve({ type: "image", mimeType: file.type, data: String(reader.result).split(",")[1] ?? "" });
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
  return promise;
}

function Queue() {
  const s = useStore();
  const chips = [
    ...s.queue.steering.map((text) => ({ text, queue: "steering" as const })),
    ...s.queue.followUp.map((text) => ({ text, queue: "followUp" as const })),
  ];
  if (!chips.length) return null;
  return (
    <ul className="composer-queue" aria-label="Queued messages">
      {chips.map((c, i) => {
        const steer = c.queue === "steering";
        const Icon = steer ? CornerDownRight : ListEnd;
        return (
          <li
            key={`${c.queue}-${i}`}
            className="chip composer-chip"
            title={`${steer ? "Steering, delivered at the next tool boundary" : "Follow-up, delivered after this run"}: ${c.text}`}
          >
            <Icon size={14} strokeWidth={1.75} aria-label={steer ? "Steering" : "Follow-up"} />
            <span className="truncate">{c.text}</span>
            {!steer && (
              <button
                className="icon-btn sm"
                aria-label="Promote to steering"
                title="Promote to steering: deliver at the next tool boundary"
                onClick={() => void s.run({ type: "promote_queued_message", message: c.text })}
              >
                <ArrowUpToLine size={14} strokeWidth={1.75} />
              </button>
            )}
            <button
              className="icon-btn sm"
              aria-label="Remove queued message"
              title="Remove from the queue"
              onClick={() => void s.run({ type: "remove_queued_message", message: c.text, queue: c.queue })}
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function Composer() {
  const s = useStore();
  const [text, setText] = useState("");
  const [images, setImages] = useState<ImageBlock[]>([]);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const shown = useRef<Ghost | null>(null);
  const composing = useRef(false);
  const history = useRef<string[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!s.composer.version) return;
    setText((t) => (s.composer.append ? (t ? `${t} ${s.composer.text}` : s.composer.text) : s.composer.text));
    if (s.composer.images?.length) setImages((imgs) => [...imgs, ...s.composer.images!]);
    input.current?.focus();
  }, [s.composer.version]);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 280)}px`;
  }, [text]);

  const slash = /^\/(\S*)$/.exec(text);
  const matches = slash
    ? s.commands.filter((c) => c.name.startsWith(slash[1]) || c.aliases?.some((a) => a.startsWith(slash[1])))
    : [];
  const menuOpen = matches.length > 0 && dismissed !== text;
  const active = matches.length ? pick % matches.length : 0;

  useEffect(() => {
    if (menuOpen) menu.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, menuOpen]);

  // Word prediction: ask after a 150 ms pause; a suggestion the user typed past gets negative feedback.
  useEffect(() => {
    const prev = shown.current;
    if (prev && prev.text !== text) {
      shown.current = null;
      setGhost(null);
      s.call({ type: "predict_word_feedback", text: prev.text, cursor: prev.text.length, suggestion: prev.suffix, accepted: false }).catch(() => undefined);
    }
    if (!s.connected || !text.trim() || /^[/!]/.test(text)) return;
    let live = true;
    const timer = setTimeout(async () => {
      const el = input.current;
      // The overlay only mirrors an unscrolled textarea, so skip once it scrolls.
      if (!el || composing.current || el.selectionStart !== text.length || el.selectionEnd !== text.length || el.scrollHeight > el.clientHeight) return;
      const r = await s.call<{ suffix: string | null }>({ type: "predict_word", text, cursor: text.length }).catch(() => undefined);
      if (!live || !r?.suffix) return;
      shown.current = { text, suffix: r.suffix };
      setGhost(shown.current);
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text, s.connected]);

  const ghostSuffix = ghost && ghost.text === text && !menuOpen ? ghost.suffix : "";

  const acceptGhost = () => {
    const g = shown.current;
    if (!g) return;
    shown.current = null;
    s.call({ type: "predict_word_feedback", text: g.text, cursor: g.text.length, suggestion: g.suffix, accepted: true }).catch(() => undefined);
    setText(g.text + g.suffix);
    setGhost(null);
  };

  const shell = text.startsWith("!") && !images.length;
  const canSend = s.connected && (!!text.trim() || images.length > 0);

  const send = (followUp = false) => {
    const message = text.trim();
    if (!message && !images.length) return;
    if (message) history.current.push(message);
    void s.submit(message, images, followUp);
    setText("");
    setImages([]);
  };

  const complete = (name: string) => {
    setText(`/${name} `);
    input.current?.focus();
  };

  const addFiles = async (files: File[]) => {
    const picked = files.filter((f) => f.type.startsWith("image/"));
    if (!picked.length) return;
    try {
      const added = await Promise.all(picked.map(readImage));
      setImages((imgs) => [...imgs, ...added]);
    } catch (e) {
      s.toast("error", `Could not read the image: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // WebKit fires keydown after compositionend with isComposing false; keyCode 229 still marks IME input.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const el = e.currentTarget;
    const atEnd = el.selectionStart === text.length && el.selectionEnd === text.length;
    if (menuOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setPick(active + (e.key === "ArrowDown" ? 1 : matches.length - 1));
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && `/${matches[active].name}` !== text)) {
        e.preventDefault();
        complete(matches[active].name);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissed(text);
        return;
      }
    }
    if (ghostSuffix && atEnd && (e.key === "Tab" || e.key === "ArrowRight") && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      acceptGhost();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(e.altKey);
    } else if (e.key === "Escape" && s.streaming) {
      e.preventDefault();
      void s.abort();
    } else if (e.key === "ArrowUp" && !text && history.current.length) {
      e.preventDefault();
      setText(history.current[history.current.length - 1]);
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    void addFiles(files);
  };

  return (
    <div className="composer">
      <Queue />
      <div
        className={`composer-box${dragging ? " dragging" : ""}${shell ? " shell" : ""}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files") || !s.connected) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(false);
          void addFiles([...e.dataTransfer.files]);
        }}
      >
        {menuOpen && (
          <div ref={menu} id="composer-slash" className="popover composer-menu" role="listbox" aria-label="Commands">
            {matches.map((c, i) => (
              <div
                key={`${c.source}:${c.name}`}
                id={`composer-cmd-${i}`}
                role="option"
                aria-selected={i === active}
                className="menu-item composer-cmd"
                onMouseDown={(e) => {
                  e.preventDefault();
                  complete(c.name);
                }}
                onMouseMove={() => i !== active && setPick(i)}
              >
                <span className="composer-cmd-head">
                  <span className="composer-cmd-name mono">/{c.name}</span>
                  {c.input?.hint && <span className="composer-cmd-hint mono truncate">{c.input.hint}</span>}
                  <span className="badge composer-cmd-source">{c.source}</span>
                </span>
                {c.description && (
                  <span className="composer-cmd-desc truncate" title={c.description}>
                    {c.description}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <ul className="composer-thumbs" aria-label="Attached images">
            {images.map((img, i) => (
              <li key={i} className="composer-thumb">
                <img src={`data:${img.mimeType};base64,${img.data}`} alt={`Attached image ${i + 1}`} />
                <button
                  className="composer-thumb-remove"
                  aria-label={`Remove image ${i + 1}`}
                  title="Remove image"
                  onClick={() => setImages(images.filter((_, j) => j !== i))}
                >
                  <X size={12} strokeWidth={1.75} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {shell && (
          <div className="composer-shell">
            <SquareTerminal size={14} strokeWidth={1.75} />
            <span>Shell</span>
            {text.startsWith("!!") ? <span className="muted">not shared with the model</span> : <span className="muted">output shared with the model</span>}
          </div>
        )}
        <div className="composer-field">
          <textarea
            ref={input}
            className="composer-input"
            value={text}
            rows={1}
            disabled={!s.connected}
            aria-label="Message"
            aria-controls={menuOpen ? "composer-slash" : undefined}
            aria-activedescendant={menuOpen ? `composer-cmd-${active}` : undefined}
            placeholder={
              !s.connected
                ? "omp is not connected"
                : s.streaming
                  ? "Steer the agent, or press ⌥Enter to queue a follow-up"
                  : "Ask omp anything. / for commands, ! for shell"
            }
            onChange={(e) => {
              setText(e.target.value);
              setPick(0);
            }}
            onSelect={(e) => {
              const el = e.currentTarget;
              if (ghost && (el.selectionStart !== el.value.length || el.selectionEnd !== el.value.length)) setGhost(null);
            }}
            onCompositionStart={() => {
              composing.current = true;
              setGhost(null);
            }}
            onCompositionEnd={() => (composing.current = false)}
            onKeyDown={onKey}
            onPaste={onPaste}
          />
          {ghostSuffix && (
            <div className="composer-ghost" aria-hidden="true">
              <span className="composer-ghost-typed">{text}</span>
              <span className="composer-ghost-suffix">{ghostSuffix}</span>
            </div>
          )}
        </div>
        <div className="composer-foot">
          <input
            ref={file}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void addFiles([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
          <button
            className="icon-btn"
            aria-label="Attach images"
            title={s.connected ? "Attach images" : "Connect to omp to attach images"}
            disabled={!s.connected}
            onClick={() => file.current?.click()}
          >
            <ImagePlus size={16} strokeWidth={1.75} />
          </button>
          <ModelControls />
          <span className="grow" />
          <span className="composer-hint" aria-hidden="true">
            {ghostSuffix ? (
              <>
                <kbd className="kbd">Tab</kbd> accept
              </>
            ) : s.streaming ? (
              <>
                <kbd className="kbd">⌥↵</kbd> follow-up <kbd className="kbd">Esc</kbd> stop
              </>
            ) : (
              <>
                <kbd className="kbd">↵</kbd> {shell ? "run" : "send"} <kbd className="kbd">⇧↵</kbd> newline
              </>
            )}
          </span>
          {s.streaming ? (
            <button className="composer-send stop" aria-label="Stop" title="Stop the run (Esc)" onClick={() => void s.abort()}>
              <Square size={12} strokeWidth={1.75} fill="currentColor" />
            </button>
          ) : (
            <button
              className="composer-send"
              aria-label={shell ? "Run in shell" : "Send"}
              title={!s.connected ? "omp is not connected" : canSend ? (shell ? "Run in shell (Enter)" : "Send (Enter)") : "Type a message to send"}
              disabled={!canSend}
              onClick={() => send()}
            >
              <ArrowUp size={16} strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
