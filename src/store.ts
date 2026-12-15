// One omp session as UI state. Components read fields directly and re-render on
// `version`, which bumps at most once per animation frame.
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

class Store {
  readonly omp = new Omp();
  version = 0;
  cwd = "";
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
  toasts: Toast[] = [];
  sessions: SessionInfo[] = [];
  subagents: Subagent[] = [];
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
  private opening = 0;
  /** Set by the terminal panel; runs a snippet in the active terminal. */
  runInTerminal: (code: string) => void = () => {};

  private index = new Map<string, number>();
  private listeners = new Set<() => void>();
  private frameListeners = new Set<(f: RawFrame) => void>();
  /** Final status of subagents that ended this session, by id. */
  private ended = new Map<string, string>();
  private scheduled = false;
  private seq = 0;
  private refreshTimer?: number;
  private subagentTimer?: number;

  constructor() {
    this.omp.onFrame = (f) => this.handle(f);
    this.omp.onExit = () => {
      this.connected = false;
      this.streaming = false;
      this.startError = this.omp.stderr.slice(-12).join("\n") || "omp exited";
      this.emit();
    };
  }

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

  /** Subscribes to every frame omp sends that is not a command response. Returns the unsubscribe. */
  listen(listener: (f: RawFrame) => void) {
    this.frameListeners.add(listener);
    return () => void this.frameListeners.delete(listener);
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

  async open(cwd: string) {
    const token = ++this.opening;
    cwd = slash(cwd);
    this.cwd = cwd;
    localStorage.setItem("cwd", cwd);
    this.reset();
    this.connected = false;
    this.startError = "";
    this.statuses = {};
    this.widgets = {};
    this.state = {};
    this.sheet = null;
    this.emit();
    try {
      // Without --allow-home, omp started in ~ moves itself to a temp dir and stops matching the file tree.
      await this.omp.start(cwd, ["--allow-home"]);
      this.connected = true;
      await Promise.all([this.loadHistory(), this.refresh(), this.loadSessions()]);
    } catch (e) {
      // A newer open() restarted omp under this one; its outcome is the one to show.
      if (token !== this.opening) return;
      this.startError = [errorText(e), ...this.omp.stderr.slice(-12)].join("\n");
    }
    this.emit();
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

  async loadSessions() {
    try {
      this.sessions = await invoke<SessionInfo[]>("list_sessions", { cwd: this.cwd });
      this.emit();
    } catch (e) {
      this.toast("error", errorText(e));
    }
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
    for (const listener of this.frameListeners) listener(f as unknown as RawFrame);
    switch (f.type) {
      case "agent_start":
        this.streaming = true;
        break;
      case "agent_end":
        if (f.yielded ?? f.isTerminal !== false) {
          this.streaming = false;
          this.scheduleRefresh();
          void this.loadSessions();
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
      default:
        return;
    }
    this.emit();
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
        void getCurrentWindow().setTitle(r.title || "OMP");
        break;
      case "set_editor_text":
        this.setComposer(r.text ?? "");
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

  /** Restarts omp so what it reads only at startup (MCP servers, context files) applies, then returns to the open session. */
  async restart() {
    const file = this.state.sessionFile;
    await this.open(this.cwd);
    if (file && this.connected) await this.switchSession(file);
  }

  // ---- actions -------------------------------------------------------------

  setComposer(text: string) {
    this.composer = { text, append: false, version: this.composer.version + 1 };
    this.emit();
  }

  appendComposer(text: string, images?: ImageBlock[]) {
    this.composer = { text, append: true, version: this.composer.version + 1, images };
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
    if (queued.length) this.appendComposer(queued.map((m) => m.text).join("\n\n"), images);
  }

  async newSession() {
    // An extension can veto the switch; omp then stays on the old session.
    const r = await this.run<{ cancelled?: boolean }>({ type: "new_session" });
    if (!r || r.cancelled) return;
    this.reset();
    await Promise.all([this.refresh(), this.loadSessions()]);
  }

  async switchSession(path: string) {
    if (path === this.state.sessionFile) return;
    if (!(await this.run({ type: "switch_session", sessionPath: path }))) return;
    await Promise.all([this.loadHistory(), this.refresh()]);
  }

  /** Opens a saved session, moving omp to its folder first when it belongs to another project. */
  async openSession(cwd: string, path: string) {
    if (cwd !== this.cwd) await this.open(cwd);
    if (this.connected) await this.switchSession(path);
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

export const store = new Store();

export function useStore() {
  useSyncExternalStore(store.subscribe, () => store.version);
  return store;
}
