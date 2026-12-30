//! PTY-backed terminals for the bottom panel.
//!
//! Output is base64-encoded before it crosses the IPC boundary: a read can split
//! a UTF-8 sequence or an escape sequence in half, and lossy string conversion
//! would corrupt xterm.js state.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use parking_lot::Mutex;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT_DATA: &str = "pty://data";
pub const EVENT_EXIT: &str = "pty://exit";

/// Read buffer size. Large enough that bulk output does not thrash the IPC bridge.
const READ_CHUNK: usize = 16 * 1024;

/// How long a burst of output may collect before it goes out as one event.
/// Under a frame, so typing stays snappy while floods stop emitting per-read.
const COALESCE_WINDOW: Duration = Duration::from_millis(8);

/// Ceiling on one coalesced event, so a flood still flows in bounded pieces.
const MAX_COALESCED: usize = 256 * 1024;

/// How many read chunks the reader may run ahead of the emitter. 32 chunks is
/// 512 KB, and that ceiling is all the bound buys: it caps this channel's own
/// memory. It is not backpressure on a flood, because `emit_to` only queues
/// the event — through `eval` into tao's unbounded event-loop queue — and
/// returns, so a `yes`-style flood still grows this process, in that queue and
/// the webview heap where nothing here can see it. The reader parks only when
/// the emitter is behind on its own encoding work, not when the frontend is.
const OUTPUT_BACKLOG: usize = 32;

/// How long a closing shell may take to act on SIGHUP before it is killed.
/// Enough for bash to run its exit traps and hang up its own jobs.
const CLOSE_GRACE: Duration = Duration::from_millis(250);

/// Poll interval while waiting out `CLOSE_GRACE`.
const CLOSE_POLL: Duration = Duration::from_millis(25);

struct Terminal {
    instance: u64,
    master: Box<dyn MasterPty + Send>,
    /// Behind its own lock so a write can run with the terminal map released:
    /// a PTY write blocks when the app floods input, and holding the map
    /// across that would wedge every other terminal command.
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    /// Reaped by whoever takes this entry out of the map: `pty_close`, a reopen
    /// of the same id, or the emitter thread once the shell exits by itself.
    /// Nothing else waits on it — `terminate_group` is the only reaper, so the
    /// pid it signals is still this shell's.
    child: Box<dyn Child + Send + Sync>,
    /// Cleared by the emitter thread when the pump ends, so `pty_list` can
    /// answer without a `try_wait` that would reap the child behind
    /// `terminate_group`'s back.
    alive: Arc<AtomicBool>,
    /// Label of the window whose pane opened this shell.
    ///
    /// A window is destroyed without its webview running React cleanup, so the
    /// `pty_close` an unmounting pane would have sent never goes out. Without an
    /// owner recorded here, closing a window would leave every shell it held
    /// running with nothing on screen attached to it.
    owner: String,
    cwd: String,
    /// The Claude session this terminal was opened to run, for a session tab
    /// on the terminal surface. Recorded so the session has an owner like a
    /// pane-run chat does: `claude` typed into a pty is invisible to
    /// `ChatManager`, and without this a second window would resume it again.
    session: Option<String>,
}

#[derive(Default)]
pub struct PtyState {
    terminals: Mutex<HashMap<String, Terminal>>,
    /// Held across the whole of `pty_open`, whose close-then-spawn is not
    /// atomic. One lock for every id rather than a set of ids mid-spawn: an
    /// open is a spawn plus at most one `CLOSE_GRACE`, and opens happen when a
    /// pane mounts, so the contention is not worth the bookkeeping.
    open_guard: Mutex<()>,
    next_instance: AtomicU64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    /// Monotonic id for this spawn, so a stale `pty_close` cannot kill the
    /// terminal that replaced it.
    pub instance: u64,
    pub cwd: String,
    pub alive: bool,
    /// Label of the window that opened it.
    pub owner: String,
    /// The Claude session it runs, for a session tab on the terminal surface.
    pub session_id: Option<String>,
}

