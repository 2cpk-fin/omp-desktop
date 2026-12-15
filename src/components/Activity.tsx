import { useState } from "react";
import { Ban, ChevronDown, Circle, CircleCheck, LoaderCircle, Pause, Play, Target, X } from "lucide-react";
import { store, useStore } from "../store";

const TODO_ICON = { completed: CircleCheck, in_progress: LoaderCircle, abandoned: Ban } as const;

function Todos() {
  const s = useStore();
  const [open, setOpen] = useState(false);
  const phases = s.state.todoPhases ?? [];
  const tasks = phases.flatMap((p) => p.tasks);
  if (!tasks.length) return null;
  const done = tasks.filter((t) => t.status === "completed").length;
  const current = tasks.find((t) => t.status === "in_progress");
  const label = done === tasks.length ? "All tasks done" : (current?.content ?? "No task in progress");
  return (
    <div className="activity-todos">
      <button className="activity-row" aria-expanded={open} onClick={() => setOpen(!open)} title={label}>
        <span className="activity-count num">
          {done} of {tasks.length}
        </span>
        <span className="activity-bar" aria-hidden>
          <span style={{ width: `${(done / tasks.length) * 100}%` }} />
        </span>
        <span className="truncate grow">{label}</span>
        <ChevronDown className="activity-chevron" size={14} strokeWidth={1.75} aria-hidden />
      </button>
      {open && (
        <div className="activity-list selectable">
          {phases.map((p, i) => (
            <section key={`${i}-${p.name}`}>
              {p.name && <h4 className="activity-phase">{p.name}</h4>}
              <ul>
                {p.tasks.map((t, j) => {
                  const Icon = TODO_ICON[t.status as keyof typeof TODO_ICON] ?? Circle;
                  return (
                    <li key={j} className={`activity-task is-${t.status}`}>
                      <Icon size={14} strokeWidth={1.75} role="img" aria-label={t.status.replace("_", " ")} />
                      <span>{t.content}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function Goal() {
  const s = useStore();
  const [busy, setBusy] = useState(false);
  const goal = s.state.goal;
  if (!goal?.objective) return null;
  const why = !s.connected ? "omp is not connected" : undefined;
  const act = async (op: "pause" | "resume" | "drop") => {
    setBusy(true);
    await store.run({ type: "goal", op });
    await store.refresh();
    setBusy(false);
  };
  const tone = goal.status === "active" ? "accent" : goal.status === "paused" ? "warn" : "";
  return (
    <div className="activity-row activity-goal">
      <Target size={14} strokeWidth={1.75} aria-hidden className="muted" />
      <span className="truncate grow selectable" title={goal.objective}>
        {goal.objective}
      </span>
      {goal.status && <span className={`badge ${tone}`}>{goal.status}</span>}
      {goal.status === "active" && (
        <button className="btn quiet sm" disabled={busy || !s.connected} title={why ?? "Pause the goal"} onClick={() => void act("pause")}>
          <Pause size={14} strokeWidth={1.75} aria-hidden /> Pause
        </button>
      )}
      {goal.status === "paused" && (
        <button className="btn quiet sm" disabled={busy || !s.connected} title={why ?? "Resume the goal"} onClick={() => void act("resume")}>
          <Play size={14} strokeWidth={1.75} aria-hidden /> Resume
        </button>
      )}
      {(goal.status === "active" || goal.status === "paused") && (
        <button className="btn quiet sm" disabled={busy || !s.connected} title={why ?? "Drop the goal"} onClick={() => void act("drop")}>
          <X size={14} strokeWidth={1.75} aria-hidden /> Drop
        </button>
      )}
    </div>
  );
}

function Widget({ lines }: { lines: string[] }) {
  const [open, setOpen] = useState(false);
  const long = lines.length > 3;
  return (
    <div className="activity-widget">
      <pre>{(long && !open ? lines.slice(0, 3) : lines).join("\n")}</pre>
      {long && (
        <button className="link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : `Show more (${lines.length - 3} lines)`}
        </button>
      )}
    </div>
  );
}

export function Activity() {
  const s = useStore();
  const widgets = Object.entries(s.widgets);
  const hasTodos = (s.state.todoPhases ?? []).some((p) => p.tasks.length);
  if (!hasTodos && !s.state.goal?.objective && !widgets.length) return null;
  return (
    <div className="activity" role="region" aria-label="Agent activity">
      <Goal />
      <Todos />
      {widgets.map(([key, lines]) => (
        <Widget key={key} lines={lines} />
      ))}
    </div>
  );
}
