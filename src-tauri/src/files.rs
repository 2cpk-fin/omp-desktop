//! File tree, quick editor and session list backing the sidebar.

use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use serde_json::Value;

/// The quick editor is for docs and config, not data dumps.
const MAX_EDIT_BYTES: u64 = 2 * 1024 * 1024;
const SESSION_LIMIT: usize = 60;

/// The user's home folder: `HOME`, or `USERPROFILE` on Windows.
pub fn home() -> Result<String, String> {
    std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).map_err(|_| "the home folder is not set".into())
}

/// Paths reach the webview with `/` separators on every platform; Windows accepts them back.
fn shown(path: &Path) -> String {
    let s = path.to_string_lossy();
    if cfg!(windows) { s.replace('\\', "/") } else { s.into_owned() }
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    dir: bool,
}

#[tauri::command]
pub fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    let mut entries: Vec<Entry> = fs::read_dir(&path)
        .map_err(|e| format!("{path}: {e}"))?
        .filter_map(Result::ok)
        .filter(|e| !matches!(e.file_name().to_str(), Some(".git" | ".DS_Store")))
        .map(|e| {
            let path = e.path();
            Entry { name: e.file_name().to_string_lossy().into_owned(), dir: path.is_dir(), path: shown(&path) }
        })
        .collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

#[tauri::command]
pub fn read_text(path: String) -> Result<String, String> {
    let size = fs::metadata(&path).map_err(|e| format!("{path}: {e}"))?.len();
    if size > MAX_EDIT_BYTES {
        return Err(format!("{path} is {size} bytes; the quick editor opens files up to 2 MB"));
    }
    let bytes = fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    String::from_utf8(bytes).map_err(|_| format!("{path} is not a UTF-8 text file"))
}

#[tauri::command]
pub fn write_text(path: String, content: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    fs::write(&path, content).map_err(|e| format!("{path}: {e}"))
}

#[derive(Serialize)]
pub struct SessionInfo {
    path: String,
    id: String,
    title: String,
    modified: u64,
}

/// Sessions omp saved for `cwd`, newest first.
#[tauri::command]
pub fn list_sessions(cwd: String) -> Result<Vec<SessionInfo>, String> {
    let home = home()?;
    // Windows canonical paths carry a `\\?\` prefix that never matches home.
    let real = if cfg!(windows) { PathBuf::from(&cwd) } else { fs::canonicalize(&cwd).unwrap_or_else(|_| PathBuf::from(&cwd)) };
    let dir = sessions_dir(Path::new(&home), &real);
    let Ok(read) = fs::read_dir(&dir) else { return Ok(Vec::new()) };
    let mut files: Vec<(u64, PathBuf)> = read
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
        .map(|p| (modified_ms(&p), p))
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(files.into_iter().take(SESSION_LIMIT).filter_map(|(modified, path)| session_info(&path, modified)).collect())
}

#[derive(Serialize)]
pub struct ProjectInfo {
    path: String,
    name: String,
    sessions: usize,
    modified: u64,
}

/// Every folder omp has saved sessions for, newest first.
#[tauri::command]
pub fn list_projects() -> Result<Vec<ProjectInfo>, String> {
    Ok(projects_in(&Path::new(&home()?).join(".omp/agent/sessions")))
}

/// Bucket names are a lossy encoding of the folder, so the real cwd comes from the newest session header.
fn projects_in(root: &Path) -> Vec<ProjectInfo> {
    let Ok(buckets) = fs::read_dir(root) else { return Vec::new() };
    let mut projects: Vec<ProjectInfo> = Vec::new();
    for bucket in buckets.filter_map(Result::ok) {
        let Ok(files) = fs::read_dir(bucket.path()) else { continue };
        let mut count = 0;
        let mut newest: Option<(u64, PathBuf)> = None;
        for path in files.filter_map(Result::ok).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")) {
            count += 1;
            let modified = modified_ms(&path);
            if newest.as_ref().is_none_or(|(m, _)| modified > *m) {
                newest = Some((modified, path));
            }
        }
        let Some((modified, newest)) = newest else { continue };
        let Some(cwd) = session_cwd(&newest).filter(|c| Path::new(c).is_dir()).map(|c| shown(Path::new(&c))) else { continue };
        // Two buckets can decode to the same folder; merge them.
        if let Some(p) = projects.iter_mut().find(|p| p.path == cwd) {
            p.sessions += count;
            p.modified = p.modified.max(modified);
            continue;
        }
        let name = Path::new(&cwd).file_name().map_or_else(|| cwd.clone(), |n| n.to_string_lossy().into_owned());
        projects.push(ProjectInfo { path: cwd, name, sessions: count, modified });
    }
    projects.sort_by(|a, b| b.modified.cmp(&a.modified));
    projects
}

