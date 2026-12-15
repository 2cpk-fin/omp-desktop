import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { CircleCheck, Minus, Plus, TriangleAlert } from "lucide-react";
import { COLOR_GROUPS, type AppTheme, type ColorKey } from "../../theme";
import { contrast, contrastIssues, deriveColors, mix, parseColor, toHex } from "../../lib/color";

type Issue = { fg: ColorKey; bg: ColorKey; ratio: number; needs: number };
type Fonts = NonNullable<AppTheme["fonts"]>;
type Sizes = NonNullable<AppTheme["sizes"]>;

const LABELS = Object.fromEntries(COLOR_GROUPS.flatMap((g) => g.keys.map((k) => [k.key, k.label]))) as Record<ColorKey, string>;
const SYSTEM_FONT: Record<keyof Fonts, string> = {
  ui: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif",
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
};
const SIZES: { id: keyof Sizes; label: string; min: number; max: number; def: number }[] = [
  { id: "ui", label: "Interface text", min: 12, max: 16, def: 13 },
  { id: "prose", label: "Conversation text", min: 13, max: 18, def: 14.5 },
  { id: "code", label: "Code text", min: 11, max: 16, def: 12.5 },
];
const RADII = [
  { value: 0, label: "Square" },
  { value: 1, label: "Default" },
  { value: 1.5, label: "Round" },
];
const SYN_KEYS = COLOR_GROUPS.find((g) => g.id === "syntax")!.keys.map((k) => k.key);
const ANSI_KEYS = COLOR_GROUPS.find((g) => g.id === "terminal")!.keys.map((k) => k.key);

/** `#rgb` / `#rrggbb`, `#` optional, to `#rrggbb`; `null` when invalid. */
function normalizeHex(input: string): string | null {
  const s = input.trim();
  if (!/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s)) return null;
  const rgb = parseColor(s.startsWith("#") ? s : `#${s}`);
  return rgb && toHex(rgb);
}

/** Moves `fg` toward black or white, whichever reads better on `bg`, until the pair reaches `needs`. */
function fixColor(fg: string, bg: string, needs: number): string {
  const target = contrast("#000000", bg) > contrast("#ffffff", bg) ? "#000000" : "#ffffff";
  let c = fg;
  for (let i = 0; i < 60 && contrast(c, bg) < needs; i++) c = mix(c, target, 0.06);
  return contrast(c, bg) < needs ? target : c;
}

/** Drops undefined fields; `undefined` when nothing is left so the key disappears from the theme. */
function prune<T extends object>(obj: T): T | undefined {
  const out = Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
  return Object.keys(out).length ? out : undefined;
}

/** Enter commits in place (focus stays); Esc reverts the draft and stops there. */
function onCommitKeys(e: KeyboardEvent<HTMLInputElement>, commit: () => void, reset: () => void) {
  if (e.key === "Enter") {
    e.preventDefault();
    commit();
  } else if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    reset();
  }
}

/** Local draft of a committed value; follows outside changes unless the user is typing in `ref`. */
function useDraft(value: string, ref: RefObject<HTMLInputElement | null>) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (document.activeElement !== ref.current) setDraft(value);
  }, [value, ref]);
  return [draft, setDraft] as const;
}

