import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  Eraser,
  FileStack,
  FolderTree,
  ListTree,
  MessageCircleQuestion,
  PanelLeft,
  Plus,
  RotateCw,
  Settings,
  Shrink,
  SquareTerminal,
  Target,
} from "lucide-react";
import { useStore } from "../store";
import { MOD } from "../lib/platform";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function SessionTitle() {
  const s = useStore();
  const title = s.state.sessionName || s.sessions.find((x) => x.path === s.state.sessionFile)?.title || "New session";
  const [draft, setDraft] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);

  useEffect(() => {
    if (draft !== null || !refocus.current) return;
    refocus.current = false;
    button.current?.focus();
  }, [draft]);

  const save = async () => {
    const name = draft?.trim();
    setDraft(null);
    // omp rejects an empty name, so an empty draft means cancel.
    if (!name || name === title) return;
    try {
      await s.call({ type: "set_session_name", name });
      await Promise.all([s.refresh(), s.loadSessions()]);
    } catch (e) {
      s.toast("error", `Could not rename the session: ${errorText(e)}`);
    }
  };

  if (draft !== null)
    return (
      <input
        className="input sm topbar-title-input"
        aria-label="Session title"
        autoFocus
        value={draft}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") refocus.current = true;
          // Without this the same key press also clicks the button that takes focus back.
          if (e.key === "Enter") e.preventDefault();
          if (e.key === "Enter") void save();
          if (e.key === "Escape") setDraft(null);
        }}
      />
    );
  return (
    <button
      ref={button}
      className="topbar-title truncate"
      disabled={!s.connected}
      title={s.connected ? `${title} (click to rename)` : title}
      onClick={() => setDraft(title)}
    >
      {title}
    </button>
  );
}

function Menu({ onClose }: { onClose: (refocus: boolean) => void }) {
  const s = useStore();
  const ref = useRef<HTMLDivElement>(null);
  const busy = s.streaming ? "Unavailable while omp is working" : undefined;

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const outside = (e: PointerEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      onClose(true);
    } else if (next !== undefined && items.length) {
      e.preventDefault();
      items[(next + items.length) % items.length].focus();
    }
  };

  const item = (Icon: typeof Plus, label: string, action: () => unknown, disabled = false, why?: string) => (
    <button
      role="menuitem"
      className="menu-item"
      disabled={disabled}
      title={disabled ? why : undefined}
      onClick={() => {
        onClose(true);
        void action();
      }}
    >
      <Icon size={14} strokeWidth={1.75} className="topbar-menu-icon" />
      {label}
    </button>
  );

  const offline = !s.connected;
  const notRunning = "omp is not running";
  return (
    <div ref={ref} className="popover menu topbar-menu" role="menu" aria-label="Session actions" onKeyDown={onKeyDown}>
      {item(Plus, "New session", () => s.newSession(), offline, notRunning)}
      {item(Eraser, "Clear context", async () => {
        const r = await s.run<{ droppedCount?: number }>({ type: "clear_context" });
        if (!r) return;
        s.toast("info", `Cleared ${r.droppedCount ?? 0} messages from context`);
        await Promise.all([s.loadHistory(), s.refresh()]);
      }, offline || s.streaming, busy ?? notRunning)}
      {item(Shrink, "Compact context", () => s.active.compact(), offline || s.streaming, busy ?? notRunning)}
      {item(FileStack, "Hand off to a new session", async () => {
        s.toast("info", "Writing the handoff summary…");
        try {
          const r = await s.call<{ savedPath?: string } | null>({ type: "handoff" });
          if (!r) return s.toast("info", "Nothing to hand off yet");
          await Promise.all([s.loadHistory(), s.refresh(), s.loadSessions()]);
        } catch (e) {
          s.toast("error", `Handoff failed: ${errorText(e)}`);
        }
      }, offline || s.streaming, busy ?? notRunning)}
      <div className="menu-sep" role="separator" />
      {item(Download, "Export session to HTML", () => s.active.exportHtml(), offline, notRunning)}
      {item(Copy, "Copy last reply", async () => {
        const r = await s.run<{ text?: string }>({ type: "get_last_assistant_text" });
        if (!r) return;
        if (!r.text) return s.toast("info", "No reply to copy yet");
        try {
          await navigator.clipboard.writeText(r.text);
          s.toast("info", "Copied the last reply");
        } catch (e) {
          s.toast("error", `Could not copy: ${errorText(e)}`);
        }
      }, offline, notRunning)}
      <div className="menu-sep" role="separator" />
      {item(Settings, "Settings", () => s.openSettings())}
      {item(RotateCw, "Restart omp", () => s.restart(), !s.cwd, "Open a project first")}
    </div>
  );
}

