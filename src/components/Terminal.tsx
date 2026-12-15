import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ChevronDown, Eraser, Plus, SquareTerminal, X } from "lucide-react";
import { store, useStore } from "../store";

// One app-wide listener: output can arrive before a tab knows its PTY id, so it waits here.
const sinks = new Map<number, (data: string) => void>();
const early = new Map<number, string[]>();
void listen<{ id: number; data: string }>("pty-data", ({ payload }) => {
  const sink = sinks.get(payload.id);
  if (sink) sink(payload.data);
  else early.set(payload.id, [...(early.get(payload.id) ?? []), payload.data]);
});
const exits = new Map<number, () => void>();
void listen<number>("pty-exit", ({ payload }) => exits.get(payload)?.());

// Tokens are #rrggbb; xterm needs concrete colors, so blends are computed here.
const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => {
  const B = rgb(b);
  return `#${rgb(a).map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
};

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

/** Font from --mono and --fs-code; the px size falls back to the old default if the token is missing. */
function font() {
  const family = token("mono") || '"Google Sans Code", ui-monospace, monospace';
  return { fontFamily: family, fontSize: parseFloat(token("fs-code")) || 12.5 };
}

function theme(): ITheme {
  const [bg, fg, accent, ok, warn, bad] = ["surface-1", "text", "accent", "ok", "warn", "bad"].map(token);
  // The --ansi-* tokens win; the blends only cover a theme that lacks them.
  const ansi = (name: string, fallback: () => string) => token(`ansi-${name}`) || fallback();
  const magenta = ansi("magenta", () => mix(bad, accent, 0.5));
  const cyan = ansi("cyan", () => mix(ok, accent, 0.5));
  const bright = (c: string) => mix(c, fg, 0.35);
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: mix(bg, accent, 0.3),
    scrollbarSliderBackground: token("surface-4"),
    scrollbarSliderHoverBackground: token("border-strong"),
    scrollbarSliderActiveBackground: token("text-3"),
    black: ansi("black", () => token("surface-3")),
    red: ansi("red", () => bad),
    green: ansi("green", () => ok),
    yellow: ansi("yellow", () => warn),
    blue: ansi("blue", () => accent),
    magenta,
    cyan,
    white: ansi("white", () => token("text-2")),
    brightBlack: ansi("bright-black", () => token("text-3")),
    brightRed: ansi("bright-red", () => bright(bad)),
    brightGreen: ansi("bright-green", () => bright(ok)),
    brightYellow: ansi("bright-yellow", () => bright(warn)),
    brightBlue: ansi("bright-blue", () => bright(accent)),
    brightMagenta: ansi("bright-magenta", () => bright(magenta)),
    brightCyan: ansi("bright-cyan", () => bright(cyan)),
    brightWhite: ansi("bright-white", () => fg),
  };
}

/** xterm measures cells from the loaded font, so wait for it before opening or refitting. */
const loadFont = ({ fontFamily, fontSize }: { fontFamily: string; fontSize: number }) =>
  document.fonts.load(`${fontSize}px ${fontFamily}`).then(() => document.fonts.ready);

type Tab = { key: number; ptyId?: number; term?: Terminal };

function TermView({
  cwd,
  shown,
  onTerm,
  onReady,
  onExit,
}: {
  cwd: string;
  shown: boolean;
  onTerm: (term: Terminal) => void;
  onReady: (id: number) => void;
  onExit: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal>(null);
  const fitRef = useRef<FitAddon>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = host.current!;
    const initialFont = font();
    const term = new Terminal({
      ...initialFont,
      cursorBlink: true,
      scrollback: 10_000,
      minimumContrastRatio: 4.5,
      theme: theme(),
    });
    const fit = new FitAddon();
    termRef.current = term;
    fitRef.current = fit;
    term.loadAddon(fit);
    onTerm(term);
    // Hidden panes measure 0 wide; fitting then would shrink the PTY to nothing.
    const refit = () => el.clientWidth && fit.fit();
    const observer = new ResizeObserver(refit);
    let id: number | undefined;
    let disposed = false;
    const input = term.onData((data) => id !== undefined && void invoke("pty_write", { id, data }));
    const resized = term.onResize(({ cols, rows }) => id !== undefined && void invoke("pty_resize", { id, cols, rows }));
    const onThemeChange = () => {
      term.options.theme = theme();
      const next = font();
      void loadFont(next).then(() => {
        if (disposed) return;
        term.options.fontFamily = next.fontFamily;
        term.options.fontSize = next.fontSize;
        if (term.element) refit();
      });
    };
    window.addEventListener("themechange", onThemeChange);

    void loadFont(initialFont)
      .then(() => {
        if (disposed) return;
        term.open(el);
        refit();
        observer.observe(el);
        if (el.clientWidth) term.focus();
        return invoke<number>("pty_spawn", { cwd, cols: term.cols, rows: term.rows }).then(
          (ptyId) => {
            if (disposed) return void invoke("pty_kill", { id: ptyId });
            id = ptyId;
            sinks.set(ptyId, (d) => term.write(d));
            exits.set(ptyId, onExit);
            for (const chunk of early.get(ptyId) ?? []) term.write(chunk);
            early.delete(ptyId);
            onReady(ptyId);
          },
          (e) => !disposed && setError(String(e)),
        );
      });

    return () => {
      disposed = true;
      window.removeEventListener("themechange", onThemeChange);
      observer.disconnect();
      input.dispose();
      resized.dispose();
      if (id !== undefined) {
        sinks.delete(id);
        exits.delete(id);
        void invoke("pty_kill", { id });
      }
      term.dispose();
    };
    // cwd is fixed for a tab's lifetime; a new folder opens new tabs.
  }, []);

  useEffect(() => {
    if (!shown || !host.current?.clientWidth || !termRef.current?.element) return;
    fitRef.current?.fit();
    termRef.current.focus();
  }, [shown]);

  return (
    <div className="term-view" hidden={!shown}>
      {error ? (
        <div className="term-error">
          <div className="notice bad selectable" role="alert">
            <span>
              The shell did not start: <span className="mono">{error}</span>. Close this tab and open a new terminal.
            </span>
          </div>
        </div>
      ) : (
        <div className="term-host" ref={host} />
      )}
    </div>
  );
}

export function TerminalPanel({ visible }: { visible: boolean }) {
  useStore();
  const cwd = store.cwd;
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const queued = useRef("");
  const base = useRef(""); // the folder the open tabs run in
  const opened = useRef(false); // the first tab for this folder was already opened

  const add = () => {
    const key = ++seq.current;
    setTabs((t) => [...t, { key }]);
    setActive(key);
  };
  const close = (key: number) => setTabs((t) => t.filter((x) => x.key !== key));
  const focusKey = useRef(0);
  // User close: the right neighbour (else the left one) becomes active and takes focus.
  const closeTab = (key: number) => {
    const i = tabs.findIndex((t) => t.key === key);
    const next = tabs[i + 1] ?? tabs[i - 1];
    if (next && tabs[i] === shown) {
      setActive(next.key);
      focusKey.current = next.key;
    }
    close(key);
  };
  useEffect(() => {
    if (!focusKey.current) return;
    document.getElementById(`term-tab-${focusKey.current}`)?.focus();
    focusKey.current = 0;
  }, [tabs]);
  const patch = (key: number, p: Partial<Tab>) => setTabs((t) => t.map((x) => (x.key === key ? { ...x, ...p } : x)));
  // After a close, fall back to the newest remaining tab.
  const shown = tabs.find((t) => t.key === active) ?? tabs.at(-1);
  const [shell, setShell] = useState("Terminal");
  useEffect(() => void invoke<string>("pty_shell").then(setShell), []);
  const label = (i: number) => (tabs.length > 1 ? `${shell} ${i + 1}` : shell);

  // A new folder starts over with a fresh shell; the first tab opens once the pane shows.
  useEffect(() => {
    if (cwd !== base.current) {
      base.current = cwd;
      opened.current = false;
      setTabs([]);
    }
    if (visible && cwd && !opened.current) {
      opened.current = true;
      add();
    }
  }, [visible, cwd]);

  useEffect(() => {
    store.runInTerminal = (code: string) => {
      store.setPane("terminal", true);
      if (shown?.ptyId !== undefined) return void invoke("pty_write", { id: shown.ptyId, data: `${code}\n` });
      queued.current = code;
      if (!tabs.length && cwd) {
        opened.current = true;
        add();
      }
    };
  }, [shown, tabs.length, cwd]);

  const onTabKey = (e: React.KeyboardEvent) => {
    if (shown && e.key === "Delete") return closeTab(shown.key);
    if (!shown || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const i = tabs.indexOf(shown) + (e.key === "ArrowRight" ? 1 : -1);
    const next = tabs[(i + tabs.length) % tabs.length];
    setActive(next.key);
    document.getElementById(`term-tab-${next.key}`)?.focus();
  };

  return (
    <div className="term">
      <div className="pane-head term-head">
        <div className="tabs" role="tablist" aria-label="Terminals" onKeyDown={onTabKey}>
          {tabs.map((t, i) => (
            <span key={t.key} role="presentation" className={`term-tab ${t === shown ? "active" : ""}`}>
              <button
                id={`term-tab-${t.key}`}
                role="tab"
                className="tab"
                aria-selected={t === shown}
                aria-keyshortcuts="Delete"
                tabIndex={t === shown ? 0 : -1}
                title={`${label(i)} (Delete closes it)`}
                onClick={() => setActive(t.key)}
              >
                <SquareTerminal size={14} strokeWidth={1.75} aria-hidden />
                <span className="truncate">{label(i)}</span>
              </button>
              {/* Mouse affordance only: keyboard and screen-reader users close with Delete on the tab, so the tablist holds only tabs. */}
              <button className="icon-btn sm term-tab-close" tabIndex={-1} aria-hidden onClick={() => closeTab(t.key)} title={`Close ${label(i)}`}>
                <X size={14} strokeWidth={1.75} />
              </button>
            </span>
          ))}
        </div>
        <button
          className="icon-btn sm"
          onClick={add}
          disabled={!cwd}
          aria-label="New terminal"
          title={cwd ? "New terminal" : "Open a folder to start a terminal"}
        >
          <Plus size={14} strokeWidth={1.75} />
        </button>
        <span className="term-spacer" />
        <button
          className="icon-btn sm"
          onClick={() => shown?.term?.clear()}
          disabled={!shown?.term}
          aria-label="Clear terminal"
          title={shown ? "Clear terminal" : "No terminal to clear"}
        >
          <Eraser size={14} strokeWidth={1.75} />
        </button>
        <button className="icon-btn sm" onClick={() => store.setPane("terminal", false)} aria-label="Hide terminal" title="Hide terminal">
          <ChevronDown size={14} strokeWidth={1.75} />
        </button>
      </div>
      <div className="term-body">
        {tabs.map((t) => (
          <TermView
            key={t.key}
            cwd={cwd}
            shown={visible && t === shown}
            onTerm={(term) => patch(t.key, { term })}
            onReady={(id) => {
              patch(t.key, { ptyId: id });
              if (!queued.current) return;
              void invoke("pty_write", { id, data: `${queued.current}\n` });
              queued.current = "";
            }}
            onExit={() => close(t.key)}
          />
        ))}
        {!tabs.length && (
          <div className="empty-state term-empty">
            <SquareTerminal size={20} strokeWidth={1.75} aria-hidden />
            <p>{cwd ? `No terminal open. Start a shell in ${cwd}.` : "Open a folder to start a terminal in it."}</p>
            <button className="btn sm" onClick={add} disabled={!cwd}>
              <Plus size={14} strokeWidth={1.75} />
              New terminal
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
