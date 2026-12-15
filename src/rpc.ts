// Client side of `omp --mode rpc-ui`: the Rust side relays the frames of every omp
// process, each `Omp` here owns one process, correlates its command responses by id
// and hands every other frame to `onFrame`.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { OmpFrame } from "./types";

export type Command = { type: string; [field: string]: unknown };

type RawFrame = {
  type: string;
  id?: string;
  success?: boolean;
  data?: unknown;
  error?: string;
  code?: string;
  supportedProtocolVersions?: number[];
};

type Relayed<T> = { id: number; frame: T };
type Waiter<T> = { resolve(value: T): void; reject(e: Error): void };

export class RpcError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export class Omp {
  private static running = new Map<number, Omp>();
  // Starts from the clock so a reloaded webview never reuses the id of a process that is still shutting down.
  private static lastId = Date.now();
  private static listening = Promise.all([
    listen<Relayed<RawFrame>>("omp-frame", ({ payload }) => Omp.running.get(payload.id)?.dispatch(payload.frame)),
    listen<Relayed<string>>("omp-stderr", ({ payload }) => {
      const stderr = Omp.running.get(payload.id)?.stderr;
      if (stderr && stderr.push(payload.frame) > 200) stderr.shift();
    }),
    listen<number>("omp-exit", ({ payload }) => {
      const omp = Omp.running.get(payload);
      if (!omp) return;
      omp.forget();
      omp.failAll(new RpcError("omp exited"));
      omp.onExit();
    }),
    // Processes started before a webview reload have no client left.
    invoke("omp_stop", { id: null }),
  ]);

  /** The id of this client's process; 0 while it has none. */
  private id = 0;
  private seq = 0;
  private pending = new Map<string, Waiter<unknown>>();
  private ready?: Waiter<RawFrame>;
  readonly stderr: string[] = [];
  onFrame: (f: OmpFrame) => void = () => {};
  onExit: () => void = () => {};

  private forget() {
    Omp.running.delete(this.id);
    this.id = 0;
  }

  private failAll(error: Error) {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
    this.ready?.reject(error);
    this.ready = undefined;
  }

  /** Starts the process, replacing the one this client had. */
  async start(cwd: string, args: string[] = []) {
    await Omp.listening;
    this.stop();
    this.stderr.length = 0;
    const ready = Promise.withResolvers<RawFrame>();
    this.ready = ready;
    // Registered before the process exists, so its first frame already finds this client.
    const id = (this.id = ++Omp.lastId);
    Omp.running.set(id, this);
    await invoke("omp_start", { id, cwd, args });
    const frame = await ready.promise;
    if (frame.supportedProtocolVersions?.includes(2)) {
      await this.call({ type: "negotiate_protocol", protocolVersion: 2 });
    }
    await this.call({ type: "set_event_filter", events: null, messageUpdates: "delta" });
    await this.call({ type: "set_ask_dialog", enabled: true }).catch(() => {});
    await this.call({ type: "set_subagent_subscription", level: "progress" }).catch(() => {});
  }

  stop() {
    this.failAll(new RpcError("omp stopped"));
    if (!this.id) return;
    void invoke("omp_stop", { id: this.id });
    this.forget();
  }

  send(frame: Command) {
    return invoke<void>("omp_send", { id: this.id, line: JSON.stringify(frame) });
  }

  /** Sends a command and resolves with its response `data`; `T` is the documented payload. */
  call<T = unknown>(command: Command): Promise<T> {
    const id = `d${++this.seq}`;
    const waiter = Promise.withResolvers<T>();
    this.pending.set(id, waiter as Waiter<unknown>);
    this.send({ ...command, id }).catch((e) => {
      this.pending.delete(id);
      waiter.reject(new RpcError(String(e)));
    });
    return waiter.promise;
  }

  private dispatch(frame: RawFrame) {
    if (frame.type === "ready") {
      this.ready?.resolve(frame);
      this.ready = undefined;
      return;
    }
    const waiter = frame.type === "response" && frame.id ? this.pending.get(frame.id) : undefined;
    if (!waiter) {
      // omp writes these against its own wire schema; the store reads only the fields types.ts declares.
      this.onFrame(frame as unknown as OmpFrame);
      return;
    }
    this.pending.delete(frame.id!);
    if (frame.success) waiter.resolve(frame.data);
    else waiter.reject(new RpcError(frame.error ?? "command failed", frame.code));
  }
}
