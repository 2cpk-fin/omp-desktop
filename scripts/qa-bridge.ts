// Dev-only QA harness: serves the Vite page (http://localhost:1420) to a normal browser tab with a fake
// Tauri IPC backed by real processes and the real file system, so every screen can be screenshotted.
// Load from a Bun runtime: `(await import("/abs/scripts/qa-bridge.ts")).start(1421)`, then open the url.
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const VITE = "http://localhost:1420/";
const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const SESSION_LIMIT = 60;
const CLI_FIRST_ARGS = new Set(["config", "skill", "render-system", "plugin", "usage", "--version"]);
const CLI_TIMEOUT_MS = 60_000;
const CONFIG_DIR = path.join(os.tmpdir(), "omp-bridge-config");
const TRASH_DIR = path.join(os.tmpdir(), "omp-bridge-trash");

const log = (...a: unknown[]) => console.log("[qa-bridge]", ...a);

// Runs in the page before the app's modules; mirrors what Tauri's webview injects.
const CLIENT = `(() => {
  const ws = new WebSocket("ws://" + location.host + "/ws");
  const opened = new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  const pending = new Map(), callbacks = new Map(), listeners = new Map();
  let seq = 0, nextEvent = 0;
  const dispatch = (event, payload) => {
    for (const [id, cb] of listeners.get(event) ?? []) callbacks.get(cb)?.({ event, id, payload });
  };
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if ("event" in msg) return dispatch(msg.event, msg.payload);
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.ok ? p?.resolve(msg.result) : p?.reject(msg.error);
  };
  ws.onclose = () => { for (const p of pending.values()) p.reject("qa-bridge connection closed"); pending.clear(); };
  const local = {
    "plugin:event|listen": ({ event, handler }) => {
      const id = ++nextEvent;
      if (!listeners.has(event)) listeners.set(event, new Map());
      listeners.get(event).set(id, handler);
      return id;
    },
    "plugin:event|unlisten": ({ event, eventId }) => { listeners.get(event)?.delete(eventId); return null; },
    "plugin:event|emit": ({ event, payload }) => { dispatch(event, payload); return null; },
    "plugin:event|emit_to": ({ event, payload }) => { dispatch(event, payload); return null; },
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    plugins: { path: { sep: "/", delimiter: ":" } },
    transformCallback(callback, once) {
      const id = Math.floor(Math.random() * 2 ** 32);
      callbacks.set(id, (data) => { if (once) callbacks.delete(id); return callback?.(data); });
      return id;
    },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc(filePath, protocol = "asset") { return protocol + "://localhost/" + encodeURIComponent(filePath); },
    async invoke(cmd, args = {}) {
      if (local[cmd]) return local[cmd](args);
      await opened;
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, cmd, args }));
      });
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event, eventId) { listeners.get(event)?.delete(eventId); },
  };
})();`;

function inject(html: string): string {
  const tag = `<base href="${VITE}"><script>${CLIENT}</script>`;
  const head = /<head[^>]*>/i.exec(html);
  return head ? html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length) : tag + html;
}

// ---- file commands (files.rs) ----

type Entry = { name: string; path: string; dir: boolean };

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const modifiedMs = (p: string) => {
  try {
    return Math.floor(fs.statSync(p).mtimeMs);
  } catch {
    return 0;
  }
};

const fail = (p: string, e: unknown) => `${p}: ${e instanceof Error ? e.message : String(e)}`;

function listDir(dir: string): Entry[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    throw fail(dir, e);
  }
  return names
    .filter((n) => n !== ".git" && n !== ".DS_Store")
    .map((name) => {
      const p = path.join(dir, name);
      return { name, path: p, dir: isDir(p) };
    })
    .sort((a, b) => Number(b.dir) - Number(a.dir) || cmp(a.name.toLowerCase(), b.name.toLowerCase()));
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function readText(p: string): string {
  let bytes: Buffer;
  try {
    const size = fs.statSync(p).size;
    if (size > MAX_EDIT_BYTES) throw `${p} is ${size} bytes; the quick editor opens files up to 2 MB`;
    bytes = fs.readFileSync(p);
  } catch (e) {
    throw typeof e === "string" ? e : fail(p, e);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw `${p} is not a UTF-8 text file`;
  }
}

