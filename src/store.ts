// App state and the omp sessions it has open, one omp process each. The store
// forwards the fields of the session on screen, so components read `store.items`
// and re-render on `version`, which bumps at most once per animation frame.
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Omp, type Command as RpcCommand } from "./rpc";
import { slash } from "./lib/platform";
import type {
  AssistantEvent,
  Block,
  Command,
  ImageBlock,
  Message,
  ModelRow,
  OmpFrame,
  State,
  Subagent,
  ToolResult,
  UiRequest,
} from "./types";

export type Item = { key: string; msg: Message; running?: boolean };
export type ToolRun = {
  name: string;
  args: Record<string, unknown>;
  partial?: ToolResult;
  result?: ToolResult;
  isError?: boolean;
  running: boolean;
};
export type Toast = { id: number; level: string; text: string };
export type SessionInfo = { path: string; id: string; title: string; modified: number };
export type ComposerEdit = { text: string; append: boolean; version: number; images?: ImageBlock[] };
export type Pane = "rail" | "files" | "terminal";
export type SheetName = "tree" | "btw" | "subagent";
/** One microphone capture. `text` is the latest preview while capturing and the final text once `done`. */
export type Dictation = { id: string; state: "starting" | "recording" | "transcribing" | "done"; text: string; error?: string };
/** A frame as omp wrote it, for components that read events the store does not model. */
export type RawFrame = { type: string; [field: string]: unknown };

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
export const stripAnsi = (s: string) => s.replace(ANSI, "");

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A saved JSON object, or `{}` when the key is missing or unreadable. */
export function savedObject(key: string): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}");
  } catch {
    return {};
  }
}

/** One `omp --mode rpc-ui` process and the conversation it holds. */
export class Session {
  readonly omp = new Omp();
  connected = false;
  startError = "";
  items: Item[] = [];
  tools = new Map<string, ToolRun>();
  streaming = false;
  activity = "";
  queue: { steering: string[]; followUp: string[] } = { steering: [], followUp: [] };
  state: State = {};
  cost = 0;
  commands: Command[] = [];
  statuses: Record<string, string> = {};
  widgets: Record<string, string[]> = {};
  dialogs: UiRequest[] = [];
  subagents: Subagent[] = [];
  /** The window title omp asked for. */
  title = "";
  dictation: Dictation | null = null;

  private starting = 0;
  private index = new Map<string, number>();
  /** Final status of subagents that ended this session, by id. */
  private ended = new Map<string, string>();
  private seq = 0;
  private refreshTimer?: number;
  private subagentTimer?: number;

  constructor(readonly cwd: string) {
    this.omp.onFrame = (f) => this.handle(f);
    this.omp.onExit = () => {
      this.connected = false;
      this.streaming = false;
      this.startError = this.omp.stderr.slice(-12).join("\n") || "omp exited";
      store.exited(this);
    };
  }

  private get shown() {
    return store.active === this;
  }

  /** What the project list shows beside this session. */
  get mark(): "asking" | "working" | "" {
    return this.dialogs.length ? "asking" : this.streaming || this.activity ? "working" : "";
  }

  /** Work that stopping the process would lose: a run, a question waiting for an answer, a shell command, a subagent. */
  get busy() {
    return !!this.mark || this.items.some((i) => i.running) || this.subagents.some((a) => a.status === "running" || a.status === "pending");
  }

  private emit() {
    store.emit();
  }

  private toast(level: string, text: string) {
    store.toast(level, text);
  }

  call<T = unknown>(command: RpcCommand) {
    return this.omp.call<T>(command);
  }

  /** Runs a command, reporting failure as a toast instead of throwing. */
  async run<T = unknown>(command: RpcCommand): Promise<T | undefined> {
    try {
      return await this.omp.call<T>(command);
    } catch (e) {
      this.toast("error", `${command.type}: ${errorText(e)}`);
    }
  }

  // ---- lifecycle -----------------------------------------------------------

