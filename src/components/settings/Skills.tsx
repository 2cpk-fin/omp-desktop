import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { AlertTriangle, ArrowLeft, FolderOpen, Plus, RotateCw, Trash2 } from "lucide-react";
import { store, useStore } from "../../store";
import { agentDir, errorText, listDir, ompOut, statPaths, trashPath, writeText, type DirEntry } from "../../lib/ompCli";
import { setSetting, useSettings } from "../../settings/schema";
import { nearestOmpDir } from "../../settings/instructions";
import { FileEditor } from "./FileEditor";

type Listed = { name: string; description: string; filePath: string; baseDir: string; source: string; hide: boolean };
/** `off`: which config layer turned the skill off. */
type Skill = Listed & { off?: "global" | "project" };
type Group = "user" | "project" | "managed" | "plugin" | "off";

const GROUPS: [Group, string][] = [
  ["user", "Yours"],
  ["project", "This project"],
  ["managed", "Learned by omp"],
  ["plugin", "From plugins"],
  ["off", "Turned off"],
];
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const PLUGIN_REASON = "Installed by a plugin. An update would overwrite your edits.";
const PROJECT_OFF = "Turned off by this project's .omp/config.yml.";
const ic = { size: 14, strokeWidth: 1.75 };

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
// omp's manualSkills globs: `*` stays inside one `/` segment, `**` crosses it.
const globMatch = (pattern: string, name: string) =>
  new RegExp(
    "^" +
      pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*|\*|\?/g, (m) => (m === "**" ? ".*" : m === "*" ? "[^/]*" : "[^/]")) +
      "$",
  ).test(name);

const groupOf = (source: string): Exclude<Group, "off"> =>
  source === "native:user" ? "user" : source.endsWith(":project") ? "project" : source.startsWith("omp-managed") ? "managed" : "plugin";
const originText = (s: Skill) => {
  if (!s.source) return "No skill file found in the usual folders.";
  const g = groupOf(s.source);
  if (g !== "plugin") return g === "user" ? "Yours, for all projects" : g === "project" ? "This project only" : "Learned by omp";
  // Plugin caches hold `<plugin>___<marketplace>___<version>/skills/<name>`; other layouts end in `<plugin>/skills/<name>`.
  const plugin = /\/([^/]+)\/skills\/[^/]+\/?$/.exec(s.baseDir)?.[1].split("___")[0];
  return plugin ? `From the plugin ${plugin}` : "From a plugin";
};