/// Which window holds a live terminal running this session, if one does.
///
/// A live shell is not enough: `claude` can exit and leave the prompt behind,
/// and a terminal that only *was* the session must not refuse it to every other
/// window until somebody closes the tab. So a candidate is confirmed against
/// the process table, after the map is released.
pub fn owner_of_session(state: &PtyState, session_id: &str) -> Option<String> {
    let owner = state
        .terminals
        .lock()
        .values()
        .find(|t| t.alive.load(Ordering::SeqCst) && t.session.as_deref() == Some(session_id))
        .map(|t| t.owner.clone())?;
    session_running(session_id).then_some(owner)
}

/// Whether some process's command line names this session, which is how a
/// session tab's terminal launches `claude` (`--session-id` or `--resume`).
///
/// Errs towards "running" when `ps` cannot be read: a false owner raises a
/// window, a false free spawns a second `claude` on one transcript.
fn session_running(session_id: &str) -> bool {
    match std::process::Command::new("ps")
        .args(["-Ao", "args="])
        .output()
    {
        Ok(output) if output.status.success() => {
            names_session(&String::from_utf8_lossy(&output.stdout), session_id)
        }
        _ => true,
    }
}

/// Pure half of `session_running`, for its test.
fn names_session(table: &str, session_id: &str) -> bool {
    table
        .lines()
        .any(|line| line.split_whitespace().any(|arg| arg == session_id) && line.contains("claude"))
}

/// Why `label` may not open terminal `id` for `session`, if it may not.
///
/// Another window's live terminal under the same id would be closed by the
/// reopen below, and a session already running elsewhere — in a terminal or a
/// pane — would get a second `claude` appending to its transcript.
fn foreign_owner(
    state: &PtyState,
    chats: &crate::chats::ChatManager,
    id: &str,
    session: Option<&str>,
    label: &str,
) -> Option<String> {
    let by_id = state
        .terminals
        .lock()
        .get(id)
        .filter(|t| t.alive.load(Ordering::SeqCst))
        .map(|t| t.owner.clone());
    let by_session =
        session.and_then(|s| owner_of_session(state, s).or_else(|| chats.owner_of_session(s)));
    by_id
        .into_iter()
        .chain(by_session)
        .find(|owner| owner != label)
}

/// The user's shell. See `crate::env::user_shell` for why `$SHELL` alone is not
/// enough on macOS.
fn login_shell() -> String {
    crate::env::user_shell()
}