function writeText(p: string, content: string): null {
  const parent = path.dirname(p);
  try {
    fs.mkdirSync(parent, { recursive: true });
  } catch (e) {
    throw fail(parent, e);
  }
  try {
    fs.writeFileSync(p, content);
  } catch (e) {
    throw fail(p, e);
  }
  return null;
}

const jsonlFiles = (dir: string) => {
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".jsonl") && n.length > 6)
      .map((n) => path.join(dir, n));
  } catch {
    return null;
  }
};

const headLines = (p: string, n: number) => {
  try {
    return fs.readFileSync(p, "utf8").split("\n", n);
  } catch {
    return [];
  }
};

// The fields read from omp's JSONL lines (session files and RPC frames).
type Line = {
  type?: unknown;
  id?: unknown;
  title?: unknown;
  cwd?: unknown;
  message?: { role?: unknown; content?: unknown };
  supportedProtocolVersions?: unknown;
};

const parse = (line: string): Line | undefined => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

function sessionsDir(home: string, cwd: string): string {
  const rel = path.relative(home, cwd);
  const inside = rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  const bucket = inside ? `-${rel.replaceAll("/", "-")}` : `--${cwd.replace(/^\/+/, "").replaceAll("/", "-")}--`;
  return path.join(home, ".omp/agent/sessions", bucket);
}

function firstText(content: unknown): string | undefined {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? (content.find((b) => typeof b?.text === "string")?.text as string | undefined)
        : undefined;
  const line = text?.split(/\r?\n/).find((l) => l.trim() !== "")?.trim();
  return line === undefined ? undefined : Array.from(line).slice(0, 120).join("");
}

function sessionInfo(p: string, modified: number) {
  let id: string | undefined;
  let title: string | undefined;
  for (const line of headLines(p, 400)) {
    const entry = parse(line);
    if (!entry) continue;
    if (entry.type === "title") title = typeof entry.title === "string" && entry.title.trim() ? entry.title : undefined;
    else if (entry.type === "session") id = typeof entry.id === "string" ? entry.id : undefined;
    else if (entry.type === "message" && title === undefined && entry.message?.role === "user") title = firstText(entry.message.content);
    if (id !== undefined && title !== undefined) break;
  }
  return id === undefined || title === undefined ? undefined : { path: p, id, title, modified };
}

function listSessions(cwd: string) {
  const home = process.env.HOME;
  if (!home) throw "HOME is not set";
  let real = cwd;
  try {
    real = fs.realpathSync(cwd);
  } catch {}
  const files = jsonlFiles(sessionsDir(home, real));
  if (!files) return [];
  return files
    .map((p) => [modifiedMs(p), p] as const)
    .sort((a, b) => b[0] - a[0])
    .slice(0, SESSION_LIMIT)
    .flatMap(([m, p]) => sessionInfo(p, m) ?? []);
}

function listProjects() {
  const home = process.env.HOME;
  if (!home) throw "HOME is not set";
  const root = path.join(home, ".omp/agent/sessions");
  let buckets: string[];
  try {
    buckets = fs.readdirSync(root);
  } catch {
    return [];
  }
  const projects: { path: string; name: string; sessions: number; modified: number }[] = [];
  for (const bucket of buckets) {
    const files = jsonlFiles(path.join(root, bucket));
    if (!files?.length) continue;
    let newest: [number, string] | undefined;
    for (const p of files) {
      const m = modifiedMs(p);
      if (!newest || m > newest[0]) newest = [m, p];
    }
    const [modified, newestPath] = newest!;
    const cwd = headLines(newestPath, 5)
      .map(parse)
      .find((e) => e?.type === "session")?.cwd;
    if (typeof cwd !== "string" || !isDir(cwd)) continue;
    const same = projects.find((p) => p.path === cwd);
    if (same) {
      same.sessions += files.length;
      same.modified = Math.max(same.modified, modified);
      continue;
    }
    projects.push({ path: cwd, name: path.basename(cwd) || cwd, sessions: files.length, modified });
  }
  return projects.sort((a, b) => b.modified - a.modified);
}

