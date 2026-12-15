// MCP config files omp reads for a project (omp://mcp-config.md), and a writer that edits only what changed.
import { agentDir, readText, statPaths, writeText } from "../lib/ompCli";

export type McpServer = {
  type?: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  enabled?: boolean;
  timeout?: number;
  /** Fields this app does not edit (auth, oauth, platforms, ...) pass through untouched. */
  [field: string]: unknown;
};

export type McpFile = {
  path: string;
  scope: "user" | "project";
  /** Short label of the convention, e.g. "omp", "project root", "Claude Code". */
  origin: string;
  /** omp writes this file itself, so the app may too. Other tools' files open read-only. */
  writable: boolean;
  exists: boolean;
  servers: Record<string, McpServer>;
  /** Only meaningful in the user file. */
  disabledServers: string[];
  enabledServers: string[];
  /** Set when the file exists but is not valid JSON. */
  error?: string;
};

export const MCP_SCHEMA_URL = "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Every MCP config file omp would read for `cwd`, in omp's precedence order, existing or not. */
export async function loadMcpFiles(cwd: string): Promise<McpFile[]> {
  const agent = await agentDir();
  const base: Omit<McpFile, "exists" | "servers" | "disabledServers" | "enabledServers">[] = [
    { path: `${cwd}/.omp/mcp.json`, scope: "project", origin: "omp", writable: true },
    { path: `${cwd}/.omp/.mcp.json`, scope: "project", origin: "omp", writable: false },
    { path: `${agent}/mcp.json`, scope: "user", origin: "omp", writable: true },
    { path: `${agent}/.mcp.json`, scope: "user", origin: "omp", writable: false },
    { path: `${cwd}/.claude/.mcp.json`, scope: "project", origin: "Claude Code", writable: false },
    { path: `${cwd}/.claude/mcp.json`, scope: "project", origin: "Claude Code", writable: false },
    { path: `${cwd}/mcp.json`, scope: "project", origin: "project root", writable: true },
    { path: `${cwd}/.mcp.json`, scope: "project", origin: "project root", writable: true },
  ];
  const stats = await statPaths(base.map((f) => f.path));
  return Promise.all(
    base.map(async (f, i): Promise<McpFile> => {
      const file: McpFile = { ...f, exists: stats[i].exists && !stats[i].dir, servers: {}, disabledServers: [], enabledServers: [] };
      if (!file.exists) return file;
      try {
        const text = await readText(f.path);
        const json: unknown = text.trim() ? JSON.parse(text) : {};
        if (!isObj(json)) throw new Error("The file must hold a JSON object.");
        if (json.mcpServers !== undefined && !isObj(json.mcpServers)) throw new Error('"mcpServers" must be an object.');
        file.servers = (json.mcpServers ?? {}) as Record<string, McpServer>;
        file.disabledServers = strings(json.disabledServers);
        file.enabledServers = strings(json.enabledServers);
      } catch (e) {
        file.error = e instanceof Error ? e.message : String(e);
      }
      return file;
    }),
  );
}

/** The transport omp infers when `type` is missing. */
export function transportOf(server: McpServer): "stdio" | "http" | "sse" {
  return server.type ?? (server.url ? "http" : "stdio");
}

const NAME = /^[A-Za-z0-9_.:-]+( [A-Za-z0-9_.:-]+)*$/;

/** omp's validation rules for one entry; a message, or nothing when it is valid. */
export function validateServer(name: string, server: McpServer): string | undefined {
  if (!name) return "Give the server a name.";
  if (name.length > 100) return "Use a name of at most 100 characters.";
  if (!NAME.test(name)) return "Use letters, numbers, _ - . : and single spaces between words in the name.";
  const type: unknown = server.type;
  if (type !== undefined && type !== "stdio" && type !== "http" && type !== "sse") return `Unknown type "${String(type)}". Use stdio, http or sse.`;
  if (server.command && server.url) return 'Set either "command" or "url", not both.';
  if (transportOf(server) === "stdio") return server.command ? undefined : "A stdio server needs a command.";
  return server.url ? undefined : `An ${transportOf(server)} server needs a URL.`;
}

const MODELED: Record<string, true> = { type: true, command: true, args: true, env: true, cwd: true, url: true, headers: true, enabled: true, timeout: true };

/** One edit to an MCP file. `set` keeps the fields of an existing entry this app does not model. */
export type McpChange =
  | { kind: "set"; name: string; server: McpServer }
  | { kind: "remove"; name: string }
  /** Removes the entry's `enabled` (on) or sets `enabled: false` (off), leaving the rest of the entry as it is on disk. */
  | { kind: "enabled"; name: string; on: boolean }
  | { kind: "list"; list: "disabledServers" | "enabledServers"; name: string; present: boolean };

/** Re-reads the file, applies `changes` to what is on disk now and writes it; creates the file with `$schema` when missing. */
export async function saveMcpChange(path: string, ...changes: McpChange[]): Promise<void> {
  let text = "";
  try {
    text = await readText(path);
  } catch {
    // Missing file: created by applyMcpChanges.
  }
  await writeText(path, applyMcpChanges(text, changes));
}

