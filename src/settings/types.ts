// Shared shapes for the settings page. The contract lives in local://settings-design.md.
import type { ReactNode } from "react";

export type SettingType = "boolean" | "enum" | "number" | "string" | "array" | "record";

/** One omp setting, merged from `omp config list` (tab, enum choices), `--json` (type, value, description) and the two `--scope` listings. */
export type SettingDef = {
  /** Dotted config path, e.g. `compaction.enabled`. */
  key: string;
  /** omp's own tab id: appearance, context, files, interaction, internal, memory, model, providers, shell, tasks, tools. */
  tab: string;
  type: SettingType;
  /** Effective value for the open project. `undefined` when `redacted`. */
  value: unknown;
  /** omp's description; empty for keys omp only exposes in config.yml. */
  description: string;
  /** Enum choices, in omp's order. */
  options?: string[];
  /** A stored credential: omp never prints it, so the UI can only replace or clear it. */
  redacted?: boolean;
  /** Highest layer that sets the key: project (.omp/config.yml) over global (config.yml) over the built-in default. */
  source: "default" | "global" | "project";
  /** The value as written in the global config.yml, when it sets the key. Writes always go to this layer. */
  globalValue?: unknown;
  /** The value as written in the project's .omp config, when it sets the key. */
  projectValue?: unknown;
};

/** A titled block of related settings inside a tab. */
export type GroupDef = {
  id: string;
  title: string;
  /** One sentence on what this block controls. */
  blurb?: string;
  /** Keys this group owns: an exact key (`steeringMode`) or a prefix ending in a dot (`compaction.`). Exact beats prefix; the longest prefix wins. */
  match: string[];
  /** The settings only change omp's terminal UI and do nothing in this app. Shown collapsed at the end of the tab. */
  terminalOnly?: boolean;
};

export type TabCuration = {
  /** omp's tab id. */
  tab: string;
  /** Nav label. */
  title: string;
  /** One or two sentences under the page title. */
  blurb: string;
  groups: GroupDef[];
  /** Short human label per key. Keys without one get a label derived from the key. */
  labels: Record<string, string>;
  /** Replaces omp's description for a key, or supplies one where omp has none. */
  hints?: Record<string, string>;
};

/** Props of an editor registered for one specific key in `special/index.ts`. */
export type SpecialEditorProps = {
  def: SettingDef;
  /** True while a write is in flight or omp is unreachable. */
  disabled: boolean;
  /** Writes the new value to the global config. Rejects with omp's message. */
  commit: (value: unknown) => Promise<void>;
};

export type Section = { id: string; label: string; icon: ReactNode; render: () => ReactNode };
export type SectionGroup = { title: string; sections: Section[] };
