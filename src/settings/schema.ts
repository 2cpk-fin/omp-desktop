// Loads every omp setting for the open project into one shared snapshot.
import { useEffect, useSyncExternalStore } from "react";
import { ompOut } from "../lib/ompCli";
import { store } from "../store";
import { TAB_OVERRIDES, tabOf } from "./curation";
import { groupDefs, humanize, matchGroup, parseConfig, serializeValue } from "./parse";
import type { GroupDef, SettingDef } from "./types";

let version = 0;
let byKey = new Map<string, SettingDef>();
let inflight: Promise<void> | undefined;
let pending: Promise<void> | undefined;
let queuedCwd: string | undefined;
let loadedCwd: string | undefined;
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  for (const l of listeners) l();
};

async function read(cwd: string) {
  const dir = cwd || undefined;
  loadedCwd = cwd;
  settings.loading = true;
  emit();
  try {
    const [list, all, global, project] = await Promise.all([
      ompOut(["config", "list"], dir),
      ompOut(["config", "list", "--json"], dir),
      ompOut(["config", "list", "--scope", "global", "--json"], dir),
      ompOut(["config", "list", "--scope", "project", "--json"], dir),
    ]);
    const defs = parseConfig(list, JSON.parse(all), JSON.parse(global), JSON.parse(project));
    for (const def of defs) def.tab = TAB_OVERRIDES[def.key] ?? def.tab;
    settings.defs = defs;
    byKey = new Map(defs.map((d) => [d.key, d]));
    settings.error = "";
  } catch (e) {
    settings.error = e instanceof Error ? e.message : String(e);
  } finally {
    settings.loading = false;
    emit();
  }
}

/** Loads and caches every omp setting for the open project. One snapshot is shared by all sections. */
export const settings = {
  defs: undefined as SettingDef[] | undefined,
  error: "",
  loading: false,
  /** Re-reads `omp config list` for `cwd`. */
  load(cwd: string): Promise<void> {
    if (inflight) {
      // Calls made during a read share one fresh read once it ends, so a write is never reported from stale output.
      queuedCwd = cwd;
      return (pending ??= inflight.then(() => {
        const cwd = queuedCwd ?? "";
        pending = queuedCwd = undefined;
        return settings.load(cwd);
      }));
    }
    return (inflight = read(cwd).finally(() => (inflight = undefined)));
  },
  get(key: string): SettingDef | undefined {
    return byKey.get(key);
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

let watching = false;
function watch() {
  if (watching) return;
  watching = true;
  store.subscribe(() => {
    if (loadedCwd !== undefined && store.cwd !== loadedCwd && queuedCwd !== store.cwd) void settings.load(store.cwd);
  });
  store.listen((f) => {
    if (f.type === "config_update") void settings.load(store.cwd);
  });
  let blurredAt = 0;
  window.addEventListener("blur", () => (blurredAt = Date.now()));
  // The user may have edited config.yml in an editor while away.
  window.addEventListener("focus", () => {
    if (blurredAt && Date.now() - blurredAt >= 2000) void settings.load(store.cwd);
  });
}

/** Subscribes the component, loads on first use and reloads when the project or omp's config changes. */
export function useSettings(): typeof settings {
  useSyncExternalStore(settings.subscribe, () => version);
  useEffect(() => {
    watch();
    if (!settings.defs && !inflight) void settings.load(store.cwd);
  }, []);
  return settings;
}

/** `omp config set <key> <value>`, then a reload. Rejects with omp's message. */
export async function setSetting(key: string, value: unknown): Promise<void> {
  const def = settings.get(key);
  if (!def) throw new Error(`Unknown setting: ${key}`);
  // `--` keeps a value such as -1 from being read as a flag.
  await ompOut(["config", "set", key, "--", serializeValue(def, value)], store.cwd || undefined);
  await settings.load(store.cwd);
}

/** `omp config reset <key>`, then a reload. */
export async function resetSetting(key: string): Promise<void> {
  if (!settings.get(key)) throw new Error(`Unknown setting: ${key}`);
  await ompOut(["config", "reset", key], store.cwd || undefined);
  await settings.load(store.cwd);
}

/** The curated label for a key, else one derived from the key (`tui.resizeScrollback` -> "Resize scrollback"). */
export function labelFor(def: SettingDef): string {
  const tab = tabOf(def.tab);
  return tab?.labels[def.key] ?? humanize(def.key, tab ? matchGroup(tab.groups, def.key)?.prefix : undefined);
}

/** The curated hint, else omp's description. */
export function hintFor(def: SettingDef): string {
  return tabOf(def.tab)?.hints?.[def.key] ?? def.description;
}

/** The settings of one tab split into its curated groups, in group order, with a trailing "Other" group for keys no group matches. Empty groups are dropped. */
export function grouped(tab: string, defs: SettingDef[]): { group: GroupDef; defs: SettingDef[] }[] {
  return groupDefs(
    tabOf(tab),
    defs.filter((d) => d.tab === tab),
  );
}
