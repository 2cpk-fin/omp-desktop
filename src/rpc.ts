// Client side of `omp --mode rpc-ui`: the Rust side relays frames, this side
// correlates command responses by id and hands every other frame to `onFrame`.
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

type Relayed<T> = { generation: number; frame: T };
type Waiter<T> = { resolve(value: T): void; reject(e: Error): void };

export class RpcError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export class Omp {
  private generation = 0;
  private seq = 0;
  private pending = new Map<string, Waiter<unknown>>();
  private ready?: Waiter<RawFrame>;
  readonly stderr: string[] = [];
  onFrame: (f: OmpFrame) => void = () => {};
  onExit: () => void = () => {};

  private listening = Promise.all([
    listen<Relayed<RawFrame>>("omp-frame", ({ payload }) => {
      if (this.accept(payload.generation)) this.dispatch(payload.frame);
    }),
    listen<Relayed<string>>("omp-stderr", ({ payload }) => {
      if (!this.accept(payload.generation)) return;
      this.stderr.push(payload.frame);
      if (this.stderr.length > 200) this.stderr.shift();
    }),
    listen<number>("omp-exit", ({ payload }) => {
      if (payload !== this.generation) return;
      this.failAll(new RpcError("omp exited"));
      this.onExit();
    }),
  ]);

  // Generations only grow, so a newer one means the process omp_start is still returning.
  private accept(generation: number) {
    if (generation < this.generation) return false;
    this.generation = generation;
    return true;
  }

  private failAll(error: Error) {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
    this.ready?.reject(error);
    this.ready = undefined;
  }

  async start(cwd: string, args: string[] = []) {
    await this.listening;
    this.failAll(new RpcError("omp restarted"));
    this.stderr.length = 0;
    const ready = Promise.withResolvers<RawFrame>();
    this.ready = ready;
    this.accept(await invoke<number>("omp_start", { cwd, args }));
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
    return invoke("omp_stop");
  }

  send(frame: Command) {
    return invoke<void>("omp_send", { line: JSON.stringify(frame) });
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