function statPaths(paths: string[]) {
  return paths.map((p) => {
    try {
      const s = fs.statSync(p);
      return { path: p, exists: true, dir: s.isDirectory(), size: s.size, modified: Math.floor(s.mtimeMs) };
    } catch {
      return { path: p, exists: false, dir: false, size: 0, modified: 0 };
    }
  });
}

function trashPath(p: string): null {
  fs.mkdirSync(TRASH_DIR, { recursive: true });
  const dest = path.join(TRASH_DIR, `${Date.now()}-${path.basename(p)}`);
  try {
    fs.renameSync(p, dest);
  } catch (e) {
    throw fail(p, e);
  }
  log("trashed", p, "->", dest);
  return null;
}

// Mirrors files.rs copy_dir: `to` must be new, absolute, without `..` and inside home; symlinks are followed.
function copyDir(from: string, to: string): null {
  if (!path.isAbsolute(to) || to.split(/[\\/]/).includes("..")) throw `${to} is not an absolute path without ..`;
  if (fs.lstatSync(to, { throwIfNoEntry: false })) throw `${to} already exists`;
  let src: string;
  try {
    src = fs.realpathSync(from);
  } catch (e) {
    throw fail(from, e);
  }
  if (!fs.statSync(src).isDirectory()) throw `${from} is not a folder`;
  let base = path.dirname(to);
  while (!fs.existsSync(base)) base = path.dirname(base);
  base = fs.realpathSync(base);
  const home = fs.realpathSync(os.homedir());
  if (base !== home && !base.startsWith(home + path.sep)) throw `${to} is outside the home folder`;
  if (base === src || base.startsWith(src + path.sep)) throw `${to} is inside ${from}`;
  try {
    fs.cpSync(src, to, { recursive: true, dereference: true, errorOnExist: true, force: false });
  } catch (e) {
    fs.rmSync(to, { recursive: true, force: true });
    throw fail(to, e);
  }
  return null;
}

// ---- path plugin ----

const DIRS: Record<number, () => string> = { 12: os.tmpdir, 13: () => CONFIG_DIR, 21: os.homedir };

function resolveDirectory(directory: number, sub?: string) {
  const base = DIRS[directory]?.();
  if (!base) throw `qa-bridge: unsupported BaseDirectory ${directory}`;
  return sub ? path.join(base, sub) : base;
}

function extname(p: string) {
  const ext = path.extname(p);
  if (!ext) throw "Path does not have an extension";
  return ext.slice(1);
}

// ---- server ----

// Union of the argument names the app's commands send.
type Args = {
  path: string;
  paths: string[];
  cwd: string;
  args: string[];
  line: string;
  id: number;
  data: string;
  cols: number;
  rows: number;
  content: string;
  ext?: string;
  value: string;
  directory: number;
};

