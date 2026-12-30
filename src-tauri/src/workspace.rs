//! Repo discovery and lazy file-tree listing for the left sidebar.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use ignore::WalkBuilder;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    /// Matched by a gitignore rule. Only ever set when the listing was asked to
    /// include ignored entries; the tree draws these dimmed.
    pub ignored: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub name: String,
    pub path: String,
    pub is_git: bool,
    /// `path` with symlinks resolved. Git reports this form, so a workspace
    /// reached through a symlink would otherwise give one repo two names.
    pub physical: String,
}

fn modified_ms(metadata: &std::fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// List one directory level. Directories sort first, then case-insensitive by name.
///
/// `respect_gitignore` routes the listing through the `ignore` crate so the tree
/// hides the same files git does; `show_hidden` still surfaces dotfiles. With
/// it off, ignored entries are listed and flagged `ignored` instead.
///
/// The walking commands here are all `async`: a cold-cache or network mount
/// walk blocks long enough to freeze the UI if run on the main thread.
#[tauri::command(async)]
pub fn list_dir(
    path: String,
    respect_gitignore: Option<bool>,
    show_hidden: Option<bool>,
) -> Result<Vec<DirEntryInfo>, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("not a directory: {path}"));
    }
    let respect_gitignore = respect_gitignore.unwrap_or(true);
    let show_hidden = show_hidden.unwrap_or(true);

    let walk = |gitignore: bool| {
        WalkBuilder::new(&root)
            .max_depth(Some(1))
            .hidden(!show_hidden)
            // `.ignore` is ripgrep's file and on by default in the walker. Git
            // knows nothing of it, so what it names stays in the tree.
            .ignore(false)
            .git_ignore(gitignore)
            .git_global(gitignore)
            .git_exclude(gitignore)
            .parents(gitignore)
            .follow_links(false)
            .build()
    };
    // What git would keep, to flag the rest. A second one-level walk rather than
    // a hand-built matcher, so global excludes, `.git/info/exclude` and parent
    // `.gitignore`s are judged exactly as the filtered listing judges them.
    let kept: Option<HashSet<PathBuf>> = (!respect_gitignore).then(|| {
        walk(true)
            .flatten()
            .map(|entry| entry.into_path())
            .collect()
    });

    let mut entries = Vec::new();
    for entry in walk(respect_gitignore).flatten() {
        // Depth 0 is the directory being listed.
        if entry.depth() == 0 {
            continue;
        }
        let entry_path = entry.path();
        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        // `follow_links(false)` hands back the link's own metadata, so a symlink
        // has to be resolved before it can be classified: without this a
        // symlinked directory is emitted as a file, and its size and mtime are
        // the link's rather than the target's.
        // A dangling link keeps the link's own metadata and stays in the tree:
        // "this file will not open" is a better answer than a row that silently
        // is not there, and repos carry such links routinely (`node_modules/.bin`,
        // links to sibling checkouts).
        let metadata = if metadata.file_type().is_symlink() {
            std::fs::metadata(entry_path).unwrap_or(metadata)
        } else {
            metadata
        };
        // Skip anything that is neither a regular file nor a directory. The tree
        // makes every non-directory row clickable (`FileTree.tsx` → `openFile` →
        // `read_text_file`), and classifying by `is_dir()` alone made a FIFO,
        // socket or device look like an ordinary file — a click that can only
        // fail, and for a FIFO one that used to block in `open(2)` forever.
        // A link whose target could not be resolved keeps `is_symlink()` here,
        // so it survives the filter and is listed as a file.
        let file_type = metadata.file_type();
        if !file_type.is_file() && !file_type.is_dir() && !file_type.is_symlink() {
            continue;
        }
        entries.push(DirEntryInfo {
            name: entry_path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            path: entry_path.to_string_lossy().into_owned(),
            is_dir: file_type.is_dir(),
            size: metadata.len(),
            modified_ms: modified_ms(&metadata),
            ignored: kept.as_ref().is_some_and(|kept| !kept.contains(entry_path)),
        });
    }

    // Cached key: `to_lowercase` allocates, and a comparator would re-run it
    // O(n log n) times.
    entries.sort_by_cached_key(|e| (std::cmp::Reverse(e.is_dir), e.name.to_lowercase()));
    Ok(entries)
}

