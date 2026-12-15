import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Check, Copy, Download, FileUp, Palette, Pencil, Terminal, Trash2 } from "lucide-react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { COLOR_KEYS, useThemes, type AppTheme, type ColorKey } from "../../theme";
import { deriveColors, isDarkScheme, parseColor, toHex } from "../../lib/color";
import { fromOmpTheme, listOmpThemes } from "../../themes/ompImport";
import { errorText, readText, writeText } from "../../lib/ompCli";
import { ThemeEditor } from "./ThemeEditor";
import { store } from "../../store";

const ICON = { size: 14, strokeWidth: 1.75 };

const slug = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "theme";

function uniqueId(name: string, taken: AppTheme[]): string {
  const ids = new Set(taken.map((t) => t.id));
  const base = slug(name);
  let id = base;
  for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** A copy that is safe to save: never carries the built-in flag. */
function asDraft(theme: AppTheme, patch: Partial<AppTheme> = {}): AppTheme {
  const copy: AppTheme = { ...theme, colors: { ...theme.colors }, ...patch };
  delete copy.builtin;
  return copy;
}

const baseName = (path: string) => (path.split(/[\\/]/).pop() ?? "Imported").replace(/\.json$/i, "");

/** Reads an app theme JSON, or converts an omp terminal theme when the file is not one. */
function parseThemeFile(text: string, fallbackName: string): AppTheme {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file is not valid JSON.");
  }
  const obj = data as { name?: unknown; dark?: unknown; colors?: Record<string, unknown> };
  const colors = obj && typeof obj === "object" ? obj.colors : undefined;
  // "surface-1" exists only in app themes; omp terminal themes share keys like "text" and "accent".
  if (!colors || typeof colors !== "object" || !("surface-1" in colors)) return fromOmpTheme(text, fallbackName);
  const pick = (key: ColorKey) => {
    const rgb = typeof colors[key] === "string" ? parseColor(colors[key] as string) : null;
    return rgb ? toHex(rgb) : null;
  };
  const bg = pick("bg"), fg = pick("text"), accent = pick("accent");
  if (!bg || !fg || !accent) throw new Error("This theme needs at least bg, text and accent colors as #rrggbb.");
  const filled = deriveColors({ bg, text: fg, accent });
  const out = {} as Record<ColorKey, string>;
  for (const key of COLOR_KEYS) out[key] = pick(key) ?? filled[key];
  const t = data as Partial<AppTheme>;
  return {
    id: "",
    name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : fallbackName,
    dark: typeof obj.dark === "boolean" ? obj.dark : isDarkScheme(bg, fg),
    colors: out,
    ...(t.fonts && typeof t.fonts === "object" ? { fonts: t.fonts } : {}),
    ...(t.sizes && typeof t.sizes === "object" ? { sizes: t.sizes } : {}),
    ...(typeof t.radius === "number" ? { radius: t.radius } : {}),
  };
}

/** `origin`: the tile focus returns to when the editor closes without saving. */
type Editing = { draft: AppTheme; baseline: AppTheme; isNew: boolean; origin: string | null };

export function Theme() {
  const t = useThemes();
  const [editing, setEditing] = useState<Editing | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<string | null>(null);
  const isEditing = editing !== null;

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (isEditing) {
      (root.querySelector<HTMLElement>(".ted-name") ?? root.querySelector<HTMLElement>(".theme-editor-head h2"))?.focus();
      return;
    }
    const id = returnTo.current;
    returnTo.current = null;
    if (id) root.querySelector<HTMLElement>(`[data-theme-id="${CSS.escape(id)}"]`)?.focus();
  }, [isEditing]);

  useEffect(() => {
    void t.load();
    // Leaving the page with an unsaved draft must not leave its preview applied.
    return () => {
      store.setUnsaved("theme-draft", false);
      t.preview(null);
    };
  }, [t]);

  const dirty = editing ? JSON.stringify(editing.draft) !== JSON.stringify(editing.baseline) : false;
  useEffect(() => {
    store.setUnsaved("theme-draft", dirty);
  }, [dirty]);

  useEffect(() => {
    if (editing) t.preview(editing.draft);
  }, [t, editing?.draft]);

  const startEditing = (draft: AppTheme, isNew: boolean, origin: string | null) => setEditing({ draft, baseline: draft, isNew, origin });
  const close = (focusId: string | null) => {
    store.setUnsaved("theme-draft", false);
    returnTo.current = focusId;
    setEditing(null);
    t.preview(null);
  };

  return (
    <div className="sp-section wide" ref={rootRef}>
      {editing ? (
        <EditorView
          editing={editing}
          dirty={dirty}
          onChange={(draft) => setEditing({ ...editing, draft })}
          onClose={() => close(editing.origin)}
          onSave={async () => {
            const draft = editing.isNew ? { ...editing.draft, id: uniqueId(editing.draft.name, t.all()) } : editing.draft;
            await t.save(draft);
            t.select(draft.id);
            close(draft.id);
          }}
        />
      ) : (
        <Gallery
          onNew={(theme) => startEditing(asDraft(theme, { id: uniqueId(theme.name, t.all()) }), true, null)}
          onDuplicate={(theme) => startEditing(asDraft(theme, { id: uniqueId(`${theme.name} copy`, t.all()), name: `${theme.name} copy` }), true, theme.id)}
          onEdit={(theme) => startEditing(asDraft(theme), false, theme.id)}
        />
      )}
    </div>
  );
}