/** Every skill omp offers the model in the open project: turn on or off, read, edit, create and remove. */
export function Skills() {
  const { cwd, page } = useStore();
  const cfg = useSettings();
  const [listed, setListed] = useState<{ skills: Listed[]; warnings: string[] }>();
  const [agent, setAgent] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [found, setFound] = useState<Record<string, Listed>>({});
  const known = useRef(new Map<string, Listed>());
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [out, dir] = await Promise.all([ompOut(["skill", "list", "--json"], cwd), agentDir()]);
      const data = JSON.parse(out) as { skills: Listed[]; warnings?: string[] };
      for (const s of data.skills) known.current.set(s.name, s);
      setAgent(dir);
      setListed({ skills: data.skills, warnings: data.warnings ?? [] });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (page?.arg) {
      setSelected(page.arg);
      setCreating(false);
    }
  }, [page?.arg]);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < 760));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const offDef = cfg.get("disabledExtensions");
  const offNames = strings(offDef?.value).filter((e) => e.startsWith("skill:")).map((e) => e.slice(6));
  const offKey = offNames.join("\n");

  // omp omits disabled skills, so find their files in the folders the user can write to.
  useEffect(() => {
    if (!agent || !offKey) return;
    const names = offKey.split("\n");
    const roots: [string, string][] = [
      [`${agent}/skills`, "native:user"],
      [`${agent}/managed-skills`, "omp-managed:user"],
      [`${cwd}/.omp/skills`, "native:project"],
    ];
    let live = true;
    statPaths(names.flatMap((n) => roots.map(([r]) => `${r}/${n}/SKILL.md`)))
      .then((st) => {
        if (!live) return;
        const next: Record<string, Listed> = {};
        names.forEach((name, i) => {
          const j = roots.findIndex((_, k) => st[i * roots.length + k]?.exists);
          if (j < 0) return;
          const filePath = st[i * roots.length + j].path;
          next[name] = { name, description: "", filePath, baseDir: filePath.slice(0, -"/SKILL.md".length), source: roots[j][1], hide: false };
        });
        setFound(next);
      })
      .catch((e) => store.toast("warning", `Could not look up turned-off skills: ${errorText(e)}`));
    return () => {
      live = false;
    };
  }, [agent, cwd, offKey]);

  const skills: Skill[] = useMemo(() => {
    const on = listed?.skills ?? [];
    const onNames = new Set(on.map((s) => s.name));
    const projectOff = new Set(strings(offDef?.projectValue));
    const off: Skill[] = offKey
      .split("\n")
      .filter((n) => n && !onNames.has(n))
      .map((name) => ({
        ...(found[name] ?? known.current.get(name) ?? { name, description: "", filePath: "", baseDir: "", source: "", hide: false }),
        off: projectOff.has(`skill:${name}`) ? "project" : "global",
      }));
    return [...on, ...off];
  }, [listed, offKey, found, offDef]);

  const manualDef = cfg.get("skills.manualSkills");
  const manual = strings(manualDef?.value);
  const projectManual = manualDef?.projectValue !== undefined;
  const manualState = (s: Skill): { on: boolean; locked?: string } => {
    const lockedByProject = projectManual ? "This project sets its own list in .omp/config.yml." : undefined;
    if (manual.includes(s.name)) return { on: true, locked: lockedByProject };
    const pat = manual.find((p) => globMatch(p, s.name));
    if (pat) return { on: true, locked: `Matched by the pattern ${pat}` };
    if (s.hide) return { on: true, locked: "Hidden by its own file" };
    return { on: false, locked: lockedByProject };
  };

  async function write(what: string, fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      store.toast("error", `Could not ${what}: ${errorText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const setOn = (name: string, on: boolean) => {
    const entry = `skill:${name}`;
    const cur = strings(cfg.get("disabledExtensions")?.globalValue);
    const next = on ? cur.filter((e) => e !== entry) : cur.includes(entry) ? cur : [...cur, entry];
    return write(on ? `turn on ${name}` : `turn off ${name}`, () => setSetting("disabledExtensions", next));
  };
  const setManual = (name: string, on: boolean) => {
    const cur = strings(cfg.get("skills.manualSkills")?.globalValue);
    const next = on ? (cur.includes(name) ? cur : [...cur, name]) : cur.filter((e) => e !== name);
    return write(`change ${name}`, () => setSetting("skills.manualSkills", next));
  };

  const q = filter.trim().toLowerCase();
  const shown = q ? skills.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)) : skills;
  const offCount = skills.filter((s) => s.off).length;
  const current = selected ? skills.find((s) => s.name === selected) : undefined;
  const showDetail = creating || !!selected;

  // Every navigation that swaps or unmounts the editor goes through store.leave, which asks before dropping unsaved text.
  const open = (name: string) =>
    store.leave(() => {
      setCreating(false);
      setSelected(name);
    });
  const startNew = () =>
    store.leave(() => {
      setSelected(null);
      setCreating(true);
    });
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".skill-open"));
    const i = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };
  const back = () =>
    store.leave(() => {
      setSelected(null);
      setCreating(false);
    });

  let list;
  if (loading && !listed) {
    list = (
      <div className="sp-state">
        <span className="spinner sm" /> Loading skills
      </div>
    );
  } else if (error && !listed) {
    list = (
      <div className="notice bad">
        <AlertTriangle {...ic} />
        <div className="stack grow">
          <span>Could not list skills: {error}</span>
          <div>
            <button className="btn sm" onClick={() => void load()}>
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  } else if (!skills.length) {
    list = (
      <div className="empty-state">
        <span>No skills yet.</span>
        <button className="btn sm" onClick={startNew}>
          New skill
        </button>
      </div>
    );
  } else {
    list = (
      <div className="skill-list" onKeyDown={onListKey}>
        <input
          className="input sm"
          type="search"
          aria-label="Filter skills"
          placeholder="Filter by name or description"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {!shown.length && (
          <div className="empty-state">
            <span>No skill matches "{filter.trim()}".</span>
            <button className="btn sm quiet" onClick={() => setFilter("")}>
              Clear filter
            </button>
          </div>
        )}
        {GROUPS.map(([g, title]) => {
          const rows = shown.filter((s) => (s.off ? "off" : groupOf(s.source)) === g);
          if (!rows.length) return null;
          return (
            <div className="sp-group" key={g}>
              <div className="sp-group-head">
                <h3 className="sp-group-title">{title}</h3>
                <span className="sp-group-blurb">{rows.length}</span>
              </div>
              <div className="sp-rows">
                {rows.map((s) => {
                  const lockedOff = s.off === "project";
                  return (
                    <div className="skill-row" key={s.name} aria-current={s.name === selected}>
                      <button className="skill-open" onClick={() => open(s.name)} title={s.description || s.name}>
                        <span className="skill-name">
                          <span className="truncate">{s.name}</span>
                        </span>
                        <span className="skill-desc truncate">
                          {s.description || (s.off ? (lockedOff ? "Turned off by this project" : "Turned off for all projects") : "No description")}
                        </span>
                      </button>
                      <button
                        role="switch"
                        aria-checked={!s.off}
                        className="switch"
                        aria-label={`Use ${s.name}`}
                        title={lockedOff ? PROJECT_OFF : s.off ? "Turn on" : "Turn off"}
                        disabled={busy || lockedOff}
                        onClick={() => void setOn(s.name, !!s.off)}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  const detail = creating ? (
    <NewSkill
      agent={agent}
      cwd={cwd}
      taken={new Set(skills.map((s) => s.name))}
      onCancel={back}
      onCreated={async (name) => {
        await load();
        open(name);
      }}
      showBack={narrow}
    />
  ) : current ? (
    <Detail
      key={current.name}
      skill={current}
      busy={busy}
      manual={manualState(current)}
      showBack={narrow}
      onBack={back}
      onOn={(on) => void setOn(current.name, on)}
      onManual={(on) => void setManual(current.name, on)}
      onSaved={() => void load()}
      onTrash={() =>
        write(`move ${current.name} to the Trash`, async () => {
          await trashPath(current.baseDir);
          setSelected(null);
        })
      }
    />
  ) : selected ? (
    <div className="empty-state">
      <span>No skill named {selected} in this project.</span>
      <button className="btn sm quiet" onClick={back}>
        Back to the list
      </button>
    </div>
  ) : (
    <div className="empty-state">Pick a skill to read or edit it.</div>
  );

  return (
    <div className="sp-section wide" ref={rootRef}>
      <div className="sp-head">
        <div className="sp-head-row">
          <h2 className="sp-title grow">Skills</h2>
          {listed && (
            <span className="muted skill-count">
              {skills.length - offCount} on, {offCount} off
            </span>
          )}
        </div>
        <p className="sp-blurb">Skills are read when a session starts, so changes apply to the next session.</p>
      </div>
      <div className="sp-toolbar">
        <button className="btn sm" onClick={startNew} disabled={!agent}>
          <Plus {...ic} /> New skill
        </button>
        <button className="btn sm quiet" onClick={() => void load()} disabled={loading}>
          <RotateCw {...ic} /> Refresh
        </button>
        {error && listed && <span className="bad">Could not refresh: {error}</span>}
      </div>
      {!!listed?.warnings.length && (
        <div className="notice warn">
          <AlertTriangle {...ic} />
          <ul className="skill-warnings">
            {listed.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <div className={narrow ? "skill-layout narrow" : "skill-layout"}>
        {(!narrow || !showDetail) && list}
        {(!narrow || showDetail) && <div className="skill-detail">{detail}</div>}
      </div>
    </div>
  );
}

function Detail(props: {
  skill: Skill;
  busy: boolean;
  manual: { on: boolean; locked?: string };
  showBack: boolean;
  onBack: () => void;
  onOn: (on: boolean) => void;
  onManual: (on: boolean) => void;
  onSaved: () => void;
  onTrash: () => Promise<void>;
}) {
  const { skill: s, busy, manual } = props;
  const [files, setFiles] = useState<DirEntry[]>([]);
  const [file, setFile] = useState(s.filePath);
  const [confirm, setConfirm] = useState(false);
  const own = !!s.filePath && (s.source.startsWith("native") || s.source.startsWith("omp-managed"));

  useEffect(() => {
    if (!s.baseDir) return;
    let live = true;
    listDir(s.baseDir)
      .then((entries) => live && setFiles(entries.filter((e) => !e.dir)))
      .catch(() => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [s.baseDir]);

  return (
    <div className="skill-detail-body">
      <div className="skill-detail-head">
        {props.showBack && (
          <button className="icon-btn" aria-label="Back to the list" title="Back to the list" onClick={props.onBack}>
            <ArrowLeft size={16} strokeWidth={1.75} />
          </button>
        )}
        <h3 className="skill-title truncate" title={s.name}>
          {s.name}
        </h3>
      </div>
      {s.description && <p className="skill-full-desc selectable">{s.description}</p>}
      <div className="skill-facts">
        <span className="muted">{originText(s)}</span>
        {s.filePath && (
          <span className="cluster">
            <span className="mono truncate muted" title={s.filePath}>
              {s.filePath}
            </span>
            <button
              className="icon-btn sm"
              aria-label="Show in folder"
              title="Show in folder"
              onClick={() => revealItemInDir(s.filePath).catch((e) => store.toast("error", `Could not show the file: ${errorText(e)}`))}
            >
              <FolderOpen {...ic} />
            </button>
          </span>
        )}
      </div>

      <div className="sp-rows">
        <div className="set-row">
          <div className="set-text">
            <span className="set-label">On</span>
            <span className="set-hint">{s.off === "project" ? PROJECT_OFF : "Load this skill in new sessions."}</span>
          </div>
          <div className="set-control">
            <button
              role="switch"
              aria-checked={!s.off}
              className="switch"
              aria-label="On"
              title={s.off === "project" ? PROJECT_OFF : undefined}
              disabled={busy || s.off === "project"}
              onClick={() => props.onOn(!!s.off)}
            />
          </div>
        </div>
        <div className="set-row">
          <div className="set-text">
            <span className="set-label">Only when I ask</span>
            <span className="set-hint">
              {manual.locked ?? `Keep it out of the model's list. You can still call it with /skill:${s.name}.`}
            </span>
          </div>
          <div className="set-control">
            <button
              role="switch"
              aria-checked={manual.on}
              className="switch"
              aria-label="Only when I ask"
              title={manual.locked}
              disabled={busy || !!manual.locked}
              onClick={() => props.onManual(!manual.on)}
            />
          </div>
        </div>
      </div>

      {files.length > 1 && (
        <div className="skill-files" role="group" aria-label="Files in this skill">
          {files.map((f) => (
            <button key={f.path} className="btn sm quiet" aria-pressed={f.path === file} onClick={() => store.leave(() => setFile(f.path))} title={f.path}>
              {f.name}
            </button>
          ))}
        </div>
      )}

      {file ? (
        <FileEditor
          key={file}
          path={file}
          language={file.endsWith(".md") ? "markdown" : file.endsWith(".json") ? "json" : file.match(/\.ya?ml$/) ? "yaml" : "text"}
          readOnly={!own}
          readOnlyReason={own ? undefined : PLUGIN_REASON}
          onSaved={props.onSaved}
        />
      ) : (
        <div className="empty-state">omp has no file for this skill in your skills folders.</div>
      )}

      {own && s.baseDir && (
        <div className="skill-danger">
          {confirm ? (
            <>
              <span className="grow">Move the folder {s.baseDir} to the Trash?</span>
              <button className="btn sm" onClick={() => setConfirm(false)} disabled={busy}>
                Cancel
              </button>
              <button className="btn sm danger" onClick={() => void props.onTrash()} disabled={busy}>
                Move to Trash
              </button>
            </>
          ) : (
            <button className="btn sm quiet" onClick={() => setConfirm(true)}>
              <Trash2 {...ic} /> Move to Trash
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function NewSkill(props: {
  agent: string;
  cwd: string;
  taken: Set<string>;
  showBack: boolean;
  onCancel: () => void;
  onCreated: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [where, setWhere] = useState<"user" | "project">("user");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const nameError = !name
    ? ""
    : !NAME_RE.test(name)
      ? "Use lowercase letters, digits and hyphens."
      : props.taken.has(name)
        ? "A skill with this name already exists."
        : "";
  const [shadowed, setShadowed] = useState<string>();
  const path = `${where === "user" ? `${props.agent}/skills` : `${props.cwd}/.omp/skills`}/${name}/SKILL.md`;

  // A new <cwd>/.omp hides a parent folder's .omp from omp for this folder.
  useEffect(() => {
    setShadowed(undefined);
    if (where !== "project") return;
    let live = true;
    statPaths([`${props.cwd}/.omp`])
      .then(async ([st]) => {
        if (st?.exists) return;
        const parent = await nearestOmpDir(props.cwd);
        if (live && parent && parent !== props.cwd) setShadowed(parent);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [where, props.cwd]);

  async function create() {
    setBusy(true);
    setError("");
    try {
      const [st] = await statPaths([path]);
      if (st?.exists) throw new Error(`${path} already exists.`);
      await writeText(
        path,
        `---\nname: ${name}\ndescription: ${JSON.stringify(desc.trim())}\n---\n\n# ${name}\n\nWrite the steps the model should follow when this skill applies.\n`,
      );
      await props.onCreated(name);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <form
      className="skill-detail-body"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          props.onCancel();
        }
      }}
    >
      <div className="skill-detail-head">
        {props.showBack && (
          <button type="button" className="icon-btn" aria-label="Back to the list" title="Back to the list" onClick={props.onCancel}>
            <ArrowLeft size={16} strokeWidth={1.75} />
          </button>
        )}
        <h3 className="skill-title">New skill</h3>
      </div>
      <label className="field">
        <span className="field-label">Name</span>
        <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} autoFocus placeholder="my-skill" />
        {nameError ? <span className="set-error">{nameError}</span> : <span className="field-hint">Lowercase letters, digits and hyphens.</span>}
      </label>
      <div className="field">
        <span className="field-label" id="skill-where">
          Where
        </span>
        <div className="seg" role="group" aria-labelledby="skill-where">
          <button type="button" aria-pressed={where === "user"} onClick={() => setWhere("user")}>
            All projects
          </button>
          <button type="button" aria-pressed={where === "project"} onClick={() => setWhere("project")}>
            This project
          </button>
        </div>
        {name && !nameError && (
          <span className="field-hint mono truncate" title={path}>
            {path}
          </span>
        )}
      </div>
      <label className="field">
        <span className="field-label">Description</span>
        <textarea className="textarea" rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Use when ..." />
        <span className="field-hint">Say when the model should use it. omp skips skills without one.</span>
      </label>
      {shadowed && (
        <div className="notice warn">
          <AlertTriangle {...ic} />
          <span>
            This creates a <span className="mono">.omp</span> folder here. omp then stops reading{" "}
            <span className="mono">{shadowed}/.omp/AGENTS.md</span> and <span className="mono">RULES.md</span> for this folder.
          </span>
        </div>
      )}
      {error && <span className="set-error">Could not create the skill: {error}</span>}
      <div className="sp-toolbar">
        <button type="submit" className="btn sm primary" disabled={busy || !name || !!nameError || !desc.trim() || !props.agent}>
          {shadowed ? "Create anyway" : "Create skill"}
        </button>
        <button type="button" className="btn sm quiet" onClick={props.onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