#[derive(Serialize)]
pub struct PathStat {
    path: String,
    exists: bool,
    dir: bool,
    size: u64,
    modified: u64,
}

/// One stat per input, in order; missing paths report `exists: false`.
#[tauri::command]
pub fn stat_paths(paths: Vec<String>) -> Vec<PathStat> {
    paths
        .into_iter()
        .map(|path| match fs::metadata(&path) {
            Ok(m) => {
                let modified = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
                PathStat { dir: m.is_dir(), size: m.len(), modified, exists: true, path }
            }
            Err(_) => PathStat { path, exists: false, dir: false, size: 0, modified: 0 },
        })
        .collect()
}

#[tauri::command]
pub fn trash_path(path: String) -> Result<(), String> {
    let target = trash_guard(Path::new(&path), Path::new(&home()?))?;
    trash::delete(&target).map_err(|e| format!("{path}: could not move to Trash: {e}"))
}

/// Only files at least 2 levels and folders at least 4 levels inside home may be trashed,
/// so `~/.omp/agent/skills/x` passes and `~/.omp` or `~/.omp/agent/skills` does not.
fn trash_guard(path: &Path, home: &Path) -> Result<PathBuf, String> {
    let shown = path.display();
    if !path.is_absolute() {
        return Err(format!("{shown} is not an absolute path"));
    }
    // symlink_metadata: a link is trashed as itself, never its target.
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{shown} does not exist: {e}"))?;
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(format!("{shown} does not name a file or folder"));
    };
    let parent = fs::canonicalize(parent).map_err(|e| format!("{shown}: cannot resolve its folder: {e}"))?;
    let home = fs::canonicalize(home).map_err(|e| format!("cannot resolve the home folder: {e}"))?;
    let resolved = parent.join(name);
    let depth = resolved.strip_prefix(&home).map_err(|_| format!("{shown} is outside the home folder"))?.components().count();
    let (min, kind) = if meta.is_dir() { (4, "folder") } else { (2, "file") };
    if depth < min {
        return Err(format!("{shown} is a {kind} only {depth} level(s) inside the home folder; at least {min} are required"));
    }
    Ok(resolved)
}

/// Copies a folder tree to a new place inside the home folder, following symlinks. Fails when `to` exists.
#[tauri::command]
pub fn copy_dir(from: String, to: String) -> Result<(), String> {
    copy_dir_in(Path::new(&from), Path::new(&to), Path::new(&home()?))
}

fn copy_dir_in(from: &Path, to: &Path, home: &Path) -> Result<(), String> {
    if !to.is_absolute() || to.components().any(|c| c == std::path::Component::ParentDir) {
        return Err(format!("{} is not an absolute path without ..", to.display()));
    }
    if fs::symlink_metadata(to).is_ok() {
        return Err(format!("{} already exists", to.display()));
    }
    let src = fs::canonicalize(from).map_err(|e| format!("{}: {e}", from.display()))?;
    if !src.is_dir() {
        return Err(format!("{} is not a folder", from.display()));
    }
    // `to` does not exist yet, so resolve its nearest existing ancestor.
    let mut base = to.parent();
    while let Some(p) = base.filter(|p| !p.exists()) {
        base = p.parent();
    }
    let base = fs::canonicalize(base.ok_or_else(|| format!("{} has no existing parent", to.display()))?).map_err(|e| e.to_string())?;
    let home = fs::canonicalize(home).map_err(|e| format!("cannot resolve the home folder: {e}"))?;
    if !base.starts_with(&home) {
        return Err(format!("{} is outside the home folder", to.display()));
    }
    if base.starts_with(&src) {
        return Err(format!("{} is inside {}", to.display(), from.display()));
    }
    let result = copy_tree(&src, to, 0);
    if result.is_err() {
        // Leave nothing half-copied behind; `to` did not exist before.
        let _ = fs::remove_dir_all(to);
    }
    result
}

fn copy_tree(from: &Path, to: &Path, depth: usize) -> Result<(), String> {
    // A symlink that points back up the tree would recurse forever.
    if depth > 32 {
        return Err(format!("{} is nested too deeply (a symlink loop?)", from.display()));
    }
    fs::create_dir_all(to).map_err(|e| format!("{}: {e}", to.display()))?;
    for entry in fs::read_dir(from).map_err(|e| format!("{}: {e}", from.display()))? {
        let entry = entry.map_err(|e| format!("{}: {e}", from.display()))?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        // fs::metadata follows symlinks.
        let meta = fs::metadata(&src).map_err(|e| format!("{}: {e}", src.display()))?;
        if meta.is_dir() {
            copy_tree(&src, &dst, depth + 1)?;
        } else {
            fs::copy(&src, &dst).map_err(|e| format!("{}: {e}", src.display()))?;
        }
    }
    Ok(())
}