/// One level of subdirectories under `root`, flagged by whether they are git repos.
///
/// This backs the repo switcher, which is what replaces one-VSCode-window-per-repo.
#[tauri::command(async)]
pub fn discover_repos(root: String) -> Result<Vec<RepoInfo>, String> {
    let root = PathBuf::from(&root);
    let mut repos = Vec::new();
    for entry in std::fs::read_dir(&root)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let physical = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
        repos.push(RepoInfo {
            is_git: path.join(".git").exists(),
            name,
            path: path.to_string_lossy().into_owned(),
            physical: physical.to_string_lossy().into_owned(),
        });
    }
    repos.sort_by_cached_key(|r| r.name.to_lowercase());
    Ok(repos)
}

/// The newest file search each window has asked for, so an older one still
/// walking can stop: `@` completion asks again on every pause in typing, and
/// in a large repo each walk outlived several of the ones that replaced it.
static FILE_SEARCHES: std::sync::LazyLock<parking_lot::Mutex<HashMap<String, u64>>> =
    std::sync::LazyLock::new(Default::default);
static FILE_SEARCH_SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Substring file search for quick-open and `@` completion.
///
/// A new search from the same window supersedes the one before it, which
/// returns empty; the caller has already moved on and discards it.
#[tauri::command(async)]
pub fn search_files(
    window: tauri::Window,
    root: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<DirEntryInfo>, String> {
    let label = window.label().to_string();
    let serial = FILE_SEARCH_SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    FILE_SEARCHES.lock().insert(label.clone(), serial);
    let current = || FILE_SEARCHES.lock().get(&label) == Some(&serial);
    find_files(&root, &query, limit, current)
}

/// Most files [`list_files`] hands over. Past this the palette is matching a
/// list nobody could narrow by typing, and the reply is megabytes.
const MAX_LISTED_FILES: usize = 60_000;

/// Every file git would track or offer to, relative to `root`, for the palette.
///
/// The whole list rather than a search per keystroke: matching runs in the
/// window on what is already there, so results keep up with typing. Dotfiles are
/// in it, since `.github/` and `.env.example` are things people open; `.git` is
/// not.
#[tauri::command(async)]
pub fn list_files(root: String) -> Result<Vec<String>, String> {
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }
    Ok(WalkBuilder::new(&root_path)
        .hidden(false)
        .git_ignore(true)
        .follow_links(false)
        .filter_entry(|entry| entry.file_name() != ".git")
        .build()
        .flatten()
        .filter(|entry| entry.file_type().is_some_and(|kind| !kind.is_dir()))
        .filter_map(|entry| {
            let relative = entry.path().strip_prefix(&root_path).ok()?;
            Some(relative.to_string_lossy().into_owned())
        })
        .take(MAX_LISTED_FILES)
        .collect())
}

/// How a hit ranks: a match in the file name before one only in the folders
/// above it, then shorter paths, then by path so equal ranks come back in a
/// stable order. Lower is better.
type FileRank = (bool, usize, String);

/// Body of [`search_files`], with `current` polled to notice it is superseded.
///
/// Ranked over every match, not the first few hundred in walk order: walk
/// order is directory order, so `foo.ts` three folders down lost to a hundred
/// files under `foo-old/` that happened to be listed first. Only the best
/// `limit` are kept while walking, and only those are stat'ed.
fn find_files(
    root: &str,
    query: &str,
    limit: Option<usize>,
    current: impl Fn() -> bool,
) -> Result<Vec<DirEntryInfo>, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }
    let needle = query.to_lowercase();
    // Clamped: the frontend owns this value.
    let limit = limit.unwrap_or(200).clamp(1, 1000);
    let mut best: std::collections::BinaryHeap<FileRank> = std::collections::BinaryHeap::new();

    for (seen, entry) in WalkBuilder::new(&root_path)
        .hidden(true)
        .git_ignore(true)
        .follow_links(false)
        .build()
        .flatten()
        .enumerate()
    {
        if seen % 256 == 0 && !current() {
            return Ok(Vec::new());
        }
        if entry.depth() == 0 || entry.file_type().is_none_or(|t| t.is_dir()) {
            continue;
        }
        let path = entry.path();
        let relative = path.strip_prefix(&root_path).unwrap_or(path);
        let relative_str = relative.to_string_lossy().to_lowercase();
        if !needle.is_empty() && !relative_str.contains(&needle) {
            continue;
        }
        let in_name = path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().to_lowercase().contains(&needle));
        let path = path.to_string_lossy().into_owned();
        best.push((!in_name, path.len(), path));
        if best.len() > limit {
            best.pop();
        }
        // With nothing typed every file matches; the first `limit` by rank
        // among a walk this long is as good an answer as the whole tree's.
        if needle.is_empty() && seen > limit.saturating_mul(50) {
            break;
        }
    }

    Ok(best
        .into_sorted_vec()
        .into_iter()
        .map(|(_, _, path)| {
            let metadata = std::fs::metadata(&path).ok();
            DirEntryInfo {
                name: Path::new(&path)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                is_dir: false,
                size: metadata.as_ref().map(|m| m.len()).unwrap_or(0),
                modified_ms: metadata.as_ref().map(modified_ms).unwrap_or(0),
                ignored: false,
                path,
            }
        })
        .collect())
}