/** Edits a draft of a custom theme. Every change calls `onChange` with the whole next theme; the parent previews and saves it. */
export function ThemeEditor({ theme, onChange }: { theme: AppTheme; onChange: (next: AppTheme) => void }) {
  const [ansiSel, setAnsiSel] = useState<ColorKey>(ANSI_KEYS[0]);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const refocusRebuild = useRef(false);
  const cancelRebuild = () => {
    refocusRebuild.current = true;
    setConfirmRebuild(false);
  };
  const issues = contrastIssues(theme);
  const hardCount = new Set(issues.map((i) => i.fg)).size;

  const setColors = (patch: Partial<Record<ColorKey, string>>) => onChange({ ...theme, colors: { ...theme.colors, ...patch } });
  const setColor = (key: ColorKey, value: string) => setColors({ [key]: value });
  const fix = (i: Issue) => setColor(i.fg, fixColor(theme.colors[i.fg], theme.colors[i.bg], i.needs));
  const derive = () => {
    const c = theme.colors;
    return deriveColors({ bg: c.bg, text: c.text, accent: c.accent, ok: c.ok, warn: c.warn, bad: c.bad });
  };
  const rebuildAll = () => {
    setConfirmRebuild(false);
    onChange({ ...theme, colors: derive() });
  };
  const rebuildCode = () => {
    const d = derive();
    setColors(Object.fromEntries([...SYN_KEYS, ...ANSI_KEYS].map((k) => [k, d[k]])));
  };
  const setFont = (key: keyof Fonts, value: string | undefined) => onChange({ ...theme, fonts: prune({ ...theme.fonts, [key]: value }) });
  const setSize = (key: keyof Sizes, value: number) => onChange({ ...theme, sizes: prune({ ...theme.sizes, [key]: value }) });
  const resetTypography = () => {
    const { fonts: _f, sizes: _s, radius: _r, ...rest } = theme;
    onChange(rest);
  };
  const hasTypography = theme.fonts !== undefined || theme.sizes !== undefined || theme.radius !== undefined;
  const issuesFor = (key: ColorKey) => issues.filter((i) => i.fg === key);

  return (
    <div className="ted">
      <div className="ted-grid">
        <div className="ted-fields">
          <p className={`ted-summary ${hardCount ? "warn" : "ok"}`} role="status">
            {hardCount ? <TriangleAlert size={14} strokeWidth={1.75} /> : <CircleCheck size={14} strokeWidth={1.75} />}
            <span>{hardCount ? `${hardCount} ${hardCount === 1 ? "color is" : "colors are"} hard to read` : "All text is readable"}</span>
          </p>

          <section className="sp-group">
            <div className="sp-group-head">
              <h3 className="sp-group-title">Theme</h3>
            </div>
            <div className="sp-rows">
              <label className="set-row">
                <span className="set-text">
                  <span className="set-label">Name</span>
                </span>
                <span className="set-control">
                  <input className="input sm ted-name" value={theme.name} onChange={(e) => onChange({ ...theme, name: e.target.value })} />
                </span>
              </label>
              <div className="set-row">
                <div className="set-text">
                  <span className="set-label" id="ted-scheme">Scheme</span>
                  <span className="set-hint">Native controls and scrollbars follow this.</span>
                </div>
                <div className="set-control">
                  <div className="seg" role="group" aria-labelledby="ted-scheme">
                    <button type="button" aria-pressed={theme.dark} onClick={() => onChange({ ...theme, dark: true })}>Dark</button>
                    <button type="button" aria-pressed={!theme.dark} onClick={() => onChange({ ...theme, dark: false })}>Light</button>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section className="sp-group">
            <div className="sp-group-head">
              <h3 className="sp-group-title">Shortcuts</h3>
            </div>
            <div className="sp-rows">
              <div className="set-row">
                <div className="set-text">
                  <span className="set-label">Rebuild everything from background, text and accent</span>
                  <span className="set-hint">Keeps those three and the status colors, and works out every other color from them.</span>
                </div>
                <div className="set-control">
                  {!confirmRebuild && (
                    <button
                      type="button"
                      className="btn sm"
                      ref={(el) => {
                        if (el && refocusRebuild.current) {
                          refocusRebuild.current = false;
                          el.focus();
                        }
                      }}
                      onClick={() => setConfirmRebuild(true)}
                    >
                      Rebuild
                    </button>
                  )}
                </div>
                {confirmRebuild && (
                  <div
                    className="ted-confirm"
                    role="group"
                    aria-label="Confirm rebuild"
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") return;
                      e.preventDefault();
                      e.stopPropagation();
                      cancelRebuild();
                    }}
                  >
                    <span className="grow">This replaces every other color in this theme.</span>
                    <button type="button" className="btn sm" onClick={cancelRebuild}>Cancel</button>
                    <button type="button" className="btn sm danger" onClick={rebuildAll} autoFocus>Replace colors</button>
                  </div>
                )}
              </div>
              <div className="set-row">
                <div className="set-text">
                  <span className="set-label">Rebuild code and terminal colors</span>
                  <span className="set-hint">Works out syntax and terminal colors from the current background, text and accent.</span>
                </div>
                <div className="set-control">
                  <button type="button" className="btn sm" onClick={rebuildCode}>Rebuild</button>
                </div>
              </div>
            </div>
          </section>

          {COLOR_GROUPS.map((group) => (
            <section className="sp-group" key={group.id}>
              <div className="sp-group-head">
                <h3 className="sp-group-title">{group.title}</h3>
                <p className="sp-group-blurb">{group.blurb}</p>
              </div>
              {group.id === "terminal" ? (
                <div className="sp-rows">
                  <div className="ted-ansi">
                    {group.keys.map((k) => (
                      <input
                        key={k.key}
                        type="color"
                        className="ted-swatch"
                        data-on={k.key === ansiSel || undefined}
                        value={theme.colors[k.key]}
                        title={k.label}
                        aria-label={k.label}
                        onFocus={() => setAnsiSel(k.key)}
                        onClick={() => setAnsiSel(k.key)}
                        onChange={(e) => setColor(k.key, e.target.value)}
                      />
                    ))}
                  </div>
                  <ColorRow label={LABELS[ansiSel]} value={theme.colors[ansiSel]} onCommit={(v) => setColor(ansiSel, v)} issues={ANSI_KEYS.flatMap(issuesFor)} onFix={fix} />
                </div>
              ) : (
                <div className="sp-rows">
                  {group.keys.map((k) => (
                    <ColorRow
                      key={k.key}
                      label={k.label}
                      hint={k.hint}
                      value={theme.colors[k.key]}
                      swatch
                      onCommit={(v) => setColor(k.key, v)}
                      issues={issuesFor(k.key)}
                      onFix={fix}
                    />
                  ))}
                </div>
              )}
            </section>
          ))}

          <section className="sp-group">
            <div className="sp-group-head">
              <h3 className="sp-group-title">Typography</h3>
              <p className="sp-group-blurb">Fonts, text sizes and how round corners are.</p>
            </div>
            <div className="sp-rows">
              <FontRow label="Interface font" system={SYSTEM_FONT.ui} value={theme.fonts?.ui} onChange={(v) => setFont("ui", v)} />
              <FontRow label="Code font" system={SYSTEM_FONT.mono} value={theme.fonts?.mono} onChange={(v) => setFont("mono", v)} />
              {SIZES.map((s) => (
                <SizeRow key={s.id} {...s} value={theme.sizes?.[s.id] ?? s.def} onChange={(v) => setSize(s.id, v)} />
              ))}
              <div className="set-row">
                <div className="set-text">
                  <span className="set-label" id="ted-radius">Corners</span>
                </div>
                <div className="set-control">
                  <div className="seg" role="group" aria-labelledby="ted-radius">
                    {RADII.map((r) => (
                      <button key={r.value} type="button" aria-pressed={(theme.radius ?? 1) === r.value} onClick={() => onChange({ ...theme, radius: r.value })}>
                        {r.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="set-row">
                <div className="set-text">
                  <span className="set-label">Reset typography</span>
                  <span className="set-hint">Back to the bundled fonts, default sizes and default corners.</span>
                </div>
                <div className="set-control">
                  <button type="button" className="btn sm" disabled={!hasTypography} title={hasTypography ? undefined : "Typography is already at its defaults"} onClick={resetTypography}>
                    Reset
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>

        <div className="ted-sample-col">
          <Sample />
        </div>
      </div>
    </div>
  );
}

function ColorRow(props: { label: string; hint?: string; value: string; swatch?: boolean; onCommit: (hex: string) => void; issues: Issue[]; onFix: (i: Issue) => void }) {
  const { label, hint, value, swatch, onCommit, issues, onFix } = props;
  const hexRef = useRef<HTMLInputElement>(null);
  const fixAndKeepFocus = (i: Issue, button: HTMLButtonElement) => {
    onFix(i);
    // The fixed warning (and its button) unmounts after the render; land on this color's hex field instead of <body>.
    setTimeout(() => {
      if (!button.isConnected) hexRef.current?.focus();
    });
  };
  return (
    <div className="set-row ted-color-row">
      <div className="set-text">
        <span className="set-label">{label}</span>
        {hint && <span className="set-hint">{hint}</span>}
      </div>
      <div className="set-control">
        {swatch && <input type="color" className="ted-swatch" value={value} aria-label={`${label} color`} onChange={(e) => onCommit(e.target.value)} />}
        <HexField inputRef={hexRef} label={label} value={value} onCommit={onCommit} />
      </div>
      {issues.map((i) => (
        <div className="ted-issue" key={`${i.fg}/${i.bg}`}>
          <TriangleAlert size={14} strokeWidth={1.75} />
          <span className="grow">
            {LABELS[i.fg]} on {LABELS[i.bg]} is {i.ratio.toFixed(1)}:1. Text needs {i.needs}:1.
          </span>
          <button type="button" className="btn sm" onClick={(e) => fixAndKeepFocus(i, e.currentTarget)} title={`Make ${LABELS[i.fg]} readable on ${LABELS[i.bg]}`}>
            Fix
          </button>
        </div>
      ))}
    </div>
  );
}

function HexField({ inputRef, label, value, onCommit }: { inputRef: RefObject<HTMLInputElement | null>; label: string; value: string; onCommit: (hex: string) => void }) {
  const [draft, setDraft] = useDraft(value, inputRef);
  const [error, setError] = useState(false);
  const commit = () => {
    const hex = normalizeHex(draft);
    setError(hex === null);
    if (hex === null) return;
    setDraft(hex);
    if (hex !== value) onCommit(hex);
  };
  return (
    <span className="ted-hex">
      <input
        ref={inputRef}
        className="input sm mono ted-hex-input"
        value={draft}
        spellCheck={false}
        aria-label={`${label} hex value`}
        aria-invalid={error || undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) =>
          onCommitKeys(e, commit, () => {
            setDraft(value);
            setError(false);
          })
        }
      />
      {error && <span className="ted-hex-error" role="alert">Use a hex color like #1a2b3c or #abc.</span>}
    </span>
  );
}

type FontPick = "bundled" | "system" | "custom";

function FontRow({ label, system, value, onChange }: { label: string; system: string; value: string | undefined; onChange: (v: string | undefined) => void }) {
  const pickFor = (v: string | undefined): FontPick => (v === undefined ? "bundled" : v === system ? "system" : "custom");
  const [pick, setPick] = useState<FontPick>(pickFor(value));
  const stackRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useDraft(value ?? "", stackRef);
  useEffect(() => setPick(pickFor(value)), [value, system]);
  const id = `ted-font-${label.replace(/\W+/g, "-").toLowerCase()}`;
  const choose = (p: FontPick) => {
    setPick(p);
    if (p === "bundled") onChange(undefined);
    else if (p === "system") onChange(system);
  };
  const commit = () => {
    const v = draft.trim();
    if (v !== (value ?? "")) onChange(v || undefined);
  };
  return (
    <div className="set-row">
      <div className="set-text">
        <label className="set-label" htmlFor={id}>{label}</label>
      </div>
      <div className="set-control">
        <select id={id} className="select" value={pick} onChange={(e) => choose(e.target.value as FontPick)}>
          <option value="bundled">Bundled</option>
          <option value="system">System</option>
          <option value="custom">Custom</option>
        </select>
      </div>
      {pick === "custom" && (
        <input
          ref={stackRef}
          className="input sm mono ted-font-stack"
          value={draft}
          placeholder={system}
          aria-label={`${label}, CSS font stack`}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => onCommitKeys(e, commit, () => setDraft(value ?? ""))}
        />
      )}
    </div>
  );
}

function SizeRow({ label, min, max, def, value, onChange }: { label: string; min: number; max: number; def: number; value: number; onChange: (v: number) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useDraft(String(value), inputRef);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n * 2) / 2));
  const set = (n: number) => {
    const v = clamp(n);
    setDraft(String(v));
    if (v !== value) onChange(v);
  };
  const commit = () => {
    const n = Number.parseFloat(draft);
    if (Number.isFinite(n)) set(n);
    else setDraft(String(value));
  };
  return (
    <div className="set-row">
      <div className="set-text">
        <span className="set-label">{label}</span>
        <span className="set-hint">
          {min} to {max} px. Default {def}.
        </span>
      </div>
      <div className="set-control ted-size">
        <button type="button" className="icon-btn sm" aria-label={`Smaller ${label.toLowerCase()}`} title={value <= min ? `Already the smallest (${min} px)` : "Smaller"} aria-disabled={value <= min} onClick={() => set(value - 0.5)}>
          <Minus size={14} strokeWidth={1.75} />
        </button>
        <input
          ref={inputRef}
          type="number"
          className="input sm num ted-size-input"
          min={min}
          max={max}
          step={0.5}
          value={draft}
          aria-label={`${label} in pixels`}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => onCommitKeys(e, commit, () => setDraft(String(value)))}
        />
        <button type="button" className="icon-btn sm" aria-label={`Larger ${label.toLowerCase()}`} title={value >= max ? `Already the largest (${max} px)` : "Larger"} aria-disabled={value >= max} onClick={() => set(value + 0.5)}>
          <Plus size={14} strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}

