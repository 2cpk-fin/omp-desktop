// omp's settings tabs in the order the nav lists them.
import type { TabCuration } from "../types";
import { model } from "./model";
import { interaction } from "./interaction";
import { context } from "./context";
import { memory } from "./memory";
import { tools } from "./tools";
import { tasks } from "./tasks";
import { shell } from "./shell";
import { files } from "./files";
import { providers } from "./providers";
import { appearance } from "./appearance";
import { internal } from "./internal";

export const TABS: TabCuration[] = [model, interaction, context, memory, tools, tasks, shell, files, providers, appearance, internal];
export const tabOf = (id: string) => TABS.find((t) => t.tab === id);

/** Keys omp files under `internal` that belong beside their feature here. The schema loader applies this to `SettingDef.tab`. */
export const TAB_OVERRIDES: Record<string, string> = {
  modelRoles: "model",
  "task.agentModelOverrides": "tasks",
};
