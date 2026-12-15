// Pure helpers that turn `omp config` output into SettingDefs. Imports only types so they run outside the app.
import type { GroupDef, SettingDef, SettingType, TabCuration } from "./types";

type JsonEntry = { value?: unknown; type?: SettingType; description?: string; redacted?: boolean };
type JsonMap = Record<string, JsonEntry | undefined>;

const asMap = (v: unknown): JsonMap => (v && typeof v === "object" ? (v as JsonMap) : {});

/** Merges `omp config list`, `list --json`, `list --scope global --json` and `list --scope project --json` into one def per key, in list order. */
export function parseConfig(listText: string, all: unknown, global: unknown, project: unknown): SettingDef[] {
  const json = asMap(all);
  const g = asMap(global);
  const p = asMap(project);
  const human = new Map<string, { tab: string; paren: string }>();
  let tab = "internal";
  for (const line of listText.split("\n")) {
    const header = /^\[([\w-]+)\]\s*$/.exec(line);
    if (header) {
      tab = header[1];
      continue;
    }
    const eq = line.indexOf(" = ");
    if (!line.startsWith("  ") || eq < 0) continue;
    // Values can hold parentheses and " = ", so the type or choices are the last group on the line.
    const paren = /\(([^()]*)\)\s*$/.exec(line);
    human.set(line.slice(2, eq).trim(), { tab, paren: paren?.[1] ?? "" });
  }
  const keys = [...human.keys(), ...Object.keys(json).filter((k) => !human.has(k))];
  const defs: SettingDef[] = [];
  for (const key of keys) {
    const j = json[key];
    if (!j) continue;
    const h = human.get(key);
    const type = j.type ?? "string";
    const def: SettingDef = {
      key,
      tab: h?.tab ?? "internal",
      type,
      value: j.redacted ? undefined : j.value,
      description: j.description ?? "",
      source: key in p ? "project" : key in g ? "global" : "default",
    };
    if (type === "enum") def.options = h?.paren ? h.paren.split("|") : [];
    if (j.redacted) def.redacted = true;
    if (key in g) def.globalValue = g[key]?.value;
    if (key in p) def.projectValue = p[key]?.value;
    defs.push(def);
  }
  return defs;
}

/** The value text `omp config set <key> <text>` parses back to `value`. */
export function serializeValue(def: SettingDef, value: unknown): string {
  switch (def.type) {
    case "boolean":
    case "number":
    case "enum":
      return String(value);
    case "string":
      return JSON.stringify(String(value ?? ""));
    default:
      return JSON.stringify(value);
  }
}

const UPPER = new Set(
  "MCP LSP URL API TTS STT TUI ID SSH JSON HTML PTY FPS IME CDP AST PR UI TTL OTLP GC WAL LLM DB TTSR ACP OSC CPU GPU".split(" "),
);

/** `tui.resizeScrollback` -> "Resize scrollback" when `stripPrefix` is "tui."; sentence case with known acronyms kept. */
export function humanize(key: string, stripPrefix?: string): string {
  const rest = stripPrefix && key.startsWith(stripPrefix) && key.length > stripPrefix.length ? key.slice(stripPrefix.length) : key;
  const words = rest
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z]{2,})/g, "$1 $2")
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((w) => {
      const up = w.toUpperCase();
      if (UPPER.has(up)) return up;
      if (/^[A-Z]+s$/.test(w) && UPPER.has(up.slice(0, -1))) return w;
      if (up === "OAUTH") return "OAuth";
      return w.toLowerCase();
    });
  if (words.length && words[0] === words[0].toLowerCase()) words[0] = words[0][0].toUpperCase() + words[0].slice(1);
  return words.join(" ");
}

/** The group that owns `key` (exact key beats prefix, longest prefix wins) and the prefix it matched ("" for an exact match). */
export function matchGroup(groups: GroupDef[], key: string): { group: GroupDef; prefix: string } | undefined {
  let best: { group: GroupDef; prefix: string } | undefined;
  for (const group of groups)
    for (const m of group.match) {
      if (m === key) return { group, prefix: "" };
      if (m.endsWith(".") && key.startsWith(m) && (!best || m.length > best.prefix.length)) best = { group, prefix: m };
    }
  return best;
}

/** Splits defs into the curated groups in curated order plus a trailing "Other"; without curation, one group per first key segment. Empty groups are dropped. */
export function groupDefs(curation: TabCuration | undefined, defs: SettingDef[]): { group: GroupDef; defs: SettingDef[] }[] {
  if (!curation?.groups.length) {
    const bySeg = new Map<string, { group: GroupDef; defs: SettingDef[] }>();
    for (const def of defs) {
      const seg = def.key.split(".")[0];
      let entry = bySeg.get(seg);
      if (!entry) bySeg.set(seg, (entry = { group: { id: seg, title: humanize(seg), match: [seg, `${seg}.`] }, defs: [] }));
      entry.defs.push(def);
    }
    return [...bySeg.values()];
  }
  const out = curation.groups.map((group) => ({ group, defs: [] as SettingDef[] }));
  const other = { group: { id: "other", title: "Other", match: [] } as GroupDef, defs: [] as SettingDef[] };
  const index = new Map(curation.groups.map((g, i) => [g, i]));
  for (const def of defs) {
    const m = matchGroup(curation.groups, def.key);
    (m ? out[index.get(m.group)!] : other).defs.push(def);
  }
  out.push(other);
  return out.filter((e) => e.defs.length);
}
