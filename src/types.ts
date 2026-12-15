// The slice of omp's RPC wire schema (rpc-wire.schema.json) this app reads.
// Fields the UI never touches are left out on purpose.

export type TextBlock = { type: "text"; text: string };
export type ThinkingBlock = { type: "thinking"; thinking: string; redacted?: boolean };
export type ToolCallBlock = { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown>; partialJson?: string };
export type ImageBlock = { type: "image"; data: string; mimeType: string };
export type Block = TextBlock | ThinkingBlock | ToolCallBlock | ImageBlock;

export type Message = {
  role: string;
  content?: string | Block[];
  // assistant
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  // toolResult
  toolCallId?: string;
  isError?: boolean;
  // custom
  customType?: string;
  display?: boolean;
  // bashExecution
  command?: string;
  output?: string;
  exitCode?: number;
  // branchSummary / compactionSummary
  summary?: string;
};

export type ToolResult = { content?: Block[] | string; details?: unknown };

export type AssistantEvent =
  | { type: "start"; message: Message }
  | { type: "text_start" | "thinking_start" | "toolcall_start"; contentIndex: number; block?: Block }
  | { type: "text_delta" | "thinking_delta" | "toolcall_delta"; contentIndex: number; delta: string }
  | { type: "text_end" | "thinking_end"; contentIndex: number; content: string; block?: Partial<Block> }
  | { type: "toolcall_end"; contentIndex: number; toolCall: ToolCallBlock }
  | { type: "image_end"; contentIndex: number; content: ImageBlock }
  | { type: "done" }
  | { type: "error" };

export type UiRequest = {
  type: "extension_ui_request";
  id: string;
  method: string;
  title?: string;
  message?: string;
  placeholder?: string;
  prefill?: string;
  secret?: boolean;
  options?: string[];
  optionDetails?: { description?: string }[];
  approval?: boolean;
  selectionMarker?: "radio" | "checkbox";
  checkedIndices?: number[];
  markableCount?: number;
  html?: string;
  questions?: AskQuestion[];
  targetId?: string;
  notifyType?: string;
  statusKey?: string;
  statusText?: string;
  widgetKey?: string;
  widgetLines?: string[];
  text?: string;
  url?: string;
  launchUrl?: string;
  instructions?: string;
};

export type AskQuestion = {
  id: string;
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multi?: boolean;
  recommended?: number;
};

export type Command = { name: string; source: string; description?: string; aliases?: string[]; input?: { hint?: string } };

export type TodoPhase = { name: string; tasks: { content: string; status: string }[] };

export type State = {
  model?: { provider: string; id: string; name?: string; contextWindow?: number };
  thinkingLevel?: string;
  configuredThinkingLevel?: string;
  thinkingLevels?: string[];
  isStreaming?: boolean;
  sessionFile?: string;
  sessionId?: string;
  sessionName?: string;
  fastModeEnabled?: boolean;
  contextUsage?: { tokens: number; contextWindow: number; percent: number };
  todoPhases?: TodoPhase[];
  goal?: { objective?: string; status?: string } | null;
};

export type Subagent = { id: string; index: number; agent: string; description?: string; status: string; task?: string };

export type ModelRow = {
  provider: string;
  id: string;
  name?: string;
  role?: string;
  roles?: { role: string; label: string }[];
  current?: boolean;
  /** The level the session would run this row at; role rows carry their own. */
  thinkingLevel?: string;
};

/** Every frame omp writes besides `ready` and correlated responses. */
export type OmpFrame =
  | { type: "agent_start" | "turn_start" | "turn_end" | "session_settled" | "todo_auto_clear" | "todo_reminder" }
  | { type: "agent_end"; yielded?: boolean; isTerminal?: boolean }
  | { type: "message_start" | "message_end"; messageId: string; message: Message }
  | { type: "message_update"; messageId: string; assistantMessageEvent: AssistantEvent }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | { type: "tool_execution_update"; toolCallId: string; partialResult?: ToolResult }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result?: ToolResult; isError?: boolean }
  | { type: "queue_update"; steering: string[]; followUp: string[] }
  | UiRequest
  | { type: "available_commands_update"; commands: Command[] }
  | { type: "command_output"; text: string }
  | { type: "notice"; level: string; message: string }
  | { type: "extension_error"; error: string; extensionPath?: string }
  | { type: "prompt_result"; status: string; error?: { message: string } }
  | { type: "response"; command: string; success: boolean; error?: string }
  | { type: "goal_updated"; goal: State["goal"] }
  | { type: `${"auto" | "manual"}_compaction_start` }
  | { type: `${"auto" | "manual"}_compaction_end`; aborted?: boolean; skipped?: boolean; errorMessage?: string }
  | { type: "auto_retry_start" | "auto_retry_end" }
  | { type: "model_changed" | "thinking_level_changed" | "config_update" | "session_info_update" }
  | { type: "subagent_lifecycle"; payload?: { id?: string; status?: string } }
  | { type: "subagent_progress" }
  | { type: "dictation_state"; captureId: string; state: "starting" | "recording" | "transcribing" }
  | { type: "dictation_transcript"; captureId: string; text: string }
  | { type: "dictation_end"; captureId: string; text: string; error?: string };