  /** Starts the omp process in this session's folder. `args` pick the session; without them omp resumes or starts one per its settings. */
  async start(args: string[]) {
    const token = ++this.starting;
    this.dictation = null;
    this.reset();
    this.connected = false;
    this.startError = "";
    this.statuses = {};
    this.widgets = {};
    this.state = {};
    this.emit();
    try {
      // Without --allow-home, omp started in ~ moves itself to a temp dir and stops matching the file tree.
      await this.omp.start(this.cwd, ["--allow-home", ...args]);
      this.connected = true;
      await Promise.all([this.loadHistory(), this.refresh()]);
    } catch (e) {
      // A newer start() restarted omp under this one; its outcome is the one to show.
      if (token !== this.starting) return;
      this.startError = [errorText(e), ...this.omp.stderr.slice(-12)].join("\n");
    }
    this.emit();
  }

  stop() {
    clearTimeout(this.refreshTimer);
    clearTimeout(this.subagentTimer);
    this.omp.stop();
  }

  private reset() {
    this.items = [];
    this.index.clear();
    this.tools.clear();
    this.dialogs = [];
    this.subagents = [];
    this.ended.clear();
    this.queue = { steering: [], followUp: [] };
    this.streaming = false;
    this.activity = "";
  }

  async loadHistory() {
    let messages: Message[] = [];
    try {
      let cursor: string | undefined;
      do {
        const page = await this.call<{ messages: Message[]; nextCursor?: string }>({ type: "get_messages_page", cursor, limit: 256 });
        messages.push(...page.messages);
        cursor = page.nextCursor;
      } while (cursor);
    } catch {
      // Busy or changed mid-walk: take the best-effort snapshot instead.
      messages = (await this.call<{ messages: Message[] }>({ type: "get_messages" })).messages;
    }
    this.reset();
    messages.forEach((msg, i) => this.upsert(`h${i}`, msg));
    this.emit();
  }

  async refresh() {
    const [state, stats] = await Promise.all([
      this.call<State>({ type: "get_state" }).catch(() => undefined),
      this.call<{ cost?: number }>({ type: "get_session_stats" }).catch(() => undefined),
    ]);
    if (state) {
      this.state = state;
      this.streaming = !!state.isStreaming;
    }
    if (stats) this.cost = stats.cost ?? 0;
    this.emit();
  }

