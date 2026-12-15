//! Runs read-only and config `omp` subcommands for the settings page.

use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

const TIMEOUT: Duration = Duration::from_secs(60);
const EXIT_GRACE: Duration = Duration::from_millis(300);
/// Subcommands the page may run; anything else could start an agent run.
const ALLOWED: [&str; 6] = ["config", "skill", "render-system", "plugin", "usage", "--version"];

#[derive(Serialize, Debug)]
pub struct CliOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

#[tauri::command(async)]
pub fn omp_cli(args: Vec<String>, cwd: Option<String>) -> Result<CliOutput, String> {
    check_args(&args)?;
    let cwd = match cwd {
        Some(c) => c,
        None => crate::files::home()?,
    };
    let mut cmd = Command::new("omp");
    cmd.args(&args).current_dir(&cwd).env("NO_COLOR", "1").env("FORCE_COLOR", "0");
    run(cmd, TIMEOUT).map_err(|e| e.unwrap_or_else(|| format!("omp {} timed out after 60 s", args.join(" "))))
}

/// Runs `cmd` with null stdin and collects its output. `Err(None)` means it was killed at `timeout`.
fn run(mut cmd: Command, timeout: Duration) -> Result<CliOutput, Option<String>> {
    let start = Instant::now();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flash
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| Some(format!("could not start omp: {e}")))?;
    // Drain both pipes at once (output can exceed the pipe buffer) into shared buffers, so a
    // grandchild that inherits the pipes (omp's MCP daemon) cannot keep us waiting for EOF.
    let drain = |mut r: Box<dyn Read + Send>| {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&buf);
        let handle = thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            while let Ok(n @ 1..) = r.read(&mut chunk) {
                sink.lock().unwrap().extend_from_slice(&chunk[..n]);
            }
        });
        (buf, handle)
    };
    let (out, out_reader) = drain(Box::new(child.stdout.take().expect("piped stdout")));
    let (err, err_reader) = drain(Box::new(child.stderr.take().expect("piped stderr")));
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| Some(e.to_string()))? {
            break status;
        }
        if start.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(None);
        }
        thread::sleep(Duration::from_millis(20));
    };
    // Grace period for the readers to reach EOF, still within the overall timeout.
    let grace_end = (Instant::now() + EXIT_GRACE).min(start + timeout);
    while !(out_reader.is_finished() && err_reader.is_finished()) && Instant::now() < grace_end {
        thread::sleep(Duration::from_millis(10));
    }
    let text = |b: &Mutex<Vec<u8>>| String::from_utf8_lossy(&b.lock().unwrap()).into_owned();
    Ok(CliOutput { code: status.code().unwrap_or(-1), stdout: text(&out), stderr: text(&err) })
}

fn check_args(args: &[String]) -> Result<(), String> {
    match args.first() {
        Some(first) if ALLOWED.contains(&first.as_str()) => Ok(()),
        Some(first) => Err(format!("omp {first} is not allowed from the settings page")),
        None => Err("omp needs a subcommand".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unlisted_or_missing_subcommand() {
        assert!(omp_cli(vec!["hello".into()], None).unwrap_err().contains("not allowed"));
        assert!(omp_cli(vec!["-p".into(), "config".into()], None).is_err());
        assert!(omp_cli(vec![], None).is_err());
        assert!(check_args(&["config".into(), "list".into()]).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn background_grandchild_does_not_hold_the_call() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 30 & echo hi; echo err >&2; exit 3"]);
        let start = Instant::now();
        let out = run(cmd, TIMEOUT).unwrap();
        assert!(start.elapsed() < Duration::from_secs(5), "took {:?}", start.elapsed());
        assert_eq!((out.code, out.stdout.as_str(), out.stderr.as_str()), (3, "hi\n", "err\n"));
    }

    #[cfg(unix)]
    #[test]
    fn timeout_kills_the_child() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "exec sleep 30"]);
        let start = Instant::now();
        assert_eq!(run(cmd, Duration::from_millis(200)).unwrap_err(), None);
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