/// A file's text together with the mtime it was read at.
///
/// The editor keeps the mtime and hands it back on save, so a file that claude
/// rewrote while the tab sat open is detected instead of silently overwritten.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileText {
    pub content: String,
    pub modified_ms: u64,
    /// The bytes were not UTF-8, and `content` has U+FFFD where they stood.
    /// Such text is for reading: written back, every replacement character
    /// would be permanent, so the editor opens it read-only and replace skips it.
    pub lossy: bool,
}

/// Shared body of `read_text_file` and `read_text_file_meta`, and the one reader
/// the find-and-replace sweep opens files through: what the editor refuses to
/// show — oversized, binary, not a regular file — is exactly what a repo-wide
/// search has no business reading either.
pub(crate) fn read_text(path: &Path, max_bytes: Option<u64>) -> Result<FileText, String> {
    let metadata = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let max_bytes = max_bytes.unwrap_or(READ_BUDGET_BYTES);
    // `len()` is not a size guard on its own, because only regular files have a
    // meaningful one. A FIFO reports 0 and then parks in `open(2)` until a writer
    // shows up — the tab hangs on "Loading…" and a worker thread is gone for
    // good — and a character device like /dev/zero reports 0 and streams until
    // the allocator aborts the process. Reject those before opening anything.
    if !metadata.file_type().is_file() {
        return Err("not a regular file".to_string());
    }
    if metadata.len() > max_bytes {
        return Err(format!("file too large: {} bytes", metadata.len()));
    }
    // Read through `take` rather than `fs::read`: the stat above is a snapshot,
    // so a file that grows between it and the read would otherwise come in
    // whole. One byte past the cap is enough to notice the overrun.
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err(format!("file too large: over {max_bytes} bytes"));
    }
    if bytes.contains(&0) {
        return Err("binary file".to_string());
    }
    let (content, lossy) = match String::from_utf8(bytes) {
        Ok(text) => (text, false),
        Err(error) => (String::from_utf8_lossy(error.as_bytes()).into_owned(), true),
    };
    Ok(FileText {
        content,
        modified_ms: modified_ms(&metadata),
        lossy,
    })
}

/// Read a file as text, refusing anything too large, binary, or not a regular
/// file to render.
#[tauri::command(async)]
pub fn read_text_file(path: String, max_bytes: Option<u64>) -> Result<String, String> {
    read_text(Path::new(&path), max_bytes).map(|file| file.content)
}

/// `read_text_file` plus the mtime, which is what the editor opens through: the
/// value it must hand back to `write_text_file` has to come from the same stat
/// as the bytes, or a rewrite landing between the two reads goes unnoticed.
#[tauri::command(async)]
pub fn read_text_file_meta(path: String, max_bytes: Option<u64>) -> Result<FileText, String> {
    read_text(Path::new(&path), max_bytes)
}

/// `read_text_file_meta`, for an editor that already holds the file.
///
/// `None` when the file still has the mtime the caller read it at. An editor
/// beside a session asks every second or so whether claude has written the file,
/// and nearly every answer is no: that costs a stat here, where it used to cost
/// the whole file read, encoded and carried across the bridge to be thrown away.
#[tauri::command(async)]
pub fn read_text_file_since(path: String, known_ms: u64) -> Result<Option<FileText>, String> {
    let path = Path::new(&path);
    let metadata = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if modified_ms(&metadata) == known_ms {
        return Ok(None);
    }
    read_text(path, None).map(Some)
}

/// Largest file the viewer will read, and so the largest one it can save back.
const READ_BUDGET_BYTES: u64 = 2 * 1024 * 1024;

