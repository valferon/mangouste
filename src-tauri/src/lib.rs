mod account;
mod alerts;
mod ask;
mod changes;
mod chats;
mod claude;
mod control;
mod env;
mod fileops;
mod format;
mod git;
mod labels;
mod permission;
mod plugins;
mod primary;
mod priority;
mod pty;
mod recap;
mod renew;
mod retitle;
mod search;
mod sessions;
mod stats;
mod tail;
mod threads;
mod treewatch;
mod update;
mod usage;
pub mod verdict;
mod windows;
mod workspace;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use notify::event::{AccessKind, AccessMode};
use notify::{EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{new_debouncer, Debouncer, RecommendedCache};
use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, WindowEvent, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

// The label `tauri.conf.json` declares. Looked up by name rather than as "the
// first window", so the one shown at the end of `setup` is that window and not
// whichever second window `windows::open_window` has since minted.
use windows::MAIN_WINDOW;

pub use permission::{run_control_server, run_permission_server};

pub const EVENT_SESSIONS_CHANGED: &str = "sessions://changed";

/// Tell the windows an ask is no longer waiting on anyone.
///
/// Two events, because two things were showing it: the card, which stops
/// offering an answer, and the rail, which held the session at `awaiting` for
/// as long as the ask was open and has to be told to look again.
pub(crate) fn announce_withdrawn(app: &AppHandle, request_id: &str) {
    let _ = app.emit(permission::EVENT_WITHDRAWN, request_id);
    let _ = app.emit(EVENT_SESSIONS_CHANGED, ());
}

/// Transcripts are appended to continuously during a turn, so the watcher is
/// debounced hard — the sidebar only needs to know that *something* changed.
///
/// 400ms was too tight: a single streaming session produced a rescan several
/// times a second, and each one re-read every transcript on the machine.
///
/// The tick rate as well as the timeout, see `watch_transcripts`. An append is
/// reported between one and two of these after it was made.
const SESSIONS_DEBOUNCE: Duration = Duration::from_millis(750);

/// Whether a watcher event means a transcript actually moved.
///
/// inotify reports opens and read-only closes too, and every listener of
/// `sessions://changed` answers by reading transcripts. Counting those reads as
/// changes made each scan schedule the next: a rescan every debounce tick with
/// nothing running, which kept the webview busy enough to lag every click.
fn is_transcript_change(kind: &EventKind) -> bool {
    match kind {
        EventKind::Access(AccessKind::Close(AccessMode::Write)) => true,
        EventKind::Access(_) => false,
        _ => true,
    }
}

/// Watch the account's `projects` dir and ping the frontend when any
/// transcript changes.
fn watch_sessions(app: AppHandle) {
    let Some(root) = sessions::projects_root() else {
        return;
    };
    watch_projects_root(app, root);
}

/// Put a watcher on `root`, unless one is there already.
///
/// Called at startup for the account in effect, and again on every account
/// switch: the new account's transcripts may live elsewhere, and a root with
/// no watcher is a rail that never updates. Switching back must not stack a
/// second watcher on the first root; see `claim_root`.
///
/// The debouncer is leaked deliberately: it must outlive setup and live for the
/// whole process, and there is nothing to drop it from.
pub(crate) fn watch_projects_root(app: AppHandle, root: PathBuf) {
    let Some(root) = claim_root(&root) else {
        return;
    };

    std::thread::spawn(move || {
        let watched = watch_transcripts(&root, move || {
            let _ = app.emit(EVENT_SESSIONS_CHANGED, ());
        });
        match watched {
            Ok(debouncer) => std::mem::forget(debouncer),
            Err(e) => eprintln!("session watcher failed to start: {e}"),
        }
    });
}

/// The directory to watch for `root`, unless it is watched already.
///
/// By its resolved path. The accounts this app makes share `projects` through a
/// symlink, so the first switch to one put a second watcher on the same
/// directory for the life of the process, and every change was announced
/// twice. The event carries no path, so nobody sees which spelling is watched.
fn claim_root(root: &Path) -> Option<PathBuf> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let claimed = root.is_dir()
        && account::watched_roots()
            .lock()
            .unwrap()
            .insert(root.clone());
    claimed.then_some(root)
}

