// Discovery follows omp://context-files.md and omp://system-prompt-customization.md.
import { homeDir } from "@tauri-apps/api/path";
import { slash } from "../lib/platform";
import { agentDir, listDir, ompCli, ompOut, statPaths } from "../lib/ompCli";

export type InstructionFile = {
  path: string;
  /** File name shown as the title, e.g. AGENTS.md. */
  name: string;
  scope: "user" | "project";
  /** What omp does with this file. */
  kind: "context" | "rules" | "system" | "append" | "personality" | "title" | "rule";
  /** One plain sentence on what the file is for. */
  purpose: string;
  exists: boolean;
  size: number;
  /** omp reports it in the prompt a new session here would send (`omp render-system`). `undefined` when that could not be checked. */
  loaded?: boolean;
  /** Why an existing file is not loaded: shadowed by another file, disabled, empty. */
  note?: string;
  /** The id that disables this file through the `disabledExtensions` setting, when omp supports that for it. */
  extensionId?: string;
};

type Kind = InstructionFile["kind"];

const PURPOSE: Record<Kind, string> = {
  context: "Notes omp reads at the start of every session: conventions, commands, things to avoid.",
  rules: "A few must-follow rules omp keeps in view for the whole session, even long ones.",
  system: "Replaces omp's built-in instructions. Most people never need this.",
  append: "Extra instructions added after omp's own.",
  personality: "Replaces the tone and personality omp writes in.",
  title: "Tells omp how to name new sessions.",
  rule: "A rule omp applies always or when it is relevant, as its header says.",
};

const TEMPLATE_PURPOSE = "Template form of SYSTEM.md that replaces omp's built-in instructions. SYSTEM.md wins when both exist.";

/** Facts the status note needs that the public type does not carry. */
type Meta = { depth: number; extra: boolean; hidden: boolean; off: boolean; label: string };
const meta = new WeakMap<InstructionFile, Meta>();

/** The root is its own parent: `/`, or a drive such as `C:`. */
const parent = (p: string) => {
  const i = p.lastIndexOf("/");
  return i < 0 ? p : i === 0 ? "/" : p.slice(0, i);
};
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const join = (dir: string, name: string) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
const mdFiles = (dir: string) =>
  listDir(dir).then(
    (es) => es.filter((e) => !e.dir && e.name.endsWith(".md")).map((e) => e.path).sort(),
    () => [] as string[],
  );