  private scheduleRefresh() {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refresh(), 150);
  }

  private scheduleSubagents() {
    if (this.subagentTimer) return;
    this.subagentTimer = window.setTimeout(async () => {
      this.subagentTimer = undefined;
      const data = await this.call<{ subagents: Subagent[] }>({ type: "get_subagents" }).catch(() => undefined);
      if (data) {
        // omp drops a subagent from its registry when it ends; keep it so its transcript stays reachable.
        const live = new Set(data.subagents.map((a) => a.id));
        const ended = this.subagents.filter((a) => !live.has(a.id)).map((a) => ({ ...a, status: this.ended.get(a.id) ?? "finished" }));
        this.subagents = [...ended, ...data.subagents].sort((a, b) => a.index - b.index);
      }
      this.emit();
    }, 300);
  }

  // ---- frames --------------------------------------------------------------

  private handle(f: OmpFrame) {
    const shown = this.shown;
    if (shown) for (const listener of store.frameListeners) listener(f as unknown as RawFrame);
    // A session in the background repaints the app only when its mark in the project list changes.
    const mark = this.mark;
    switch (f.type) {
      case "agent_start":
        this.streaming = true;
        break;
      case "agent_end":
        if (f.yielded ?? f.isTerminal !== false) {
          this.streaming = false;
          this.scheduleRefresh();
          if (this.cwd === store.cwd) void store.loadSessions();
        }
        break;
      case "session_settled":
        this.streaming = false;
        this.activity = "";
        this.scheduleRefresh();
        break;
      case "message_start":
      case "message_end":
        this.upsert(f.messageId, f.message);
        break;
      case "message_update":
        this.applyDelta(f.messageId, f.assistantMessageEvent);
        break;
      case "tool_execution_start":
        this.tools.set(f.toolCallId, { name: f.toolName, args: f.args, running: true });
        break;
      case "tool_execution_update": {
        const run = this.tools.get(f.toolCallId);
        if (run) this.tools.set(f.toolCallId, { ...run, partial: f.partialResult });
        break;
      }
      case "tool_execution_end": {
        const run = this.tools.get(f.toolCallId);
        this.tools.set(f.toolCallId, { name: f.toolName, args: run?.args ?? {}, result: f.result, isError: f.isError, running: false });
        if (f.toolName === "todo") this.scheduleRefresh();
        break;
      }
      case "queue_update":
        this.queue = { steering: f.steering, followUp: f.followUp };
        break;
      case "extension_ui_request":
        this.uiRequest(f);
        break;
      case "available_commands_update":
        this.commands = f.commands;
        break;
      case "command_output":
        this.addLocal({ role: "commandOutput", output: stripAnsi(f.text) });
        break;
      case "notice":
        this.toast(f.level, f.message);
        break;
      case "extension_error":
        this.toast("error", f.error);
        break;
      case "prompt_result":
        if (f.status === "error" && f.error) this.toast("error", f.error.message);
        break;
      case "response":
        if (!f.success) this.toast("error", `${f.command}: ${f.error}`);
        break;
      case "goal_updated":
        this.state = { ...this.state, goal: f.goal };
        break;
      case "auto_compaction_start":
      case "manual_compaction_start":
        this.activity = "Compacting context…";
        break;
      case "auto_compaction_end":
      case "manual_compaction_end":
        this.activity = "";
        if (!f.aborted && !f.skipped && !f.errorMessage) this.addLocal({ role: "commandOutput", output: "Context compacted." });
        break;
      case "auto_retry_start":
        this.activity = "Retrying…";
        break;
      case "auto_retry_end":
        this.activity = "";
        break;
      case "model_changed":
      case "thinking_level_changed":
      case "config_update":
      case "session_info_update":
        this.scheduleRefresh();
        break;
      case "subagent_lifecycle":
        if (f.payload?.id && f.payload.status && f.payload.status !== "started") this.ended.set(f.payload.id, f.payload.status);
        this.scheduleSubagents();
        break;
      case "subagent_progress":
        this.scheduleSubagents();
        break;
      case "dictation_state":
      case "dictation_transcript":
      case "dictation_end": {
        const d = this.dictation;
        if (d?.id !== f.captureId || d.state === "done") return;
        if (f.type === "dictation_state") this.dictation = { ...d, state: f.state };
        else if (f.type === "dictation_transcript") this.dictation = { ...d, text: f.text };
        else this.dictation = { ...d, state: "done", text: f.text, error: f.error };
        break;
      }
      default:
        return;
    }
    if (shown || mark !== this.mark) this.emit();
  }

  private upsert(key: string, msg: Message, running?: boolean) {
    const item = { key, msg, running };
    const at = this.index.get(key);
    if (at === undefined) {
      this.index.set(key, this.items.length);
      this.items.push(item);
    } else {
      this.items[at] = item;
    }
  }

  private addLocal(msg: Message, running?: boolean) {
    const key = `l${++this.seq}`;
    this.upsert(key, msg, running);
    return key;
  }

  private applyDelta(key: string, e: AssistantEvent) {
    const at = this.index.get(key);
    if (e.type === "done" || e.type === "error" || at === undefined) return;
    if (e.type === "start") return this.upsert(key, e.message);
    const msg = this.items[at].msg;
    const content: Block[] = Array.isArray(msg.content) ? [...msg.content] : [];
    const i = e.contentIndex;
    const cur = content[i];
    switch (e.type) {
      case "text_start":
        content[i] = e.block ?? { type: "text", text: "" };
        break;
      case "thinking_start":
        content[i] = e.block ?? { type: "thinking", thinking: "" };
        break;
      case "toolcall_start":
        content[i] = e.block ?? { type: "toolCall", id: "", name: "", arguments: {} };
        break;
      case "text_delta":
        if (cur?.type === "text") content[i] = { ...cur, text: cur.text + e.delta };
        break;
      case "thinking_delta":
        if (cur?.type === "thinking") content[i] = { ...cur, thinking: cur.thinking + e.delta };
        break;
      case "toolcall_delta":
        if (cur?.type === "toolCall") content[i] = { ...cur, partialJson: (cur.partialJson ?? "") + e.delta };
        break;
      case "text_end":
        content[i] = { ...e.block, type: "text", text: e.content };
        break;
      case "thinking_end":
        content[i] = { ...e.block, type: "thinking", thinking: e.content };
        break;
      case "toolcall_end":
        content[i] = e.toolCall;
        break;
      case "image_end":
        content[i] = e.content;
        break;
    }
    this.upsert(key, { ...msg, content });
  }

  private uiRequest(r: UiRequest) {
    switch (r.method) {
      case "notify":
        this.toast(r.notifyType ?? "info", stripAnsi(r.message ?? ""));
        break;
      case "setStatus":
        if (!r.statusKey) break;
        if (r.statusText) this.statuses = { ...this.statuses, [r.statusKey]: stripAnsi(r.statusText) };
        else this.statuses = Object.fromEntries(Object.entries(this.statuses).filter(([k]) => k !== r.statusKey));
        break;
      case "setWidget":
        if (!r.widgetKey) break;
        if (r.widgetLines?.length) this.widgets = { ...this.widgets, [r.widgetKey]: r.widgetLines.map(stripAnsi) };
        else this.widgets = Object.fromEntries(Object.entries(this.widgets).filter(([k]) => k !== r.widgetKey));
        break;
      case "setTitle":
        this.title = r.title ?? "";
        if (this.shown) void getCurrentWindow().setTitle(this.title || "OMP");
        break;
      case "set_editor_text":
        if (this.shown) store.setComposer(r.text ?? "");
        break;
      case "open_url": {
        const url = r.launchUrl ?? r.url;
        if (url) void openUrl(url);
        this.toast("info", r.instructions ?? `Opened ${r.url} in your browser`);
        break;
      }
      case "cancel":
        this.dialogs = this.dialogs.filter((d) => d.id !== r.targetId);
        break;
      default:
        this.dialogs = [...this.dialogs, r];
    }
  }

  answer(request: UiRequest, reply: Record<string, unknown>) {
    this.dialogs = this.dialogs.filter((d) => d.id !== request.id);
    this.emit();
    this.omp.send({ type: "extension_ui_response", id: request.id, ...reply }).catch((e) => this.toast("error", errorText(e)));
  }

  // ---- actions -------------------------------------------------------------

  /** Starts a microphone capture under a new unique `id`; frames with that id fill `dictation`. */
  async startDictation(id: string) {
    this.dictation = { id, state: "starting", text: "" };
    this.emit();
    try {
      await this.call({ type: "dictation_start", captureId: id });
    } catch (e) {
      // A capture the user stopped, or one whose end frame came first, is already settled.
      if (this.dictation?.id !== id || this.dictation.state === "done") return;
      this.dictation = { id, state: "done", text: "", error: errorText(e) };
      this.emit();
    }
  }

  /** Stops the capture; its text arrives in the `dictation_end` frame, which the stop response only repeats. */
  async stopDictation() {
    const d = this.dictation;
    if (!d || d.state === "done") return;
    // Stopping during a slow start cancels it, so nothing is left to wait for.
    if (d.state === "starting") this.dictation = { ...d, state: "done" };
    this.emit();
    await this.run({ type: "dictation_stop" });
  }

  /** The session leaves the screen or changes: its capture stops and its text goes nowhere. */
  dropDictation() {
    if (this.dictation && this.dictation.state !== "done") void this.call({ type: "dictation_stop" }).catch(() => undefined);
    this.dictation = null;
    this.emit();
  }

  /** `!cmd` runs in the shell and shares output with the model; `!!cmd` keeps it out of context. */
  async submit(text: string, images: ImageBlock[], followUp = false) {
    if (text.startsWith("!") && !images.length) return this.bash(text);
    await this.run({
      type: "prompt",
      message: text,
      images: images.length ? images : undefined,
      streamingBehavior: this.streaming ? (followUp ? "followUp" : "steer") : undefined,
    });
  }

  private async bash(text: string) {
    const exclude = text.startsWith("!!");
    const command = text.slice(exclude ? 2 : 1).trim();
    if (!command) return;
    const key = this.addLocal({ role: "bashExecution", command, output: "" }, true);
    this.emit();
    try {
      const r = await this.call<{ output: string; exitCode?: number; cancelled?: boolean }>({
        type: "bash",
        command,
        excludeFromContext: exclude || undefined,
      });
      this.upsert(key, { role: "bashExecution", command, output: stripAnsi(r.output), exitCode: r.cancelled ? -1 : r.exitCode });
    } catch (e) {
      this.upsert(key, { role: "bashExecution", command, output: errorText(e), exitCode: -1 });
    }
    this.emit();
  }

  /** Esc: stop the run and hand queued messages back to the composer. */
  async abort() {
    type Queued = { text: string; images?: ImageBlock[] };
    const r = await this.run<{ steering: Queued[]; followUp: Queued[] }>({ type: "abort_and_restore_queue" });
    const queued = [...(r?.steering ?? []), ...(r?.followUp ?? [])];
    const images = queued.flatMap((m) => m.images ?? []);
    if (queued.length) store.appendComposer(queued.map((m) => m.text).join("\n\n"), images);
  }

  /** Starts a new session inside this process. */
  async newSession() {
    this.dropDictation();
    // An extension can veto the switch; omp then stays on the old session.
    const r = await this.run<{ cancelled?: boolean }>({ type: "new_session" });
    if (!r || r.cancelled) return;
    this.reset();
    await this.refresh();
  }

  /** Moves this process to another saved session of its folder. */
  async switchSession(path: string) {
    if (path === this.state.sessionFile) return;
    this.dropDictation();
    if (!(await this.run({ type: "switch_session", sessionPath: path }))) return;
    await Promise.all([this.loadHistory(), this.refresh()]);
  }

  async setModel(row: ModelRow) {
    await this.run({ type: "set_model", provider: row.provider, modelId: row.id, role: row.role, thinkingLevel: row.thinkingLevel });
    await this.refresh();
  }

  async setThinking(level: string) {
    await this.run({ type: "set_thinking_level", level });
    await this.refresh();
  }

  async toggleFast() {
    await this.run({ type: "set_fast_mode", enabled: !this.state.fastModeEnabled });
    await this.refresh();
  }

  async compact() {
    await this.run({ type: "compact" });
    await this.refresh();
  }

  async exportHtml() {
    const r = await this.run<{ path: string }>({ type: "export_html" });
    if (r) this.toast("info", `Exported to ${r.path}`);
  }

  async cancelSubagent(id: string) {
    await this.run({ type: "cancel_subagent", subagentId: id });
  }
}

