import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Check, ShieldAlert } from "lucide-react";
import flexFont from "../assets/fonts/google-sans-flex-latin.woff2?url";
import codeFont from "../assets/fonts/google-sans-code-latin.woff2?url";
import { store, stripAnsi, useStore } from "../store";
import { isMac, mod } from "../lib/platform";
import type { AskQuestion, UiRequest } from "../types";

type Reply = (reply: Record<string, unknown>) => void;

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), iframe, [href], [tabindex]:not([tabindex="-1"])';

function Modal({
  title,
  approval,
  position,
  children,
  onCancel,
}: {
  title: string;
  approval?: boolean;
  position: string;
  children: React.ReactNode;
  onCancel: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = box.current;
    if (el) (el.querySelector<HTMLElement>("[data-autofocus]") ?? el.querySelector<HTMLElement>(FOCUSABLE) ?? el).focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // The dialog blocks the agent, so Esc answers it instead of closing the sheet behind it.
        e.preventDefault();
        e.stopPropagation();
        onCancel();
        return;
      }
      const el = box.current;
      if (e.key !== "Tab" || !el) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!el.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);
  return (
    <div className="dialog-scrim" onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="dialog-head">
          {approval && <ShieldAlert className="dialog-head-icon" size={16} strokeWidth={1.75} aria-hidden />}
          <h2 id={titleId} className="dialog-title selectable">
            {title}
          </h2>
          {position && <span className="badge num">{position}</span>}
        </header>
        {children}
      </div>
    </div>
  );
}

function Mark({ kind }: { kind: "radio" | "checkbox" }) {
  return (
    <span className={`dialog-mark ${kind}`} aria-hidden>
      {kind === "checkbox" && <Check size={12} strokeWidth={1.75} />}
    </span>
  );
}

/** Up and Down move focus between the option rows. */
function moveFocus(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button"));
  const i = items.indexOf(document.activeElement as HTMLElement);
  items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
}

// omp's own tool-approval labels (Approve, Approve Once, Deny); other approval options stay rows.
const APPROVE = ["Approve", "Approve Once"];

