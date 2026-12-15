import { useState } from "react";
import {
  Bot, Check, ChevronRight, CircleDashed, Code, Copy, FilePen, FilePlus, FileText, FolderSearch, Globe, Hourglass,
  Lightbulb, ListTodo, MessageCircleQuestion, NotebookPen, Plug, Search, Target, Terminal, Wrench, X, type LucideIcon,
} from "lucide-react";
import { store, stripAnsi, type ToolRun } from "../store";
import type { Block, ImageBlock, Message, ToolCallBlock } from "../types";
import { slash } from "../lib/platform";

const MAX_OUTPUT = 20_000;

function resultText(content: Block[] | string): string {
  if (typeof content === "string") return content;
  return content.map((b) => (b.type === "text" ? b.text : "")).filter(Boolean).join("\n");
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const firstLine = (s: string) => s.trim().split("\n")[0];
const rel = (raw: string) => {
  const p = slash(raw);
  return store.cwd && p.startsWith(store.cwd + "/") ? p.slice(store.cwd.length + 1) : p;
};

/** `edit` takes either `path` or a patch whose `@@:open <path>` headers name the files. */
function editPaths(args: Record<string, unknown>): string {
  if (str(args.path)) return rel(str(args.path));
  const paths = [...str(args.input).matchAll(/^@@:open (.+)$/gm)].map((m) => rel(m[1].trim()));
  return [...new Set(paths)].join(", ");
}

function firstString(args: Record<string, unknown>): string {
  for (const [k, v] of Object.entries(args)) if (k !== "i" && typeof v === "string" && v.trim()) return firstLine(v);
  return "";
}

/** Verb-first summary, tool family icon and mono target for one call. Shapes come from real session files. */
export function summarize(name: string, args: Record<string, unknown>): { icon: LucideIcon; verb: string; target: string } {
  switch (name) {
    case "bash":
      return { icon: Terminal, verb: str(args.name) ? `Started ${str(args.name)}` : "Ran", target: firstLine(str(args.command)) };
    case "read":
      return { icon: FileText, verb: "Read", target: rel(str(args.path)) };
    case "edit":
      return { icon: FilePen, verb: "Edited", target: editPaths(args) };
    case "write":
      return { icon: FilePlus, verb: "Wrote", target: rel(str(args.path)) };
    case "grep":
      return { icon: Search, verb: "Searched", target: str(args.pattern) + (str(args.path) ? `  in ${rel(str(args.path))}` : "") };
    case "glob":
      return { icon: FolderSearch, verb: "Listed", target: rel(str(args.path)) || "workspace" };
    case "eval":
      return { icon: Code, verb: `Ran ${str(args.language) === "js" ? "JavaScript" : "Python"}`, target: str(args.title) || firstLine(str(args.code)) };
    case "task": {
      const tasks = Array.isArray(args.tasks) ? (args.tasks as { name?: string }[]) : [];
      const names = tasks.map((t) => t.name).filter(Boolean).join(", ");
      return { icon: Bot, verb: `Delegated ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}`, target: names };
    }
    case "todo":
      return { icon: ListTodo, verb: "Updated todos", target: [str(args.op), str(args.task)].filter(Boolean).join(": ") };
    case "ask":
      return { icon: MessageCircleQuestion, verb: "Asked", target: str(args.i) || firstLine(str(args.html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")) };
    case "web_search":
      return { icon: Globe, verb: "Searched the web", target: str(args.query) };
    case "wait":
      return { icon: Hourglass, verb: "Waited", target: str(args.i) };
    case "context_notes":
      return { icon: NotebookPen, verb: "text" in args ? "Saved notes" : "Read notes", target: str(args.i) };
    case "learn":
      return { icon: Lightbulb, verb: "Saved a lesson", target: firstLine(str(args.memory)) };
    case "goal":
      return { icon: Target, verb: "Updated goal", target: str(args.op) };
    case "manage_skill":
      return { icon: Wrench, verb: "Changed skill", target: [str(args.action), str(args.name)].filter(Boolean).join(": ") };
  }
  const mcp = /^mcp__([^_]+)_(.+)$/.exec(name);
  if (mcp) return { icon: Plug, verb: `${mcp[1]}: ${mcp[2].replace(/_/g, " ")}`, target: firstString(args) };
  return { icon: Wrench, verb: name || "Tool", target: firstString(args) };
}

/** The arguments in their most readable true form. */
function argsBody(name: string, args: Record<string, unknown>): { label?: string; text: string } {
  if (name === "bash" && str(args.command)) return { text: str(args.command) };
  if (name === "eval" && str(args.code)) return { text: str(args.code) };
  if (name === "write" && str(args.content)) return { label: rel(str(args.path)), text: str(args.content) };
  if (name === "edit" && str(args.input)) return { text: str(args.input) };
  if (name === "edit" && str(args.new_string)) return { label: rel(str(args.path)), text: `${str(args.old_string)}\n\n${str(args.new_string)}` };
  return { text: JSON.stringify(args, null, 2) };
}

export function Output({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const clean = stripAnsi(text);
  const shown = all ? clean : clean.slice(0, MAX_OUTPUT);
  const copy = () =>
    navigator.clipboard.writeText(clean).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      },
      () => store.toast("error", "Could not copy the output. Select it and copy it by hand."),
    );
  return (
    <div className="tool-output">
      <pre className="tool-pre selectable">{shown}</pre>
      <button className="icon-btn sm tool-copy" onClick={copy} aria-label="Copy output" title={copied ? "Copied" : "Copy output"}>
        {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
      </button>
      {shown.length < clean.length && (
        <button className="link-btn tool-more" onClick={() => setAll(true)}>
          Show all {clean.length.toLocaleString()} characters
        </button>
      )}
    </div>
  );
}

export function ToolCard({ call, run, stored }: { call: ToolCallBlock; run?: ToolRun; stored?: Message }) {
  const args = Object.keys(call.arguments ?? {}).length ? call.arguments : (run?.args ?? {});
  const name = call.name || run?.name || "";
  const running = run?.running ?? false;
  const failed = run ? !running && run.isError : stored?.isError;
  const pending = !run && !stored;
  const content: Block[] | string = (run?.result ?? run?.partial ?? stored)?.content ?? "";
  const output = resultText(content);
  const images = typeof content === "string" ? [] : content.filter((b): b is ImageBlock => b.type === "image");
  const streaming = !!call.partialJson && !Object.keys(args).length;
  const { icon: Icon, verb, target } = summarize(name, args);
  const shownTarget = streaming ? call.partialJson!.slice(-160) : target;
  const body = argsBody(name, args);
  const state = running ? "running" : pending ? "pending" : failed ? "failed" : "done";
  const intent = str(args.i);
  return (
    <div className={`tool tool-${state}`}>
      <details>
        <summary className="tool-row" title={intent || undefined}>
          <span className="tool-status" role="img" aria-label={state === "done" ? "Done" : state === "failed" ? "Failed" : state === "running" ? "Running" : "Waiting for result"}>
            {running ? <span className="spinner sm" /> : failed ? <X size={14} strokeWidth={1.75} /> : pending ? <CircleDashed size={14} strokeWidth={1.75} /> : <Check size={14} strokeWidth={1.75} />}
          </span>
          <Icon className="tool-icon" size={14} strokeWidth={1.75} aria-hidden />
          <span className="tool-verb">{verb}</span>
          {shownTarget && (
            <span className="tool-target truncate" title={streaming ? undefined : target}>
              {shownTarget}
            </span>
          )}
          <ChevronRight className="tool-chevron" size={14} strokeWidth={1.75} aria-hidden />
        </summary>
        <div className="tool-body">
          {streaming ? (
            <pre className="tool-pre tool-args selectable">{call.partialJson}</pre>
          ) : (
            <>
              {body.label && <div className="tool-label mono truncate selectable" title={body.label}>{body.label}</div>}
              <pre className="tool-pre tool-args selectable">{body.text}</pre>
            </>
          )}
          {images.map((img, i) => (
            <img key={i} className="tool-image" src={`data:${img.mimeType};base64,${img.data}`} alt={`Image ${i + 1} returned by ${name || "the tool"}`} />
          ))}
          {output ? <Output text={output} /> : !pending && !running && !images.length && <p className="tool-empty">No output.</p>}
        </div>
      </details>
      {running && output && <pre className="tool-tail selectable">{stripAnsi(output).trimEnd().split("\n").slice(-6).join("\n")}</pre>}
    </div>
  );
}