class Store {
  version = 0;
  /** Every session that has an omp process, the one on screen included. */
  live: Session[] = [];
  /** The session on screen. Until a folder opens it is a placeholder without a process. */
  active = new Session("");
  toasts: Toast[] = [];
  /** Saved sessions of the open folder. */
  sessions: SessionInfo[] = [];
  composer: ComposerEdit = { text: "", append: false, version: 0 };
  layout: Record<Pane, boolean> = { rail: true, files: true, terminal: true, ...savedObject("layout") };
  sheet: { name: SheetName; arg?: string } | null = null;
  /** What had focus when the sheet opened, to hand focus back on close. */
  private sheetOpener: Element | null = null;
  /** The settings page covering the conversation and the right column; `section` is an id from settings/sections.tsx. */
  page: { section: string; arg?: string } | null = null;
  private pageOpener: Element | null = null;
  /** Ids of settings-page editors holding unsaved text. While any does, `leave` asks before navigating away. */
  private unsaved = new Set<string>();
  /** A navigation waiting for the user to confirm discarding unsaved text; the settings page shows the prompt. */
  pendingLeave: (() => void) | null = null;
  /** Set by the terminal panel; runs a snippet in the active terminal. */
  runInTerminal: (code: string) => void = () => {};

  readonly frameListeners = new Set<(f: RawFrame) => void>();
  private listeners = new Set<() => void>();
  private scheduled = false;
  private seq = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  emit() {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      this.version++;
      for (const listener of this.listeners) listener();
    });
  }

  /** Subscribes to every frame the session on screen receives that is not a command response. Returns the unsubscribe. */
  listen(listener: (f: RawFrame) => void) {
    this.frameListeners.add(listener);
    return () => void this.frameListeners.delete(listener);
  }

  // ---- the session on screen -----------------------------------------------

  get cwd() {
    return this.active.cwd;
  }
  get connected() {
    return this.active.connected;
  }
  get startError() {
    return this.active.startError;
  }
  get items() {
    return this.active.items;
  }
  get tools() {
    return this.active.tools;
  }
  get streaming() {
    return this.active.streaming;
  }
  get activity() {
    return this.active.activity;
  }
  get queue() {
    return this.active.queue;
  }
  get state() {
    return this.active.state;
  }
  get cost() {
    return this.active.cost;
  }
  get commands() {
    return this.active.commands;
  }
  get statuses() {
    return this.active.statuses;
  }
  get widgets() {
    return this.active.widgets;
  }
  get dialogs() {
    return this.active.dialogs;
  }
  get subagents() {
    return this.active.subagents;
  }

  call<T = unknown>(command: RpcCommand) {
    return this.active.call<T>(command);
  }
  run<T = unknown>(command: RpcCommand) {
    return this.active.run<T>(command);
  }
  refresh() {
    return this.active.refresh();
  }
  loadHistory() {
    return this.active.loadHistory();
  }

  // ---- sessions ------------------------------------------------------------

  /** Opens a folder: the session it already has open, or a new omp process there. */
  async open(cwd: string) {
    cwd = slash(cwd);
    const open = [this.active, ...this.live].find((x) => x.cwd === cwd);
    // A session whose omp did not start gets another try.
    await this.show(open ?? new Session(cwd), open?.connected ? undefined : []);
  }

  /** Restarts omp for the session on screen, so what omp reads only at startup (MCP servers, context files) applies. */
  async restart() {
    if (!this.cwd) return;
    const id = this.state.sessionId;
    await this.show(this.active, id ? ["--session-id", id] : []);
  }

  /** Starts a session in the open folder. While the one on screen is working it keeps running and the new one gets its own omp process. */
  async newSession() {
    if (this.active.busy) return this.show(new Session(this.cwd), ["--session-id", crypto.randomUUID()]);
    await this.active.newSession();
    await this.loadSessions();
  }

  /** Shows a saved session: the open one when it already has a process, else it is resumed. */
  async openSession(cwd: string, path: string) {
    const open = this.live.find((x) => x.state.sessionFile === path);
    if (open) return this.show(open);
    const a = this.active;
    // An idle process in the same folder moves to the session faster than a new one starts.
    if (a.cwd === cwd && a.connected && !a.busy) return a.switchSession(path);
    await this.show(new Session(cwd), ["--resume", path]);
  }

  /** Puts a session on screen; `args` (re)start its omp process. The session it replaces keeps running only while it has work in flight. */
  private async show(next: Session, args?: string[]) {
    const prev = this.active;
    if (next !== prev) {
      prev.dropDictation();
      this.active = next;
      if (!prev.busy) this.close(prev);
      this.sheet = null;
      localStorage.setItem("cwd", next.cwd);
      void getCurrentWindow().setTitle(next.title || "OMP");
    }
    this.emit();
    if (args) {
      if (!this.live.includes(next)) this.live.push(next);
      await next.start(args);
    }
    await this.loadSessions();
  }

  private close(session: Session) {
    this.live = this.live.filter((x) => x !== session);
    session.stop();
  }

  /** The omp process of a session ended on its own. */
  exited(session: Session) {
    if (session !== this.active) {
      this.toast("error", `A background session in ${session.cwd} stopped: ${session.startError}`);
      this.close(session);
    }
    this.emit();
  }

  async loadSessions() {
    const cwd = this.cwd;
    try {
      const sessions = await invoke<SessionInfo[]>("list_sessions", { cwd });
      // The open folder changed while the list loaded.
      if (cwd !== this.cwd) return;
      this.sessions = sessions;
      this.emit();
    } catch (e) {
      this.toast("error", errorText(e));
    }
  }

  // ---- toasts --------------------------------------------------------------

  toast(level: string, text: string) {
    if (!text) return;
    const id = ++this.seq;
    this.toasts = [...this.toasts, { id, level, text }];
    window.setTimeout(() => this.dismissToast(id), level === "error" ? 12000 : 6000);
    this.emit();
  }

  dismissToast(id: number) {
    this.toasts = this.toasts.filter((t) => t.id !== id);
    this.emit();
  }

  // ---- layout --------------------------------------------------------------

  setPane(pane: Pane, open: boolean) {
    if (this.layout[pane] === open) return;
    this.layout = { ...this.layout, [pane]: open };
    localStorage.setItem("layout", JSON.stringify(this.layout));
    this.emit();
  }

  togglePane(pane: Pane) {
    this.setPane(pane, !this.layout[pane]);
  }

  /** Opens a side sheet beside the conversation; `arg` is the subagent id for "subagent". */
  openSheet(name: SheetName, arg?: string) {
    // A sheet sits beside the conversation, which the settings page covers.
    if (this.page) return this.leave(() => {
      this.page = null;
      this.pageOpener = null;
      this.sheet = { name, arg };
    });
    if (!this.sheet) this.sheetOpener = document.activeElement;
    this.sheet = { name, arg };
    this.emit();
  }

  closeSheet() {
    this.sheet = null;
    if (this.sheetOpener instanceof HTMLElement) this.sheetOpener.focus();
    this.sheetOpener = null;
    this.emit();
  }

  /** Opens the settings page on a section; `arg` is a setting key or item name to reveal there. */
  openSettings(section = "general", arg?: string) {
    // The settings page hides the composer, so a capture must not keep listening unseen.
    void this.active.stopDictation();
    this.leave(() => {
      if (!this.page) this.pageOpener = document.activeElement;
      this.page = { section, arg };
    });
  }

  closeSettings() {
    this.leave(() => {
      this.page = null;
      if (this.pageOpener instanceof HTMLElement) this.pageOpener.focus();
      this.pageOpener = null;
    });
  }

  /** An editor reports whether it holds unsaved text; it must report `false` when it unmounts. */
  setUnsaved(id: string, dirty: boolean) {
    if (dirty) this.unsaved.add(id);
    else this.unsaved.delete(id);
  }

  /** Runs a navigation that would unmount an editor: at once when nothing is unsaved, else after the user confirms. */
  leave(go: () => void) {
    if (this.unsaved.size) this.pendingLeave = go;
    else go();
    this.emit();
  }

  /** Answers the discard prompt: `true` drops the unsaved text and runs the pending navigation. */
  confirmLeave(discard: boolean) {
    const go = this.pendingLeave;
    this.pendingLeave = null;
    if (discard && go) {
      this.unsaved.clear();
      go();
    }
    this.emit();
  }

  // ---- composer ------------------------------------------------------------

  setComposer(text: string) {
    this.composer = { text, append: false, version: this.composer.version + 1 };
    this.emit();
  }

  appendComposer(text: string, images?: ImageBlock[]) {
    this.composer = { text, append: true, version: this.composer.version + 1, images };
    this.emit();
  }
}

export const store = new Store();

export function useStore() {
  useSyncExternalStore(store.subscribe, () => store.version);
  return store;
}
