import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, Copy, FolderSearch, RotateCw, SlidersHorizontal } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { store, useStore } from "../../store";
import type { State } from "../../types";
import { agentDir, errorText, ompOut } from "../../lib/ompCli";
import { useSettings } from "../../settings/schema";

// get_state fields this page reads beyond the shared State type (confirmed by probing omp --mode rpc-ui).
type SessionState = State & {
  autoCompactionEnabled?: boolean;
  steeringMode?: QueueMode;
  followUpMode?: QueueMode;
  interruptMode?: "immediate" | "wait";
  slowModeSupported?: boolean;
  slowModeEnabled?: boolean;
  slowModeScope?: "global" | "session";
};
type QueueMode = "all" | "one-at-a-time";
type WarmingMode = "off" | "streaming" | "idle";
type Command = { type: string; [k: string]: unknown };
type Stats = {
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  totalMessages: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
};

const fmt = (n: number) => n.toLocaleString("en-US");
const reveal = (path: string | undefined, what: string) => {
  if (path) revealItemInDir(path).catch((e) => store.toast("error", `Could not reveal the ${what}: ${errorText(e)}`));
};
const RevealBtn = ({ path, what }: { path?: string; what: string }) => (
  <button className="icon-btn sm" aria-label={`Reveal ${what} in folder`} title="Reveal in folder" disabled={!path} onClick={() => reveal(path, what)}>
    <FolderSearch size={14} strokeWidth={1.75} />
  </button>
);

export function General() {
  useStore();
  useEffect(() => void store.refresh(), []);
  return (
    <div className="sp-section">
      <div className="sp-head">
        <h2 className="sp-title">General</h2>
        <p className="sp-blurb">The open session, how it handles queued messages, and the omp install behind the app.</p>
      </div>
      <ThisSession />
      <Behavior />
      <Omp />
    </div>
  );
}