function Select({ r, reply }: { r: UiRequest & { initialIndex?: number }; reply: Reply }) {
  const options = r.options ?? [];
  const approve = r.approval ? options.findIndex((l) => APPROVE.includes(l)) : -1;
  const deny = r.approval ? options.indexOf("Deny") : -1;
  const focus = (i: number) => (i === r.initialIndex ? true : undefined);
  const rows = options.map((label, i) => ({ label, i })).filter(({ i }) => i !== approve && i !== deny);
  return (
    <>
      {rows.length > 0 && (
        <div className="dialog-content">
          <div className="dialog-options" onKeyDown={moveFocus}>
            {rows.map(({ label, i }) => {
              const on = r.selectionMarker && i < (r.markableCount ?? Infinity) ? (r.checkedIndices?.includes(i) ?? false) : undefined;
              const description = r.optionDetails?.[i]?.description;
              return (
                <button key={i} className="dialog-option" data-autofocus={focus(i)} aria-pressed={on} onClick={() => reply({ value: label })}>
                  {on !== undefined && r.selectionMarker && <Mark kind={r.selectionMarker} />}
                  <span className="dialog-option-text">
                    <span className="dialog-option-label">{stripAnsi(label)}</span>
                    {description && <span className="dialog-option-desc">{stripAnsi(description)}</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="dialog-actions">
        {deny < 0 && (
          <button className="btn quiet" onClick={() => reply({ cancelled: true })}>
            Cancel
          </button>
        )}
        {deny >= 0 && (
          <button className="btn" data-autofocus={focus(deny)} title={r.optionDetails?.[deny]?.description} onClick={() => reply({ value: options[deny] })}>
            {options[deny]}
          </button>
        )}
        {approve >= 0 && (
          <button
            className="btn danger"
            data-autofocus={focus(approve)}
            title={r.optionDetails?.[approve]?.description}
            onClick={() => reply({ value: options[approve] })}
          >
            {options[approve]}
          </button>
        )}
      </div>
    </>
  );
}

function TextAnswer({ r, reply, multiline }: { r: UiRequest; reply: Reply; multiline: boolean }) {
  const [value, setValue] = useState(r.prefill ?? "");
  const label = stripAnsi(r.title ?? "Answer");
  return (
    <form
      className="dialog-form"
      onSubmit={(e) => {
        e.preventDefault();
        reply({ value });
      }}
    >
      <div className="dialog-content">
        {multiline ? (
          <textarea
            className="textarea dialog-editor"
            data-autofocus
            aria-label={label}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && mod(e) && e.currentTarget.form?.requestSubmit()}
          />
        ) : (
          <input
            className="input"
            data-autofocus
            aria-label={label}
            type={r.secret ? "password" : "text"}
            autoComplete={r.secret ? "off" : undefined}
            placeholder={r.placeholder}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
      </div>
      <div className="dialog-actions">
        {multiline && (
          <span className="dialog-hint">
            <span className="kbd">{isMac ? "⌘" : "Ctrl"}</span>
            <span className="kbd">Enter</span> submits
          </span>
        )}
        <button type="button" className="btn quiet" onClick={() => reply({ cancelled: true })}>
          Cancel
        </button>
        <button type="submit" className="btn primary">
          Submit
        </button>
      </div>
    </form>
  );
}

function Ask({ r, reply }: { r: UiRequest; reply: Reply }) {
  const questions = r.questions ?? [];
  const [picked, setPicked] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, q.recommended !== undefined && q.options[q.recommended] ? [q.options[q.recommended].label] : []])),
  );
  const [other, setOther] = useState<Record<string, string>>({});
  const toggle = (q: AskQuestion, label: string) => {
    // Picking an option on a single-select replaces its free-text answer.
    if (!q.multi) setOther((o) => ({ ...o, [q.id]: "" }));
    setPicked((p) => {
      const cur = p[q.id] ?? [];
      const next = q.multi ? (cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label]) : [label];
      return { ...p, [q.id]: next };
    });
  };
  const submit = () =>
    reply({
      answers: questions.map((q) => {
        const custom = other[q.id]?.trim();
        // A single-select takes either an option or free text, not both.
        const selected = !q.multi && custom ? [] : (picked[q.id] ?? []);
        return { id: q.id, selectedOptions: selected, ...(custom ? { customInput: custom } : {}) };
      }),
    });
  return (
    <>
      <div className="dialog-content">
        {questions.map((q) => {
          const typed = !q.multi && !!other[q.id]?.trim();
          return (
            <fieldset key={q.id} className="dialog-question">
              <legend className="dialog-legend">
                {q.header && <span className="badge">{q.header}</span>} {q.question}
              </legend>
              <div className="dialog-options">
                {q.options.map((o, i) => (
                  <label key={o.label} className="dialog-option">
                    <input
                      className="dialog-native"
                      type={q.multi ? "checkbox" : "radio"}
                      name={q.id}
                      checked={!typed && (picked[q.id] ?? []).includes(o.label)}
                      onChange={() => toggle(q, o.label)}
                    />
                    <Mark kind={q.multi ? "checkbox" : "radio"} />
                    <span className="dialog-option-text">
                      <span className="dialog-option-label">
                        {o.label}
                        {q.recommended === i && <span className="badge accent">Recommended</span>}
                      </span>
                      {o.description && <span className="dialog-option-desc">{o.description}</span>}
                    </span>
                  </label>
                ))}
              </div>
              <input
                className="input dialog-other"
                placeholder={q.multi ? "Add another answer" : "Or type your own answer"}
                aria-label={`Your own answer: ${q.question}`}
                value={other[q.id] ?? ""}
                onChange={(e) => setOther({ ...other, [q.id]: e.target.value })}
              />
            </fieldset>
          );
        })}
      </div>
      <div className="dialog-actions">
        <button className="btn quiet" onClick={() => reply({ cancelled: true })}>
          Cancel
        </button>
        <button className="btn primary" onClick={submit}>
          Submit
        </button>
      </div>
    </>
  );
}

const FRAME_TOKENS = [
  "bg", "surface-2", "surface-3", "border", "border-strong", "text", "text-2", "text-3", "accent", "accent-soft",
  "font", "mono", "fs-xs", "fs-sm", "fs-md", "fs-lg", "fs-code", "r-2", "s-1", "s-2", "s-3", "s-4", "fast",
];

/** The live theme for the iframe: its first `<style>`, rewritten in place on `themechange` so a half-filled form keeps its input. */
function frameTheme() {
  const cs = getComputedStyle(document.documentElement);
  const vars = FRAME_TOKENS.map((t) => `--${t}:${cs.getPropertyValue(`--${t}`)};`).join("");
  const tick = encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='${cs.getPropertyValue("--on-accent").trim()}' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'><path d='M3.5 8.5l3 3 6-7'/></svg>`,
  );
  // Same color-scheme as the app on both sides, or the iframe paints an opaque backdrop.
  return `:root{color-scheme:${cs.colorScheme};${vars}--tick:url("data:image/svg+xml,${tick}")}`;
}

/** The iframe cannot see the app stylesheet, so this copies the fonts and form styling into its document. */
function frameCss() {
  const field = "input:not([type=radio]):not([type=checkbox]):not([type=range]):not([type=hidden])";
  return `
@font-face{font-family:"Google Sans Flex";font-weight:100 1000;font-display:swap;src:url("${flexFont}") format("woff2")}
@font-face{font-family:"Google Sans Code";font-weight:300 800;font-display:swap;src:url("${codeFont}") format("woff2")}
*,*::before,*::after{box-sizing:border-box}
html{font:400 var(--fs-md)/1.55 var(--font);color:var(--text);background:transparent;-webkit-font-smoothing:antialiased}
body{margin:0;display:flow-root}
::selection{background:var(--accent-soft)}
form{display:flex;flex-direction:column;gap:var(--s-4);margin:0}
p,ul,ol{margin:0 0 var(--s-2)}
ul,ol{padding-left:1.4em}
h1,h2,h3,h4,h5,h6{margin:0 0 var(--s-2);font-size:var(--fs-lg);font-weight:600;line-height:1.35}
a{color:var(--accent);text-underline-offset:2px}
hr{border:0;border-top:1px solid var(--border);margin:var(--s-3) 0}
fieldset{display:flex;flex-direction:column;gap:2px;min-width:0;margin:0;padding:0;border:0}
legend{padding:0;margin-bottom:var(--s-2);font-weight:500;color:var(--text)}
label{display:flex;align-items:center;gap:var(--s-2);min-height:34px;padding:var(--s-1) var(--s-2);border-radius:var(--r-2);transition:background var(--fast)}
label:has(input[type=radio],input[type=checkbox]){cursor:pointer}
label:has(input[type=radio],input[type=checkbox]):hover{background:var(--surface-2)}
label:has(input:checked){background:var(--accent-soft)}
label>${field},label>select,label>textarea{flex:1;min-width:0}
input[type=radio],input[type=checkbox]{appearance:none;-webkit-appearance:none;flex:none;width:16px;height:16px;margin:0;border:1.5px solid var(--text-3);background:transparent;cursor:pointer;transition:border-color var(--fast),background var(--fast)}
input[type=radio]{border-radius:50%}
input[type=checkbox]{border-radius:4px}
input[type=radio]:checked{border-color:var(--accent);background:radial-gradient(var(--accent) 0 3.5px,transparent 4px)}
input[type=checkbox]:checked{border-color:var(--accent);background:var(--accent) var(--tick) center/12px no-repeat}
${field},select,textarea{min-height:32px;padding:6px 10px;border:1px solid var(--border-strong);border-radius:var(--r-2);background:var(--bg);color:var(--text);font:inherit;transition:border-color var(--fast)}
${field}:hover,select:hover,textarea:hover{border-color:var(--text-3)}
textarea{width:100%;min-height:88px;resize:vertical;line-height:1.5}
input[type=range]{accent-color:var(--accent)}
::placeholder{color:var(--text-3);opacity:1}
:focus{outline:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
${field}:focus-visible,select:focus-visible,textarea:focus-visible{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
:disabled{opacity:.45;cursor:default}
table{width:100%;border-collapse:collapse;font-size:var(--fs-sm);margin:0 0 var(--s-2)}
th,td{padding:var(--s-1) var(--s-2);border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
th{color:var(--text-2);font-weight:500}
pre,code{font-family:var(--mono);font-size:var(--fs-code)}
pre{margin:0 0 var(--s-2);padding:var(--s-3);background:var(--bg);border:1px solid var(--border);border-radius:var(--r-2);overflow:auto;white-space:pre;line-height:1.5}
:not(pre)>code{padding:1px 5px;border-radius:4px;background:var(--surface-3)}
pre.mermaid::before{content:"Mermaid diagram source";display:block;margin-bottom:var(--s-2);font:500 var(--fs-xs)/1.4 var(--font);color:var(--text-3)}
img,video{max-width:100%;height:auto;border-radius:var(--r-2)}
svg{max-width:100%}
booldeck,card{display:block}
card[hidden]{display:none}
`;
}

type FormValue = string | number | string[];

/** Reads a sandboxed form the way the RPC `form` reply expects (rpc.md, Inbound response). */
function collect(form: ParentNode): Record<string, FormValue> {
  const data: Record<string, FormValue> = {};
  const groups = new Map<string, HTMLInputElement[]>();
  for (const el of Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select"))) {
    if (el.disabled || el.dataset.otherFor !== undefined || !el.name) continue;
    if (el.tagName === "SELECT") {
      const select = el as HTMLSelectElement;
      if (select.multiple) data[el.name] = Array.from(select.selectedOptions, (o) => o.value);
      else if (select.value !== "") data[el.name] = select.value;
    } else if (el.type === "radio" || el.type === "checkbox") {
      groups.set(el.name, [...(groups.get(el.name) ?? []), el as HTMLInputElement]);
    } else if (el.type === "number" || el.type === "range") {
      if (el.value !== "") data[el.name] = Number(el.value);
    } else {
      data[el.name] = el.value;
    }
  }
  for (const [name, inputs] of groups) {
    const other = form.querySelector<HTMLInputElement>(`input[data-other-for="${CSS.escape(name)}"]`)?.value.trim();
    const checked = inputs.filter((i) => i.checked).map((i) => i.value);
    if (inputs[0].type === "radio") {
      const value = other || checked[0];
      if (value) data[name] = value;
    } else if (inputs.length > 1) {
      data[name] = other ? [...checked, other] : checked;
    } else if (checked[0]) {
      data[name] = checked[0];
    }
  }
  return data;
}

/** Radio and checkbox groups of two or more options get a free-text "Other" answer. */
function addOtherFields(doc: Document) {
  const byName = new Map<string, HTMLInputElement[]>();
  for (const el of Array.from(doc.querySelectorAll<HTMLInputElement>("input[type=radio][name], input[type=checkbox][name]"))) {
    byName.set(el.name, [...(byName.get(el.name) ?? []), el]);
  }
  for (const [name, inputs] of byName) {
    const hasOther = inputs.some((i) => i.closest("label")?.textContent?.trim().toLowerCase() === "other");
    if (inputs.length < 2 || hasOther) continue;
    const last = inputs[inputs.length - 1];
    const label = doc.createElement("label");
    label.textContent = "Other: ";
    const field = doc.createElement("input");
    field.type = "text";
    field.dataset.otherFor = name;
    label.append(field);
    (last.closest("label") ?? last).after(label);
  }
}

/** One `<card>` of a `<booldeck>`; labels fall back from the card to the deck to Yes/No. */
type Card = { el: HTMLElement; name: string; yes: string; no: string };
// true and false are verdicts, null is a skip, undefined is not answered yet.
type Verdict = boolean | null | undefined;

function Form({ r, reply }: { r: UiRequest; reply: Reply }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [srcDoc] = useState(
    () => `<!doctype html><meta charset="utf-8"><style>${frameTheme()}</style><style>${frameCss()}</style>${r.html ?? ""}`,
  );
  const [error, setError] = useState("");
  const [deck, setDeck] = useState<Card[]>();
  const [at, setAt] = useState(0);
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const cancel = () => reply({ cancelled: true });

  const decide = (v: boolean | null) => {
    if (!deck || at >= deck.length) return;
    const next = verdicts.with(at, v);
    setVerdicts(next);
    // Move to the next unanswered card after this one, wrapping; past the end means every card has an answer.
    let k = 1;
    while (k < deck.length && next[(at + k) % deck.length] !== undefined) k++;
    setAt(k < deck.length ? (at + k) % deck.length : deck.length);
  };

  useEffect(() => deck?.forEach((c, i) => void (c.el.hidden = i !== at)), [deck, at]);

  useEffect(() => {
    // shortcut: a theme change before the iframe loads is missed until the next change; the window is milliseconds.
    const onTheme = () => {
      const style = frame.current?.contentDocument?.querySelector("style");
      if (style) style.textContent = frameTheme();
    };
    window.addEventListener("themechange", onTheme);
    return () => window.removeEventListener("themechange", onTheme);
  }, []);

  useEffect(() => {
    if (!deck) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element | null)?.closest?.("input, textarea, select")) return;
      if (e.key === "ArrowRight") decide(true);
      else if (e.key === "ArrowLeft") decide(false);
      else return;
      e.preventDefault();
    };
    const doc = frame.current?.contentDocument;
    window.addEventListener("keydown", onKey);
    doc?.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      doc?.removeEventListener("keydown", onKey);
    };
  });

  const submit = () => {
    // A bare <booldeck> has no <form>, so the body holds its cards.
    const doc = frame.current?.contentDocument;
    const form = doc?.querySelector("form") ?? doc?.body;
    if (!form) return reply({ cancelled: true });
    const invalid = form.querySelector<HTMLInputElement>(":invalid");
    if (invalid) {
      setError(`${invalid.name || "A field"}: ${invalid.validationMessage}`);
      invalid.focus();
      return;
    }
    const data: Record<string, FormValue | boolean> = collect(form);
    deck?.forEach((c, i) => {
      const v = verdicts[i];
      if (c.name && typeof v === "boolean") data[c.name] = v;
    });
    reply({ data });
  };

  const card = deck?.[at];
  return (
    <>
      <div className="dialog-content">
        <div className={deck ? "dialog-deck" : undefined}>
          {/* No allow-scripts: model-written HTML renders but cannot run code. allow-same-origin lets this side read the fields. */}
          <iframe
            ref={frame}
            className="dialog-frame"
            sandbox="allow-same-origin"
            title="Question from omp"
            srcDoc={srcDoc}
            onLoad={() => {
              const el = frame.current;
              const doc = el?.contentDocument;
              if (!el || !doc) return;
              addOtherFields(doc);
              doc.addEventListener("keydown", (e) => e.key === "Escape" && cancel());
              const cards = Array.from(doc.querySelectorAll<HTMLElement>("booldeck card"));
              if (cards.length) {
                const label = (c: HTMLElement, k: "yes" | "no") =>
                  c.getAttribute(k)?.trim() || c.closest("booldeck")?.getAttribute(k)?.trim() || (k === "yes" ? "Yes" : "No");
                setDeck(cards.map((c) => ({ el: c, name: c.getAttribute("name") ?? "", yes: label(c, "yes"), no: label(c, "no") })));
                setVerdicts(cards.map(() => undefined));
              }
              const fit = () => (el.style.height = `${doc.body.scrollHeight}px`);
              new ResizeObserver(fit).observe(doc.body);
              fit();
            }}
          />
          {deck && (
            <div className="dialog-deck-controls">
              <div className="dialog-deck-bar">
                <button className="btn quiet sm" disabled={at === 0} title={at === 0 ? "This is the first card" : "Previous card"} onClick={() => setAt(at - 1)}>
                  <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
                  Back
                </button>
                <span className="dialog-deck-count num" aria-live="polite">
                  {card ? `${at + 1} of ${deck.length}` : `All ${deck.length} answered`}
                </span>
              </div>
              {card ? (
                <div className="dialog-deck-choices">
                  <button className="btn" aria-pressed={verdicts[at] === false} title={`${card.no} (Left arrow)`} onClick={() => decide(false)}>
                    {card.no}
                  </button>
                  <button className="btn quiet" aria-pressed={verdicts[at] === null} onClick={() => decide(null)}>
                    Skip
                  </button>
                  <button
                    className="btn primary"
                    data-autofocus
                    aria-pressed={verdicts[at] === true}
                    title={`${card.yes} (Right arrow)`}
                    onClick={() => decide(true)}
                  >
                    {card.yes}
                  </button>
                </div>
              ) : (
                <p className="dialog-deck-done">Every card has an answer. Submit to send them, or go back to change one.</p>
              )}
            </div>
          )}
        </div>
        {error && (
          <p className="notice bad selectable" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="dialog-actions">
        <button className="btn quiet" onClick={cancel}>
          Cancel
        </button>
        <button className="btn primary" onClick={submit}>
          {deck && verdicts.includes(undefined) ? "Submit the cards so far" : "Submit"}
        </button>
      </div>
    </>
  );
}

const METHODS = ["select", "confirm", "input", "editor", "ask", "form"];

export function Dialogs() {
  const s = useStore();
  const r = s.dialogs[0];
  const open = !!r;
  const opener = useRef<HTMLElement | null>(null);
  // Runs before the modal's focus effect, so it records what had focus in the app.
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement as HTMLElement | null;
    else {
      opener.current?.focus();
      opener.current = null;
    }
  }, [open]);
  if (!r) return null;
  const reply: Reply = (payload) => store.active.answer(r, payload);
  const cancel = () => reply(r.method === "confirm" ? { confirmed: false } : { cancelled: true });
  const title = r.title ? stripAnsi(r.title) : r.approval ? "Permission needed" : r.method === "form" || r.method === "ask" ? "omp asks" : "omp needs an answer";
  return (
    <Modal key={r.id} title={title} approval={r.approval} position={s.dialogs.length > 1 ? `1 of ${s.dialogs.length}` : ""} onCancel={cancel}>
      {r.message && <p className="dialog-message selectable">{stripAnsi(r.message)}</p>}
      {r.method === "select" && <Select r={r} reply={reply} />}
      {r.method === "confirm" && (
        <div className="dialog-actions">
          <button className="btn" onClick={() => reply({ confirmed: false })}>
            No
          </button>
          <button className="btn primary" data-autofocus onClick={() => reply({ confirmed: true })}>
            Yes
          </button>
        </div>
      )}
      {r.method === "input" && <TextAnswer r={r} reply={reply} multiline={false} />}
      {r.method === "editor" && <TextAnswer r={r} reply={reply} multiline />}
      {r.method === "ask" && <Ask r={r} reply={reply} />}
      {r.method === "form" && <Form r={r} reply={reply} />}
      {!METHODS.includes(r.method) && (
        <>
          <div className="dialog-content">
            <p className="notice">omp sent a “{r.method}” request this app cannot show. Dismiss it so omp can continue.</p>
          </div>
          <div className="dialog-actions">
            <button className="btn primary" onClick={cancel}>
              Dismiss
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