/** Pure part of `saveMcpChange`. Untouched parts of `text` keep their exact bytes. Throws when the text is not a JSON object. */
export function applyMcpChanges(text: string, changes: McpChange[]): string {
  const fresh = !text.trim();
  const disk: unknown = fresh ? { $schema: MCP_SCHEMA_URL } : JSON.parse(text);
  if (!isObj(disk)) throw new Error("The file must hold a JSON object.");
  const servers: Obj = isObj(disk.mcpServers) ? { ...disk.mcpServers } : {};
  const target: Obj = { ...disk, mcpServers: servers };
  for (const c of changes) {
    if (c.kind === "set") {
      const old = servers[c.name];
      const kept = isObj(old) ? Object.fromEntries(Object.entries(old).filter(([k]) => !MODELED[k])) : {};
      servers[c.name] = { ...kept, ...c.server };
    } else if (c.kind === "remove") {
      delete servers[c.name];
    } else if (c.kind === "enabled") {
      const old = servers[c.name];
      if (!isObj(old)) throw new Error(`${c.name} is no longer in this file.`);
      const { enabled: _was, ...rest } = old;
      servers[c.name] = c.on ? rest : { ...rest, enabled: false };
    } else {
      const list = strings(target[c.list]).filter((n) => n !== c.name);
      if (c.present) list.push(c.name);
      if (list.length) target[c.list] = list;
      else delete target[c.list];
    }
  }
  return fresh ? JSON.stringify(target, null, "\t") + "\n" : patchJson(text, target);
}

// ---- Minimal-diff JSON patching: untouched members keep their exact bytes. ----

type Node = { start: number; end: number; members?: { key: string; keyStart: number; value: Node }[] };

function scan(text: string, i: number): Node {
  const ws = () => {
    while (/\s/.test(text[i])) i++;
  };
  const str = () => {
    i++;
    while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    i++;
  };
  const value = (): Node => {
    ws();
    const start = i;
    const c = text[i];
    if (c === "{") {
      const members: NonNullable<Node["members"]> = [];
      i++;
      ws();
      while (text[i] !== "}") {
        const keyStart = i;
        str();
        const key = JSON.parse(text.slice(keyStart, i)) as string;
        ws();
        i++; // ':'
        const v = value();
        members.push({ key, keyStart, value: v });
        ws();
        if (text[i] === ",") i++;
        ws();
      }
      i++;
      return { start, end: i, members };
    }
    if (c === "[") {
      i++;
      ws();
      while (text[i] !== "]") {
        value();
        ws();
        if (text[i] === ",") i++;
        ws();
      }
      i++;
      return { start, end: i };
    }
    if (c === '"') str();
    else while (i < text.length && !/[\s,\]}]/.test(text[i])) i++;
    return { start, end: i };
  };
  return value();
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function patchJson(text: string, target: Obj): string {
  const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? "\t";
  const lineIndent = (pos: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", pos - 1) + 1))![0];
  const ser = (v: unknown, indent: string) => JSON.stringify(v, null, unit).replace(/\n/g, "\n" + indent);
  const edits: { start: number; end: number; text: string }[] = [];
  const disk: unknown = JSON.parse(text);

  const patch = (node: Node, old: unknown, next: unknown) => {
    if (same(old, next)) return;
    if (!node.members || !isObj(old) || !isObj(next)) {
      edits.push({ start: node.start, end: node.end, text: ser(next, lineIndent(node.start)) });
      return;
    }
    const ms = node.members;
    const keptIdx = ms.map((m, i) => (m.key in next ? i : -1)).filter((i) => i >= 0);
    if (!keptIdx.length) {
      edits.push({ start: node.start, end: node.end, text: ser(next, lineIndent(node.start)) });
      return;
    }
    ms.forEach((m, i) => {
      if (m.key in next) return patch(m.value, old[m.key], next[m.key]);
      const prevKept = [...keptIdx].reverse().find((k) => k < i);
      if (prevKept !== undefined) edits.push({ start: ms[prevKept].value.end, end: m.value.end, text: "" });
      else edits.push({ start: m.keyStart, end: ms[i + 1].keyStart, text: "" });
    });
    const added = Object.keys(next).filter((k) => !(k in old));
    if (!added.length) return;
    const sep = text.slice(node.start + 1, ms[0].keyStart);
    const inline = !sep.includes("\n");
    const indent = inline ? "" : sep.slice(sep.lastIndexOf("\n") + 1);
    const at = ms[keptIdx[keptIdx.length - 1]].value.end;
    const body = added.map((k) => `,${sep}${JSON.stringify(k)}: ${inline ? JSON.stringify(next[k]) : ser(next[k], indent)}`).join("");
    edits.push({ start: at, end: at, text: body });
  };

  patch(scan(text, 0), disk, target);
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  for (const e of edits) text = text.slice(0, e.start) + e.text + text.slice(e.end);
  return text;
}
