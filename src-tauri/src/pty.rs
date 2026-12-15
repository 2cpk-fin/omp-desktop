//! Login-shell terminals for the bottom panel, one PTY per tab.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::thread;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct Ptys {
    terms: Mutex<HashMap<u32, Term>>,
    next: AtomicU32,
}

#[derive(Clone, Serialize)]
struct Data {
    id: u32,
    data: String,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }
}

fn shell() -> String {
    if cfg!(windows) {
        return "powershell.exe".into();
    }
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
}

/// Name of the shell new terminals run, for tab labels.
#[tauri::command]
pub fn pty_shell() -> String {
    let shell = shell();
    shell.rsplit(['/', '\\']).next().unwrap_or(&shell).to_owned()
}

#[tauri::command]
pub fn pty_spawn(app: AppHandle, state: State<Ptys>, cwd: String, cols: u16, rows: u16) -> Result<u32, String> {
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(shell());
    if cfg!(unix) {
        cmd.arg("-l");
    }
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = state.next.fetch_add(1, Ordering::Relaxed) + 1;

    thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        // Bytes of a UTF-8 character split across two reads wait here for the rest.
        let mut carry: Vec<u8> = Vec::new();
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            carry.extend_from_slice(&buf[..n]);
            let used = match std::str::from_utf8(&carry) {
                Ok(_) => carry.len(),
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                Err(_) => carry.len(),
            };
            let data = String::from_utf8_lossy(&carry[..used]).into_owned();
            carry.drain(..used);
            if !data.is_empty() {
                let _ = app.emit("pty-data", Data { id, data });
            }
        }
        let _ = app.emit("pty-exit", id);
    });

    state.terms.lock().unwrap().insert(id, Term { master: pair.master, writer, child });
    Ok(id)
}

// Off the main thread: a full PTY buffer blocks the write, which would freeze the window.
#[tauri::command(async)]
pub fn pty_write(state: State<Ptys>, id: u32, data: String) -> Result<(), String> {
    let mut terms = state.terms.lock().unwrap();
    let term = terms.get_mut(&id).ok_or("terminal is closed")?;
    term.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(state: State<Ptys>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let terms = state.terms.lock().unwrap();
    let term = terms.get(&id).ok_or("terminal is closed")?;
    term.master.resize(size(cols, rows)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_kill(state: State<Ptys>, id: u32) {
    if let Some(mut term) = state.terms.lock().unwrap().remove(&id) {
        let _ = term.child.kill();
    }
}