/// Open a terminal running the user's login shell in `cwd`.
///
/// `async` so the spawn does not run on the GTK main thread, matching
/// `pty_write`; the body stays sync and the macro puts it on the threadpool.
/// That threadpool is why `open_guard` exists: sync commands were serialised by
/// the main thread, and two opens of one id are routine — `React.StrictMode`
/// mounts a pane twice and the first cleanup defers its `pty_close` behind the
/// first open's reply, so both opens are genuinely in flight together.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn pty_open(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, PtyState>,
    chats: State<'_, std::sync::Arc<crate::chats::ChatManager>>,
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    session: Option<String>,
) -> Result<TerminalInfo, String> {
    // A pane that was on this session and has just been closed may still have
    // its `claude` shutting down, and the shell is about to run another.
    if let Some(session) = session.as_deref() {
        chats.wait_session_gone(session);
    }
    // Serialise the close-then-spawn below: two concurrent opens of one id
    // would both find nothing to close, both spawn a login shell, and the
    // loser's `insert` would drop a `Terminal` whose `Child` neither signals
    // nor reaps — an immortal orphan holding a slave the reader still `dup()`s.
    // Waiting rather than rejecting, because the caller that arrives second is
    // the one whose pane is bound to the terminal it asked for.
    let _open_guard = state.open_guard.lock();
    if let Some(owner) = foreign_owner(&state, &chats, &id, session.as_deref(), window.label()) {
        return Err(format!(
            "this session is open in {}",
            crate::windows::window_name(&owner)
        ));
    }
    close_terminal(&state, &id, None);
    let instance = state.next_instance.fetch_add(1, Ordering::SeqCst) + 1;

    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let mut command = CommandBuilder::new(login_shell());
    command.arg("-l");
    command.cwd(&cwd);
    // A `claude` typed into this shell, or run in a session tab, lands on the
    // account the app is on. The shell's own rc files may still override it.
    crate::account::apply_pty(&mut command);
    // Keep colour and mouse reporting working inside the webview terminal.
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");

    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| e.to_string())?;
    // Dropping the slave lets the reader see EOF once the shell exits.
    drop(pair.slave);

    // From here the shell is running: an early return must reap it, or the
    // spawned process leaks with nothing holding a handle to it.
    let reap = |mut child: Box<dyn Child + Send + Sync>, e: String| {
        terminate_group(&mut *child);
        e
    };
    let mut reader = match pair.master.try_clone_reader() {
        Ok(reader) => reader,
        Err(e) => return Err(reap(child, e.to_string())),
    };
    let writer = match pair.master.take_writer() {
        Ok(writer) => writer,
        Err(e) => return Err(reap(child, e.to_string())),
    };

    let alive = Arc::new(AtomicBool::new(true));
    let displaced = state.terminals.lock().insert(
        id.clone(),
        Terminal {
            instance,
            master: pair.master,
            writer: Arc::new(Mutex::new(writer)),
            child,
            alive: Arc::clone(&alive),
            owner: window.label().to_string(),
            cwd: cwd.clone(),
            session: session.clone(),
        },
    );
    // Belt and braces behind `open_guard`: there should be nothing here to
    // displace, and whatever is has just been orphaned by this `insert`.
    if let Some(mut previous) = displaced {
        terminate_group(&mut *previous.child);
    }

    // The map entry goes in before the pump starts: a shell that dies at once —
    // a broken login shell exits before this function returns — would otherwise
    // reach the emitter's cleanup while the map is still empty, and the entry
    // inserted afterwards would never be reaped.
    {
        let app = app.clone();
        let id = id.clone();
        let alive = Arc::clone(&alive);
        // Only the window showing this terminal is told about it: any other
        // would parse every chunk of a noisy build to throw it away.
        let owner = window.label().to_string();
        // Two threads: the reader pumps raw chunks into a bounded channel, and
        // the emitter coalesces short bursts so a flood of output becomes one
        // IPC event rather than one per read. The bound keeps this channel from
        // growing past `OUTPUT_BACKLOG` chunks; it does not throttle a flood,
        // since `emit_to` returns as soon as the event is queued.
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(OUTPUT_BACKLOG);
        std::thread::spawn(move || {
            let mut buf = vec![0u8; READ_CHUNK];
            loop {
                match reader.read(&mut buf) {
                    // A signal landing mid-read is not the shell dying — both
                    // GLib and tokio install handlers in this process. Breaking
                    // would close `tx`, and the emitter's cleanup below would
                    // hang up the shell and every job in it.
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        std::thread::spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut pending = first;
                // Bounded drain: whatever lands inside the window joins this
                // event; the deadline keeps interactive echo under a frame.
                let deadline = Instant::now() + COALESCE_WINDOW;
                while pending.len() < MAX_COALESCED {
                    let now = Instant::now();
                    if now >= deadline {
                        break;
                    }
                    match rx.recv_timeout(deadline - now) {
                        Ok(more) => pending.extend_from_slice(&more),
                        Err(_) => break,
                    }
                }
                let _ = app.emit_to(
                    owner.as_str(),
                    EVENT_DATA,
                    serde_json::json!({
                        "id": id,
                        "instance": instance,
                        "data": BASE64.encode(&pending)
                    }),
                );
            }
            // The channel ends only when the reader saw EOF/EIO on the master,
            // i.e. every process holding the slave is gone: the shell exited on
            // its own (`exit`, Ctrl-D, a crash) or a close already killed it.
            // The flag goes first, so a `pty_list` racing this cannot call a
            // terminal alive after the frontend has been told it exited.
            alive.store(false, Ordering::SeqCst);
            let _ = app.emit_to(
                owner.as_str(),
                EVENT_EXIT,
                serde_json::json!({ "id": id, "instance": instance }),
            );
            // Reap here, because nothing else does: the frontend only calls
            // `pty_close` when the pane unmounts, so a shell that exited by
            // itself would sit in the map as a zombie — holding a master fd and
            // a writer, and answering `pty_write` — until the same id was
            // reopened. `Some(instance)` keeps this off the terminal that has
            // already replaced this one.
            if let Some(state) = app.try_state::<PtyState>() {
                close_terminal(&state, &id, Some(instance));
            }
        });
    }

    Ok(TerminalInfo {
        id,
        instance,
        cwd,
        alive: true,
        owner: window.label().to_string(),
        session_id: session,
    })
}

