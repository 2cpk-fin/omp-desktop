import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { AlertTriangle, ArrowLeft, FileX, FolderOpen, Lock } from "lucide-react";
import { errorText, readText, statPaths, writeText } from "../../lib/ompCli";
import { store } from "../../store";
import { MOD } from "../../lib/platform";
import { Markdown } from "../Markdown";

export type FileEditorProps = {
  /** Absolute path. */
  path: string;
  /** Heading; defaults to the file name. */
  title?: string;
  language?: "markdown" | "json" | "yaml" | "text";
  /** Offered as the starting content when the file does not exist yet. */
  template?: string;
  readOnly?: boolean;
  /** Why the file is read-only, shown beside the lock. */
  readOnlyReason?: string;
  /** Returns a message to block saving, or nothing when the text is fine. */
  validate?: (text: string) => string | undefined;
  onSaved?: (text: string) => void;
  /** Renders a back button that calls this. Asked to confirm first when there are unsaved edits. */
  onClose?: () => void;
  /** Extra buttons in the header, left of Save. */
  actions?: ReactNode;
};

type Phase = { kind: "loading" } | { kind: "missing" } | { kind: "failed"; message: string } | { kind: "ready" };
type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "failed"; message: string };

function languageOf(path: string): NonNullable<FileEditorProps["language"]> {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "json") return "json";
  if (ext === "yml" || ext === "yaml") return "yaml";
  return "text";
}

function jsonError(text: string): string | undefined {
  try {
    JSON.parse(text);
    return undefined;
  } catch (e) {
    return `Not valid JSON: ${errorText(e)}`;
  }
}

function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

const ICON = { size: 16, strokeWidth: 1.75 } as const;
const INLINE = { size: 14, strokeWidth: 1.75 } as const;