/// Call `changed` when a transcript under `root` moves, at most once per
/// `SESSIONS_DEBOUNCE`.
///
/// The tick rate is what holds it to that. The debouncer delays each event by
/// the timeout and hands over the expired ones on every tick, so while a
/// session is writing there is something to hand over on each; left out, the
/// tick is a quarter of the timeout. The last append of a burst is never lost
/// to the limit: it waits for the next tick.
fn watch_transcripts(
    root: &Path,
    changed: impl Fn() + Send + 'static,
) -> notify::Result<Debouncer<RecommendedWatcher, RecommendedCache>> {
    let mut debouncer = new_debouncer(
        SESSIONS_DEBOUNCE,
        Some(SESSIONS_DEBOUNCE),
        move |result: notify_debouncer_full::DebounceEventResult| {
            if let Ok(events) = result {
                if events.iter().any(|event| is_transcript_change(&event.kind)) {
                    changed();
                }
            }
        },
    )?;
    debouncer.watch(root, RecursiveMode::Recursive)?;
    Ok(debouncer)
}

/// The macOS menu bar.
///
/// macOS needs a real menu for reasons that have nothing to do with menus: a
/// WKWebView gets ⌘C/⌘V/⌘Z from the Edit menu's items, not from the webview, so
/// an app without one cannot copy or paste at all. Tauri knows this and installs
/// a default menu when none is set — but its File and Window submenus both carry
/// Close Window, so ⌘W closes the only window there is, and closing that window
/// kills every `claude` this process owns. On a workbench whose whole premise is
/// unattended sessions, a reflex keystroke from the browser must not end eight
/// of them.
///
/// So the default is replaced by this: the same editing and window items, no
/// Close Window, and ⌘W left to the frontend — where it closes a tab, which is
/// what it does in the editors this borrows its keymap from.
///
/// Quit is kept, and stays the way out: `RunEvent::Exit` still reaps the
/// children. Compiled on every platform so it typechecks off macOS, installed
/// only there — Linux and Windows draw the menu bar inside the window.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn mac_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    trace("building the macOS menu");
    let package = app.package_info();
    let config = app.config();
    let about = AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config
            .bundle
            .publisher
            .clone()
            .map(|publisher| vec![publisher]),
        ..Default::default()
    };

    let app_menu = Submenu::with_items(
        app,
        &package.name,
        true,
        &[
            &PredefinedMenuItem::about(app, None, Some(about))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    // The whole reason a menu exists here. The items are the AppKit responders,
    // so they reach the webview's own selection rather than going through the
    // clipboard commands in `primary.rs`.
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;

    let menu = Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu]);
    trace("macOS menu built");
    menu
}

