#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod files;
mod omp;
mod pty;

fn main() {
    #[cfg(unix)]
    inherit_login_path();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(omp::Omp::default())
        .manage(pty::Ptys::default())
        .invoke_handler(tauri::generate_handler![
            omp::omp_start,
            omp::omp_send,
            omp::omp_stop,
            pty::pty_shell,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            files::list_dir,
            files::read_text,
            files::write_text,
            files::list_sessions,
            files::list_projects,
            files::stat_paths,
            files::trash_path,
            files::copy_dir,
            cli::omp_cli,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run OMP Desktop");
}

/// Apps opened from Finder or a Linux launcher get a bare PATH. omp, and every tool the agent
/// runs, need the PATH the user's login shell builds.
#[cfg(unix)]
fn inherit_login_path() {
    const MARK: &str = "__OMP_PATH__";
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
    let Ok(out) = std::process::Command::new(shell)
        .args(["-ilc", &format!("printf '{MARK}%s{MARK}' \"$PATH\"")])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
    else {
        return;
    };
    let text = String::from_utf8_lossy(&out.stdout);
    if let Some(path) = text.split(MARK).nth(1).filter(|p| !p.is_empty()) {
        std::env::set_var("PATH", path);
    }
}
