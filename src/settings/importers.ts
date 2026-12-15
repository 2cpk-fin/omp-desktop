// Brings another coding agent's home-level setup into omp. `gather` reads, `scan` and the converters are pure
// (scripts/check-import.ts tests them), `applyItem` writes. The other tools' files are only ever read.
import { homeDir } from "@tauri-apps/api/path";
import { agentDir, copyDir, errorText, listDir, ompOut, readText, statPaths, writeText, type DirEntry } from "../lib/ompCli";
import { slash } from "../lib/platform";
import { loadMcpFiles, saveMcpChange, validateServer, type McpServer } from "./mcp";

export type Source = "Claude Code" | "Cursor" | "Antigravity";
export const SOURCES: Source[] = ["Claude Code", "Cursor", "Antigravity"];
export type Kind = "mcp" | "skill" | "command" | "instructions" | "rule" | "subagent";

export type ImportItem = {
  id: string;
  source: Source;
  kind: Kind;
  name: string;
  /** Safe to show: never an env, header or token value. */
  detail: string;
  /** The file or folder it was found at. */
  from: string;
  /** Where omp will read it; "" when it cannot be imported. */
  to: string;
  /** `to` with the home folder shown as ~. */
  where: string;
  state: "new" | "exists" | "blocked";
  reason?: string;
  server?: McpServer;
  /** command, rule: the whole new file. instructions: the text to append under `heading`. */
  text?: string;
  heading?: string;
};

/** What `gather` read from disk. Paths are keys exactly as `scan` builds them. */
export type Snapshot = {
  home: string;
  agent: string;
  cwd: string;
  files: Record<string, string>;
  /** Files that exist but could not be read (too large, not UTF-8), with the error. */
  unreadable: Record<string, string>;
  dirs: Record<string, DirEntry[]>;
  loadedSkills: string[];
  ompMcp: string[];
  agentsMd: string;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function places(home: string, cwd: string) {
  const plugins = `${home}/.gemini/config/plugins`;
  return {
    claudeJson: `${home}/.claude.json`,
    claudeSkills: `${home}/.claude/skills`,
    claudeCommands: `${home}/.claude/commands`,
    claudeAgents: `${home}/.claude/agents`,
    claudeMd: `${home}/.claude/CLAUDE.md`,
    cursorMcp: cwd === home ? [`${home}/.cursor/mcp.json`] : [`${home}/.cursor/mcp.json`, `${cwd}/.cursor/mcp.json`],
    cursorRules: `${cwd}/.cursor/rules`,
    geminiMcp: `${home}/.gemini/config/mcp_config.json`,
    geminiMd: `${home}/.gemini/GEMINI.md`,
    plugins,
  };
}

// ---- Pure conversions ----

/** Splits off a leading `---` block into one-line `key: value` fields; `>` and `|` values join their indented lines. */
export function frontmatter(text: string): { fields: Record<string, string>; body: string; has: boolean } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { fields: {}, body: text, has: false };
  const fields: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  lines.forEach((line, i) => {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (!kv) return;
    let value = kv[2].trim();
    if (/^[>|][-+]?$/.test(value)) {
      const rest: string[] = [];
      for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) rest.push(lines[j].trim());
      value = rest.join(" ");
    }
    fields[kv[1]] = unquote(value);
  });
  return { fields, body: text.slice(m[0].length), has: true };
}