/// Startup breadcrumbs, for the launch that draws nothing.
///
/// A windowed app that hangs before its window appears is opaque from the
/// outside: the window is configured hidden and shown at the end of `setup`, so
/// "no window" covers everything from a wedged phase in here to a process that
/// never reached `main` at all. Whether any of these lines appear, and which is
/// last, is the difference between those two — and on macOS it is the only
/// signal available, since a hardened-runtime binary cannot be sampled.
///
/// Off unless asked for: `MANGOUSTE_TRACE_STARTUP=1`, and stderr, so a launch
/// from a terminal shows it and a launch from a launcher does not care.
fn trace(phase: &str) {
    if std::env::var_os("MANGOUSTE_TRACE_STARTUP").is_some() {
        eprintln!("mangouste: {phase}");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    trace("run");
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(Arc::new(chats::ChatManager::default()))
        .manage(Arc::new(permission::PermissionState::default()))
        .manage(Arc::new(control::ControlState::default()))
        .manage(pty::PtyState::default())
        .manage(threads::ThreadStore::default())
        .manage(treewatch::TreeWatchState::default())
        .manage(sessions::SessionCache::default())
        .manage(stats::StatsCache::default())
        .manage(recap::RecapCache::default())
        .manage(windows::Reaping::default())
        .manage(windows::ControlReady::default())
        .setup(|app| {
            trace("setup");
            watch_sessions(app.handle().clone());
            trace("session watcher started");
            // Warm the login-shell PATH probe off the main thread: the first
            // chat start is a synchronous command, and on macOS resolving that
            // PATH means running the user's shell. Nothing waits on this — a
            // caller that arrives first blocks on the same cache.
            std::thread::spawn(|| {
                let _ = env::child_path();
            });
            trace("path probe spawned");

            let permission: tauri::State<'_, Arc<permission::PermissionState>> = app.state();
            let manager: tauri::State<'_, Arc<chats::ChatManager>> = app.state();
            manager.init(app.handle().clone(), Arc::clone(&permission));
            // Fixed path, not pid-derived: the socket is baked into each child's
            // --mcp-config, so it has to be stable for the app's lifetime.
            let socket = chats::runtime_dir().join("permission.sock");
            trace(&format!("runtime dir resolved ({})", socket.display()));
            let handle = app.handle().clone();
            let withdrawn_handle = app.handle().clone();
            let owner = Arc::clone(&manager);
            let router = Arc::clone(&manager);
            // Raising the window is what a second launch of a single-instance
            // app is asking for, so the running instance answers `show` by
            // doing exactly that. `unminimize` first: `set_focus` alone leaves
            // an iconified window iconified.
            let raiser = app.handle().clone();
            let started = permission::start_bridge(
                Arc::clone(&permission),
                socket,
                move |request| {
                    // To the window running the chat, not to every window: a
                    // cold tab elsewhere with the same chat id would otherwise
                    // show the prompt too, and answer it.
                    let owner = request
                        .chat_id
                        .as_deref()
                        .and_then(|chat_id| router.owner_of_chat(chat_id));
                    let _ = match owner {
                        Some(owner) => handle.emit_to(owner.as_str(), permission::EVENT_REQUEST, request),
                        None => handle.emit(permission::EVENT_REQUEST, request),
                    };
                    // The rail reads open asks into `awaiting`, but only once
                    // they outlive an auto-allow; rescan when that has passed,
                    // instead of leaving it to the 15s poll.
                    let rescan = handle.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(permission::AWAITING_SETTLE);
                        let _ = rescan.emit(EVENT_SESSIONS_CHANGED, ());
                    });
                },
                move |request| announce_withdrawn(&withdrawn_handle, &request.id),
                // Asks for a chat this process does not hold belong to a
                // previous run's survivors; the bridge denies those rather than
                // parking them on a prompt no window will show.
                move |chat_id| owner.statuses().iter().any(|status| status.chat_id == chat_id),
                move || {
                    // Main by preference, but any window will do: with a second
                    // one open, main is no longer guaranteed to be the survivor.
                    let window = raiser.get_webview_window(MAIN_WINDOW).or_else(|| {
                        raiser.webview_windows().into_values().next()
                    });
                    if let Some(window) = window {
                        let _ = window.unminimize();
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                },
            );

            trace("permission bridge settled");

            if let Err(collision) = started {
                // The running instance took the launch: it is now in front, and
                // there is nothing to tell anyone.
                if collision.raised {
                    std::process::exit(0);
                }
                // It holds the socket but would not answer — a build too old to
                // know `show`, or one wedged mid-prompt. This is the case that
                // used to be a panic onto a stderr nobody reads, so it gets the
                // one thing a double-clicked launcher can show: a dialog. Exit
                // runs from its callback, because a blocking dialog on the main
                // thread during `setup` deadlocks the loop that would draw it.
                app.dialog()
                    .message(format!(
                        "The running window owns the permission bridge at {}.\n\nA second instance would compete with it for tool prompts, \
                         so this one will not start. Close the other window first.",
                        collision.socket.display()
                    ))
                    .title("mangouste is already running")
                    .kind(MessageDialogKind::Warning)
                    .show(|_| std::process::exit(0));
                return Ok(());
            }

            // The control bridge waits for the collision check above: only the
            // instance that owns the permission socket may take the one beside
            // it. Calls go to one window, the one that runs the prompt
            // schedule (`windows::current_control_window`); a second window
            // answering too would act twice.
            let control: tauri::State<'_, Arc<control::ControlState>> = app.state();
            let control_handle = app.handle().clone();
            let callers = Arc::clone(&manager);
            control::start_bridge(
                Arc::clone(&control),
                chats::runtime_dir().join(control::SOCKET_NAME),
                move |request| {
                    // Same rule as the permission bridge: a chat id this
                    // process does not hold is a previous run's survivor.
                    if let Some(chat_id) = request.chat_id.as_deref() {
                        let status = callers
                            .statuses()
                            .into_iter()
                            .find(|status| status.chat_id == chat_id && status.alive)
                            .ok_or("mangouste no longer owns this session")?;
                        request.session_id = status.session_id;
                        request.cwd = Some(status.cwd);
                    }
                    let target = windows::current_control_window(&control_handle)
                        .ok_or("no mangouste window is open")?;
                    control_handle
                        .emit_to(target.as_str(), control::EVENT_REQUEST, &*request)
                        .map_err(|e| e.to_string())
                },
            );

            // Only now is this instance the real one. The window is configured
            // hidden so neither branch above can flash an empty frame — which is
            // exactly what the old panic did.
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                let _ = window.show();
            }
            trace("window shown");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // selection + clipboard
            primary::primary_get,
            primary::primary_set,
            primary::clipboard_get,
            primary::clipboard_set,
            primary::clipboard_image,
            primary::image_file,
            // sessions sidebar
            sessions::list_sessions,
            sessions::read_session_transcript,
            sessions::read_session_window,
            sessions::search_sessions,
            recap::session_recap,
            // threads
            threads::threads_list,
            threads::thread_create,
            threads::thread_save,
            threads::thread_path,
            changes::session_changes,
            changes::session_change_patch,
            chats::rename_session,
            tail::tool_output_tail,
            plugins::plugin_list,
            plugins::plugin_marketplaces,
            plugins::plugin_action,
            ask::ask_sessions,
            retitle::retitle_session,
            // chat transport
            claude::claude_start,
            claude::claude_restart,
            claude::claude_send,
            claude::claude_send_raw,
            claude::claude_interrupt,
            claude::claude_detach,
            claude::claude_kill,
            claude::claude_status,
            claude::session_owner,
            // terminal
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_list,
            // files
            workspace::list_dir,
            treewatch::watch_tree,
            workspace::discover_repos,
            workspace::search_files,
            workspace::list_files,
            workspace::read_text_file,
            workspace::read_text_file_meta,
            workspace::read_text_file_since,
            workspace::read_file_bytes,
            workspace::stat_paths,
            workspace::open_in_default_app,
            workspace::write_text_file,
            workspace::home_dir,
            // mutating the tree itself
            fileops::create_file,
            fileops::create_dir,
            fileops::rename_path,
            fileops::delete_path,
            fileops::copy_path,
            fileops::duplicate_path,
            format::format_text,
            // find and replace across the repo
            search::search_text,
            search::replace_matches,
            // git
            git::git_log,
            git::git_status,
            git::git_tracking,
            git::git_dirty,
            git::git_show,
            git::git_show_file,
            git::git_commit_detail,
            git::git_range_files,
            git::git_range_file,
            git::git_diff_file,
            git::git_branches,
            git::git_blame,
            git::git_base_text,
            git::git_root,
            git::git_stage,
            git::git_unstage,
            git::git_commit,
            git::git_discard,
            git::git_fetch,
            git::git_pull,
            git::git_push,
            git::git_branch_list,
            git::git_checkout,
            git::git_create_branch,
            git::git_merge,
            // windows
            windows::open_window,
            windows::focus_window,
            windows::is_control_window,
            windows::claim_control,
            // updates
            update::fetch_release,
            // usage
            usage::fetch_usage,
            // accounts
            account::account_list,
            account::account_set,
            account::account_add,
            account::account_remove,
            account::account_rename,
            account::account_login,
            account::account_login_cancel,
            // dashboard statistics
            stats::stats_summary,
            // tool permissions
            claude::permission_respond,
            claude::control_respond,
            // desktop notifications
            alerts::post_notification,
        ]);

    // Every window takes its own children with it. The process-wide sweep on
    // `RunEvent::Exit` below still catches the last one, but with more than one
    // window open that sweep is far too late: a closed window's shells would go
    // on running invisibly, and its chats would raise permission prompts at a
    // pane that no longer exists.
    //
    // `Destroyed`, not `CloseRequested`: a close request can be vetoed, and
    // reaping a window's children before it is actually gone would empty a
    // window that stayed. Off the main thread, because both sweeps wait out a
    // grace period and this runs while the other window is drawing.
    let builder = builder.on_window_event(|window, event| {
        // Out of the control election from the first sign of closing: a call
        // sent to a window on its way out would wait out the reply timeout for
        // a listener that is gone. The page can still veto the close, over
        // unsaved files, and claims its place back when it does (`holdClose`
        // in App.tsx); without that a window that stayed would run no schedule.
        if matches!(
            event,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        ) {
            window
                .app_handle()
                .state::<windows::ControlReady>()
                .release(window.label());
        }
        if !matches!(event, WindowEvent::Destroyed) {
            return;
        }
        let handle = window.app_handle().clone();
        let label = window.label().to_string();
        // Held back synchronously, on the main thread `open_window` also runs
        // on, so no window can be minted under this label until the sweep ends.
        handle.state::<windows::Reaping>().begin(&label);
        std::thread::spawn(move || {
            let terminals: tauri::State<'_, pty::PtyState> = handle.state();
            pty::close_owned_by(&terminals, &label);
            let manager: tauri::State<'_, Arc<chats::ChatManager>> = handle.state();
            manager.kill_owned_by(&label);
            treewatch::drop_window(&handle, &label);
            handle.state::<windows::Reaping>().end(&label);
        });
    });

    // Only macOS gets a native menu; the other platforms draw the menu bar
    // inside the window, and a second one above it would be a duplicate.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac_menu);

    trace("building the app");
    builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // The whole point of owning children in-process: when the window is
            // gone, so is every `claude` it started. Killing on Exit rather than
            // ExitRequested means a window closed by the WM is covered too.
            //
            // This is the one place the main thread waits for them, all together
            // and with a bound: once it returns the process is gone, and with it
            // every thread still ending a chat.
            if matches!(event, tauri::RunEvent::Exit) {
                let deadline = Instant::now() + chats::EXIT_GRACE;
                // Off the disk before the wait. The bridge goes on answering
                // through it, and a launch in that second or two would be told
                // it had raised the running window, and leave.
                let permission: tauri::State<'_, Arc<permission::PermissionState>> = app.state();
                if let Some(socket) = permission.socket_path() {
                    let _ = std::fs::remove_file(socket);
                }
                let manager: tauri::State<'_, Arc<chats::ChatManager>> = app.state();
                manager.kill_all(deadline);
                // The last window's own sweep, for its terminals.
                app.state::<windows::Reaping>().wait_idle(deadline);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, ModifyKind, RemoveKind};

    #[test]
    fn a_transcript_being_read_is_not_a_change() {
        // The scan itself opens every transcript; counting that as a change
        // re-armed the watcher on each scan and rescanned forever.
        assert!(!is_transcript_change(&EventKind::Access(AccessKind::Open(
            AccessMode::Any
        ))));
        assert!(!is_transcript_change(&EventKind::Access(
            AccessKind::Close(AccessMode::Read)
        )));
        assert!(!is_transcript_change(&EventKind::Access(AccessKind::Read)));
    }

    #[test]
    fn writes_and_new_files_are_changes() {
        assert!(is_transcript_change(&EventKind::Modify(ModifyKind::Data(
            DataChange::Any
        ))));
        assert!(is_transcript_change(&EventKind::Access(AccessKind::Close(
            AccessMode::Write
        ))));
        assert!(is_transcript_change(&EventKind::Create(CreateKind::File)));
        assert!(is_transcript_change(&EventKind::Remove(RemoveKind::File)));
        // Queue overflow arrives as `Other`: something moved, rescan to be safe.
        assert!(is_transcript_change(&EventKind::Other));
    }

    /// A directory of this test's own, by its real path, removed on drop.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("mangouste-lib-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir.canonicalize().unwrap())
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_root_and_a_symlink_to_it_are_one_watch() {
        let home = TempDir::new("one-watch");
        let projects = home.0.join("projects");
        let link = home.0.join("linked");
        std::fs::create_dir(&projects).unwrap();
        std::os::unix::fs::symlink(&projects, &link).unwrap();
        assert_eq!(claim_root(&home.0.join("missing")), None);
        assert_eq!(claim_root(&link), Some(projects.clone()));
        assert_eq!(claim_root(&projects), None);
        assert_eq!(claim_root(&link), None);
    }

    /// A turn appends without a pause. The debouncer's own default tick turned
    /// that into a callback every quarter of the timeout.
    #[test]
    fn a_steady_writer_is_reported_once_a_period_and_to_the_end() {
        use std::io::Write;
        let root = TempDir::new("steady-writer");
        let transcript = root.0.join("s1.jsonl");
        std::fs::write(&transcript, "").unwrap();
        let (tx, calls) = std::sync::mpsc::channel();
        let watcher = watch_transcripts(&root.0, move || {
            let _ = tx.send(Instant::now());
        })
        .unwrap();
        // Opened and closed around each line, as the CLI does. FSEvents reports
        // a write when the file is closed, so on macOS one handle held for the
        // whole run would be a writer nobody hears from.
        let append = || {
            let mut file = std::fs::OpenOptions::new()
                .append(true)
                .open(&transcript)
                .unwrap();
            writeln!(file, "{{}}").unwrap();
        };
        let stop = Instant::now() + SESSIONS_DEBOUNCE * 3;
        while Instant::now() < stop {
            append();
            std::thread::sleep(Duration::from_millis(50));
        }
        append();
        let last_append = Instant::now();
        std::thread::sleep(SESSIONS_DEBOUNCE * 5 / 2);
        drop(watcher);
        let calls: Vec<Instant> = calls.try_iter().collect();
        assert!(calls.len() >= 2, "{} calls", calls.len());
        // Two thirds of a period: room for a busy machine, and still well over
        // the quarter it used to be.
        for pair in calls.windows(2) {
            let gap = pair[1] - pair[0];
            assert!(gap >= SESSIONS_DEBOUNCE * 2 / 3, "{gap:?} apart");
        }
        assert!(*calls.last().unwrap() > last_append);
    }
}
