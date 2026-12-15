//! Runs one `omp --mode rpc-ui` child process per open session and relays their
//! JSONL frames. The webview speaks the protocol itself (ids, commands, events);
//! this side only owns the processes, reassembles protocol-v2 `rpc_chunk`
//! sequences and tags every frame with the id the webview gave the process that
//! wrote it.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

/// Reassembly cap the server advertises as `maxReassembledFrameBytes`.
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

#[derive(Default)]
pub struct Omp(Mutex<HashMap<u64, Proc>>);

pub struct Proc {
    child: Child,
    stdin: ChildStdin,
}

impl Proc {
    /// Closing stdin is the protocol's graceful shutdown; kill the process group
    /// only if it is still alive after 3 s.
    fn stop(self) {
        let Proc { mut child, stdin } = self;
        drop(stdin);
        thread::spawn(move || {
            for _ in 0..30 {
                if matches!(child.try_wait(), Ok(Some(_))) {
                    return;
                }
                thread::sleep(Duration::from_millis(100));
            }
            #[cfg(unix)]
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.kill();
            let _ = child.wait();
        });
    }
}

#[derive(Clone, Serialize)]
struct Frame<T: Serialize> {
    id: u64,
    frame: T,
}

/// Starts a process under `id`, which the webview picks so it can route frames
/// that arrive before this command returns.
#[tauri::command]
pub fn omp_start(
    app: AppHandle,
    state: State<Omp>,
    id: u64,
    cwd: String,
    args: Vec<String>,
) -> Result<(), String> {
    // Held until the process is stored, so its reader cannot drop the entry first.
    let mut procs = state.0.lock().unwrap();
    // A missing folder makes spawn fail with the same ENOENT as a missing binary.
    if !std::path::Path::new(&cwd).is_dir() {
        return Err(format!("{cwd} no longer exists. Open another folder."));
    }
    let bin = std::env::var("OMP_BIN").unwrap_or_else(|_| "omp".into());
    let mut cmd = Command::new(&bin);
    cmd.args(["--mode", "rpc-ui"])
        .args(&args)
        .current_dir(&cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flash
    }
    let mut child = cmd.spawn().map_err(|e| format!("cannot start `{bin}`: {e}"))?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    let stdin = child.stdin.take().expect("piped stdin");

    let out_app = app.clone();
    thread::spawn(move || read_frames(out_app, id, stdout));
    thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let _ = app.emit("omp-stderr", Frame { id, frame: line });
        }
    });
    if let Some(old) = procs.insert(id, Proc { child, stdin }) {
        old.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn omp_send(state: State<Omp>, id: u64, line: String) -> Result<(), String> {
    let mut procs = state.0.lock().unwrap();
    let proc = procs.get_mut(&id).ok_or("omp is not running")?;
    proc.stdin
        .write_all(line.as_bytes())
        .and_then(|_| proc.stdin.write_all(b"\n"))
        .and_then(|_| proc.stdin.flush())
        .map_err(|e| format!("write to omp failed: {e}"))
}

/// Stops one process, or every process when `id` is missing.
#[tauri::command]
pub fn omp_stop(state: State<Omp>, id: Option<u64>) {
    let mut procs = state.0.lock().unwrap();
    match id {
        Some(id) => procs.remove(&id).into_iter().for_each(Proc::stop),
        None => procs.drain().for_each(|(_, proc)| proc.stop()),
    }
}

fn read_frames(app: AppHandle, id: u64, stdout: ChildStdout) {
    let mut pending: Option<Chunks> = None;
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        if line.is_empty() {
            continue;
        }
        let parsed = serde_json::from_str::<Value>(&line)
            .map_err(|e| format!("invalid frame from omp: {e}"))
            .and_then(|frame| {
                if frame["type"] == "rpc_chunk" {
                    reassemble(&mut pending, &frame)
                } else {
                    Ok(Some(frame))
                }
            });
        match parsed {
            Ok(Some(frame)) => {
                let _ = app.emit("omp-frame", Frame { id, frame });
            }
            Ok(None) => {}
            Err(error) => {
                pending = None;
                let _ = app.emit("omp-stderr", Frame { id, frame: error });
            }
        }
    }
    // The process closed its output: drop its entry so the child gets reaped.
    if let Some(proc) = app.state::<Omp>().0.lock().unwrap().remove(&id) {
        proc.stop();
    }
    let _ = app.emit("omp-exit", id);
}