// ---- this session ------------------------------------------------------------

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function ThisSession() {
  const s = useStore();
  const [stats, setStats] = useState<Stats>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setStats(await store.call<Stats>({ type: "get_session_stats" }));
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    void load();
    return store.listen((f) => f.type === "agent_end" && void load());
  }, [load]);

  const file = s.state.sessionFile;
  const id = s.state.sessionId;
  const usage = s.state.contextUsage;
  const copy = () => {
    if (!id) return;
    navigator.clipboard.writeText(id).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => store.toast("error", "Could not copy to the clipboard."),
    );
  };

  return (
    <section className="sp-group" aria-labelledby="gen-session">
      <div className="sp-group-head">
        <h3 className="sp-group-title" id="gen-session">This session</h3>
      </div>
      <div className="sp-rows">
        <dl className="gen-facts">
          <Fact label="Project">
            <span className="mono truncate selectable" title={s.cwd}>{s.cwd || "None"}</span>
          </Fact>
          <Fact label="Session file">
            <span className="mono truncate selectable grow" title={file}>{file ? file.split(/[\\/]/).pop() : "Not saved yet"}</span>
            <RevealBtn path={file} what="session file" />
          </Fact>
          <Fact label="Session ID">
            <span className="mono truncate selectable grow" title={id}>{id ?? "Unknown"}</span>
            <button className="icon-btn sm" aria-label={copied ? "Copied" : "Copy session ID"} title="Copy session ID" disabled={!id} onClick={copy}>
              {copied ? <Check size={14} strokeWidth={1.75} /> : <Copy size={14} strokeWidth={1.75} />}
            </button>
          </Fact>
          {stats && (
            <>
              <Fact label="Messages">
                <span className="num">
                  {fmt(stats.totalMessages)}
                  <span className="muted"> · {fmt(stats.userMessages)} you · {fmt(stats.assistantMessages)} agent · {fmt(stats.toolCalls)} tool calls</span>
                </span>
              </Fact>
              <Fact label="Tokens">
                <span className="num">
                  {fmt(stats.tokens.total)}
                  <span className="muted"> · {fmt(stats.tokens.input)} in · {fmt(stats.tokens.output)} out · {fmt(stats.tokens.cacheRead)} cache read · {fmt(stats.tokens.cacheWrite)} cache write</span>
                </span>
              </Fact>
              <Fact label="Cost">
                <span className="num">${stats.cost.toFixed(stats.cost < 1 ? 4 : 2)}</span>
              </Fact>
            </>
          )}
          {usage && (
            <Fact label="Context">
              <span className="num">
                {fmt(usage.tokens)} <span className="muted">of {fmt(usage.contextWindow)} · {usage.percent.toFixed(1)}%</span>
              </span>
            </Fact>
          )}
        </dl>
        {!stats && !error && (
          <div className="sp-state">
            <span className="spinner sm" /> Loading session numbers…
          </div>
        )}
        {error && (
          <div className="sp-state">
            <span className="bad grow selectable">Could not read session numbers: {error}</span>
            <button className="btn sm" onClick={() => void load()} disabled={!s.connected} title={s.connected ? undefined : "omp is not running"}>
              <RotateCw size={14} strokeWidth={1.75} /> Retry
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

// ---- session behavior --------------------------------------------------------

/** Opens the saved default of a session control in omp's settings. */
const DefaultLink = ({ tab, setting, label }: { tab: string; setting: string; label: string }) => (
  <button className="icon-btn sm" aria-label={`Change the saved default for ${label}`} title={`Change the saved default for ${label}`} onClick={() => store.openSettings(`cfg:${tab}`, setting)}>
    <SlidersHorizontal size={14} strokeWidth={1.75} />
  </button>
);

function Behavior() {
  const s = useStore();
  const st = s.state as SessionState;
  const [busy, setBusy] = useState("");
  // omp reports the cache warming mode only in set_cache_warming's response; a session starts from the saved setting.
  const [warmingSet, setWarming] = useState<WarmingMode>();
  const warming = warmingSet ?? (useSettings().get("providers.cacheWarming")?.value as WarmingMode | undefined);

  const set = async (key: string, command: Command) => {
    setBusy(key);
    const r = await store.run<{ mode?: WarmingMode }>(command);
    if (key === "warming" && r?.mode) setWarming(r.mode);
    await store.refresh();
    setBusy("");
  };
  const off = !s.connected;
  const why = off ? "omp is not running" : undefined;

  const row = (key: string, label: ReactNode, hint: string, control: ReactNode, link?: ReactNode) => (
    <div className="set-row">
      <div className="set-text">
        <span className="set-label" id={`gen-${key}`}>{label}</span>
        <p className="set-hint" id={`gen-${key}-hint`}>{hint}</p>
      </div>
      <div className="set-control">
        {link}
        {control}
      </div>
    </div>
  );

  const toggle = (key: string, label: ReactNode, hint: string, value: boolean | undefined, type: string, link?: ReactNode, disabled = false, title = why) =>
    row(
      key,
      label,
      hint,
      <button
        className="switch"
        role="switch"
        aria-checked={!!value}
        aria-labelledby={`gen-${key}`}
        aria-describedby={`gen-${key}-hint`}
        aria-busy={busy === key}
        aria-disabled={busy === key}
        disabled={off || disabled || value === undefined}
        title={title}
        onClick={() => busy !== key && void set(key, { type, enabled: !value })}
      />,
      link,
    );

  const seg = <T extends string>(key: string, label: string, hint: string, value: T | undefined, options: [T, string][], command: (v: T) => Command, link?: ReactNode) =>
    row(
      key,
      label,
      hint,
      <div className="seg" role="group" aria-labelledby={`gen-${key}`} aria-describedby={`gen-${key}-hint`} aria-busy={busy === key}>
        {options.map(([v, text]) => (
          <button key={v} aria-pressed={value === v} aria-disabled={busy === key} disabled={off} title={why} onClick={() => busy !== key && value !== v && void set(key, command(v))}>
            {text}
          </button>
        ))}
      </div>,
      link,
    );

  const queue: [QueueMode, string][] = [["one-at-a-time", "One at a time"], ["all", "All"]];
  const slowGlobal = !!st.slowModeSupported && st.slowModeScope === "global";
  const slowHint = !st.slowModeSupported
    ? "The current model has no slow mode."
    : slowGlobal
      ? "Uses Claude's low-priority lane. Saved for every session, not just this one."
      : "Uses the flex service tier for this model family, in this session only.";

  return (
    <section className="sp-group" aria-labelledby="gen-behavior">
      <div className="sp-group-head">
        <h3 className="sp-group-title" id="gen-behavior">Session behavior</h3>
        <p className="sp-group-blurb">
          {off ? "omp is not running, so these cannot change now." : "These apply to the open session unless a row says otherwise."} The sliders button on a row opens its saved default.
        </p>
      </div>
      <div className="sp-rows">
        {toggle("compaction", "Auto-compaction", "Summarizes older messages when the context window fills up.", st.autoCompactionEnabled, "set_auto_compaction", <DefaultLink tab="context" setting="compaction.enabled" label="auto-compaction" />)}
        {seg("steering", "Steering", "How many queued steering messages reach the agent at its next stop.", st.steeringMode, queue, (mode) => ({ type: "set_steering_mode", mode }), <DefaultLink tab="interaction" setting="steeringMode" label="steering" />)}
        {seg("followup", "Follow-ups", "How many queued follow-ups start the next turn after the agent finishes.", st.followUpMode, queue, (mode) => ({ type: "set_follow_up_mode", mode }), <DefaultLink tab="interaction" setting="followUpMode" label="follow-ups" />)}
        {seg("interrupt", "Interrupt", "Immediate signals running tools to step aside for steering; Wait lets them finish first.", st.interruptMode, [["immediate", "Immediate"], ["wait", "Wait"]], (mode) => ({ type: "set_interrupt_mode", mode }), <DefaultLink tab="interaction" setting="interruptMode" label="interrupt" />)}
        {toggle(
          "slow",
          slowGlobal ? (
            <>
              Slow mode <span className="badge">Saved for every session</span>
            </>
          ) : (
            "Slow mode"
          ),
          slowHint,
          st.slowModeEnabled,
          "set_slow_mode",
          slowGlobal ? <DefaultLink tab="internal" setting="providers.anthropic.slowMode" label="slow mode" /> : undefined,
          !st.slowModeSupported,
          st.slowModeSupported ? why : "The current model has no slow mode",
        )}
        {seg(
          "warming",
          "Cache warming",
          "Off stops refreshes. Streaming keeps the prompt cache warm during runs; Idle also between runs.",
          warming,
          [["off", "Off"], ["streaming", "Streaming"], ["idle", "Idle"]],
          (mode) => ({ type: "set_cache_warming", mode }),
          <DefaultLink tab="providers" setting="providers.cacheWarming" label="cache warming" />,
        )}
      </div>
    </section>
  );
}

// ---- omp ---------------------------------------------------------------------

function Omp() {
  const s = useStore();
  const [version, setVersion] = useState<string>();
  const [dir, setDir] = useState<string>();
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      const [v, d] = await Promise.all([ompOut(["--version"]), agentDir()]);
      setVersion(v.trim());
      setDir(d);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  const config = dir && `${dir}/config.yml`;
  const restartWhy = s.streaming ? "A reply is still running. Wait for it to finish." : undefined;

  return (
    <section className="sp-group" aria-labelledby="gen-omp">
      <div className="sp-group-head">
        <h3 className="sp-group-title" id="gen-omp">omp</h3>
      </div>
      <div className="sp-rows">
        {error ? (
          <div className="sp-state">
            <span className="bad grow selectable">Could not read omp's version or folder: {error}</span>
            <button className="btn sm" onClick={() => void load()}>
              <RotateCw size={14} strokeWidth={1.75} /> Retry
            </button>
          </div>
        ) : !version ? (
          <div className="sp-state">
            <span className="spinner sm" /> Reading omp…
          </div>
        ) : (
          <dl className="gen-facts">
            <Fact label="Version">
              <span className="mono selectable">{version}</span>
            </Fact>
            <Fact label="Agent folder">
              <span className="mono truncate selectable grow" title={dir}>{dir}</span>
              <RevealBtn path={dir} what="agent folder" />
            </Fact>
            <Fact label="Global config">
              <span className="mono truncate selectable grow" title={config}>{config}</span>
              <RevealBtn path={config} what="config file" />
            </Fact>
          </dl>
        )}
        <div className="set-row">
          <div className="set-text">
            <span className="set-label">Restart omp</span>
            <p className="set-hint">Starts omp again and reopens this session. Do this after editing MCP servers or instruction files, which omp reads only at start.</p>
          </div>
          <div className="set-control">
            <button className="btn sm" disabled={s.streaming} title={restartWhy} onClick={() => void store.restart()}>
              <RotateCw size={14} strokeWidth={1.75} /> Restart omp
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