/// Write keystrokes to a terminal. `data` is base64 so control bytes survive.
///
/// The writer is cloned out before writing, and the write itself runs on a
/// blocking thread: it must hold neither the terminal map nor an async worker.
/// `command(async)` was not enough — that only moves the call off the main
/// thread onto the runtime, where a PTY whose reader has stopped draining (a
/// full pipe, a stopped program) parks a worker for as long as it stays full.
/// A handful of those and every other async command in the app waits with it.
#[tauri::command]
pub async fn pty_write(state: State<'_, PtyState>, id: String, data: String) -> Result<(), String> {
    let bytes = BASE64.decode(data.as_bytes()).map_err(|e| e.to_string())?;
    let writer = {
        let terminals = state.terminals.lock();
        let terminal = terminals.get(&id).ok_or("no such terminal")?;
        Arc::clone(&terminal.writer)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut writer = writer.lock();
        writer.write_all(&bytes).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, PtyState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let terminals = state.terminals.lock();
    let terminal = terminals.get(&id).ok_or("no such terminal")?;
    terminal
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

/// Hang up a terminal's whole process group, then reap the shell.
///
/// `Child::kill` signals the shell pid alone (portable-pty 0.9: SIGHUP, a short
/// grace, SIGKILL), which leaves everything the shell moved into another process
/// group — every background job under job control, `nohup`, `disown` — running
/// with the slave open. No hangup reaches those either, because the reader
/// thread holds a `dup()`ed master fd that keeps the pty alive past this drop.
/// `spawn_command` calls `setsid()`, so the shell's pid is also its process
/// group id: signalling the group reaches the shell and every descendant still
/// in it, and starting with SIGHUP lets bash run its exit traps and hang up its
/// own jobs.
///
/// The group is signalled before the child is waited on, because an already
/// exited shell is the case that most needs the signal: `sleep 300 & disown`
/// then `exit` leaves a zombie shell whose job still holds the slave, so the
/// reader never sees EOF and this call is the only thing that will ever hang
/// that job up. Signalling a stale pid is not a hazard here because nothing
/// else reaps — `pty_list` reads a cached flag rather than calling `try_wait`,
/// and each child reaches this function once, via the entry that owns it — so
/// the shell is either running or a zombie, and either way its pid is still
/// allocated to it and so is the group id that equals it. Residual: a job that
/// called `setsid` itself is in another session and never sees the hangup, and
/// so does a job that ignores SIGHUP after the shell has already gone, since
/// the escalation to SIGKILL is keyed on the shell's own exit; the reader
/// thread then stays parked on the master until that job exits.
fn terminate_group(child: &mut (dyn Child + Send + Sync)) {
    if let Some(pid) = child.process_id() {
        unsafe { libc::killpg(pid as i32, libc::SIGHUP) };
        let deadline = Instant::now() + CLOSE_GRACE;
        // Exits at once for a shell that was already a zombie: `try_wait`
        // caches the status, so neither this nor the `wait` below can block.
        while !matches!(child.try_wait(), Ok(Some(_))) {
            if Instant::now() >= deadline {
                unsafe { libc::killpg(pid as i32, libc::SIGKILL) };
                break;
            }
            std::thread::sleep(CLOSE_POLL);
        }
    }
    let _ = child.wait();
}

/// Close the terminal under `id`. When `instance` is given, the close only
/// applies if it still refers to that spawn.
///
/// Takes `&PtyState`, not the `State` wrapper, so the emitter thread can call it
/// through `app.try_state()`. The entry leaves the map before anything is
/// signalled: `terminate_group` sleeps out a grace period, and holding the map
/// across that would wedge every other terminal command. Ownership also settles
/// the race between a self-exiting shell and an explicit close — whichever side
/// takes the entry does the reap, the other finds nothing.
fn close_terminal(state: &PtyState, id: &str, instance: Option<u64>) {
    let removed = {
        let mut terminals = state.terminals.lock();
        match terminals.get(id) {
            Some(terminal) if instance.is_some_and(|wanted| wanted != terminal.instance) => None,
            Some(_) => terminals.remove(id),
            None => None,
        }
    };
    if let Some(mut terminal) = removed {
        terminate_group(&mut *terminal.child);
    }
}

/// Close every terminal one window opened. Called when that window is destroyed.
///
/// Not a command: nothing in the frontend knows the set, and the window whose
/// shells these are is gone by the time it matters.
pub fn close_owned_by(state: &PtyState, owner: &str) {
    let ids: Vec<String> = state
        .terminals
        .lock()
        .iter()
        .filter(|(_, terminal)| terminal.owner == owner)
        .map(|(id, _)| id.clone())
        .collect();
    for id in ids {
        close_terminal(state, &id, None);
    }
}

/// `async` for the same reason as `pty_open`: closing polls the child for up to
/// `CLOSE_GRACE` before escalating, which is too long to hold the UI thread.
#[tauri::command(async)]
pub fn pty_close(
    state: State<'_, PtyState>,
    id: String,
    instance: Option<u64>,
) -> Result<(), String> {
    close_terminal(&state, &id, instance);
    Ok(())
}

#[tauri::command]
pub fn pty_list(state: State<'_, PtyState>) -> Vec<TerminalInfo> {
    state
        .terminals
        .lock()
        .iter()
        .map(|(id, terminal)| TerminalInfo {
            id: id.clone(),
            instance: terminal.instance,
            cwd: terminal.cwd.clone(),
            // The cached flag, not `try_wait`: reaping here would let the
            // kernel recycle the pid before `terminate_group` signals the
            // group. It clears when the pump ends — no process holds the slave
            // any more — a moment before the emitter drops the entry, so a
            // `false` here is a narrow window. A zombie shell whose disowned
            // job still holds the pty therefore reads as alive, which is what a
            // write to that pty still finds.
            alive: terminal.alive.load(Ordering::SeqCst),
            owner: terminal.owner.clone(),
            session_id: terminal.session.clone(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "47307543-0a1b-4c2d-8e3f-123456789abc";

    #[test]
    fn a_claude_launched_on_the_session_is_running() {
        let table = format!("-bash\nclaude --resume {ID}\n");
        assert!(names_session(&table, ID));
        let table = format!("node /usr/lib/claude/cli.js --session-id {ID}\n");
        assert!(names_session(&table, ID));
    }

    /// The shell left behind after `claude` exits does not hold the session.
    #[test]
    fn a_bare_shell_or_another_session_is_not() {
        assert!(!names_session("-bash\nvim notes.md\n", ID));
        assert!(!names_session(
            "claude --resume 00000000-0000-0000-0000-000000000000\n",
            ID
        ));
        // The id in some other program's args is not the session running.
        assert!(!names_session(&format!("grep {ID} log\n"), ID));
    }
}