/// Largest binary preview the viewer will pull across the IPC boundary.
///
/// Higher than the text budget because a preview is drawn once and is not a
/// buffer to edit, and finite because base64 costs a third again on top of the
/// bytes themselves and the webview holds both.
const PREVIEW_BUDGET_BYTES: u64 = 8 * 1024 * 1024;

/// A file's leading bytes, base64 for the webview, plus what was left behind.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBytes {
    /// Base64 of the bytes that were read, which is at most the budget of them.
    pub data: String,
    /// Size on disk, which is what the bar reports and may exceed `data`.
    pub size: u64,
    /// Whether the file runs past what `data` holds.
    pub truncated: bool,
}

/// Read a file's leading bytes, for the preview the text editor refuses to give.
///
/// Truncates where `read_text` refuses: a hex dump of the first page is worth
/// showing for a file of any size, and the caller is told what it did not get.
/// Non-regular files are still refused, for the reason `read_text` gives — a
/// FIFO parks the worker thread until a writer that may never come shows up.
#[tauri::command(async)]
pub fn read_file_bytes(path: String, max_bytes: Option<u64>) -> Result<FileBytes, String> {
    let path = Path::new(&path);
    let metadata = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !metadata.file_type().is_file() {
        return Err("not a regular file".to_string());
    }
    let budget = max_bytes
        .unwrap_or(PREVIEW_BUDGET_BYTES)
        .min(PREVIEW_BUDGET_BYTES);
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(budget)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    // The stat is a snapshot and the read is not, so a file that grew between
    // them reports the larger of the two rather than a size under its own bytes.
    let size = metadata.len().max(bytes.len() as u64);
    Ok(FileBytes {
        truncated: size > bytes.len() as u64,
        data: BASE64.encode(&bytes),
        size,
    })
}

/// Most paths one `stat_paths` call answers; the frontend batches under this.
const STAT_BATCH_MAX: usize = 2000;

/// What each path is on disk: `"file"`, `"dir"`, or `None` for anything else.
///
/// The chat asks this about every path-like string in what it renders, and
/// only makes links of the ones that exist: prose is full of `and/or` and
/// `Node.js`. Only absolute paths are answered (the pane resolves against its
/// session's folder first), and only a stat is made, never a read, so what this
/// can tell anyone is no more than `ls` would.
#[tauri::command(async)]
pub fn stat_paths(paths: Vec<String>) -> Result<Vec<Option<&'static str>>, String> {
    if paths.len() > STAT_BATCH_MAX {
        return Err(format!("at most {STAT_BATCH_MAX} paths per call"));
    }
    Ok(paths
        .iter()
        .map(|path| path_kind(Path::new(path)))
        .collect())
}

/// `"file"` or `"dir"`, following symlinks; `None` for missing, relative or special.
fn path_kind(path: &Path) -> Option<&'static str> {
    if !path.is_absolute() {
        return None;
    }
    let metadata = std::fs::metadata(path).ok()?;
    if metadata.is_dir() {
        Some("dir")
    } else if metadata.is_file() {
        Some("file")
    } else {
        None
    }
}

