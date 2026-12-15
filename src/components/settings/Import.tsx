import { useCallback, useEffect, useState } from "react";
import { Check, Download, RotateCw, X } from "lucide-react";
import { useStore } from "../../store";
import { errorText, statPaths } from "../../lib/ompCli";
import { nearestOmpDir } from "../../settings/instructions";
import { applyItem, gather, scan, SOURCES, type ImportItem, type Kind } from "../../settings/importers";

const KIND: Record<Kind, string> = {
  mcp: "MCP server",
  skill: "Skill",
  command: "Command",
  instructions: "Instructions",
  rule: "Rule",
  subagent: "Subagent",
};
const ic = { size: 14, strokeWidth: 1.75 };

/** "Import": MCP servers, skills, commands and instructions from Claude Code, Cursor and Antigravity, copied into omp. */
export function Import() {
  const store = useStore();
  const cwd = store.cwd;
  const [items, setItems] = useState<ImportItem[]>();
  const [error, setError] = useState("");
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  /** Per item after an import: "" when it worked, else the error. */
  const [results, setResults] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  /** The parent folder whose `.omp/` a new `<cwd>/.omp` would shadow, while the user decides. */
  const [shadow, setShadow] = useState<string>();

  const load = useCallback(async () => {
    setError("");
    try {
      const found = scan(await gather(cwd));
      setItems(found);
      setTicked(Object.fromEntries(found.filter((i) => i.state === "new").map((i) => [i.id, true])));
    } catch (e) {
      setError(errorText(e));
    }
  }, [cwd]);

  useEffect(() => {
    setItems(undefined);
    setResults({});
    void load();
  }, [load]);

  const chosen = items?.filter((i) => i.state === "new" && ticked[i.id]) ?? [];

  // A Cursor rule creates `<cwd>/.omp`, which stops omp reading a parent's `.omp/AGENTS.md` and `RULES.md`.
  async function start() {
    if (chosen.some((i) => i.kind === "rule")) {
      const [omp] = await statPaths([`${cwd}/.omp`]);
      const parent = omp.exists ? undefined : await nearestOmpDir(cwd).catch(() => undefined);
      if (parent && parent !== cwd) return setShadow(parent);
    }
    await run();
  }

  async function run() {
    setShadow(undefined);
    setBusy(true);
    const out: Record<string, string> = {};
    // One at a time: several items append to the same AGENTS.md and mcp.json.
    for (const item of chosen) {
      try {
        await applyItem(item);
        out[item.id] = "";
      } catch (e) {
        out[item.id] = errorText(e);
      }
    }
    // Rescan first so rows keep their name next to the result.
    await load();
    setResults(out);
    if (Object.values(out).some((r) => r === "")) setChanged(true);
    setBusy(false);
  }

  const restartReason = store.streaming ? "Wait for the current reply to finish." : undefined;
  const rank = { new: 0, blocked: 1, exists: 2 };
  // New items first: they are what the user came for; Array.sort is stable, so scan order holds within each state.
  const groups = SOURCES.map((source) => ({ source, rows: items?.filter((i) => i.source === source).sort((a, b) => rank[a.state] - rank[b.state]) ?? [] })).filter(
    (g) => g.rows.length,
  );

  return (
    <div className="sp-section">
      <div className="sp-head">
        <h2 className="sp-title">Import</h2>
        <p className="sp-blurb">
          Copy MCP servers, skills, slash commands and instructions from Claude Code, Cursor and Antigravity into omp. The other tools' files are never changed.
        </p>
      </div>

      {changed && (
        <div className="notice imp-notice" role="status">
          <span className="grow">omp loads new MCP servers and instructions when it starts.</span>
          <button
            className="btn sm"
            disabled={!!restartReason}
            title={restartReason ?? "Restart omp to load what was imported"}
            onClick={() => void store.restart().then(() => setChanged(false))}
          >
            <RotateCw {...ic} /> Restart omp
          </button>
          <button className="icon-btn sm" aria-label="Dismiss" title="Dismiss" onClick={() => setChanged(false)}>
            <X {...ic} />
          </button>
        </div>
      )}

      <div className="sp-toolbar">
        <button className="btn sm" disabled={busy || (!items && !error)} onClick={() => void load()}>
          <RotateCw {...ic} /> Rescan
        </button>
        <span className="grow" />
        <button className="btn sm primary" disabled={busy || chosen.length === 0 || !!shadow} onClick={() => void start().catch((e) => store.toast("error", errorText(e)))}>
          {busy ? <span className="spinner" /> : <Download {...ic} />}
          {chosen.length ? `Import selected (${chosen.length})` : "Import selected"}
        </button>
      </div>

      {shadow && (
        <div className="notice warn imp-notice" role="alertdialog" aria-label="Create a project .omp folder">
          <span className="grow">
            Creating <span className="mono">.omp</span> in this folder makes omp stop reading <span className="mono">{shadow}/.omp/AGENTS.md</span> and{" "}
            <span className="mono">RULES.md</span> here.
          </span>
          <button className="btn sm" onClick={() => setShadow(undefined)}>
            Cancel
          </button>
          <button className="btn sm" onClick={() => void run()}>
            Create anyway
          </button>
        </div>
      )}

      {error ? (
        <div className="notice bad imp-notice">
          <span className="grow">Could not look for other tools' settings: {error}</span>
          <button className="btn sm" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : !items ? (
        <div className="sp-state">
          <span className="spinner" /> Looking for other tools' settings…
        </div>
      ) : groups.length === 0 ? (
        <div className="sp-rows">
          <div className="empty-state">
            Nothing to import. Looked for Claude Code (~/.claude.json, ~/.claude), Cursor (~/.cursor and this project's .cursor folder) and Antigravity
            (~/.gemini).
          </div>
        </div>
      ) : (
        groups.map(({ source, rows }) => {
          const fresh = rows.filter((r) => r.state === "new").length;
          return (
            <section key={source} className="sp-group" aria-label={source}>
              <div className="sp-group-head">
                <h3 className="sp-group-title">{source}</h3>
                <span className="sp-group-blurb">{fresh ? `${fresh} new` : "Nothing new"}</span>
              </div>
              <ul className="sp-rows">
                {rows.map((i) => {
                  // Ids survive the rescan, so a row now "Already in omp" still shows how its import went.
                  const result = results[i.id];
                  return (
                    <li key={i.id} className="imp-item">
                      <label className={`imp-row${i.state === "new" ? "" : " off"}`}>
                        <input
                          className="dialog-native"
                          type="checkbox"
                          checked={i.state === "new" && !!ticked[i.id]}
                          disabled={i.state !== "new" || busy}
                          onChange={(e) => setTicked((t) => ({ ...t, [i.id]: e.target.checked }))}
                        />
                        <span className="dialog-mark checkbox" aria-hidden>
                          <Check size={12} strokeWidth={1.75} />
                        </span>
                        <span className="imp-text">
                          <span className="imp-name">
                            <span className="truncate" title={i.name}>
                              {i.name}
                            </span>
                            <span className="badge">{KIND[i.kind]}</span>
                          </span>
                          {i.detail && (
                            <span className={`imp-detail truncate${i.kind === "mcp" ? " mono" : ""}`} title={i.detail}>
                              {i.detail}
                            </span>
                          )}
                          {i.state === "blocked" ? (
                            <span className="imp-where">{i.reason}</span>
                          ) : (
                            <span className="imp-where truncate" title={i.to}>
                              To <span className="mono">{i.where}</span>
                            </span>
                          )}
                        </span>
                        <span className={`badge${i.state === "new" ? " accent" : i.state === "blocked" ? " warn" : ""}`} title={i.state === "exists" ? i.reason : undefined}>
                          {i.state === "new" ? "New" : i.state === "exists" ? "Already in omp" : "Not importable"}
                        </span>
                      </label>
                      {result !== undefined && (
                        <p className={`imp-result${result ? " bad" : " ok"}`} role="status">
                          {result ? `Failed: ${result}` : "Imported."}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
