import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { homeDir } from "@tauri-apps/api/path";
import { slash } from "../../lib/platform";
import { MoreHorizontal, Plus, RotateCw } from "lucide-react";
import { useStore } from "../../store";
import { errorText, readText, trashPath } from "../../lib/ompCli";
import { checkLoaded, discoverInstructions, wouldReplace, type InstructionFile } from "../../settings/instructions";
import { setSetting, useSettings } from "../../settings/schema";
import { FileEditor } from "./FileEditor";

type Kind = InstructionFile["kind"];
type Scope = InstructionFile["scope"];

const HINT: Record<Kind, string> = {
  context: "Write what omp should know here: how to build and test, conventions, things to avoid.",
  rules: "Write a few short rules omp must always follow, one per line.",
  system: "Write the instructions that replace omp's built-in ones.",
  append: "Write the instructions to add after omp's own.",
  personality: "Describe the tone and personality omp should write in.",
  title: "Describe how omp should name new sessions.",
  rule: "Write the rule. Say when it applies in description above, or set alwaysApply: true.",
};

const starter = (kind: Kind, title: string) =>
  (kind === "rule" ? "---\ndescription: When this rule applies\n---\n\n" : "") + `# ${title}\n\n<!-- ${HINT[kind]} -->\n`;

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";