export function TopBar() {
  const s = useStore();
  const [menu, setMenu] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const usage = s.state.contextUsage;
  const goal = s.state.goal?.objective;
  const project = s.cwd.split("/").filter(Boolean).pop() || "/";
  const statuses = Object.entries(s.statuses);
  const dot = s.connected ? (s.streaming ? "busy" : "ok") : "bad";
  const offline = !s.connected ? "omp is not running" : undefined;

  const closeMenu = useCallback((refocus: boolean) => {
    setMenu(false);
    if (refocus) menuBtn.current?.focus();
  }, []);

  return (
    <header className="topbar" data-tauri-drag-region>
      <button
        className="icon-btn"
        aria-label="Projects"
        aria-pressed={s.layout.rail}
        title={`Projects (${MOD}B)`}
        onClick={() => s.togglePane("rail")}
      >
        <PanelLeft size={16} strokeWidth={1.75} />
      </button>

      <nav className="topbar-crumb" aria-label="Session" data-tauri-drag-region>
        <span
          className={`dot ${dot}`}
          role="img"
          aria-label={s.connected ? (s.streaming ? "omp is working" : "omp connected") : "omp not running"}
          title={s.connected ? (s.streaming ? "omp is working" : "omp connected") : s.startError || "omp not running"}
        />
        <span className="topbar-project truncate selectable" title={s.cwd}>
          {project}
        </span>
        <ChevronRight size={14} strokeWidth={1.75} className="topbar-sep" aria-hidden />
        <SessionTitle />
      </nav>

      <div className="topbar-spacer" data-tauri-drag-region />

      {statuses.length > 0 && (
        <div className="topbar-statuses" data-tauri-drag-region>
          {statuses.map(([k, v]) => (
            <span key={k} className="topbar-status truncate" title={v}>
              {v}
            </span>
          ))}
        </div>
      )}

      {goal && (
        <span className="chip topbar-goal" title={`Goal (${s.state.goal?.status ?? "active"}): ${goal}`}>
          <Target size={14} strokeWidth={1.75} />
          <span className="truncate">{goal}</span>
        </span>
      )}

      {usage && (
        <span
          className={`topbar-ctx ${usage.percent > 80 ? "warn" : ""}`}
          role="meter"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(usage.percent)}
          title={`Context: ${usage.tokens.toLocaleString()} of ${usage.contextWindow.toLocaleString()} tokens`}
        >
          <span className="topbar-meter">
            <span style={{ width: `${Math.min(usage.percent, 100)}%` }} />
          </span>
          <span className="num">{usage.percent.toFixed(0)}%</span>
        </span>
      )}

      {s.cost > 0 && (
        <span className="topbar-cost num" title="Session cost">
          ${s.cost.toFixed(2)}
        </span>
      )}

      <div className="topbar-actions">
        <button className="icon-btn" aria-label="Side question" title={offline ?? "Side question"} disabled={!s.connected} onClick={() => s.openSheet("btw")}>
          <MessageCircleQuestion size={16} strokeWidth={1.75} />
        </button>
        <button className="icon-btn" aria-label="Session tree" title={offline ?? "Session tree"} disabled={!s.connected} onClick={() => s.openSheet("tree")}>
          <ListTree size={16} strokeWidth={1.75} />
        </button>
        <button className="icon-btn" aria-label="Files" aria-pressed={s.layout.files && !s.page} disabled={!!s.page} title={s.page ? "Close settings to show files" : "Files (⌥⌘B)"} onClick={() => s.togglePane("files")}>
          <FolderTree size={16} strokeWidth={1.75} />
        </button>
        <button className="icon-btn" aria-label="Terminal" aria-pressed={s.layout.terminal && !s.page} disabled={!!s.page} title={s.page ? "Close settings to show the terminal" : "Terminal (⌃`)"} onClick={() => s.togglePane("terminal")}>
          <SquareTerminal size={16} strokeWidth={1.75} />
        </button>
        <div className="topbar-anchor">
          <button
            ref={menuBtn}
            className="icon-btn"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={menu}
            title="More actions"
            onClick={() => setMenu(!menu)}
          >
            <Ellipsis size={16} strokeWidth={1.75} />
          </button>
          {menu && <Menu onClose={closeMenu} />}
        </div>
      </div>
    </header>
  );
}