async function configList(key: string, cwd: string): Promise<string[]> {
  const r = await ompCli(["config", "get", key], cwd || undefined).catch(() => undefined);
  try {
    const v: unknown = r && r.code === 0 ? JSON.parse(r.stdout) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** `dir` and each of its ancestors, nearest first. */
function levelsOf(dir: string): string[] {
  const levels: string[] = [];
  for (let d = dir; ; d = parent(d)) {
    levels.push(d);
    if (parent(d) === d) return levels;
  }
}

const hasEntries = (dir: string) => listDir(dir).then((es) => es.length > 0, () => false);

/** The folder holding the nearest non-empty `.omp/` from `cwd` up to the repository root, or `undefined` when there is none. */
export async function nearestOmpDir(cwd: string): Promise<string | undefined> {
  const levels = levelsOf(cwd.replace(/(.)\/+$/, "$1"));
  const [git, omp] = await Promise.all([statPaths(levels.map((l) => join(l, ".git"))), Promise.all(levels.map((l) => hasEntries(join(l, ".omp"))))]);
  const rootIdx = git.findIndex((s) => s.exists);
  const i = omp.slice(0, rootIdx >= 0 ? rootIdx + 1 : 1).indexOf(true);
  return i >= 0 ? levels[i] : undefined;
}

/** Discovery priority of the provider that reads this path (omp://context-files.md, "Load order and shadowing"). */
function priority(path: string): number {
  const dir = base(parent(path));
  return dir === ".omp" || dir === "agent" ? 100 : dir === ".claude" ? 80 : dir === ".agents" || dir === ".agent" ? 70 : 10;
}

/**
 * The existing files omp would stop reading once `f` (a file that does not exist yet) is created:
 * a new `<cwd>/.omp/` that becomes the nearest native folder hides a farther one's AGENTS.md and RULES.md,
 * and a higher-priority context file takes the place of the one in use at its folder level.
 */
export function wouldReplace(f: InstructionFile, files: InstructionFile[]): InstructionFile[] {
  const m = meta.get(f);
  if (!m || f.exists) return [];
  const out: InstructionFile[] = [];
  if (f.scope === "project" && m.depth === 0 && base(parent(f.path)) === ".omp") {
    for (const g of files) {
      const gm = meta.get(g);
      if (g.exists && gm && gm.depth > 0 && base(parent(g.path)) === ".omp" && (g.kind === "context" || g.kind === "rules")) out.push(g);
    }
  }
  if (f.kind === "context" && !m.extra) {
    for (const g of files) {
      const gm = meta.get(g);
      if (g.loaded && gm && !gm.extra && g.scope === f.scope && gm.depth === m.depth && priority(g.path) < priority(f.path)) out.push(g);
    }
  }
  return out;
}

/** Every candidate file with its size, without the prompt check. Fast: one stat call. `cwd` empty means user scope only. */
export async function discoverInstructions(cwd: string): Promise<InstructionFile[]> {
  cwd = cwd.replace(/(.)\/+$/, "$1");
  const [agent, homeRaw, extra, disabled] = await Promise.all([
    agentDir(),
    homeDir(),
    configList("contextFiles.extra", cwd),
    configList("disabledExtensions", cwd),
  ]);
  const home = slash(homeRaw).replace(/(.)\/+$/, "$1");

  const levels = cwd ? levelsOf(cwd) : [];
  const [userRules, ompLists, ompRules] = await Promise.all([
    mdFiles(join(agent, "rules")),
    Promise.all(levels.map((l) => hasEntries(join(l, ".omp")))),
    Promise.all(levels.map((l) => mdFiles(join(l, ".omp/rules")))),
  ]);

  /** `walk` says how far up omp looks for this candidate; it is resolved once the repository root is known. */
  type Walk = "standalone" | "config" | "native" | "nativeFallback";
  type Cand = { path: string; scope: InstructionFile["scope"]; kind: Kind; depth: number; extra?: boolean; label: string; onlyIfExists?: boolean; walk?: Walk; purpose?: string };
  const cands: Cand[] = [];
  const tilde = (p: string) => (p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);
  const user = (path: string, kind: Kind, more: Partial<Cand> = {}) => cands.push({ path, scope: "user", kind, depth: -1, label: tilde(path), ...more });

  user(join(agent, "AGENTS.md"), "context");
  user(join(agent, "RULES.md"), "rules");
  user(join(agent, "APPEND_SYSTEM.md"), "append");
  user(join(agent, "SYSTEM.md"), "system");
  user(join(agent, "SYSTEM_TEMPLATE.md"), "system", { purpose: TEMPLATE_PURPOSE });
  user(join(agent, "PERSONALITY.md"), "personality");
  user(join(agent, "TITLE_SYSTEM.md"), "title");
  for (const p of userRules) user(p, "rule");
  // shortcut: the user-level extras are skipped by omp when the list comes from a project config; we always offer them.
  for (const n of extra) user(join(agent, n), "context", { extra: true });
  user(join(home, ".agents/AGENTS.md"), "context", { onlyIfExists: true });
  user(join(home, ".agent/AGENTS.md"), "context", { onlyIfExists: true });

  const proj = (l: number, rel: string, kind: Kind, walk?: Walk, more: Partial<Cand> = {}) =>
    cands.push({ path: join(levels[l], rel), scope: "project", kind, depth: l, label: l ? tilde(join(levels[l], rel)) : rel, walk, ...more });
  if (cwd) {
    // APPEND_SYSTEM.md, TITLE_SYSTEM.md and .claude/CLAUDE.md are only looked up at cwd, with no walk.
    proj(0, ".omp/APPEND_SYSTEM.md", "append");
    proj(0, ".omp/TITLE_SYSTEM.md", "title");
    proj(0, ".claude/CLAUDE.md", "context");
    levels.forEach((_, i) => {
      for (const n of ["AGENTS.md", "CLAUDE.md"]) proj(i, n, "context", "standalone");
      for (const n of extra) proj(i, n, "context", "standalone", { extra: true });
      for (const n of [".agents/AGENTS.md", ".agent/AGENTS.md"]) proj(i, n, "context", "config", { onlyIfExists: true });
      // The nearest non-empty .omp/ owns native files; with none, offer them under <cwd>/.omp to create.
      const walk = ompLists[i] ? "native" : i === 0 ? "nativeFallback" : undefined;
      if (!walk) return;
      proj(i, ".omp/AGENTS.md", "context", walk);
      proj(i, ".omp/RULES.md", "rules", walk);
      proj(i, ".omp/SYSTEM.md", "system", walk);
      proj(i, ".omp/SYSTEM_TEMPLATE.md", "system", walk, { purpose: TEMPLATE_PURPOSE });
      for (const p of ompRules[i]) proj(i, `.omp/rules/${base(p)}`, "rule", walk);
    });
  }

  const stats = await statPaths([...levels.map((l) => join(l, ".git")), ...cands.map((c) => c.path)]);
  const rootIdx = stats.slice(0, levels.length).findIndex((s) => s.exists);
  const homeIdx = levels.indexOf(home);
  // Standalone names walk on through enclosing folders under home; config folders stop at the repository root.
  const standaloneEnd = rootIdx >= 0 ? (homeIdx > rootIdx ? homeIdx : rootIdx + 1) : homeIdx >= 0 ? homeIdx + 1 : 1;
  const configEnd = rootIdx >= 0 ? rootIdx + 1 : 1;
  const boundary = rootIdx >= 0 ? rootIdx : 0;
  const nativeIdx = ompLists.slice(0, configEnd).indexOf(true);
  const keep = (c: Cand) =>
    c.walk === "standalone" ? c.depth < standaloneEnd
    : c.walk === "config" ? c.depth < configEnd
    : c.walk === "native" ? c.depth === nativeIdx
    : c.walk === "nativeFallback" ? nativeIdx < 0
    : true;

  const out: InstructionFile[] = [];
  cands.forEach((c, i) => {
    const s = stats[levels.length + i];
    if (!s || s.dir || (c.onlyIfExists && !s.exists) || !keep(c)) return;
    const hidden = c.walk === "standalone" && base(levels[c.depth]).startsWith(".") && c.depth !== boundary;
    const name = base(c.path);
    const f: InstructionFile = {
      path: c.path,
      name,
      scope: c.scope,
      kind: c.kind,
      purpose: c.extra ? "Extra notes file named in the Extra context files setting." : (c.purpose ?? PURPOSE[c.kind]),
      exists: s.exists,
      size: s.size,
    };
    if (c.kind === "context") f.extensionId = `context-file:${c.scope}:${name}`;
    meta.set(f, { depth: c.depth, extra: !!c.extra, hidden, off: !!f.extensionId && disabled.includes(f.extensionId), label: c.label });
    out.push(f);
  });
  return out;
}

/** Adds `loaded` and `note` from `omp render-system` (about 1.5 s). On failure the files come back unchanged. */
export async function checkLoaded(files: InstructionFile[], cwd: string): Promise<InstructionFile[]> {
  let prompt: string;
  try {
    prompt = await ompOut(["render-system"], cwd || undefined);
  } catch {
    return files;
  }
  const inPrompt = new Set([...prompt.matchAll(/<file path="([^"]+)">/g)].map((m) => slash(m[1])));
  const done = files.map((f) => (f.kind === "context" && f.exists ? { ...f, loaded: inPrompt.has(f.path) } : f));
  done.forEach((f, i) => {
    const m = meta.get(files[i]);
    if (m) meta.set(f, m);
  });
  return done.map((f, i) => {
    const m = meta.get(files[i]);
    if (f.loaded !== false || !m) return f;
    let note: string;
    if (f.size === 0) note = "It is empty.";
    else if (m.off) note = "Turned off.";
    else if (m.hidden) note = "omp skips this name inside hidden folders.";
    else {
      const winner = m.extra ? undefined : done.find((g, j) => g.loaded && g.scope === f.scope && !meta.get(files[j])?.extra && meta.get(files[j])?.depth === m.depth);
      note = winner
        ? `${meta.get(files[done.indexOf(winner)])?.label ?? winner.name} is used instead.`
        : "Another file takes its place, or a closer file already holds the same text.";
    }
    const noted = { ...f, note };
    meta.set(noted, m);
    return noted;
  });
}

/** Every instruction file omp looks for from `cwd`, existing or not, user scope first. */
export async function loadInstructions(cwd: string): Promise<InstructionFile[]> {
  return checkLoaded(await discoverInstructions(cwd), cwd);
}