/** A rule file's own summary: its frontmatter `description`, else its first prose line. */
function summary(text: string): string {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const desc = fm && /^description:\s*(.+)$/m.exec(fm[1])?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
  if (desc) return desc;
  const body = (fm ? text.slice(fm[0].length) : text).replace(/<!--[\s\S]*?-->/g, "");
  const line = body.split("\n").map((l) => l.trim()).find((l) => l && !/^(#|```|---)/.test(l));
  return line?.replace(/^[-*>]\s+/, "") ?? "";
}

type Editing = { path: string; template: string };

export function Instructions() {
  const store = useStore();
  const cfg = useSettings();
  const cwd = store.cwd;
  const [files, setFiles] = useState<InstructionFile[]>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [home, setHome] = useState("");
  const [editing, setEditing] = useState<Editing>();
  const [menu, setMenu] = useState("");
  const [confirm, setConfirm] = useState("");
  const [adding, setAdding] = useState<Scope | "">("");
  const [ruleName, setRuleName] = useState("");
  const [busy, setBusy] = useState("");
  /** A file the user chose to add that would stop omp reading others; waits for Create anyway. */
  const [pending, setPending] = useState<{ file: InstructionFile; replaced: InstructionFile[] }>();
  /** Per-file summaries of existing rule files, read after the list shows. */
  const [summaries, setSummaries] = useState<Record<string, string>>({});
  const run = useRef(0);

  useEffect(() => {
    homeDir().then((h) => setHome(slash(h).replace(/\/+$/, "")), () => {});
  }, []);

  const load = useCallback(
    async (keep: boolean) => {
      const id = ++run.current;
      if (!keep) setFiles(undefined);
      setError("");
      try {
        const found = await discoverInstructions(cwd);
        if (id !== run.current) return;
        setFiles(found);
        setChecking(true);
        const rules = found.filter((f) => f.kind === "rule" && f.exists);
        void Promise.all(rules.map((f) => readText(f.path).then(summary, () => ""))).then((texts) => {
          if (id === run.current) setSummaries(Object.fromEntries(rules.map((f, i) => [f.path, texts[i]])));
        });
        const checked = await checkLoaded(found, cwd);
        if (id === run.current) setFiles(checked);
      } catch (e) {
        if (id === run.current) setError(errorText(e));
      } finally {
        if (id === run.current) setChecking(false);
      }
    },
    [cwd],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const short = (p: string) => (home && p.startsWith(home + "/") ? "~" + p.slice(home.length) : p);

  if (editing)
    return (
      <div className="sp-section">
        <FileEditor
          path={editing.path}
          title={short(editing.path)}
          language="markdown"
          template={editing.template}
          onClose={() => setEditing(undefined)}
          onSaved={() => void load(true)}
        />
      </div>
    );

  const extDef = cfg.get("disabledExtensions");
  const listOf = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const effectiveOff = listOf(extDef?.value);
  const projectOff = listOf(extDef?.projectValue);

  async function toggle(f: InstructionFile, id: string) {
    const global = listOf(extDef?.globalValue).filter((x) => x !== id);
    setBusy(f.path);
    try {
      await setSetting("disabledExtensions", effectiveOff.includes(id) ? global : [...global, id]);
      void load(true);
    } catch (e) {
      store.toast("error", `Could not switch ${f.name}: ${errorText(e)}`);
    } finally {
      setBusy("");
    }
  }

  async function trash(f: InstructionFile) {
    setBusy(f.path);
    try {
      await trashPath(f.path);
      setConfirm("");
      void load(true);
    } catch (e) {
      store.toast("error", `Could not move ${f.name} to the Trash: ${errorText(e)}`);
    } finally {
      setBusy("");
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    if (menu) setMenu("");
    else if (confirm) setConfirm("");
    else if (pending) setPending(undefined);
    else if (adding) setAdding("");
    else return;
    e.preventDefault();
  }

  function row(f: InstructionFile) {
    const id = f.extensionId;
    const on = !id || !effectiveOff.includes(id);
    const lockedOff = !!id && projectOff.includes(id);
    const switchTitle = !extDef
      ? "Loading settings"
      : lockedOff
        ? "Turned off in this project's .omp/config.yml"
        : f.scope === "user"
          ? `${on ? "Turn off" : "Turn on"} every personal file named ${f.name}`
          : `${on ? "Turns off" : "Turns on"} every project's ${f.name}, not only this one`;
    const canTrash = f.kind === "context" || f.kind === "rule";
    return (
      <div key={f.path} className="set-row">
        <div className="set-text">
          <div className="set-label">
            <span className="truncate" title={f.name}>{f.name}</span>
            {f.loaded === true && <span className="badge ok">In use</span>}
            {f.loaded === false && <span className="badge warn">Not in use</span>}
            {f.loaded === undefined && checking && f.kind === "context" && <span className="spinner sm" role="status" aria-label="Checking whether omp uses it" />}
          </div>
          {summaries[f.path] ? (
            <div className="set-hint truncate" title={summaries[f.path]}>{summaries[f.path]}</div>
          ) : (
            <div className="set-hint">{f.purpose}</div>
          )}
          {f.loaded === false && f.note && <div className="set-hint instr-note">{f.note}</div>}
          <div className="set-key truncate" title={f.path}>{short(dirOf(f.path))}</div>
        </div>
        <div className="set-control">
          {id && (
            <button
              type="button"
              role="switch"
              className="switch"
              aria-checked={on}
              aria-label={`Use ${f.name}`}
              title={switchTitle}
              disabled={!extDef || lockedOff || busy === f.path}
              onClick={() => void toggle(f, id)}
            />
          )}
          <button type="button" className="btn quiet sm" onClick={() => setEditing({ path: f.path, template: "" })}>Edit</button>
          {canTrash && (
            <div className="instr-anchor">
              <button
                type="button"
                className="icon-btn"
                aria-label={`More actions for ${f.name}`}
                title="More actions"
                aria-haspopup="menu"
                aria-expanded={menu === f.path}
                onClick={() => setMenu(menu === f.path ? "" : f.path)}
              >
                <MoreHorizontal size={16} strokeWidth={1.75} />
              </button>
              {menu === f.path && (
                <>
                  <div className="backdrop" onClick={() => setMenu("")} />
                  <div className="popover menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-item"
                      autoFocus
                      onClick={() => {
                        setMenu("");
                        setConfirm(f.path);
                      }}
                    >
                      Move to Trash
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        {confirm === f.path && (
          <div className="instr-confirm" role="group" aria-label={`Move ${f.name} to the Trash`}>
            <span className="grow">Move {f.name} to the Trash? omp stops reading it in new sessions.</span>
            <button type="button" className="btn quiet sm" onClick={() => setConfirm("")}>Cancel</button>
            <button type="button" className="btn sm danger" autoFocus disabled={busy === f.path} onClick={() => void trash(f)}>
              Move to Trash
            </button>
          </div>
        )}
      </div>
    );
  }

  function group(scope: Scope, title: string, blurb: string) {
    const all = (files ?? []).filter((f) => f.scope === scope);
    const present = all.filter((f) => f.exists);
    // Offer only files omp would read from here: user scope, or under the open project folder.
    const missing = all.filter((f) => !f.exists && (scope === "user" || f.path.startsWith(cwd + "/")));
    const label = (f: InstructionFile) => (scope === "project" ? f.path.slice(cwd.length + 1) : f.name);
    const rulesBase = all.find((f) => f.kind === "rules");
    const rulesDir = rulesBase ? `${dirOf(rulesBase.path)}/rules` : "";
    const ruleSlug = ruleName.trim().replace(/\.md$/i, "").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "");
    const open = adding === scope;
    const create = (f: InstructionFile) => {
      setPending(undefined);
      setAdding("");
      setEditing({ path: f.path, template: starter(f.kind, f.name.replace(/\.md$/, "")) });
    };
    return (
      <section className="sp-group" aria-label={title}>
        <div className="sp-group-head">
          <h3 className="sp-group-title">{title}</h3>
          <span className="sp-group-blurb truncate" title={blurb}>{blurb}</span>
        </div>
        {present.length ? (
          <div className="sp-rows">{present.map(row)}</div>
        ) : (
          <div className="sp-rows">
            <div className="empty-state">No instruction files here yet. Add one below.</div>
          </div>
        )}
        <div>
          <button
            type="button"
            className="btn"
            aria-expanded={open}
            onClick={() => {
              setAdding(open ? "" : scope);
              setRuleName("");
              setPending(undefined);
            }}
          >
            <Plus size={14} strokeWidth={1.75} /> Add a file
          </button>
        </div>
        {open && pending?.file.scope === scope && (
          <div className="notice warn" role="alert">
            <span className="grow">
              Creating {label(pending.file)} makes omp stop reading {pending.replaced.map((g) => short(g.path)).join(" and ")} in this folder.
            </span>
            <button type="button" className="btn quiet sm" onClick={() => setPending(undefined)}>Cancel</button>
            <button type="button" className="btn sm" autoFocus onClick={() => create(pending.file)}>Create anyway</button>
          </div>
        )}
        {open && (
          <div className="sp-rows instr-add">
            {missing.map((f) => (
              <button
                key={f.path}
                type="button"
                className="instr-add-item"
                title={f.path}
                onClick={() => {
                  const replaced = wouldReplace(f, files ?? []);
                  if (replaced.length) setPending({ file: f, replaced });
                  else create(f);
                }}
              >
                <span className="mono truncate">{label(f)}</span>
                <span className="set-hint">{f.purpose}</span>
              </button>
            ))}
            {rulesDir && (
              <form
                className="instr-rule-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!ruleSlug) return;
                  setAdding("");
                  setEditing({ path: `${rulesDir}/${ruleSlug}.md`, template: starter("rule", ruleSlug) });
                }}
              >
                <div className="set-text grow">
                  <label className="set-label" htmlFor={`instr-rule-${scope}`}>Rule file</label>
                  <span className="set-hint">{HINT.rule.split(".")[0]}. Saved in {short(rulesDir)}.</span>
                </div>
                <input
                  id={`instr-rule-${scope}`}
                  className="input"
                  placeholder="rule-name"
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                />
                <button type="submit" className="btn sm primary" disabled={!ruleSlug} title={ruleSlug ? undefined : "Type a name first"}>
                  Create
                </button>
              </form>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <div className="sp-section" onKeyDown={onKeyDown}>
      <div className="sp-head">
        <div className="sp-head-row">
          <h2 className="sp-title grow">Instructions</h2>
          <button type="button" className="btn sm" onClick={() => store.openSettings("prompt")}>See the full prompt</button>
        </div>
        <p className="sp-blurb">omp reads these files when a session starts. Start a new session to apply a change.</p>
      </div>
      {error ? (
        <div className="notice bad" role="alert">
          <span className="grow">Could not look for instruction files: {error}</span>
          <button type="button" className="btn sm" onClick={() => void load(false)}>
            <RotateCw size={14} strokeWidth={1.75} /> Retry
          </button>
        </div>
      ) : !files ? (
        <div className="sp-state" role="status">
          <span className="spinner" /> Looking for instruction files…
        </div>
      ) : (
        <>
          {group("user", "Everywhere", "Used in every project.")}
          {cwd && group("project", "This project", cwd.slice(cwd.lastIndexOf("/") + 1))}
        </>
      )}
    </div>
  );
}