const fg = (key: ColorKey) => ({ color: `var(--${key})` });

/** Live preview built from the real classes; the parent applies the draft, so it repaints with every edit. */
function Sample() {
  return (
    <div className="ted-sample" aria-hidden inert>
      <div className="chat-msg chat-user">
        <div className="chat-bubble">
          <div className="chat-user-text">Make the header stay on top.</div>
        </div>
      </div>
      <div className="chat-msg chat-assistant">
        <div className="md">
          <p>
            Done. The header now uses <code>position: sticky</code>, as the <a>MDN guide</a> suggests. It stays visible while the page scrolls.
          </p>
        </div>
      </div>
      <div className="md-code">
        <pre>
          <code>
            <span style={fg("syn-comment")}>{"// keep the header on top"}</span>
            {"\n"}
            <span style={fg("syn-keyword")}>export function</span> <span style={fg("syn-function")}>Header</span>
            <span style={fg("syn-variable")}>{"({ "}</span>
            <span style={fg("syn-variable")}>title</span>
            <span style={fg("syn-variable")}>{" }: "}</span>
            <span style={fg("syn-type")}>Props</span>
            <span style={fg("syn-variable")}>{") {"}</span>
            {"\n  "}
            <span style={fg("syn-keyword")}>return</span> <span style={fg("syn-variable")}>{"<"}</span>
            <span style={fg("syn-property")}>h1</span> <span style={fg("syn-property")}>size</span>
            <span style={fg("syn-variable")}>{"={"}</span>
            <span style={fg("syn-number")}>2</span>
            <span style={fg("syn-variable")}>{"} "}</span>
            <span style={fg("syn-property")}>className</span>
            <span style={fg("syn-variable")}>=</span>
            <span style={fg("syn-string")}>"bar"</span>
            <span style={fg("syn-variable")}>{">"}</span>
            {"\n"}
            <span style={fg("syn-variable")}>{"}"}</span>
          </code>
        </pre>
      </div>
      <div className="ted-term">
        <div>
          <span style={fg("ansi-blue")}>~/app</span> <span style={fg("ansi-bright-black")}>main</span> <span style={fg("ansi-white")}>$ npm test</span>
        </div>
        <div>
          <span style={fg("ansi-green")}>PASS</span> <span style={fg("ansi-bright-green")}>src/header.test.ts</span>
        </div>
        <div>
          <span style={fg("ansi-red")}>FAIL</span> <span style={fg("ansi-bright-red")}>src/footer.test.ts</span>
        </div>
        <div>
          <span style={fg("ansi-yellow")}>warn</span> <span style={fg("ansi-bright-yellow")}>2 snapshots obsolete</span>
        </div>
        <div>
          <span style={fg("ansi-magenta")}>info</span> <span style={fg("ansi-bright-magenta")}>coverage 91%</span> <span style={fg("ansi-bright-blue")}>lcov.info</span>
        </div>
        <div>
          <span style={fg("ansi-cyan")}>done</span> <span style={fg("ansi-bright-cyan")}>in 1.4s</span> <span style={fg("ansi-bright-white")}>exit 1</span>
        </div>
      </div>
      <div className="ted-controls">
        <button type="button" className="btn sm primary" tabIndex={-1}>Send</button>
        <button type="button" className="btn sm" tabIndex={-1}>Cancel</button>
        <button type="button" className="switch" role="switch" aria-checked="true" tabIndex={-1} />
        <button type="button" className="switch" role="switch" aria-checked="false" tabIndex={-1} />
        <span className="badge ok">ok</span>
        <span className="badge warn">warn</span>
        <span className="badge bad">bad</span>
        <input className="input sm ted-sample-input" placeholder="Search" readOnly tabIndex={-1} />
      </div>
    </div>
  );
}