fn modified_ms(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

/// The `cwd` of the session header, which sits within the first few lines.
fn session_cwd(path: &Path) -> Option<String> {
    let reader = BufReader::new(fs::File::open(path).ok()?);
    reader.lines().map_while(Result::ok).take(5).find_map(|line| {
        let entry: Value = serde_json::from_str(&line).ok()?;
        (entry["type"] == "session").then(|| entry["cwd"].as_str().map(str::to_owned)).flatten()
    })
}

/// omp's bucket for a cwd: `-<relative>` under home, `--<absolute>--` elsewhere.
fn sessions_dir(home: &Path, cwd: &Path) -> PathBuf {
    let bucket = match cwd.strip_prefix(home) {
        Ok(rel) => format!("-{}", rel.to_string_lossy().replace(['/', '\\', ':'], "-")),
        Err(_) => format!("--{}--", cwd.to_string_lossy().trim_start_matches(['/', '\\']).replace(['/', '\\', ':'], "-")),
    };
    home.join(".omp/agent/sessions").join(bucket)
}

/// Title from the title slot, else the first user prompt; skips sessions with neither.
fn session_info(path: &Path, modified: u64) -> Option<SessionInfo> {
    let reader = BufReader::new(fs::File::open(path).ok()?);
    let (mut id, mut title) = (None, None);
    for line in reader.lines().map_while(Result::ok).take(400) {
        let Ok(entry) = serde_json::from_str::<Value>(&line) else { continue };
        match entry["type"].as_str() {
            // New sessions reserve an empty fixed-width title slot.
            Some("title") => title = entry["title"].as_str().filter(|t| !t.trim().is_empty()).map(str::to_owned),
            Some("session") => id = entry["id"].as_str().map(str::to_owned),
            Some("message") if title.is_none() && entry["message"]["role"] == "user" => {
                title = first_text(&entry["message"]["content"]);
            }
            _ => {}
        }
        if id.is_some() && title.is_some() {
            break;
        }
    }
    Some(SessionInfo { path: shown(path), id: id?, title: title?, modified })
}

fn first_text(content: &Value) -> Option<String> {
    let text = match content {
        Value::String(s) => s.as_str(),
        Value::Array(blocks) => blocks.iter().find_map(|b| b["text"].as_str())?,
        _ => return None,
    };
    let line = text.lines().find(|l| !l.trim().is_empty())?.trim();
    Some(line.chars().take(120).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trash_guard_limits() {
        let home = std::env::temp_dir().join(format!("omp-desktop-home-{}", std::process::id()));
        let skills = home.join(".omp/agent/skills");
        fs::create_dir_all(skills.join("x")).unwrap();
        fs::write(home.join(".omp/a.md"), "").unwrap();
        fs::write(home.join("top.md"), "").unwrap();
        let outside = std::env::temp_dir().join(format!("omp-desktop-outside-{}.md", std::process::id()));
        fs::write(&outside, "").unwrap();
        let guard = |p: &Path| trash_guard(p, &home);
        let ok_dir = guard(&skills.join("x"));
        let ok_file = guard(&home.join(".omp/a.md"));
        let results = [
            guard(&home),
            guard(&home.join(".omp")),
            guard(&skills),
            guard(&home.join("top.md")),
            guard(&outside),
            guard(&skills.join("x/../../../../../").join(outside.file_name().unwrap())),
            guard(Path::new("relative/a.md")),
            guard(&skills.join("missing")),
        ];
        fs::remove_dir_all(&home).unwrap();
        fs::remove_file(&outside).unwrap();
        assert!(ok_dir.unwrap().ends_with(".omp/agent/skills/x"));
        assert!(ok_file.unwrap().ends_with(".omp/a.md"));
        for (i, r) in results.iter().enumerate() {
            assert!(r.is_err(), "case {i} should be rejected: {r:?}");
        }
    }

    #[test]
    fn copy_dir_follows_links_and_guards() {
        let root = std::env::temp_dir().join(format!("omp-desktop-copy-{}", std::process::id()));
        let home = root.join("home");
        let src = root.join("src");
        fs::create_dir_all(src.join("refs")).unwrap();
        fs::create_dir_all(&home).unwrap();
        fs::write(src.join("SKILL.md"), "skill").unwrap();
        fs::write(src.join("refs/a.md"), "a").unwrap();
        fs::write(root.join("linked.md"), "linked").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("linked.md"), src.join("link.md")).unwrap();
        let dest = home.join(".omp/agent/skills/x");
        let first = copy_dir_in(&src, &dest, &home);
        let again = copy_dir_in(&src, &dest, &home);
        let outside = copy_dir_in(&src, &root.join("out"), &home);
        let missing = copy_dir_in(&root.join("nope"), &home.join("y"), &home);
        let dotdot = copy_dir_in(&src, &home.join("a/../../out2"), &home);
        let read = |p: &str| fs::read_to_string(dest.join(p)).ok();
        let copied = (read("SKILL.md"), read("refs/a.md"), read("link.md"), fs::symlink_metadata(dest.join("link.md")).map(|m| m.is_symlink()).ok());
        let out_exists = root.join("out").exists();
        fs::remove_dir_all(&root).unwrap();
        first.unwrap();
        assert_eq!(copied.0.as_deref(), Some("skill"));
        assert_eq!(copied.1.as_deref(), Some("a"));
        #[cfg(unix)]
        assert_eq!((copied.2.as_deref(), copied.3), (Some("linked"), Some(false)));
        assert!(again.unwrap_err().contains("already exists"));
        assert!(outside.unwrap_err().contains("outside the home folder"));
        assert!(!out_exists);
        assert!(missing.is_err());
        assert!(dotdot.is_err());
    }

    #[test]
    fn stat_paths_reports_each_input() {
        let root = std::env::temp_dir().join(format!("omp-desktop-stat-{}", std::process::id()));
        fs::create_dir_all(root.join("d")).unwrap();
        fs::write(root.join("f.txt"), "hello").unwrap();
        let p = |n: &str| root.join(n).to_string_lossy().into_owned();
        let stats = stat_paths(vec![p("f.txt"), p("d"), p("missing")]);
        fs::remove_dir_all(&root).unwrap();
        let s: Vec<_> = stats.iter().map(|s| (s.path.clone(), s.exists, s.dir, s.size)).collect();
        assert_eq!(s, [(p("f.txt"), true, false, 5), (p("d"), true, true, stats[1].size), (p("missing"), false, false, 0)]);
        assert!(stats[0].modified > 0 && stats[2].modified == 0);
    }

    #[test]
    fn buckets_match_omp_layout() {
        let home = Path::new("/Users/me");
        assert_eq!(sessions_dir(home, Path::new("/Users/me/Desktop/UET")), home.join(".omp/agent/sessions/-Desktop-UET"));
        assert_eq!(sessions_dir(home, Path::new("/private/tmp")), home.join(".omp/agent/sessions/--private-tmp--"));
        assert_eq!(sessions_dir(home, Path::new("/Users/me/a:b")), home.join(".omp/agent/sessions/-a-b"));
    }

    #[test]
    fn untitled_session_falls_back_to_first_prompt() {
        let path = std::env::temp_dir().join(format!("omp-desktop-test-{}.jsonl", std::process::id()));
        fs::write(
            &path,
            concat!(
                r#"{"type":"title","v":1,"title":"","pad":"    "}"#, "\n",
                r#"{"type":"session","id":"abc"}"#, "\n",
                r#"{"type":"message","message":{"role":"user","content":[{"type":"text","text":"\nfix the login bug\nmore"}]}}"#, "\n",
            ),
        )
        .unwrap();
        let info = session_info(&path, 0);
        fs::remove_file(&path).unwrap();
        let info = info.unwrap();
        assert_eq!((info.id.as_str(), info.title.as_str()), ("abc", "fix the login bug"));
    }

    #[test]
    fn projects_read_cwd_from_newest_session() {
        let root = std::env::temp_dir().join(format!("omp-desktop-projects-{}", std::process::id()));
        let project = root.join("my project");
        let live = root.join("sessions/-my-project");
        let gone = root.join("sessions/-gone");
        let empty = root.join("sessions/-empty");
        for dir in [&project, &live, &gone, &empty] {
            fs::create_dir_all(dir).unwrap();
        }
        let header = |cwd: &Path| format!("{{\"type\":\"title\",\"title\":\"\"}}\n{{\"type\":\"session\",\"id\":\"x\",\"cwd\":{:?}}}\n", cwd.to_str().unwrap());
        fs::write(live.join("a.jsonl"), header(&project)).unwrap();
        fs::write(live.join("b.jsonl"), header(&project)).unwrap();
        fs::create_dir(live.join("b")).unwrap();
        fs::write(gone.join("a.jsonl"), header(&root.join("deleted"))).unwrap();
        fs::write(empty.join("notes.txt"), "").unwrap();
        let projects = projects_in(&root.join("sessions"));
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(projects.len(), 1);
        let p = &projects[0];
        assert_eq!((p.path.as_str(), p.name.as_str(), p.sessions), (shown(&project).as_str(), "my project", 2));
        assert!(p.modified > 0);
    }
}