export function start(port = 1421): { url: string; stop(): void } {
  const omps = new Map<number, ChildProcess>();
  const stopping = new Set<ChildProcess>();
  const ptys = new Map<number, Bun.Subprocess>();
  let nextPty = 0;

  const emit = (event: string, payload: unknown) => server.publish("events", JSON.stringify({ event, payload }));

  const killGroup = (child: ChildProcess) => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {}
  };

  // Closing stdin is the protocol's graceful shutdown; kill the process group if still alive after 3 s.
  const stopOmp = (child: ChildProcess) => {
    stopping.add(child);
    child.stdin?.end();
    const timer = setTimeout(() => killGroup(child), 3000);
    child.once("exit", () => {
      clearTimeout(timer);
      stopping.delete(child);
    });
  };

  function ompStop({ id }: { id?: number | null }) {
    for (const [key, child] of omps) {
      if (id != null && key !== id) continue;
      omps.delete(key);
      stopOmp(child);
    }
    return null;
  }

  function ompStart({ id, cwd, args }: { id: number; cwd: string; args: string[] }) {
    if (!isDir(cwd)) throw `${cwd} no longer exists. Open another folder.`;
    const bin = process.env.OMP_BIN ?? "omp";
    if (!Bun.which(bin)) throw `cannot start \`${bin}\`: not found on PATH`;
    const child = nodeSpawn(bin, ["--mode", "rpc-ui", ...args], { cwd, detached: true, stdio: "pipe" });
    child.on("error", (e) => emit("omp-stderr", { id, frame: `cannot start \`${bin}\`: ${e.message}` }));
    createInterface({ input: child.stdout!, crlfDelay: Infinity })
      .on("line", (line) => {
        if (!line) return;
        const frame = parse(line);
        if (!frame) return emit("omp-stderr", { id, frame: `invalid frame from omp: ${line.slice(0, 200)}` });
        // Without advertised versions the webview stays on protocol v1, so frames never arrive chunked.
        if (frame.type === "ready") delete frame.supportedProtocolVersions;
        emit("omp-frame", { id, frame });
      })
      .on("close", () => {
        if (omps.get(id) === child) omps.delete(id);
        emit("omp-exit", id);
      });
    createInterface({ input: child.stderr!, crlfDelay: Infinity }).on("line", (line) => emit("omp-stderr", { id, frame: line }));
    omps.set(id, child);
    return null;
  }

  function ompSend({ id, line }: { id: number; line: string }) {
    const stdin = omps.get(id)?.stdin;
    if (!stdin || stdin.destroyed) throw "omp is not running";
    const done = Promise.withResolvers<null>();
    stdin.write(`${line}\n`, (e) => (e ? done.reject(`write to omp failed: ${e.message}`) : done.resolve(null)));
    return done.promise;
  }

  async function ompCli({ args, cwd }: { args: string[]; cwd?: string | null }) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) throw "omp_cli: args must be a list of strings";
    if (!CLI_FIRST_ARGS.has(args[0])) throw `omp_cli does not allow \`omp ${args[0] ?? ""}\``;
    let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
    try {
      proc = Bun.spawn([process.env.OMP_BIN ?? "omp", ...args], {
        cwd: cwd ?? os.homedir(),
        env: { ...process.env, NO_COLOR: "1" },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (e) {
      throw `cannot start omp: ${e instanceof Error ? e.message : String(e)}`;
    }
    const timeout = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      timeout.reject(`omp ${args.join(" ")} timed out after ${CLI_TIMEOUT_MS / 1000} s`);
    }, CLI_TIMEOUT_MS);
    try {
      const [stdout, stderr, code] = await Promise.race([
        Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]),
        timeout.promise,
      ]);
      return { code, stdout, stderr };
    } finally {
      clearTimeout(timer);
    }
  }

  function ptySpawn({ cwd, cols, rows }: { cwd: string; cols: number; rows: number }) {
    const id = ++nextPty;
    // Bytes of a UTF-8 character split across two reads wait in the streaming decoder.
    const decoder = new TextDecoder();
    const proc = Bun.spawn([process.env.SHELL || "/bin/zsh", "-l"], {
      cwd,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
      terminal: {
        cols,
        rows,
        data(_t, bytes) {
          const data = decoder.decode(bytes, { stream: true });
          if (data) emit("pty-data", { id, data });
        },
      },
    });
    void proc.exited.then(() => {
      const rest = decoder.decode();
      if (rest) emit("pty-data", { id, data: rest });
      ptys.delete(id);
      emit("pty-exit", id);
    });
    ptys.set(id, proc);
    return id;
  }

  const term = (id: number) => {
    const t = ptys.get(id)?.terminal;
    if (!t) throw "terminal is closed";
    return t;
  };

  const ignored = (cmd: string, args: unknown) => {
    log(cmd, JSON.stringify(args));
    return null;
  };

  const commands: Record<string, (a: Args, cmd: string) => unknown> = {
    omp_start: ompStart,
    omp_send: ompSend,
    omp_stop: ompStop,
    omp_cli: ompCli,
    pty_shell: () => path.basename(process.env.SHELL || "/bin/zsh"),
    pty_spawn: ptySpawn,
    pty_write: ({ id, data }) => (term(id).write(data), null),
    pty_resize: ({ id, cols, rows }) => (term(id).resize(cols, rows), null),
    pty_kill: ({ id }) => {
      // An interactive shell ignores SIGTERM.
      ptys.get(id)?.kill("SIGKILL");
      ptys.delete(id);
      return null;
    },
    list_dir: ({ path: p }) => listDir(p),
    read_text: ({ path: p }) => readText(p),
    write_text: ({ path: p, content }) => writeText(p, content),
    list_sessions: ({ cwd }) => listSessions(cwd),
    list_projects: listProjects,
    stat_paths: ({ paths }) => statPaths(paths),
    trash_path: ({ path: p }) => trashPath(p),
    copy_dir: ({ from, to }) => copyDir(from, to),
    "plugin:path|resolve_directory": ({ directory, path: sub }) => resolveDirectory(directory, sub),
    "plugin:path|join": ({ paths }) => path.join(...paths),
    "plugin:path|resolve": ({ paths }) => path.resolve(...paths),
    "plugin:path|normalize": ({ path: p }) => path.normalize(p),
    "plugin:path|basename": ({ path: p, ext }) => path.basename(p, ext ?? undefined),
    "plugin:path|dirname": ({ path: p }) => path.dirname(p),
    "plugin:path|extname": ({ path: p }) => extname(p),
    "plugin:path|is_absolute": ({ path: p }) => path.isAbsolute(p),
    "plugin:window|set_title": ({ value }) => ignored("set_title", value),
    "plugin:window|start_dragging": (a, cmd) => ignored(cmd, a),
    "plugin:opener|open_url": (a, cmd) => ignored(cmd, a),
    "plugin:opener|open_path": (a, cmd) => ignored(cmd, a),
    "plugin:opener|reveal_item_in_dir": (a, cmd) => ignored(cmd, a),
    "plugin:dialog|open": (a, cmd) => ignored(cmd, a),
    "plugin:dialog|save": (a, cmd) => ignored(cmd, a),
    "plugin:dialog|message": (a, cmd) => ignored(cmd, a),
  };

  const server = Bun.serve({
    port,
    async fetch(req, srv) {
      const { pathname } = new URL(req.url);
      if (pathname === "/ws") return srv.upgrade(req) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
      if (pathname !== "/") return new Response("Not found", { status: 404 });
      try {
        const upstream = await fetch(VITE);
        return new Response(inject(await upstream.text()), {
          status: upstream.status,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      } catch (e) {
        return new Response(`Vite dev server at ${VITE} is not reachable (${e instanceof Error ? e.message : e}). Start it with \`npx vite\`.`, {
          status: 502,
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
    },
    websocket: {
      open(ws) {
        ws.subscribe("events");
      },
      async message(ws, raw) {
        // Unchecked: the page is our own injected client speaking the Tauri IPC argument names.
        const { id, cmd, args } = JSON.parse(String(raw)) as { id: number; cmd: string; args?: Args };
        const handler = commands[cmd];
        try {
          if (!handler) throw `unknown command ${cmd}`;
          ws.send(JSON.stringify({ id, ok: true, result: (await handler(args ?? ({} as Args), cmd)) ?? null }));
        } catch (e) {
          if (!handler) log(`unknown command ${cmd}`, JSON.stringify(args));
          ws.send(JSON.stringify({ id, ok: false, error: e instanceof Error ? e.message : String(e) }));
        }
      },
    },
  });

  const url = `http://localhost:${server.port}/`;
  log("serving", url);
  return {
    url,
    stop() {
      for (const child of [...omps.values(), ...stopping]) killGroup(child);
      omps.clear();
      for (const proc of ptys.values()) proc.kill("SIGKILL");
      ptys.clear();
      server.stop(true);
      log("stopped");
    },
  };
}
