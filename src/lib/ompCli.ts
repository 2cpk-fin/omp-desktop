// Wrappers over the Rust commands the settings pages share. Components import these instead of calling `invoke`.
import { invoke } from "@tauri-apps/api/core";
import { slash } from "./platform";

export type CliResult = { code: number; stdout: string; stderr: string };
export type PathStat = { path: string; exists: boolean; dir: boolean; size: number; modified: number };
export type DirEntry = { name: string; path: string; dir: boolean };

/** Runs `omp <args>` without a shell; `cwd` defaults to the home directory. A non-zero exit resolves; only a failed spawn or a timeout rejects. */
export const ompCli = (args: string[], cwd?: string) => invoke<CliResult>("omp_cli", { args, cwd: cwd ?? null });

/** `ompCli` for commands that must succeed: resolves with stdout, throws omp's own message otherwise. */
export async function ompOut(args: string[], cwd?: string): Promise<string> {
  const r = await ompCli(args, cwd);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().replace(/^Error:\s*/, "") || `omp ${args.join(" ")} exited with ${r.code}`);
  return r.stdout;
}

let agentDirPromise: Promise<string> | undefined;
/** The active omp agent directory (`omp config path`), normally ~/.omp/agent. */
export function agentDir(): Promise<string> {
  return (agentDirPromise ??= ompOut(["config", "path"]).then(
    (s) => slash(s.trim()),
    (e) => {
      agentDirPromise = undefined;
      throw e;
    },
  ));
}

/** One entry per input path, in order. Missing paths come back with `exists: false`. `modified` is epoch milliseconds. */
export const statPaths = (paths: string[]) => invoke<PathStat[]>("stat_paths", { paths });
/** Moves a file or folder to the system Trash. */
export const trashPath = (path: string) => invoke<void>("trash_path", { path });
/** Rejects when the file is missing, larger than 2 MB or not UTF-8. */
export const readText = (path: string) => invoke<string>("read_text", { path });
/** Creates parent folders as needed. */
export const writeText = (path: string, content: string) => invoke<void>("write_text", { path, content });
export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });
/** Copies a folder tree, following symlinks. Rejects when `to` exists or is outside the home folder. */
export const copyDir = (from: string, to: string) => invoke<void>("copy_dir", { from, to });

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