/// Hand a file to the desktop's default application.
///
/// Goes through the opener plugin from here rather than from the webview: the
/// JS command is gated by a path scope in the capability file, and the scope
/// that would cover every repo on the machine is not a scope at all. The paths
/// this sees came from the tree the user is already looking at.
#[tauri::command(async)]
pub fn open_in_default_app(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !Path::new(&path).exists() {
        return Err("file is gone".to_string());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/// Makes each in-flight save's scratch file unique, so two tabs saving into the
/// same directory at once cannot write through one another's temp path.
static SAVE_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Save text over an existing file, returning the new mtime.
///
/// `expected_modified_ms` is optimistic locking, and the reason this is not a
/// plain `fs::write`: claude edits the same files the editor has open, so a save
/// that cannot prove it started from what is on disk is refused and the caller
/// is told to reload rather than allowed to drop the other writer's work. Pass
/// `None` to force the write through — what the "overwrite anyway" path does.
#[tauri::command(async)]
pub fn write_text_file(
    path: String,
    content: String,
    expected_modified_ms: Option<u64>,
) -> Result<u64, String> {
    save_text(&path, &content, expected_modified_ms)
}

/// Body of `write_text_file`, shared with the find-and-replace writer.
///
/// Every guarantee a save makes lives here and nowhere else: the mtime check,
/// the link resolution, the carried mode, the temp-file-and-rename. A second
/// writer with its own copy of this would be a second chance to get one of them
/// wrong, and the one that matters most — refusing a stale write — is invisible
/// when it is missing.
pub(crate) fn save_text(
    path: &str,
    content: &str,
    expected_modified_ms: Option<u64>,
) -> Result<u64, String> {
    if content.len() as u64 > READ_BUDGET_BYTES {
        return Err(format!("too large to save: {} bytes", content.len()));
    }
    // Resolve links before touching anything: `metadata` follows a symlink, so
    // without this the rename below would replace the *link* with a regular
    // file and lose it. Also rejects a path whose parent no longer exists.
    let target = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    let metadata = std::fs::metadata(&target).map_err(|e| e.to_string())?;
    // Same reasoning as the read guard: a device or FIFO would be written
    // *through*, and a directory cannot be replaced by a rename.
    if !metadata.file_type().is_file() {
        return Err("not a regular file".to_string());
    }
    if let Some(expected) = expected_modified_ms {
        let actual = modified_ms(&metadata);
        if actual != expected {
            return Err(format!(
                "changed on disk since it was opened (STALE:{actual})"
            ));
        }
    }
    // Defence behind the `lossy` flag, which is what keeps a lossy buffer from
    // being saved in the first place. Only on a checked save: the bytes on disk
    // now are the ones the buffer was read from exactly when the mtime still
    // matches, and a forced overwrite is the user saying the disk can go.
    if expected_modified_ms.is_some() && !on_disk_is_utf8(&target)? {
        return Err("not UTF-8 text: saving would replace its non-UTF-8 bytes".to_string());
    }

    let parent = target
        .parent()
        .ok_or_else(|| "path has no parent directory".to_string())?;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| "path has no file name".to_string())?;
    let serial = SAVE_COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    // Written beside the target, not in /tmp: the rename that publishes it is
    // only atomic within one filesystem, and a crash mid-write has to leave the
    // original intact rather than truncated.
    let temporary = parent.join(format!(".{name}.mangouste-{serial}.tmp"));

    let write = std::fs::write(&temporary, content.as_bytes())
        .map_err(|e| e.to_string())
        // A fresh temp file is 0644, which would quietly strip the executable
        // bit off a script; carry the original mode across before publishing.
        .and_then(|()| {
            std::fs::set_permissions(&temporary, metadata.permissions()).map_err(|e| e.to_string())
        })
        .and_then(|()| std::fs::rename(&temporary, &target).map_err(|e| e.to_string()));
    if let Err(e) = write {
        // Leaving a dotfile behind in the user's repo is its own bug.
        let _ = std::fs::remove_file(&temporary);
        return Err(e);
    }

    Ok(std::fs::metadata(&target)
        .map(|m| modified_ms(&m))
        .unwrap_or(0))
}

/// Whether what is on disk now decodes as UTF-8, read no further than the
/// largest file the editor could have opened.
///
/// A sequence cut short by that cap is not a decode error: only bytes that are
/// invalid where they stand are.
fn on_disk_is_utf8(path: &Path) -> Result<bool, String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(READ_BUDGET_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(match std::str::from_utf8(&bytes) {
        Ok(_) => true,
        Err(error) => error.error_len().is_none(),
    })
}

/// Home directory, so the frontend can default the repo root without guessing.
#[tauri::command]
pub fn home_dir() -> Option<String> {
    dirs::home_dir().map(|p| p.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Per-test scratch directory, removed and recreated so a rerun starts clean.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mangouste-workspace-{name}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    #[test]
    fn a_file_is_only_read_again_once_it_has_moved() {
        let dir = scratch("since");
        let file = dir.join("a.txt");
        std::fs::write(&file, "one").unwrap();
        let path = file.to_string_lossy().into_owned();
        let known = read_text_file_meta(path.clone(), None).unwrap().modified_ms;
        assert!(read_text_file_since(path.clone(), known).unwrap().is_none());
        let again = read_text_file_since(path.clone(), known - 1).unwrap();
        assert_eq!(again.expect("moved").content, "one");
        std::fs::remove_file(&file).unwrap();
        assert!(read_text_file_since(path, known).is_err());
    }

    #[test]
    fn the_file_list_has_dotfiles_and_leaves_out_git_and_what_it_ignores() {
        let dir = scratch("list");
        for sub in [".git", ".github", "src", "target"] {
            std::fs::create_dir_all(dir.join(sub)).unwrap();
        }
        std::fs::write(dir.join(".gitignore"), "target/\n").unwrap();
        for file in [".git/HEAD", ".github/ci.yml", "src/main.rs", "target/out"] {
            std::fs::write(dir.join(file), "").unwrap();
        }
        let mut listed = list_files(dir.to_string_lossy().into_owned()).unwrap();
        listed.sort();
        assert_eq!(listed, [".github/ci.yml", ".gitignore", "src/main.rs"]);
        assert!(list_files("/no/such/dir".into()).is_err());
    }

    #[test]
    fn stat_paths_names_files_and_dirs_and_nothing_else() {
        let dir = scratch("stat");
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/a.ts"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join("src/a.ts"), dir.join("link.ts")).unwrap();
        let at = |rel: &str| dir.join(rel).to_string_lossy().into_owned();
        let kinds = stat_paths(vec![
            at("src/a.ts"),
            at("src"),
            at("gone.ts"),
            "src/a.ts".to_string(),
            at("link.ts"),
        ])
        .unwrap();
        let symlinked = if cfg!(unix) { Some("file") } else { None };
        assert_eq!(
            kinds,
            vec![Some("file"), Some("dir"), None, None, symlinked]
        );
    }

    #[test]
    fn stat_paths_refuses_an_oversized_batch() {
        assert!(stat_paths(vec!["/".to_string(); STAT_BATCH_MAX + 1]).is_err());
    }

    /// A `dir/*` rule ignores the contents but not the directory, which used to
    /// leave a row that opened onto nothing. Ignored entries are listed, flagged.
    #[test]
    fn listing_with_ignored_flags_what_gitignore_matches() {
        let dir = scratch("ignored");
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::create_dir_all(dir.join("out")).unwrap();
        std::fs::write(dir.join(".gitignore"), "out/*\n*.log\n").unwrap();
        std::fs::write(dir.join("out/secret.yaml"), "").unwrap();
        std::fs::write(dir.join("kept.txt"), "").unwrap();
        std::fs::write(dir.join("debug.log"), "").unwrap();

        let list = |path: &Path, respect| {
            list_dir(
                path.to_string_lossy().into_owned(),
                Some(respect),
                Some(false),
            )
            .unwrap()
            .into_iter()
            .map(|e| (e.name, e.ignored))
            .collect::<Vec<_>>()
        };
        assert_eq!(
            list(&dir, false),
            [
                ("out".into(), false),
                ("debug.log".into(), true),
                ("kept.txt".into(), false)
            ]
        );
        assert_eq!(
            list(&dir.join("out"), false),
            [("secret.yaml".into(), true)]
        );
        assert_eq!(list(&dir.join("out"), true), []);
        assert_eq!(
            list(&dir, true),
            [("out".into(), false), ("kept.txt".into(), false)]
        );
    }

    /// `.ignore` is ripgrep's file, not git's. The walker reads it unless told
    /// not to, so a tracked entry named in one vanished from the tree under
    /// either setting, and from an ancestor's it was dimmed as "gitignored".
    #[test]
    fn listing_does_not_hide_what_only_a_dot_ignore_file_names() {
        let dir = scratch("dot-ignore");
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::create_dir_all(dir.join("vendor")).unwrap();
        std::fs::write(dir.join(".ignore"), "vendor/\nlock.json\n").unwrap();
        std::fs::write(dir.join("lock.json"), "").unwrap();
        std::fs::write(dir.join("kept.txt"), "").unwrap();

        let list = |respect| {
            list_dir(
                dir.to_string_lossy().into_owned(),
                Some(respect),
                Some(false),
            )
            .unwrap()
            .into_iter()
            .map(|e| (e.name, e.ignored))
            .collect::<Vec<_>>()
        };
        let all: Vec<(String, bool)> = vec![
            ("vendor".into(), false),
            ("kept.txt".into(), false),
            ("lock.json".into(), false),
        ];
        assert_eq!(list(true), all);
        assert_eq!(list(false), all);
    }

    /// The whole reason saving is not `fs::write`: claude edits the same files
    /// the editor has open, so a save carrying a stale mtime has to be refused.
    #[test]
    fn write_refuses_a_stale_mtime() {
        let dir = scratch("stale");
        let file = dir.join("a.txt");
        std::fs::write(&file, "original\n").unwrap();
        let path = file.to_string_lossy().into_owned();
        let opened = read_text(&file, None).unwrap();

        let refused = write_text_file(path.clone(), "mine\n".into(), Some(opened.modified_ms + 1));
        assert!(refused.is_err(), "a mismatched mtime must not write");
        assert!(
            refused.unwrap_err().contains("STALE:"),
            "the frontend keys off this marker"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "original\n");

        // The mtime it was actually read at goes through.
        write_text_file(path.clone(), "mine\n".into(), Some(opened.modified_ms)).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "mine\n");

        // And `None` is the deliberate overwrite the conflict banner offers.
        write_text_file(path, "forced\n".into(), None).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "forced\n");
    }

    /// Ranked over every match, not the first few in walk order.
    #[test]
    fn a_file_name_match_beats_folders_full_of_path_matches() {
        let dir = scratch("find-rank");
        std::fs::create_dir_all(dir.join("foo-old")).unwrap();
        for i in 0..150 {
            std::fs::write(dir.join("foo-old").join(format!("x{i}.txt")), "").unwrap();
        }
        std::fs::create_dir_all(dir.join("src/deep/er")).unwrap();
        std::fs::write(dir.join("src/deep/er/foo.ts"), "").unwrap();

        let root = dir.to_string_lossy().into_owned();
        let hits = find_files(&root, "foo", Some(20), || true).unwrap();
        assert_eq!(hits.len(), 20);
        assert_eq!(hits[0].name, "foo.ts");
    }

    #[test]
    fn a_superseded_file_search_stops_and_returns_nothing() {
        let dir = scratch("find-cancel");
        std::fs::write(dir.join("a.txt"), "").unwrap();
        let root = dir.to_string_lossy().into_owned();
        assert!(find_files(&root, "a", None, || false).unwrap().is_empty());
    }

    /// A Latin-1 file opens with U+FFFD in place of its accents; saving that
    /// buffer would make every one of them permanent.
    #[test]
    fn write_refuses_to_overwrite_a_file_that_is_not_utf8() {
        let dir = scratch("latin1");
        let file = dir.join("caf.txt");
        std::fs::write(&file, b"caf\xe9\n").unwrap();
        let opened = read_text(&file, None).unwrap();
        assert!(opened.content.contains('\u{fffd}'));
        assert!(opened.lossy, "what the editor keys read-only off");
        std::fs::write(dir.join("ok.txt"), "café\n").unwrap();
        assert!(!read_text(&dir.join("ok.txt"), None).unwrap().lossy);

        let path = file.to_string_lossy().into_owned();
        let refused = write_text_file(path, opened.content, Some(opened.modified_ms));
        assert!(refused.unwrap_err().contains("not UTF-8"));
        assert_eq!(std::fs::read(&file).unwrap(), b"caf\xe9\n");
    }

    /// The save publishes through a rename, which without resolving the link
    /// first would replace the link itself with a regular file.
    #[test]
    #[cfg(unix)]
    fn write_through_a_symlink_keeps_the_link() {
        let dir = scratch("symlink");
        let target = dir.join("target.txt");
        let link = dir.join("link.txt");
        std::fs::write(&target, "before\n").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();

        write_text_file(link.to_string_lossy().into_owned(), "after\n".into(), None).unwrap();

        assert!(std::fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "after\n");
    }

    /// A fresh temp file is 0644, so publishing one over a script would quietly
    /// make it unrunnable.
    #[test]
    #[cfg(unix)]
    fn write_keeps_the_executable_bit() {
        use std::os::unix::fs::PermissionsExt;

        let dir = scratch("mode");
        let file = dir.join("run.sh");
        std::fs::write(&file, "#!/bin/sh\ntrue\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();

        write_text_file(
            file.to_string_lossy().into_owned(),
            "#!/bin/sh\nfalse\n".into(),
            None,
        )
        .unwrap();

        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(
            mode & 0o777,
            0o755,
            "mode was not carried across the rename"
        );
        // No scratch file left behind in the user's tree.
        let strays: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("mangouste-"))
            .collect();
        assert!(strays.is_empty(), "temp file survived the save");
    }

    /// Only regular files: a directory cannot be replaced by the rename, and a
    /// FIFO or device would be written *through*.
    #[test]
    fn write_refuses_a_directory() {
        let dir = scratch("dir");
        assert!(write_text_file(dir.to_string_lossy().into_owned(), "x".into(), None).is_err());
    }
}