// A double-quoted YAML scalar escapes like JSON for everything skill files use.
function unquote(value: string): string {
  if (/^".*"$/.test(value)) {
    try {
      return String(JSON.parse(value));
    } catch {
      // Not JSON-compatible: fall through to stripping the quotes.
    }
  }
  return value.replace(/^(["'])(.*)\1$/, "$2");
}

/** First line of prose: skips headings, fences, comments and blank lines. */
export function firstLine(body: string): string {
  const line = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !/^(#|```|---)/.test(l));
  return (line?.replace(/^[-*>]\s+/, "") ?? "").slice(0, 200);
}

const yamlStr = (s: string) => (/^[\w.-]+$/.test(s) ? s : JSON.stringify(s));

/** Cursor writes `${env:VAR}`; omp expands `${VAR}`. */
export const cursorEnv = (s: string) => s.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, "${$1}");

/** One server entry of another tool in omp's shape: `serverUrl` becomes `url`, env references use omp's syntax. */
export function toOmpServer(raw: Obj): McpServer {
  const out: Obj = {};
  for (const k of ["type", "command", "args", "env", "headers"]) if (raw[k] !== undefined) out[k] = raw[k];
  const url = raw.url ?? raw.serverUrl;
  if (url !== undefined) out.url = url;
  return JSON.parse(JSON.stringify(out), (_k, v: unknown) => (typeof v === "string" ? cursorEnv(v) : v)) as McpServer;
}

const SECRET = /key|token|secret|pass|auth|bearer|credential/i;

/** Command line or URL host. Values that follow a secret-looking flag are masked; env and headers never appear. */
export function mcpDetail(s: McpServer): string {
  if (s.url) {
    try {
      return new URL(s.url).host;
    } catch {
      return "Remote server";
    }
  }
  const args = (s.args ?? []).map((a, i, all) => {
    const eq = /^([^=\s]+)=/.exec(a);
    if (eq) return SECRET.test(eq[1]) ? `${eq[1]}=•••` : a;
    const flag = all[i - 1] ?? "";
    return flag.startsWith("-") && !flag.includes("=") && SECRET.test(flag) ? "•••" : a;
  });
  return [s.command ?? "", ...args].join(" ").trim();
}

/** A Claude Code slash command as an omp skill file. */
export function commandToSkill(cmd: string, text: string): string {
  const fm = frontmatter(text);
  const description = fm.fields.description || `Slash command /${cmd} imported from Claude Code`;
  const body = fm.body.replaceAll("$ARGUMENTS", "the text the user wrote after the command").trim();
  return `---\nname: ${yamlStr(cmd)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`;
}

/** Adds the `name` and `description` omp needs to load a skill; returns `text` unchanged when both are there. */
export function fillSkillFrontmatter(text: string, name: string, fallback: string): string {
  const fm = frontmatter(text);
  const add: string[] = [];
  if (!fm.fields.name) add.push(`name: ${yamlStr(name)}`);
  if (!fm.fields.description) add.push(`description: ${JSON.stringify(firstLine(fm.body) || fallback)}`);
  if (!add.length) return text;
  return fm.has ? `---\n${add.join("\n")}\n${text.replace(/^---\r?\n/, "")}` : `---\n${add.join("\n")}\n---\n\n${text}`;
}

export const instructionsHeading = (source: Source, shownPath: string) => `## Imported from ${source} (${shownPath})`;
export const hasHeading = (agentsMd: string, heading: string) => agentsMd.split(/\r?\n/).some((l) => l.trimEnd() === heading);
export function appendInstructions(agentsMd: string, heading: string, body: string): string {
  const base = agentsMd.trim() ? `${agentsMd.replace(/\s+$/, "")}\n\n` : "";
  return `${base}${heading}\n\n${body.trim()}\n`;
}

/**
 * A Cursor `.mdc` rule as an omp rule file, or why it cannot be one. omp's rule fields share Cursor's names:
 * `alwaysApply` is injected every turn, `description` lists the rule for the model to read on demand, and
 * `globs` is shown next to it. A glob-only rule gets a description naming its globs, since omp skips rules without one.
 */
export function cursorRuleToOmp(text: string): { text: string } | { reason: string } {
  const fm = frontmatter(text);
  const globs = (fm.fields.globs ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((g) => g.trim().replace(/^(["'])(.*)\1$/, "$2"))
    .filter(Boolean);
  const description = fm.fields.description || (globs.length ? `Applies to files matching ${globs.join(", ")}` : "");
  const lines: string[] = [];
  if (fm.fields.alwaysApply === "true") lines.push("alwaysApply: true");
  else if (description) lines.push(`description: ${JSON.stringify(description)}`);
  else return { reason: "Cursor uses this rule only when you mention it, and omp has no rules of that kind." };
  if (globs.length) lines.push(`globs: [${globs.map((g) => JSON.stringify(g)).join(", ")}]`);
  return { text: `---\n${lines.join("\n")}\n---\n\n${fm.body.trim()}\n` };
}

const sizeText = (text: string) => {
  const n = new TextEncoder().encode(text).length;
  return n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(1)} KB`;
};

// ---- Scan ----

/** Every importable thing in `s`, grouped by source in SOURCES order. Pure. */
export function scan(s: Snapshot): ImportItem[] {
  const P = places(s.home, s.cwd);
  const tilde = (p: string) => (p.startsWith(`${s.home}/`) ? `~${p.slice(s.home.length)}` : p);
  const items: ImportItem[] = [];
  // Two sources can offer the same thing; the first one found claims the destination.
  const claimed = new Map<string, Source>();
  const ompSkillDirs = new Set((s.dirs[`${s.agent}/skills`] ?? []).map((e) => e.name));
  const ompRules = new Set((s.dirs[`${s.cwd}/.omp/rules`] ?? []).map((e) => e.name));
  const children = (dir: string, want: "dir" | string) =>
    (s.dirs[dir] ?? []).filter((e) => !e.name.startsWith(".") && (want === "dir" ? e.dir : !e.dir && e.name.endsWith(want)));

  function add(it: Omit<ImportItem, "id" | "where" | "state"> & { state?: ImportItem["state"] }, key?: string) {
    const item: ImportItem = { ...it, id: `${it.kind}\n${it.from}\n${it.name}`, where: it.to ? tilde(it.to) : "", state: it.state ?? "new" };
    if (item.state === "new" && key) {
      const first = claimed.get(key);
      if (first) Object.assign(item, { state: "blocked", reason: `Has the same name as the ${first} ${it.kind === "mcp" ? "server" : "item"} above.` });
      else claimed.set(key, it.source);
    }
    items.push(item);
  }

  function unreadable(source: Source, kind: Kind, path: string) {
    const error = s.unreadable[path];
    if (error) add({ source, kind, name: tilde(path), detail: "", from: path, to: "", state: "blocked", reason: `Could not read the file: ${error}` });
  }

  function mcp(source: Source, path: string) {
    unreadable(source, "mcp", path);
    const text = s.files[path];
    if (!text?.trim()) return;
    let servers: Obj;
    try {
      const json: unknown = JSON.parse(text);
      servers = isObj(json) && isObj(json.mcpServers) ? json.mcpServers : {};
    } catch {
      return add({ source, kind: "mcp", name: tilde(path), detail: "", from: path, to: "", state: "blocked", reason: "The file is not valid JSON." });
    }
    for (const [name, raw] of Object.entries(servers)) {
      const server = isObj(raw) ? toOmpServer(raw) : {};
      const invalid = isObj(raw) ? validateServer(name, server) : "The entry is not an object.";
      const exists = s.ompMcp.includes(name);
      add(
        {
          source,
          kind: "mcp",
          name,
          detail: mcpDetail(server),
          from: path,
          to: invalid ? "" : `${s.agent}/mcp.json`,
          server,
          state: invalid ? "blocked" : exists ? "exists" : "new",
          reason: invalid ?? (exists ? "omp already has a server with this name." : undefined),
        },
        `mcp:${name}`,
      );
    }
  }

  function skills(source: Source, root: string) {
    for (const e of children(root, "dir")) {
      const md = s.files[`${e.path}/SKILL.md`];
      if (md === undefined) continue;
      const fm = frontmatter(md);
      const exists = ompSkillDirs.has(e.name) || s.loadedSkills.includes(fm.fields.name || e.name);
      add(
        {
          source,
          kind: "skill",
          name: e.name,
          detail: fm.fields.description || firstLine(fm.body),
          from: e.path,
          to: `${s.agent}/skills/${e.name}`,
          state: exists ? "exists" : "new",
          reason: exists ? "omp already has a skill with this name." : undefined,
        },
        `skill:${e.name}`,
      );
    }
  }

  function instructions(source: Source, path: string) {
    unreadable(source, "instructions", path);
    const text = s.files[path];
    if (text === undefined) return;
    const fm = frontmatter(text);
    if (!fm.body.trim()) return;
    const heading = instructionsHeading(source, tilde(path));
    // Antigravity rules carry a trigger; only always-on ones mean the same thing in AGENTS.md.
    const trigger = fm.fields.trigger;
    const blocked = trigger && trigger !== "always_on" ? `Antigravity applies this rule only on the trigger "${trigger}", and AGENTS.md is always on.` : undefined;
    const exists = hasHeading(s.agentsMd, heading);
    add({
      source,
      kind: "instructions",
      name: path.split("/").pop()!,
      detail: sizeText(fm.body),
      from: path,
      to: blocked ? "" : `${s.agent}/AGENTS.md`,
      text: fm.body,
      heading,
      state: blocked ? "blocked" : exists ? "exists" : "new",
      reason: blocked ?? (exists ? "AGENTS.md already has this section." : undefined),
    });
  }

  // Claude Code
  mcp("Claude Code", P.claudeJson);
  skills("Claude Code", P.claudeSkills);
  for (const e of children(P.claudeCommands, ".md")) {
    const text = s.files[e.path];
    if (text === undefined) continue;
    const cmd = e.name.slice(0, -3);
    const exists = ompSkillDirs.has(cmd) || s.loadedSkills.includes(cmd);
    add(
      {
        source: "Claude Code",
        kind: "command",
        name: `/${cmd}`,
        detail: frontmatter(text).fields.description || "Slash command",
        from: e.path,
        to: `${s.agent}/skills/${cmd}/SKILL.md`,
        text: commandToSkill(cmd, text),
        state: exists ? "exists" : "new",
        reason: exists ? "omp already has a skill with this name." : undefined,
      },
      `skill:${cmd}`,
    );
  }
  instructions("Claude Code", P.claudeMd);
  for (const e of children(P.claudeAgents, ".md")) {
    add({ source: "Claude Code", kind: "subagent", name: e.name.slice(0, -3), detail: "", from: e.path, to: "", state: "blocked", reason: "Subagents are not imported." });
  }

  // Cursor
  for (const p of P.cursorMcp) mcp("Cursor", p);
  for (const e of children(P.cursorRules, ".mdc")) {
    const text = s.files[e.path];
    if (text === undefined) continue;
    const stem = e.name.slice(0, -4);
    const out = cursorRuleToOmp(text);
    const exists = ompRules.has(`${stem}.md`) || ompRules.has(`${stem}.mdc`);
    const fm = frontmatter(text);
    add({
      source: "Cursor",
      kind: "rule",
      name: stem,
      detail: fm.fields.alwaysApply === "true" ? "Always on" : fm.fields.description || fm.fields.globs || "",
      from: e.path,
      to: "text" in out ? `${s.cwd}/.omp/rules/${stem}.md` : "",
      text: "text" in out ? out.text : undefined,
      state: "reason" in out ? "blocked" : exists ? "exists" : "new",
      reason: "reason" in out ? out.reason : exists ? "This project already has an omp rule with this name." : undefined,
    });
  }

  // Antigravity
  mcp("Antigravity", P.geminiMcp);
  for (const plugin of children(P.plugins, "dir")) {
    mcp("Antigravity", `${plugin.path}/mcp_config.json`);
    skills("Antigravity", `${plugin.path}/skills`);
    for (const e of children(`${plugin.path}/rules`, ".md")) instructions("Antigravity", e.path);
  }
  instructions("Antigravity", P.geminiMd);

  return items;
}

// ---- Disk ----

/** Reads every place `scan` looks at. Missing files and folders are left out of the snapshot. */
export async function gather(cwd: string): Promise<Snapshot> {
  const [home, agent] = await Promise.all([homeDir().then((h) => slash(h).replace(/\/+$/, "")), agentDir()]);
  const P = places(home, cwd);
  const files: Record<string, string> = {};
  const failed: Record<string, string> = {};
  const dirs: Record<string, DirEntry[]> = {};
  const ls = async (p: string) => (dirs[p] = await listDir(p).catch(() => []));
  const cat = (paths: string[]) =>
    Promise.all(
      paths.map((p) =>
        readText(p).then(
          (t) => void (files[p] = t),
          (e) => void (failed[p] = errorText(e)),
        ),
      ),
    );

  const plugins = (await ls(P.plugins)).filter((e) => e.dir);
  const skillRoots = [P.claudeSkills, ...plugins.map((p) => `${p.path}/skills`)];
  await Promise.all([...skillRoots, P.claudeCommands, P.claudeAgents, P.cursorRules, `${agent}/skills`, `${cwd}/.omp/rules`, ...plugins.map((p) => `${p.path}/rules`)].map(ls));
  const listed = (dir: string, ext: string) => (dirs[dir] ?? []).filter((e) => !e.dir && e.name.endsWith(ext)).map((e) => e.path);

  const [loaded, mcpFiles] = await Promise.all([
    ompOut(["skill", "list", "--json"], cwd).then((out) => (JSON.parse(out) as { skills: { name: string }[] }).skills.map((x) => x.name)),
    loadMcpFiles(cwd),
    cat([
      P.claudeJson,
      P.claudeMd,
      ...P.cursorMcp,
      P.geminiMcp,
      P.geminiMd,
      `${agent}/AGENTS.md`,
      ...plugins.map((p) => `${p.path}/mcp_config.json`),
      ...skillRoots.flatMap((r) => (dirs[r] ?? []).filter((e) => e.dir).map((e) => `${e.path}/SKILL.md`)),
      ...listed(P.claudeCommands, ".md"),
      ...listed(P.cursorRules, ".mdc"),
      ...plugins.flatMap((p) => listed(`${p.path}/rules`, ".md")),
    ]),
  ]);
  // A read error of a missing file is the normal case; keep only files that exist.
  const unreadable: Record<string, string> = {};
  for (const st of await statPaths(Object.keys(failed))) if (st.exists && !st.dir) unreadable[st.path] = failed[st.path];
  const agentsMd = files[`${agent}/AGENTS.md`] ?? "";
  return { home, agent, cwd, files, unreadable, dirs, loadedSkills: loaded, ompMcp: mcpFiles.flatMap((f) => Object.keys(f.servers)), agentsMd };
}

/** Writes one item into omp. Rejects with the reason when it fails; never overwrites an existing file. */
export async function applyItem(item: ImportItem): Promise<void> {
  if (item.state !== "new") throw new Error("This item cannot be imported.");
  const [target] = await statPaths([item.to]);
  switch (item.kind) {
    case "mcp":
      return saveMcpChange(item.to, { kind: "set", name: item.name, server: item.server! });
    case "skill": {
      await copyDir(item.from, item.to);
      const path = `${item.to}/SKILL.md`;
      const text = await readText(path);
      const filled = fillSkillFrontmatter(text, item.name, `Skill ${item.name} imported from ${item.source}`);
      if (filled !== text) await writeText(path, filled);
      return;
    }
    case "command":
    case "rule":
      if (target.exists) throw new Error(`${item.where} already exists.`);
      return writeText(item.to, item.text!);
    case "instructions": {
      // A read error must not turn into an overwrite, so only a missing file starts empty.
      const current = target.exists ? await readText(item.to) : "";
      if (hasHeading(current, item.heading!)) throw new Error("AGENTS.md already has this section.");
      return writeText(item.to, appendInstructions(current, item.heading!, item.text!));
    }
    default:
      throw new Error("This item cannot be imported.");
  }
}