/** Loads a text file, edits it and saves it (Cmd+S). Shows missing, too-large and non-text files as states, not errors. */
export function FileEditor(props: FileEditorProps) {
  const { path, readOnly = false, template, validate, onSaved, onClose, actions } = props;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const language = props.language ?? languageOf(path);
  const wraps = language === "markdown" || language === "text";

  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [saved, setSaved] = useState("");
  const [text, setText] = useState("");
  // True after "Create": the file is unsaved even when its text equals `saved` ("").
  const [created, setCreated] = useState(false);
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [confirmClose, setConfirmClose] = useState(false);
  const [diskMtime, setDiskMtime] = useState<number | null>(null);
  const mtime = useRef(0);
  const loadId = useRef(0);

  const dirty = created || text !== saved;

  async function load(silent = false) {
    const id = ++loadId.current;
    if (!silent) setPhase({ kind: "loading" });
    try {
      const [st] = await statPaths([path]);
      if (id !== loadId.current) return;
      if (!st.exists) {
        mtime.current = 0;
        setSaved("");
        setText("");
        setPhase({ kind: "missing" });
        return;
      }
      const content = await readText(path);
      if (id !== loadId.current) return;
      mtime.current = st.modified;
      setSaved(content);
      setText(content);
      setPhase({ kind: "ready" });
    } catch (e) {
      if (id === loadId.current) setPhase({ kind: "failed", message: errorText(e) });
    }
  }

  useEffect(() => {
    setCreated(false);
    setMode("edit");
    setSave({ kind: "idle" });
    setConfirmClose(false);
    setDiskMtime(null);
    void load();
    return () => {
      loadId.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // The focus listener reads the latest state through this ref instead of re-subscribing on every keystroke.
  const live = useRef({ phase, dirty, created });
  live.current = { phase, dirty, created };
  useEffect(() => {
    const onFocus = async () => {
      if (live.current.phase.kind !== "ready" || live.current.created) return;
      try {
        const [st] = await statPaths([path]);
        if (!st.exists || st.modified === mtime.current) return;
        if (live.current.dirty) setDiskMtime(st.modified);
        else void load(true);
      } catch {
        // A failed stat changes nothing; the next focus tries again.
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    store.setUnsaved(path, dirty && (phase.kind === "ready" || created));
  }, [path, dirty, phase.kind, created]);
  useEffect(() => () => store.setUnsaved(path, false), [path]);

  // Clears "Saved" after a moment.
  useEffect(() => {
    if (save.kind !== "saved") return;
    const t = setTimeout(() => setSave({ kind: "idle" }), 1800);
    return () => clearTimeout(t);
  }, [save]);

  const invalid = useMemo(
    () => (language === "json" ? jsonError(text) : undefined) ?? validate?.(text),
    [language, text, validate],
  );
  const editing = phase.kind === "ready" || created;
  const canSave = editing && dirty && !readOnly && !invalid && save.kind !== "saving";
  const lines = editing ? lineCount(text) : 0;

  async function doSave() {
    if (!canSave) return;
    const content = text;
    setSave({ kind: "saving" });
    try {
      // The agent or a terminal may have written the file while this window kept focus.
      const [before] = await statPaths([path]);
      if (before.exists && before.modified !== mtime.current) {
        setDiskMtime(before.modified);
        setSave({ kind: "idle" });
        return;
      }
      await writeText(path, content);
      const [st] = await statPaths([path]).catch(() => [undefined]);
      if (st) mtime.current = st.modified;
      setSaved(content);
      setCreated(false);
      setDiskMtime(null);
      setPhase({ kind: "ready" });
      setSave({ kind: "saved" });
      onSaved?.(content);
    } catch (e) {
      setSave({ kind: "failed", message: `Could not save: ${errorText(e)}` });
    }
  }

  function revert() {
    setText(saved);
    setSave({ kind: "idle" });
    if (created) {
      setCreated(false);
      setPhase({ kind: "missing" });
    }
  }

  function format() {
    try {
      const indent = /^\t/m.test(text) ? "\t" : 2;
      const out = JSON.stringify(JSON.parse(text), null, indent);
      setText(text.endsWith("\n") ? out + "\n" : out);
    } catch {
      // The button is disabled while the JSON does not parse.
    }
  }

  function create() {
    setText(template ?? "");
    setSaved("");
    setCreated(true);
  }

  function requestClose() {
    if (dirty && editing) setConfirmClose(true);
    else onClose?.();
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void doSave();
    }
  }

  const reveal = () =>
    revealItemInDir(path).catch((e: unknown) => store.toast("error", `Could not show the file: ${errorText(e)}`));

  const saveTitle = readOnly
    ? (props.readOnlyReason ?? "This file is read-only")
    : !editing
      ? "Nothing to save"
      : invalid
        ? invalid
        : !dirty
          ? "No changes to save"
          : `Save (${MOD}S)`;

  return (
    <div className={editing ? "fe fe-open" : "fe"} data-esc-owner onKeyDown={onKeyDown}>
      <div className="fe-head">
        {onClose && (
          <button type="button" className="icon-btn" aria-label="Back" title="Back" onClick={requestClose}>
            <ArrowLeft {...ICON} />
          </button>
        )}
        <div className="fe-titles">
          <div className="fe-title">
            <span className="truncate">{props.title ?? name}</span>
            {dirty && editing && <span className="dot fe-dirty" role="img" aria-label="Unsaved changes" title="Unsaved changes" />}
            {readOnly && (
              <span className="badge fe-lock" title={props.readOnlyReason ?? "Read-only"}>
                <Lock {...INLINE} /> Read-only
              </span>
            )}
          </div>
          <span className="fe-path mono" title={path}>
            <bdi dir="ltr">{path}</bdi>
          </span>
        </div>
        <div className="fe-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="Reveal in folder"
            title={phase.kind === "missing" ? "The file does not exist yet" : "Reveal in folder"}
            disabled={phase.kind === "missing"}
            onClick={reveal}
          >
            <FolderOpen {...ICON} />
          </button>
          {actions}
          {editing && !readOnly && (
            <>
              <button type="button" className="btn sm quiet" disabled={!dirty || save.kind === "saving"} onClick={revert} title={dirty ? "Undo all unsaved changes" : "No changes to undo"}>
                Revert
              </button>
              <button type="button" className="btn sm primary" disabled={!canSave} title={saveTitle} onClick={() => void doSave()}>
                {save.kind === "saving" ? "Saving…" : "Save"}
              </button>
            </>
          )}
        </div>
      </div>

      {readOnly && props.readOnlyReason && <p className="fe-reason muted">{props.readOnlyReason}</p>}

      {confirmClose && (
        <div className="notice warn fe-notice" role="alert">
          <AlertTriangle {...INLINE} />
          <span className="grow">Discard changes?</span>
          <button type="button" className="btn sm" autoFocus onClick={() => setConfirmClose(false)}>
            Keep editing
          </button>
          <button
            type="button"
            className="btn sm danger"
            onClick={() => {
              store.setUnsaved(path, false);
              onClose?.();
            }}
          >
            Discard
          </button>
        </div>
      )}

      {diskMtime !== null && (
        <div className="notice warn fe-notice" role="alert">
          <AlertTriangle {...INLINE} />
          <span className="grow">This file changed on disk.</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setDiskMtime(null);
              void load(true);
            }}
          >
            Reload
          </button>
          <button
            type="button"
            className="btn sm quiet"
            onClick={() => {
              mtime.current = diskMtime;
              setDiskMtime(null);
              void doSave();
            }}
          >
            Keep mine
          </button>
        </div>
      )}

      {phase.kind === "loading" && (
        <div className="sp-state">
          <span className="spinner" /> Loading {name}…
        </div>
      )}

      {phase.kind === "failed" && (
        <div className="empty-state fe-body">
          <FileX {...ICON} />
          <span>{phase.message}</span>
          <button type="button" className="btn sm" onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      {phase.kind === "missing" && !created && (
        <div className="empty-state fe-body">
          <span>{name} does not exist yet.</span>
          {!readOnly && (
            <button type="button" className="btn sm primary" onClick={create}>
              Create
            </button>
          )}
        </div>
      )}

      {editing && (
        <>
          {(language === "markdown" || language === "json") && (
            <div className="fe-tools">
              {language === "markdown" && (
                <div className="seg" role="group" aria-label="View">
                  <button type="button" aria-pressed={mode === "edit"} onClick={() => setMode("edit")}>
                    Edit
                  </button>
                  <button type="button" aria-pressed={mode === "preview"} onClick={() => setMode("preview")}>
                    Preview
                  </button>
                </div>
              )}
              {language === "json" && !readOnly && (
                <button type="button" className="btn sm" disabled={!!jsonError(text)} title={jsonError(text) ?? "Re-indent the JSON"} onClick={format}>
                  Format
                </button>
              )}
            </div>
          )}
          {language === "markdown" && mode === "preview" ? (
            <div className="fe-body fe-preview">
              {text.trim() ? <Markdown text={text} /> : <p className="muted">Nothing to preview.</p>}
            </div>
          ) : (
            <textarea
              className={`fe-body fe-text${wraps ? "" : " fe-nowrap"}`}
              aria-label={`Contents of ${name}`}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              wrap={wraps ? "soft" : "off"}
              readOnly={readOnly}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (save.kind === "saved") setSave({ kind: "idle" });
              }}
            />
          )}
          <div className="fe-foot">
            <span className="fe-count">
              {lines.toLocaleString()} {lines === 1 ? "line" : "lines"} · {text.length.toLocaleString()} characters
            </span>
            <span className="fe-status" aria-live="polite">
              {save.kind === "saved" && <span className="fe-ok">Saved</span>}
              {save.kind === "failed" && (
                <>
                  <span className="fe-bad">{save.message}</span>
                  <button type="button" className="btn sm" onClick={() => void doSave()}>
                    Retry
                  </button>
                </>
              )}
              {save.kind !== "failed" && invalid && <span className="fe-bad">{invalid}</span>}
            </span>
          </div>
        </>
      )}
    </div>
  );
}