struct Chunks {
    id: String,
    count: u64,
    byte_length: usize,
    next: u64,
    buf: Vec<u8>,
}

/// Collects one uninterrupted `rpc_chunk` sequence; returns the decoded object
/// once the last chunk arrives.
fn reassemble(pending: &mut Option<Chunks>, frame: &Value) -> Result<Option<Value>, String> {
    let id = frame["chunkId"].as_str().ok_or("rpc_chunk without chunkId")?;
    let index = frame["index"].as_u64().ok_or("rpc_chunk without index")?;
    let count = frame["count"].as_u64().ok_or("rpc_chunk without count")?;
    let byte_length = frame["byteLength"].as_u64().ok_or("rpc_chunk without byteLength")? as usize;
    let data = base64::engine::general_purpose::STANDARD
        .decode(frame["data"].as_str().ok_or("rpc_chunk without data")?)
        .map_err(|e| format!("rpc_chunk data is not base64: {e}"))?;
    if byte_length > MAX_FRAME_BYTES {
        return Err(format!("rpc_chunk sequence of {byte_length} bytes exceeds the limit"));
    }
    if index == 0 {
        if pending.is_some() {
            return Err("rpc_chunk sequence interrupted by a new one".into());
        }
        *pending = Some(Chunks { id: id.into(), count, byte_length, next: 0, buf: Vec::with_capacity(byte_length) });
    }
    let chunks = pending.as_mut().ok_or("rpc_chunk sequence without its first chunk")?;
    if chunks.id != id || chunks.next != index || chunks.count != count {
        return Err("interleaved or out-of-order rpc_chunk sequence".into());
    }
    chunks.buf.extend_from_slice(&data);
    chunks.next += 1;
    if chunks.buf.len() > chunks.byte_length {
        return Err("rpc_chunk sequence longer than its byteLength".into());
    }
    if chunks.next < chunks.count {
        return Ok(None);
    }
    let chunks = pending.take().expect("checked above");
    if chunks.buf.len() != chunks.byte_length {
        return Err("rpc_chunk sequence shorter than its byteLength".into());
    }
    let text = String::from_utf8(chunks.buf).map_err(|_| "rpc_chunk sequence is not UTF-8")?;
    serde_json::from_str(&text).map(Some).map_err(|e| format!("rpc_chunk payload is not JSON: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chunk(id: &str, index: u64, count: u64, total: usize, part: &[u8]) -> Value {
        let data = base64::engine::general_purpose::STANDARD.encode(part);
        json!({ "type": "rpc_chunk", "chunkId": id, "index": index, "count": count, "byteLength": total, "data": data })
    }

    #[test]
    fn reassembles_split_frame() {
        let body = br#"{"type":"response","success":true}"#;
        let (a, b) = body.split_at(10);
        let mut pending = None;
        assert_eq!(reassemble(&mut pending, &chunk("c", 0, 2, body.len(), a)).unwrap(), None);
        let full = reassemble(&mut pending, &chunk("c", 1, 2, body.len(), b)).unwrap().unwrap();
        assert_eq!(full["type"], "response");
        assert!(pending.is_none());
    }

    #[test]
    fn rejects_interleaved_sequences() {
        let mut pending = None;
        reassemble(&mut pending, &chunk("a", 0, 2, 4, b"ab")).unwrap();
        assert!(reassemble(&mut pending, &chunk("b", 1, 2, 4, b"cd")).is_err());
        assert!(reassemble(&mut pending, &chunk("a", 0, 2, 4, b"ab")).is_err());
    }

    #[test]
    fn rejects_length_mismatch() {
        let mut pending = None;
        assert!(reassemble(&mut pending, &chunk("a", 0, 1, 5, b"{}")).is_err());
    }
}
