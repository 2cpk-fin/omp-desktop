import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { homeDir } from "@tauri-apps/api/path";
import { CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import { savedObject, store, useStore, type SheetName } from "./store";
import { mod } from "./lib/platform";
import { TopBar } from "./components/TopBar";
import { Projects } from "./components/Projects";
import { Files } from "./components/Files";
import { TerminalPanel } from "./components/Terminal";
import { Chat } from "./components/Chat";
import { Activity } from "./components/Activity";
import { SubagentStrip, SubagentView } from "./components/Subagents";
import { Composer } from "./components/Composer";
import { Dialogs } from "./components/Dialogs";
import { SessionTree } from "./components/SessionTree";
import { SettingsPage } from "./components/settings/SettingsPage";
import { Btw } from "./components/Btw";

const SHEETS: Record<SheetName, { title: string; render: (arg?: string) => ReactNode }> = {
  tree: { title: "Session tree", render: () => <SessionTree /> },
  btw: { title: "Side question", render: () => <Btw /> },
  subagent: { title: "Subagent", render: (id) => <SubagentView id={id ?? ""} /> },
};

type Sizes = { rail: number; right: number; term: number };
const DEFAULT_SIZES: Sizes = { rail: 264, right: 400, term: 280 };
const STEP = 16;

function Splitter({
  axis,
  value,
  min,
  max,
  sign,
  label,
  onChange,
}: {
  axis: "x" | "y";
  value: number;
  min: number;
  max: number;
  /** +1 when dragging toward larger coordinates grows the pane, -1 when it shrinks it. */
  sign: 1 | -1;
  label: string;
  onChange: (value: number) => void;
}) {
  const clamp = (v: number) => Math.round(Math.max(min, Math.min(max, v)));
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    const start = axis === "x" ? e.clientX : e.clientY;
    el.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
    document.body.classList.add("resizing");
    document.body.classList.toggle("rows", axis === "y");
    const move = (ev: PointerEvent) => onChange(clamp(value + sign * ((axis === "x" ? ev.clientX : ev.clientY) - start)));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.classList.remove("dragging");
      document.body.classList.remove("resizing", "rows");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up, { once: true });
    el.addEventListener("pointercancel", up, { once: true });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const grow = axis === "x" ? "ArrowRight" : "ArrowDown";
    const shrink = axis === "x" ? "ArrowLeft" : "ArrowUp";
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    onChange(clamp(value + sign * (e.key === grow ? STEP : -STEP)));
  };
  return (
    <div
      className={`splitter ${axis}`}
      role="separator"
      tabIndex={0}
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

const TOAST_ICON: Record<string, typeof Info> = { error: CircleAlert, warning: TriangleAlert };

export function App() {
  const s = useStore();
  const [sizes, setSizes] = useState<Sizes>(() => ({ ...DEFAULT_SIZES, ...savedObject("sizes") }));
  const [windowWidth, setWindowWidth] = useState(window.innerWidth);
  const resize = (patch: Partial<Sizes>) =>
    setSizes((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem("sizes", JSON.stringify(next));
      return next;
    });

  useEffect(() => {
    const saved = localStorage.getItem("cwd");
    (saved ? Promise.resolve(saved) : homeDir()).then((cwd) => void store.open(cwd));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "`") store.togglePane("terminal");
      else if (mod(e) && e.altKey && e.code === "KeyB") store.togglePane("files");
      // Outside macOS Ctrl+B belongs to the shell while the terminal has focus.
      else if (mod(e) && !e.altKey && !e.shiftKey && e.code === "KeyB" && !(e.ctrlKey && (e.target as Element).closest?.(".xterm"))) store.togglePane("rail");
      else if (mod(e) && e.key === ",") store.page ? store.closeSettings() : store.openSettings();
      else return;
      e.preventDefault();
    };
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const { rail, files, terminal } = s.layout;
  // The settings page takes the conversation's and the right column's room.
  const right = (files || terminal) && !s.page;
  const sheet = s.sheet && SHEETS[s.sheet.name];
  // Too little room to sit beside the conversation: the sheet covers it instead.
  const sheetOverlays = windowWidth - (rail ? sizes.rail : 0) - (right ? sizes.right : 0) < 780;
  const style = { "--rail-w": `${sizes.rail}px`, "--right-w": `${sizes.right}px`, "--term-h": `${sizes.term}px` } as CSSProperties;

  return (
    <div className="app" style={style} data-rail={rail ? "on" : "off"} data-right={right ? "on" : "off"}>
      {rail && (
        <aside className="rail" aria-label="Projects">
          <div className="rail-top" data-tauri-drag-region />
          <div className="rail-body">
            <Projects />
          </div>
          <Splitter axis="x" sign={1} value={sizes.rail} min={200} max={380} label="Resize projects" onChange={(v) => resize({ rail: v })} />
        </aside>
      )}

      <main className="center">
        <TopBar />
        {s.page && <SettingsPage />}
        {/* Stays mounted under the settings page so the draft and scroll position survive. */}
        <div className="center-body" hidden={!!s.page}>
          <div className="conversation">
            {s.startError && (
              <div className="banner" role="alert">
                <div className="notice bad">
                  <b>omp is not running</b>
                  <pre className="selectable">{s.startError}</pre>
                  <button className="btn sm" onClick={() => void s.open(s.cwd)}>
                    Restart omp
                  </button>
                </div>
              </div>
            )}
            {!s.connected && !s.startError && (
              <div className="banner connecting" role="status">
                <span className="spinner" /> Starting omp…
              </div>
            )}
            <Chat />
            <div className="dock">
              <Activity />
              <SubagentStrip />
              <Composer />
            </div>
          </div>
          {sheet && s.sheet && (
            <aside
              className={sheetOverlays ? "sheet overlay" : "sheet"}
              aria-label={sheet.title}
              onKeyDown={(e) => {
                if (e.key === "Escape") store.closeSheet();
              }}
            >
              <div className="pane-head">
                <span className="pane-title grow">{sheet.title}</span>
                <button className="icon-btn" aria-label={`Close ${sheet.title}`} title="Close (Esc)" onClick={() => store.closeSheet()}>
                  <X size={16} strokeWidth={1.75} />
                </button>
              </div>
              <div className="sheet-body" key={`${s.sheet.name}:${s.sheet.arg ?? ""}`}>
                {sheet.render(s.sheet.arg)}
              </div>
            </aside>
          )}
        </div>
        <div className="toasts" role="status" aria-live="polite">
          {s.toasts.map((t) => {
            const Icon = TOAST_ICON[t.level] ?? Info;
            return (
              <div key={t.id} className={`toast ${t.level}`}>
                <Icon size={16} strokeWidth={1.75} />
                <div className="toast-text selectable">{t.text}</div>
                <button className="icon-btn sm" aria-label="Dismiss" onClick={() => store.dismissToast(t.id)}>
                  <X size={14} strokeWidth={1.75} />
                </button>
              </div>
            );
          })}
        </div>
      </main>

      {/* Stays mounted while hidden so terminals keep running. */}
      <aside className="right" aria-label="Files and terminal" hidden={!right}>
        <Splitter axis="x" sign={-1} value={sizes.right} min={280} max={760} label="Resize files and terminal" onChange={(v) => resize({ right: v })} />
        <section className="pane files-pane" aria-label="Files" hidden={!files}>
          <Files />
        </section>
        {files && terminal && (
          <Splitter axis="y" sign={-1} value={sizes.term} min={120} max={Math.max(120, window.innerHeight - 220)} label="Resize terminal" onChange={(v) => resize({ term: v })} />
        )}
        <section className={`pane term-pane ${files ? "" : "solo"}`} aria-label="Terminal" hidden={!terminal}>
          <TerminalPanel visible={terminal && right} />
        </section>
      </aside>

      <Dialogs />
    </div>
  );
}