function EditorView(props: { editing: Editing; dirty: boolean; onChange: (draft: AppTheme) => void; onClose: () => void; onSave: () => Promise<void> }) {
  const { draft, isNew } = props.editing;
  const dirty = props.dirty;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const leave = () => (dirty ? setConfirm(true) : props.onClose());
  const doSave = async () => {
    setBusy(true);
    setError(null);
    try {
      await props.onSave();
    } catch (e) {
      setError(`Could not save the theme: ${errorText(e)}`);
      setBusy(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    e.stopPropagation();
    if (confirm) setConfirm(false);
    else leave();
  };

  return (
    <div className="theme-editor-view" data-esc-owner onKeyDown={onKeyDown}>
      <div className="theme-editor-head">
        <button className="icon-btn" aria-label="Back to themes" title="Back to themes" onClick={leave}>
          <ArrowLeft size={16} strokeWidth={1.75} />
        </button>
        <div className="grow">
          <h2 className="sp-title truncate" tabIndex={-1} title={draft.name}>{draft.name || "Untitled theme"}</h2>
          <p className="sp-blurb">{isNew ? "New theme. The whole app shows it while you edit." : "The whole app shows your changes while you edit."}</p>
        </div>
        <button className="btn" onClick={leave} disabled={busy}>Discard</button>
        <button className="btn primary" onClick={doSave} disabled={busy || !draft.name.trim()} title={draft.name.trim() ? undefined : "Give the theme a name first"}>
          {busy ? "Saving" : "Save"}
        </button>
      </div>
      {confirm && (
        <div className="notice warn theme-confirm" role="alert">
          <span className="grow">Discard your changes to this theme?</span>
          <button className="btn sm" autoFocus onClick={() => setConfirm(false)}>Keep editing</button>
          <button className="btn sm danger" onClick={props.onClose}>Discard changes</button>
        </div>
      )}
      {error && <div className="notice bad" role="alert">{error}</div>}
      <ThemeEditor theme={draft} onChange={props.onChange} />
    </div>
  );
}

function Gallery(props: { onNew: (theme: AppTheme) => void; onDuplicate: (theme: AppTheme) => void; onEdit: (theme: AppTheme) => void }) {
  const t = useThemes();
  const all = t.all();
  const builtins = all.filter((x) => x.builtin);
  const custom = all.filter((x) => !x.builtin);
  const [error, setError] = useState<string | null>(null);
  const [seedOpen, setSeedOpen] = useState(false);
  const seedToggle = useRef<HTMLButtonElement>(null);
  const closeSeed = () => {
    setSeedOpen(false);
    seedToggle.current?.focus();
  };
  const [ompThemes, setOmpThemes] = useState<{ name: string; path: string }[]>([]);
  const [ompMenu, setOmpMenu] = useState(false);

  useEffect(() => {
    let live = true;
    listOmpThemes().then((list) => live && setOmpThemes(list), () => {});
    return () => {
      live = false;
    };
  }, []);

  const importFile = async () => {
    setError(null);
    try {
      const path = await open({ multiple: false, directory: false, filters: [{ name: "Theme", extensions: ["json"] }] });
      if (typeof path !== "string") return;
      props.onNew(parseThemeFile(await readText(path), baseName(path)));
    } catch (e) {
      setError(`Could not import the file: ${errorText(e)}`);
    }
  };
  const importOmp = async (item: { name: string; path: string }) => {
    setOmpMenu(false);
    setError(null);
    try {
      props.onNew(fromOmpTheme(await readText(item.path), item.name));
    } catch (e) {
      setError(`Could not import the omp theme "${item.name}": ${errorText(e)}`);
    }
  };
  const exportTheme = async (theme: AppTheme) => {
    setError(null);
    try {
      const path = await save({ defaultPath: `${theme.id}.json`, filters: [{ name: "Theme", extensions: ["json"] }] });
      if (!path) return;
      await writeText(path, JSON.stringify(asDraft(theme), null, 2) + "\n");
    } catch (e) {
      setError(`Could not export the theme: ${errorText(e)}`);
    }
  };
  const remove = async (theme: AppTheme) => {
    setError(null);
    try {
      await t.remove(theme.id);
      // The removed tile took focus with it; hand it to the selected theme.
      document.querySelector<HTMLElement>('.theme-grid [role="radio"][tabindex="0"]')?.focus();
    } catch (e) {
      setError(`Could not move "${theme.name}" to the Trash: ${errorText(e)}`);
    }
  };

  const tileProps = { activeId: t.active.id, onSelect: (id: string) => t.select(id), onDuplicate: props.onDuplicate, onEdit: props.onEdit, onExport: exportTheme, onRemove: remove };

  return (
    <>
      <div className="sp-head">
        <h2 className="sp-title">Theme</h2>
        <p className="sp-blurb">Changes the look of this app only. omp's own terminal theme lives under omp settings, Terminal look.</p>
      </div>

      <div
        className="theme-seed-wrap"
        data-esc-owner={seedOpen || undefined}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !seedOpen || e.defaultPrevented) return;
          e.preventDefault();
          e.stopPropagation();
          closeSeed();
        }}
      >
      <div className="sp-toolbar">
        <button className="btn" ref={seedToggle} aria-expanded={seedOpen} onClick={() => setSeedOpen(!seedOpen)}>
          <Palette {...ICON} /> New from three colors
        </button>
        <button className="btn" onClick={importFile}>
          <FileUp {...ICON} /> Import file
        </button>
        {ompThemes.length > 0 && (
          <div className="theme-anchor">
            <button className="btn" aria-haspopup="menu" aria-expanded={ompMenu} onClick={() => setOmpMenu(!ompMenu)}>
              <Terminal {...ICON} /> Import from omp
            </button>
            {ompMenu && (
              <>
                <div className="backdrop" onClick={() => setOmpMenu(false)} />
                <div
                  className="popover menu theme-menu"
                  role="menu"
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setOmpMenu(false);
                    }
                  }}
                >
                  {ompThemes.map((item, i) => (
                    <button key={item.path} className="menu-item" role="menuitem" autoFocus={i === 0} title={item.path} onClick={() => importOmp(item)}>
                      <span className="truncate">{item.name}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {seedOpen && <SeedForm from={t.active} onCancel={closeSeed} onCreate={props.onNew} />}
      </div>
      {error && (
        <div className="notice bad" role="alert">
          <span className="grow">{error}</span>
          <button className="btn sm quiet" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}

      <section className="sp-group">
        <div className="sp-group-head">
          <h3 className="sp-group-title" id="theme-builtin">Built-in</h3>
        </div>
        <TileGroup labelId="theme-builtin" items={builtins} {...tileProps} />
      </section>

      <section className="sp-group">
        <div className="sp-group-head">
          <h3 className="sp-group-title" id="theme-custom">Your themes</h3>
        </div>
        {custom.length === 0 ? (
          <div className="empty-state theme-empty">
            You have no themes of your own yet. Press "Duplicate and edit" on any theme above to start one.
          </div>
        ) : (
          <TileGroup labelId="theme-custom" items={custom} {...tileProps} />
        )}
      </section>
    </>
  );
}

type TileActions = {
  activeId: string;
  onSelect: (id: string) => void;
  onDuplicate: (theme: AppTheme) => void;
  onEdit: (theme: AppTheme) => void;
  onExport: (theme: AppTheme) => void;
  onRemove: (theme: AppTheme) => Promise<void>;
};

function TileGroup({ labelId, items, ...actions }: { labelId: string; items: AppTheme[] } & TileActions) {
  const ref = useRef<HTMLDivElement>(null);
  const focusIdx = Math.max(0, items.findIndex((x) => x.id === actions.activeId));

  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const target = e.target as HTMLElement;
    if (!step || target.getAttribute("role") !== "radio") return;
    const radios = [...(ref.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])];
    const i = radios.indexOf(target);
    radios[(i + step + radios.length) % radios.length]?.focus();
    e.preventDefault();
  };

  return (
    <div className="theme-grid" role="radiogroup" aria-labelledby={labelId} ref={ref} onKeyDown={onKeyDown}>
      {items.map((theme, i) => (
        <Tile key={theme.id} theme={theme} tabbable={i === focusIdx} {...actions} />
      ))}
    </div>
  );
}

function Tile({ theme, tabbable, activeId, onSelect, onDuplicate, onEdit, onExport, onRemove }: { theme: AppTheme; tabbable: boolean } & TileActions) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const trashRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const active = theme.id === activeId;
  const c = theme.colors;

  useEffect(() => {
    if (confirm) cancelRef.current?.focus();
    else if (opened.current) trashRef.current?.focus();
    opened.current = confirm;
  }, [confirm]);

  return (
    <div className="theme-tile" data-active={active || undefined}>
      <button
        className="theme-pick"
        data-theme-id={theme.id}
        role="radio"
        aria-checked={active}
        tabIndex={tabbable ? 0 : -1}
        onClick={() => onSelect(theme.id)}
        title={theme.name}
      >
        <span className="theme-mock" aria-hidden style={{ background: c.bg, borderColor: c.border }}>
          <span className="theme-mock-pane" style={{ background: c["surface-1"], borderColor: c.border }} />
          <span className="theme-mock-body">
            <span className="theme-mock-line" style={{ background: c.text }} />
            <span className="theme-mock-line short" style={{ background: c["text-3"] }} />
            <span className="theme-mock-pill" style={{ background: c.accent }} />
            <span className="theme-mock-dots">
              {(["syn-keyword", "syn-string", "syn-function", "bad"] as const).map((k) => (
                <span key={k} className="theme-mock-dot" style={{ background: c[k] }} />
              ))}
            </span>
          </span>
        </span>
        <span className="theme-name">
          <span className="truncate">{theme.name}</span>
          {active && <Check {...ICON} className="theme-check" aria-label="In use" />}
        </span>
      </button>

      {confirm ? (
        <div
          key="confirm"
          className="theme-actions shown"
          role="group"
          aria-label={`Move ${theme.name} to the Trash?`}
          data-esc-owner
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            if (!busy) setConfirm(false);
          }}
        >
          <button className="btn sm" ref={cancelRef} onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
          <button
            className="btn sm danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onRemove(theme);
              setBusy(false);
              setConfirm(false);
            }}
          >
            Move to Trash
          </button>
        </div>
      ) : (
        <div key="actions" className="theme-actions" role="group" aria-label={`${theme.name} actions`}>
          <button className="icon-btn sm" aria-label={`Duplicate and edit ${theme.name}`} title="Duplicate and edit" onClick={() => onDuplicate(theme)}>
            <Copy {...ICON} />
          </button>
          {!theme.builtin && (
            <>
              <button className="icon-btn sm" aria-label={`Edit ${theme.name}`} title="Edit" onClick={() => onEdit(theme)}>
                <Pencil {...ICON} />
              </button>
              <button className="icon-btn sm" aria-label={`Export ${theme.name}`} title="Export" onClick={() => onExport(theme)}>
                <Download {...ICON} />
              </button>
              <button className="icon-btn sm" ref={trashRef} aria-label={`Move ${theme.name} to Trash`} title="Move to Trash" onClick={() => setConfirm(true)}>
                <Trash2 {...ICON} />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SeedForm(props: { from: AppTheme; onCancel: () => void; onCreate: (theme: AppTheme) => void }) {
  const [bg, setBg] = useState(props.from.colors.bg);
  const [text, setText] = useState(props.from.colors.text);
  const [accent, setAccent] = useState(props.from.colors.accent);
  const fields = [
    { label: "Background", value: bg, set: setBg },
    { label: "Text", value: text, set: setText },
    { label: "Accent", value: accent, set: setAccent },
  ];

  return (
    <form
      className="theme-seed"
      aria-label="New theme from three colors"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          props.onCancel();
        }
      }}
      onSubmit={(e) => {
        e.preventDefault();
        props.onCreate({ id: "", name: "New theme", dark: isDarkScheme(bg, text), colors: deriveColors({ bg, text, accent }) });
      }}
    >
      {fields.map((f) => (
        <label key={f.label} className="theme-seed-field">
          <input type="color" className="theme-swatch" value={f.value} onChange={(e) => f.set(e.target.value)} />
          <span>{f.label}</span>
          <span className="mono muted">{f.value}</span>
        </label>
      ))}
      <span className="grow" />
      <button type="button" className="btn" onClick={props.onCancel}>Cancel</button>
      <button type="submit" className="btn primary">Create and edit</button>
    </form>
  );
}
