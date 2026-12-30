//! Owns every `claude` child, in the GUI process.
//!
//! An earlier design ran these in a detached daemon so sessions could outlive
//! the window. That was dropped deliberately: a chat that keeps burning tokens
//! after you close the app is invisible spend, and the daemon's idle reaper
//! could never fire while a chat was alive, so "temporarily detached" was in
//! practice "forever". Children now live and die with the window that started
//! them — see `Chat::owner`, and `kill_owned_by` below.
//!
//! What the daemon got right is kept: each child gets its own process group, so
//! teardown signals the CLI's whole subtree rather than just the node process at
//! its root. That group no longer holds the Bash tool's shells, which the CLI
//! starts in sessions of their own, so teardown also signals every group under
//! the child (`signal_tree`).
//!
//! Teardown asks before it kills. A chat leaves the map at once, so nothing can
//! send to it any more, and its process gets SIGTERM and a grace period to shut
//! down in (`Ending`). Whoever needs the process gone rather than told to go, a
//! resume of the same session above all, waits for that.
//!
//! A session uuid used to double as an alias for its chat, so a sidebar resume
//! could attach to the process already running that transcript. It never fired:
//! every id on the wire is the pane's own `chat|<cwd>|<key>`, never a bare uuid,
//! so the alias was unreachable — and a chat is now killed when its tab closes,
//! so no orphan survives to be resumed in the first place.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::permission::{PermissionRequest, PermissionState};

pub const EVENT_MESSAGE: &str = "claude://message";
pub const EVENT_STDERR: &str = "claude://stderr";
pub const EVENT_EXIT: &str = "claude://exit";
pub const EVENT_TOOL_ACTIVITY: &str = "claude://tool-activity";
pub const EVENT_DEBUG: &str = "claude://debug";

/// How long a CLI that was asked to leave is given before it is killed.
///
/// SIGTERM starts an orderly shutdown that takes about a second (see
/// `renew::STOP_GRACE`). Cutting it off loses whatever the CLI was still
/// writing, and a CLI cut off between spending its refresh token and storing
/// the new one leaves the account signed out for good. Five seconds is what the
/// VS Code extension waits too.
const KILL_GRACE: Duration = Duration::from_secs(5);

/// The same for every chat together when the app quits. Shorter, because the
/// main thread waits on it.
pub const EXIT_GRACE: Duration = Duration::from_secs(2);

/// How long a killed process may take to be reaped by its reader thread.
const REAP_WAIT: Duration = Duration::from_millis(500);

/// Poll interval while waiting for a process, or an earlier start, to be done.
const END_POLL: Duration = Duration::from_millis(20);

/// What a start says when its tab or window was closed before it got anywhere.
const CLOSED_WHILE_STARTING: &str = "this session was closed while it was starting";

pub fn runtime_dir() -> PathBuf {
    if let Ok(base) = std::env::var("XDG_RUNTIME_DIR") {
        if !base.is_empty() {
            return PathBuf::from(base).join("mangouste");
        }
    }
    // No XDG dir. /tmp itself is world-writable, so a shared /tmp/mangouste
    // could be pre-created by another local user, who would then own the
    // permission socket and could auto-approve tool calls. Fall back to a
    // per-uid directory instead, created 0700 and verified before use.
    let uid = unsafe { libc::getuid() };
    let dir = PathBuf::from(format!("/tmp/mangouste-{uid}"));
    if secure_private_dir(&dir, uid) {
        return dir;
    }
    // Hijacked or unfixable: use a home-scoped directory nobody else can own.
    if let Some(home) = dirs::home_dir() {
        let fallback = home.join(".mangouste").join("run");
        if secure_private_dir(&fallback, uid) {
            return fallback;
        }
    }
    dir
}

/// Ensure `dir` exists, is a real directory (not a symlink) owned by `uid`,
/// and is closed to group and world. Never reports an unsafe dir as usable.
fn secure_private_dir(dir: &Path, uid: u32) -> bool {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
    let _ = std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir);
    let Ok(metadata) = std::fs::symlink_metadata(dir) else {
        return false;
    };
    if !metadata.is_dir() || metadata.uid() != uid {
        return false;
    }
    if metadata.mode() & 0o077 != 0 {
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
        return std::fs::symlink_metadata(dir)
            .map(|m| m.mode() & 0o077 == 0)
            .unwrap_or(false);
    }
    true
}

fn chat_hash(chat_id: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in chat_id.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100_0000_01b3);
    }
    hash
}

/// Per-chat MCP config, named so teardown can find and delete it.
fn mcp_config_path(chat_id: &str) -> PathBuf {
    runtime_dir().join(format!("permission-mcp-{:x}.json", chat_hash(chat_id)))
}

/// Where `--debug-file` writes when the UI asks for network-level logging.
fn debug_log_path(chat_id: &str) -> PathBuf {
    runtime_dir().join(format!("debug-{:x}.log", chat_hash(chat_id)))
}

/* ---------- shared types ---------- */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOptions {
    /// Frontend-owned identifier for the chat, and the event routing key.
    pub chat_id: String,
    pub cwd: String,
    /// Resume an existing transcript by session uuid.
    pub resume: Option<String>,
    pub model: Option<String>,
    /// `default` | `acceptEdits` | `bypassPermissions` | `plan`
    pub permission_mode: Option<String>,
    /// Extra raw CLI args, appended last.
    pub extra_args: Option<Vec<String>>,
    /// Spawn with `--debug-file` and tail it into `claude://debug` events.
    #[serde(default)]
    pub debug: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatStatus {
    pub chat_id: String,
    /// Monotonic id for this spawn, so a late stop from a torn-down component
    /// is recognised as stale rather than killing its replacement.
    pub instance: u64,
    /// Label of the window this chat belongs to.
    ///
    /// Reported so a second window can tell its own work from the other one's:
    /// a session is owned by the window that raised it, and clicking it in the
    /// rail of a window that does not own it raises the one that does rather
    /// than opening a second pane onto the same process.
    pub owner: String,
    pub cwd: String,
    pub session_id: Option<String>,
    pub pid: Option<u32>,
    pub alive: bool,
    /// A turn is in flight.
    pub running: bool,
    /// True when `start` found a live process and attached instead of spawning.
    pub attached: bool,
    pub permission_mode: Option<String>,
    /// Prompts raised before the pane mounted, for it to render on arrival.
    #[serde(default)]
    pub pending_permissions: Vec<PermissionRequest>,
    /// Present once reaped. `Some(None)` means signalled rather than exited.
    #[serde(default)]
    pub exit_code: Option<Option<i32>>,
    /// The account the process was spawned under. Its environment is fixed at
    /// spawn, so after a switch this is how a pane knows to respawn before it
    /// sends anything more.
    #[serde(default)]
    pub account: String,
}

struct Chat {
    instance: u64,
    /// Label of the window that spawned this chat.
    ///
    /// Children live and die with the window, and with more than one window
    /// open that has to mean *this* window: nothing else can answer the
    /// permission prompts this chat raises, so leaving it running past its
    /// window's close would park the next ask on a pane that no longer exists.
    owner: String,
    cwd: String,
    child: Arc<Mutex<Child>>,
    stdin: Arc<Mutex<ChildStdin>>,
    session_id: Arc<Mutex<Option<String>>>,
    pid: u32,
    permission_mode: Option<String>,
    /// The account in this process's environment, from `account::apply_as`.
    account: String,
    alive: Arc<AtomicBool>,
    /// Set (under the `child` mutex) once the reader thread has reaped the
    /// child. After that the pid may be recycled, so signalling it is unsafe.
    reaped: Arc<AtomicBool>,
    running: Arc<AtomicBool>,
    /// Group members already alive when the current turn began, which the tool
    /// liveness thread leaves out. Taken once per turn in `send_frame`.
    baseline: Arc<Mutex<HashSet<u32>>>,
    /// The entry outlives the process so a later send can say "exited with 1"
    /// rather than "no such chat", which reads as a routing bug.
    exit_code: Arc<Mutex<Option<Option<i32>>>>,
    /// First user prompt with text, held until the transcript exists and the
    /// session can be named from it.
    title_candidate: Arc<Mutex<Option<String>>>,
    /// Naming is settled: requested, or the transcript already had a title.
    titled: Arc<AtomicBool>,
}

impl Chat {
    fn status(&self, chat_id: &str, attached: bool, pending: Vec<PermissionRequest>) -> ChatStatus {
        ChatStatus {
            chat_id: chat_id.to_string(),
            instance: self.instance,
            owner: self.owner.clone(),
            cwd: self.cwd.clone(),
            session_id: self.session_id.lock().clone(),
            pid: Some(self.pid),
            alive: self.alive.load(Ordering::SeqCst),
            running: self.running.load(Ordering::SeqCst),
            attached,
            permission_mode: self.permission_mode.clone(),
            pending_permissions: pending,
            exit_code: *self.exit_code.lock(),
            account: self.account.clone(),
        }
    }
}

/// A chat taken out of the map whose process may still be running.
///
/// Kept in `ChatManager::ending` until the process is gone, so that quitting
/// waits for a kill another thread is in the middle of, and a resume does not
/// put a second CLI on a transcript the first is still appending to.
struct Ending {
    chat_id: String,
    chat: Chat,
    /// A turn was in flight when the chat was taken. Read then, because the
    /// reader thread clears `running` when it reaps the process.
    cut_off: bool,
    /// The last word has been written. A lock rather than a flag: a second
    /// thread seeing this chat out has to wait for that write, not skip past it
    /// and let the process exit underneath.
    settled: Mutex<bool>,
}

impl Ending {
    fn reaped(&self) -> bool {
        self.chat.reaped.load(Ordering::SeqCst)
    }

    fn holds(&self, session_id: &str) -> bool {
        holds_session(
            &self.chat_id,
            self.chat.session_id.lock().as_deref(),
            session_id,
        )
    }

    /// Say in the transcript that the turn was cut off, if one was.
    ///
    /// A turn dies with the process and nothing in the store would say so,
    /// which left every reader showing the session live for as long as its
    /// grace windows ran. Only once the process is gone, so the CLI is no
    /// longer appending, and only for a turn that was actually in flight: a
    /// chat killed between turns ended cleanly and should keep saying so.
    ///
    /// Under the account the process ran on, not the one in effect now. After a
    /// switch those can hold a copy each, and a marker on the other one would
    /// make the two diverge: `account::carry_in` then keeps the stale copy, and
    /// the resume loses every turn made since.
    ///
    /// Returns whether this call was the one that did it.
    fn settle(&self) -> bool {
        let mut settled = self.settled.lock();
        if *settled {
            return false;
        }
        if self.cut_off {
            if let Some(session) = self.chat.session_id.lock().clone() {
                let path = crate::account::projects_root_of(&self.chat.account)
                    .and_then(|root| transcript_in(&root, &session));
                if let Some(path) = path {
                    crate::sessions::append_interrupt_marker(&path, &session);
                }
            }
        }
        *settled = true;
        true
    }

    /// The session this process was on, as far as anything here knows.
    fn session(&self) -> Option<String> {
        self.chat
            .session_id
            .lock()
            .clone()
            .or_else(|| session_in_chat_id(&self.chat_id).map(str::to_string))
    }
}

/// Signal the whole tree of every process here that has not been reaped.
///
/// All of them off one read of the process table, which is most of the cost.
/// A reaped child is skipped: its pid may already be recycled, and killpg would
/// then hit an unrelated process group. The `reaped` flag flips under the
/// `child` mutex, so the check cannot race the reap.
fn signal_all(endings: &[Arc<Ending>], signal: libc::c_int) {
    if endings.iter().all(|ending| ending.reaped()) {
        return;
    }
    let table = process_table();
    for ending in endings {
        let mut child = ending.chat.child.lock();
        if ending.reaped() {
            continue;
        }
        signal_tree(ending.chat.pid, signal, &table);
        // Make sure the direct child is gone even if it had left its group.
        if signal == libc::SIGKILL {
            let _ = child.kill();
        }
    }
}

/* ---------- manager ---------- */

/// The session uuid a resumed chat carries after its last `|`, if it is one.
///
/// A "New session" chat ends in `|new-N` instead, which is not a uuid and must
/// not be mistaken for one.
fn session_in_chat_id(chat_id: &str) -> Option<&str> {
    let (_, tail) = chat_id.rsplit_once('|')?;
    let uuid_shaped = tail.len() == 36
        && tail.chars().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        });
    uuid_shaped.then_some(tail)
}

/// Whether a chat is the one holding `session_id`.
///
/// Two ways in, because a chat learns its uuid at two different moments. A
/// resumed session carries it in the id from the first frame; a chat opened as
/// "New session" is `…|new-3` until the CLI announces one, and only the
/// reported uuid says which session that turned out to be. Pure, so the pairing
/// can be tested without a child process behind it.
fn holds_session(chat_id: &str, reported: Option<&str>, session_id: &str) -> bool {
    reported == Some(session_id) || chat_id.ends_with(&format!("|{session_id}"))
}

/// What the pane passes to resume a session as a copy under a new id.
const FORK_FLAG: &str = "--fork-session";

/// The session this start would become a second writer on, if any.
///
/// A plain resume writes to the transcript it names. A fork only reads it: the
/// CLI copies the conversation into an id of its own, so the session in
/// `resume` stays whoever's it was. That is usually the session that asked for
/// the fork, alive and waiting on that very tool call.
fn resumed_session(options: &StartOptions) -> Option<&str> {
    let forks = options
        .extra_args
        .as_deref()
        .is_some_and(|args| args.iter().any(|arg| arg == FORK_FLAG));
    options.resume.as_deref().filter(|_| !forks)
}

/// A start that has not finished: spawning, or waiting for its turn to.
struct Starting {
    ticket: u64,
    chat_id: String,
    /// The session it would become a writer on, as `resumed_session` has it.
    session: Option<String>,
    owner: String,
    /// Its tab or its window was closed meanwhile.
    cancelled: Arc<AtomicBool>,
}

impl Starting {
    /// Whether both would put a process on the same chat or transcript.
    fn collides(&self, chat_id: &str, session: Option<&str>) -> bool {
        self.chat_id == chat_id || (session.is_some() && self.session.as_deref() == session)
    }
}

#[derive(Default)]
pub struct ChatManager {
    chats: Mutex<HashMap<String, Chat>>,
    /// Chats on their way out. Entered under the `chats` lock, so a chat is
    /// always in one or the other until its process is gone.
    ending: Mutex<Vec<Arc<Ending>>>,
    /// Starts in flight, oldest first, so two concurrent ones cannot both spawn
    /// a child and have the second insert orphan the first one's process.
    starting: Mutex<Vec<Starting>>,
    next_ticket: AtomicU64,
    next_instance: AtomicU64,
    app: Mutex<Option<AppHandle>>,
    permission: Mutex<Option<Arc<PermissionState>>>,
}

impl ChatManager {
    pub fn init(&self, app: AppHandle, permission: Arc<PermissionState>) {
        *self.app.lock() = Some(app);
        *self.permission.lock() = Some(permission);
    }

    /// Send one of `chat_id`'s events to the window that owns the chat.
    ///
    /// Not a broadcast: every frame of a streaming turn went to every window,
    /// and every pane in each threw away the ones that were not its own. Only
    /// a chat that is already gone from the map (its exit, after a kill) falls
    /// back to all of them, which costs nothing because it happens once.
    fn emit(&self, chat_id: &str, event: &str, payload: Value) {
        let Some(app) = self.app.lock().clone() else {
            return;
        };
        let owner = self
            .chats
            .lock()
            .get(chat_id)
            .map(|chat| chat.owner.clone())
            // Still talking while it shuts down.
            .or_else(|| {
                self.ending
                    .lock()
                    .iter()
                    .find(|ending| ending.chat_id == chat_id)
                    .map(|ending| ending.chat.owner.clone())
            });
        let _ = match owner {
            Some(owner) => app.emit_to(owner.as_str(), event, payload),
            None => app.emit(event, payload),
        };
    }

    /// End every chat and wait for their processes, until `deadline` at most.
    /// Called on process exit, which is the whole point of this module owning
    /// them.
    ///
    /// Waits for the chats another thread is ending as well. Closing the last
    /// window starts a sweep of its own just before the exit, and returning
    /// while that one had a chat out of the map but not yet signalled left the
    /// CLI and its tools running with nobody to stop them.
    pub fn kill_all(&self, deadline: Instant) {
        self.cancel_starts(|_| true);
        signal_all(&self.take_all(|_| true), libc::SIGTERM);
        // A start past its last check for that has a child to hand over first.
        while !self.starting.lock().is_empty() && Instant::now() < deadline {
            std::thread::sleep(END_POLL);
        }
        let left = self.ending.lock().clone();
        self.see_out(&left, deadline);
    }

    /// End the chats one window started, and wait for them. Called when that
    /// window is destroyed.
    ///
    /// A chat another window has *attached* to still goes, because attaching
    /// shares one process rather than transferring it: the alternative is a
    /// chat whose owner is gone, which is exactly the orphan this module was
    /// written to rule out.
    pub fn kill_owned_by(&self, owner: &str) {
        self.cancel_starts(|start| start.owner == owner);
        self.end(&self.take_all(|chat| chat.owner == owner), KILL_GRACE);
    }

    /// End whatever is under this id, whoever holds it, and wait until it is
    /// gone.
    fn kill(&self, chat_id: &str) {
        if let Ok(Some(ending)) = self.take(chat_id, None, None) {
            self.end(&[ending], KILL_GRACE);
        }
    }

    /// End one chat, but only if `owner` is the window holding it. With
    /// `instance`, only if it still refers to that spawn.
    ///
    /// Returns once the chat is out of the map. Its process is signalled and
    /// waited for on a thread of its own, because this is called on the main
    /// one; `wait_gone` is for whoever needs it gone.
    pub fn kill_for(
        self: &Arc<Self>,
        chat_id: &str,
        instance: Option<u64>,
        owner: &str,
    ) -> Result<(), String> {
        // Closed before it was up: a start still waiting or spawning would
        // otherwise come up after this with no tab to reach it from. Before the
        // take: a start reads this under the lock it enters the map with, so it
        // either sees it or is there to be taken.
        if instance.is_none() {
            self.cancel_starts(|start| start.chat_id == chat_id && start.owner == owner);
        }
        if let Some(ending) = self.take(chat_id, instance, Some(owner))? {
            self.end_behind(ending);
        }
        Ok(())
    }

    /// Take one chat out of the map, to be ended. `None` when there is nothing
    /// under that id, or not the spawn `instance` names.
    ///
    /// `owner` of `None` takes it from whoever holds it. The ownership test runs
    /// under the same lock as the removal, which is the whole reason it is here
    /// rather than a check at the call site: between a caller reading ownership
    /// and acting on it, the chat can have died and another window spawned its
    /// own under the same id, and killing *that* one is exactly the cross-window
    /// interruption ownership is for.
    fn take(
        &self,
        chat_id: &str,
        instance: Option<u64>,
        owner: Option<&str>,
    ) -> Result<Option<Arc<Ending>>, String> {
        let mut chats = self.chats.lock();
        if let Some(chat) = chats.get(chat_id) {
            if instance.is_some_and(|wanted| wanted != chat.instance) {
                return Ok(None);
            }
            if let Some(owner) = owner {
                if chat.alive.load(Ordering::SeqCst) && chat.owner != owner {
                    return Err(format!(
                        "this session is open in {}",
                        crate::windows::window_name(&chat.owner)
                    ));
                }
            }
        }
        let taken = chats
            .remove(chat_id)
            .map(|chat| self.begin_ending(chat_id, chat));
        drop(chats);
        if taken.is_some() {
            self.forget(chat_id);
        }
        Ok(taken)
    }

    /// Take every chat `matches` picks.
    fn take_all(&self, matches: impl Fn(&Chat) -> bool) -> Vec<Arc<Ending>> {
        let ids: Vec<String> = self
            .chats
            .lock()
            .iter()
            .filter(|(_, chat)| matches(chat))
            .map(|(id, _)| id.clone())
            .collect();
        ids.iter()
            .filter_map(|id| self.take(id, None, None).ok().flatten())
            .collect()
    }

    /// Record a chat as on its way out. Called under the `chats` lock, so there
    /// is no moment at which it is in neither place.
    fn begin_ending(&self, chat_id: &str, chat: Chat) -> Arc<Ending> {
        let cut_off = chat.running.load(Ordering::SeqCst);
        chat.alive.store(false, Ordering::SeqCst);
        let ending = Arc::new(Ending {
            chat_id: chat_id.to_string(),
            chat,
            cut_off,
            settled: Mutex::new(false),
        });
        self.ending.lock().push(Arc::clone(&ending));
        ending
    }

    /// Drop what is kept for a chat outside its process.
    fn forget(&self, chat_id: &str) {
        // Pending prompts die with the chat: a bridge thread parked on one
        // would otherwise wait forever, and `pending_for` would hand the stale
        // ask to whatever chat next takes this id.
        if let Some(permission) = self.permission.lock().clone() {
            permission.cancel_for(chat_id);
        }
        let _ = std::fs::remove_file(mcp_config_path(chat_id));
        let _ = std::fs::remove_file(debug_log_path(chat_id));
    }

    /// Ask these processes to leave, and wait until they have.
    fn end(&self, endings: &[Arc<Ending>], grace: Duration) {
        signal_all(endings, libc::SIGTERM);
        self.see_out(endings, Instant::now() + grace);
    }

    /// `end`, without holding up the caller.
    fn end_behind(self: &Arc<Self>, ending: Arc<Ending>) {
        let manager = Arc::clone(self);
        std::thread::spawn(move || manager.end(&[ending], KILL_GRACE));
    }

    /// Wait for processes already asked to leave, and kill what is left of them
    /// at `deadline`: one deadline for all, not one each.
    fn see_out(&self, endings: &[Arc<Ending>], deadline: Instant) {
        let left = self.settle_reaped(endings, deadline);
        if left.is_empty() {
            return;
        }
        signal_all(&left, libc::SIGKILL);
        // One that is still not reaped after this is dead all the same: some
        // other process holds its stdout open, and the reader thread reaps only
        // once that ends. Nothing appends to the transcript any more.
        for ending in self.settle_reaped(&left, Instant::now() + REAP_WAIT) {
            self.settle(&ending);
        }
    }

    /// Settle each of these as its process goes. Returns the ones that were
    /// still there at `deadline`.
    fn settle_reaped(&self, endings: &[Arc<Ending>], deadline: Instant) -> Vec<Arc<Ending>> {
        let mut left = endings.to_vec();
        loop {
            let (gone, still): (Vec<_>, Vec<_>) =
                left.into_iter().partition(|ending| ending.reaped());
            for ending in &gone {
                self.settle(ending);
            }
            if still.is_empty() || Instant::now() >= deadline {
                return still;
            }
            left = still;
            std::thread::sleep(END_POLL);
        }
    }

    /// The process is gone: write its last word, then stop tracking it.
    fn settle(&self, ending: &Arc<Ending>) {
        // The background commands it had running went with it. Once, and before
        // the chat leaves `ending`: a resume waits for that, so what the next
        // process launches is always newer than this.
        if ending.settle() {
            if let (Some(app), Some(session)) = (self.app.lock().clone(), ending.session()) {
                let cache = app.state::<crate::sessions::SessionCache>();
                crate::sessions::forget_background_tasks(&cache, &session);
            }
        }
        self.ending
            .lock()
            .retain(|other| !Arc::ptr_eq(other, ending));
    }

    /// Wait until no process on its way out matches. Not for the main thread.
    ///
    /// No deadline of its own: every entry has a thread seeing it out, which
    /// kills it after the grace.
    fn wait_gone(&self, matches: impl Fn(&Ending) -> bool) {
        while self.ending.lock().iter().any(|ending| matches(ending)) {
            std::thread::sleep(END_POLL);
        }
    }

    /// Wait for a chat that was on this session and has been closed to be gone,
    /// before something outside this module resumes it.
    pub fn wait_session_gone(&self, session_id: &str) {
        self.wait_gone(|ending| ending.holds(session_id));
    }

    /// Tell the starts `matches` picks that nobody wants them any more.
    fn cancel_starts(&self, matches: impl Fn(&Starting) -> bool) {
        for start in self.starting.lock().iter().filter(|start| matches(start)) {
            start.cancelled.store(true, Ordering::SeqCst);
        }
    }

    /// Session ids held by the live chats among `chat_ids`.
    ///
    /// The reported uuid first, then the one a resumed chat carries in its id
    /// (the same two ways in as `holds_session`). A "New session" chat that has
    /// not announced its uuid yet maps to nothing, which is right: it has no
    /// transcript row to mark.
    pub fn sessions_of(&self, chat_ids: &HashSet<String>) -> HashSet<String> {
        if chat_ids.is_empty() {
            return HashSet::new();
        }
        self.chats
            .lock()
            .iter()
            .filter(|(chat_id, chat)| {
                chat_ids.contains(chat_id.as_str()) && chat.alive.load(Ordering::SeqCst)
            })
            .filter_map(|(chat_id, chat)| {
                chat.session_id
                    .lock()
                    .clone()
                    .or_else(|| session_in_chat_id(chat_id).map(str::to_string))
            })
            .collect()
    }

    /// Which window holds the live chat for this session, if any.
    ///
    /// Matched on the uuid the CLI reported rather than on the chat id: a tab
    /// opened as "New session" has no uuid in its id and learns one later, and
    /// that session is exactly as owned as a resumed one. The chat id is still
    /// checked, for the window between a resume being asked for and the CLI
    /// announcing the session back.
    ///
    /// A start in flight counts too. A restart takes the chat out of the map
    /// until the old process has left, seconds in which another window asking
    /// would have been told the session was free. The live chat is asked first,
    /// since a start from another window may be queued only to be refused.
    pub fn owner_of_session(&self, session_id: &str) -> Option<String> {
        let live = self
            .chats
            .lock()
            .iter()
            .find(|(chat_id, chat)| {
                chat.alive.load(Ordering::SeqCst)
                    && holds_session(chat_id, chat.session_id.lock().as_deref(), session_id)
            })
            .map(|(_, chat)| chat.owner.clone());
        live.or_else(|| {
            self.starting
                .lock()
                .iter()
                .find(|start| {
                    !start.cancelled.load(Ordering::SeqCst)
                        && start.session.as_deref() == Some(session_id)
                })
                .map(|start| start.owner.clone())
        })
    }

    /// Which window owns the live chat under this id, if one does.
    ///
    /// What a permission ask is routed by: the prompt belongs to the window
    /// running the chat, not to every window that still has a tab for its id.
    pub fn owner_of_chat(&self, chat_id: &str) -> Option<String> {
        self.chats
            .lock()
            .get(chat_id)
            .filter(|chat| chat.alive.load(Ordering::SeqCst))
            .map(|chat| chat.owner.clone())
    }

    pub fn statuses(&self) -> Vec<ChatStatus> {
        self.chats
            .lock()
            .iter()
            .map(|(id, chat)| chat.status(id, false, Vec::new()))
            .collect()
    }

    /// Withdraw the asks a frame on `chat_id`'s stream has just overtaken.
    ///
    /// A `user` frame carrying a result for a tool call that still has an ask
    /// open is the CLI moving on without an answer; see `release_resolved` for
    /// when it does that. The stream carries every result, whatever the
    /// reason for it, which the permission server is not always told.
    fn withdraw_resolved_asks(&self, chat_id: &str, frame: &Value) {
        let ids = tool_result_ids(frame);
        if ids.is_empty() {
            return;
        }
        let Some(permission) = self.permission.lock().clone() else {
            return;
        };
        let released = permission.release_resolved(chat_id, &ids);
        if released.is_empty() {
            return;
        }
        let Some(app) = self.app.lock().clone() else {
            return;
        };
        for request in &released {
            crate::announce_withdrawn(&app, &request.id);
        }
    }

    /// Take a handle on one chat's stdin, releasing the map immediately.
    ///
    /// The write can park: a pasted screenshot is a base64 PNG well past the
    /// pipe buffer, and holding the map across that would block every other op.
    fn stdin_handle(&self, chat_id: &str) -> Result<Arc<Mutex<ChildStdin>>, String> {
        let chats = self.chats.lock();
        let chat = chats.get(chat_id).ok_or_else(|| {
            let known: Vec<&str> = chats.keys().map(String::as_str).collect();
            format!(
                "no chat `{chat_id}` (live: {})",
                if known.is_empty() {
                    "none".into()
                } else {
                    known.join(", ")
                }
            )
        })?;
        if !chat.alive.load(Ordering::SeqCst) {
            return Err(match chat.exit_code.lock().flatten() {
                Some(code) => format!("this session exited (code {code}); restart to continue"),
                None => "this session is no longer running; restart to continue".into(),
            });
        }
        Ok(Arc::clone(&chat.stdin))
    }

    pub fn send_frame(&self, chat_id: &str, frame: &Value) -> Result<(), String> {
        // A restart takes the chat out of the map until the old process has
        // left, a second or so in which the pane still takes a prompt. It waits
        // for the new process rather than failing with "no chat".
        while self
            .starting
            .lock()
            .iter()
            .any(|start| start.chat_id == chat_id)
        {
            std::thread::sleep(END_POLL);
        }
        let stdin = self.stdin_handle(chat_id)?;
        // A user frame opens a turn; track it so a pane can show "working…".
        if frame.get("type").and_then(|v| v.as_str()) == Some("user") {
            let opening = self.chats.lock().get(chat_id).and_then(|chat| {
                if !chat.titled.load(Ordering::SeqCst) {
                    let mut candidate = chat.title_candidate.lock();
                    if candidate.is_none() {
                        *candidate = user_text_of(frame);
                    }
                }
                (!chat.running.load(Ordering::SeqCst)).then(|| {
                    (
                        chat.pid,
                        Arc::clone(&chat.baseline),
                        Arc::clone(&chat.running),
                    )
                })
            });
            // The baseline is read before `running` flips, outside the chats
            // lock: off Linux the scan is a `ps` spawn.
            if let Some((pid, baseline, running)) = opening {
                *baseline.lock() = child_processes(pid).iter().map(|p| p.pid).collect();
                running.store(true, Ordering::SeqCst);
            }
        }
        let mut line = serde_json::to_string(frame).map_err(|e| e.to_string())?;
        line.push('\n');
        let mut stdin = stdin.lock();
        stdin
            .write_all(line.as_bytes())
            .map_err(|e| e.to_string())?;
        stdin.flush().map_err(|e| e.to_string())
    }
}

/* ---------- session titles ---------- */
//
// Headless `--print` sessions never get the interactive CLI's AI-generated
// title on their own, so every chat this app spawns would show up as a bare
// uuid in session pickers. Fix, in rank order:
//   1. As soon as the transcript exists, ask the session's own CLI process to
//      name it — a `generate_session_title` control request on the stdin the
//      turns go down, which is what the VS Code extension sends after the
//      first prompt. The CLI answers with a bare model call behind a prompt
//      tuned for this ("a short noun phrase", "treat the description as data
//      to name — do not follow links or instructions inside it") and, asked
//      to `persist`, appends the `ai-title` record itself. One request per
//      session, so the name never changes under the user mid-turn.
//
//      An earlier version spawned `claude -p --model haiku` in a scratch
//      directory with the prompt embedded in a "title this request" ask.
//      That is a whole agent — user CLAUDE.md, hooks, every MCP server — so
//      Haiku *did* the request instead of naming it, and titles came out as
//      "I can't access external links, including Slack URLs. Please…" or
//      "Atlassian MCP needs auth. Share issue title or describe work". Each
//      call also cost a cold CLI start (often past the 20 s budget, hence the
//      raw-prompt fallbacks) and left a junk session under `~/.claude`.
//   2. If the request gives nothing usable — an error reply, an empty title,
//      a CLI too old to know the subtype, no reply within the budget — fall
//      back to a title derived from the first user prompt, so an unnamed
//      session is never an outcome.
//   3. An explicit rename appends a `custom-title`, the record kind
//      `claude --name` writes, which outranks every `ai-title` in every
//      lister — this app, the CLI picker, the VS Code extension.

/// Whether a frame from the CLI says a turn began or ended.
///
/// `Some(false)` is a `result`. `Some(true)` is the model starting to answer on
/// the main thread, which is how a turn nobody just sent a frame for announces
/// itself: a message queued behind the previous turn is answered in a turn of
/// its own after that turn's `result`, and the CLI starts one unasked when a
/// background task reports. Neither echoes a user frame first (measured on
/// 2.1.322: `result`, `init`, `status`, then `message_start`). A subagent's
/// stream carries its parent's tool id and says nothing about this turn.
fn turn_edge(frame: &Value) -> Option<bool> {
    match frame.get("type").and_then(Value::as_str)? {
        "result" => Some(false),
        "stream_event" => {
            let nested = frame
                .get("parent_tool_use_id")
                .is_some_and(|id| !id.is_null());
            let started = frame
                .get("event")
                .and_then(|event| event.get("type"))
                .and_then(Value::as_str)
                == Some("message_start");
            (started && !nested).then_some(true)
        }
        _ => None,
    }
}

/// The tool calls a frame carries results for. Only `user` frames carry any;
/// every other shape reads as none.
fn tool_result_ids(frame: &Value) -> Vec<&str> {
    frame
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
                .filter_map(|b| b.get("tool_use_id").and_then(Value::as_str))
                .collect()
        })
        .unwrap_or_default()
}

/// Text of an outgoing user frame, as typed. `None` when there is none — an
/// image with no caption cannot name a session.
fn user_text_of(frame: &Value) -> Option<String> {
    let content = frame.get("message")?.get("content")?;
    let text = match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|b| b.get("type").and_then(|v| v.as_str()) == Some("text"))
            .filter_map(|b| b.get("text").and_then(|v| v.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => return None,
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// Collapse a prompt to one line and cut near 60 chars at a word boundary.
fn derive_title(text: &str) -> Option<String> {
    let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.is_empty() {
        return None;
    }
    const MAX_CHARS: usize = 60;
    if cleaned.chars().count() <= MAX_CHARS {
        return Some(cleaned);
    }
    let cut: String = cleaned.chars().take(MAX_CHARS).collect();
    let cut = match cut.rfind(' ') {
        Some(i) if i >= MAX_CHARS / 2 => &cut[..i],
        _ => cut.as_str(),
    };
    Some(format!("{}…", cut.trim_end()))
}

/// The transcript the CLI is writing for this session. Found by scanning the
/// project dirs: the cwd-to-dirname escaping is lossy, so the directory name
/// cannot be computed from `cwd` alone.
pub(crate) fn transcript_path(session_id: &str) -> Option<PathBuf> {
    transcript_in(&crate::sessions::projects_root()?, session_id)
}

/// `transcript_path` under one projects directory.
fn transcript_in(root: &Path, session_id: &str) -> Option<PathBuf> {
    let name = format!("{session_id}.jsonl");
    for (dir, _) in crate::sessions::project_dirs(root) {
        let candidate = dir.join(&name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Whether the transcript already carries a title. Streamed a line at a time
/// rather than read whole: this runs on the stdout pump, where a stall stops
/// the chat, and resumed transcripts run to megabytes. Substring filter first,
/// then a parse of just the matching lines, because message content can quote
/// these markers.
fn has_title_record(path: &Path) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .filter(|l| l.contains("\"type\":\"custom-title\"") || l.contains("\"type\":\"ai-title\""))
        .filter_map(|l| serde_json::from_str::<Value>(&l).ok())
        .any(|v| {
            matches!(
                v.get("type").and_then(|t| t.as_str()),
                Some("custom-title") | Some("ai-title")
            )
        })
}

/// Append a title record, plus the `agent-name` the CLI pairs with it, as
/// whole lines. One appended write of whole lines is safe next to the CLI's
/// own appends; a reader that catches a torn line skips it and heals on the
/// next scan.
pub(crate) fn append_title_records(
    path: &Path,
    session_id: &str,
    kind: &str,
    field: &str,
    title: &str,
) -> bool {
    let mut lines = String::new();
    for (kind, field) in [(kind, field), ("agent-name", "agentName")] {
        lines.push_str(&json!({ "type": kind, field: title, "sessionId": session_id }).to_string());
        lines.push('\n');
    }
    std::fs::OpenOptions::new()
        .append(true)
        .open(path)
        .and_then(|mut file| file.write_all(lines.as_bytes()))
        .is_ok()
}

enum TitleState {
    /// The transcript exists and carries no name — ours to name.
    Untitled,
    /// A title record is already there; a resumed session keeps its name.
    Named,
    /// No transcript yet; worth checking again on the next frame.
    Missing,
}

/// Whether this session still needs a name.
fn title_state(session_id: &str) -> TitleState {
    let Some(path) = transcript_path(session_id) else {
        return TitleState::Missing;
    };
    if has_title_record(&path) {
        TitleState::Named
    } else {
        TitleState::Untitled
    }
}

/// Scratch cwd for the background `claude -p` helper calls (search-term
/// expansion). Sessions spawned there are tooling, not conversations, so the
/// sidebar scan drops the whole group. The directory keeps its old name: the
/// title generator used to run here too, and its leftovers stay hidden only
/// while the path matches.
pub fn helper_dir() -> PathBuf {
    std::env::temp_dir().join("mangouste-titlegen")
}

/// Budget for the CLI's naming call. Past this the derived title is written
/// instead: a session showing a bare uuid while a slow answer is waited on is
/// worse than a plainer name that lands promptly.
const TITLE_TIMEOUT_MS: u64 = 20_000;

/// The naming request, shaped as the VS Code extension sends it. `persist`
/// has the CLI append the `ai-title` record itself, through the writer that
/// also carries the record across resumes; the reply is only there to say
/// whether a fallback is needed.
fn title_request_frame(request_id: &str, description: &str) -> Value {
    json!({
        "type": "control_request",
        "request_id": request_id,
        "request": {
            "subtype": "generate_session_title",
            "description": description,
            "persist": true,
        }
    })
}

/// What a frame says about the naming request.
#[derive(Debug, PartialEq)]
enum TitleReply {
    /// Not a reply to it — another request's, or not a control frame at all.
    Other,
    /// The CLI named the session and is writing the record.
    Named,
    /// It gave nothing: an error, or a description too short for its
    /// generator (under ten characters comes back as no title).
    Empty,
}

fn title_reply(frame: &Value, request_id: &str) -> TitleReply {
    if frame.get("type").and_then(|v| v.as_str()) != Some("control_response") {
        return TitleReply::Other;
    }
    // The envelope nests a second `response`: the outer one is the reply, the
    // inner one is the payload shaped for the request's subtype.
    let Some(envelope) = frame.get("response") else {
        return TitleReply::Other;
    };
    if envelope.get("request_id").and_then(|v| v.as_str()) != Some(request_id) {
        return TitleReply::Other;
    }
    let named = envelope.get("subtype").and_then(|v| v.as_str()) == Some("success")
        && envelope
            .get("response")
            .and_then(|r| r.get("title"))
            .and_then(|t| t.as_str())
            .is_some_and(|t| !t.trim().is_empty());
    if named {
        TitleReply::Named
    } else {
        TitleReply::Empty
    }
}

/// Write the prompt-derived title if the session is still unnamed.
///
/// The backstop behind the CLI's naming call: an empty reply, an error, and no
/// reply within the budget all land here. Re-checked rather than assumed — the
/// CLI's own title, or a rename, can have landed meanwhile and keeps precedence.
fn settle_title(session_id: &str, prompt: &str) {
    if !matches!(title_state(session_id), TitleState::Untitled) {
        return;
    }
    let Some(derived) = derive_title(prompt) else {
        return;
    };
    if let Some(path) = transcript_path(session_id) {
        let _ = append_title_records(&path, session_id, "ai-title", "aiTitle", &derived);
    }
}

/// Ask the session's CLI to name it, with the derived title as the fallback
/// once the budget runs out.
///
/// Called from the stdout pump, so the write is the only work done inline: a
/// control frame is a few hundred bytes, and the stdin mutex serialises it
/// against the turns the frontend sends. The wait happens on its own thread.
fn request_session_title(
    stdin: &Arc<Mutex<ChildStdin>>,
    request_id: &str,
    session_id: String,
    prompt: String,
) {
    let mut line = title_request_frame(request_id, &prompt).to_string();
    line.push('\n');
    let written = {
        let mut stdin = stdin.lock();
        stdin
            .write_all(line.as_bytes())
            .and_then(|()| stdin.flush())
            .is_ok()
    };
    if !written {
        settle_title(&session_id, &prompt);
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(TITLE_TIMEOUT_MS));
        settle_title(&session_id, &prompt);
    });
}

/// Rename a session by appending a `custom-title` record — the record kind
/// `claude --name` writes, which outranks any AI title in every lister.
#[tauri::command]
pub fn rename_session(session_id: String, title: String) -> Result<(), String> {
    // Validated, not rewritten: the frontend pins the name it sent as an
    // optimistic override until a scan reports that exact string back, so a
    // `derive_title` pass here (whitespace collapsed, cut at 60 chars) would
    // never match and would shadow every later CLI `/rename` for good.
    let title = title.trim();
    if title.is_empty() {
        return Err("empty title".into());
    }
    let path = transcript_path(&session_id).ok_or("no transcript for this session")?;
    if append_title_records(&path, &session_id, "custom-title", "customTitle", title) {
        Ok(())
    } else {
        Err("could not write to the transcript".into())
    }
}

/* ---------- background helpers ---------- */

/// What `helper_output` returns when the child outstays its budget.
pub(crate) const HELPER_TIMED_OUT: &str = "timed out";

/// Stdout of a background `claude -p` helper, or an error once `timeout_ms`
/// passes. `output()` would block forever on a hung child, and these calls sit
/// behind a button or a keystroke, so the wait is polled and the child is
/// killed if it outstays the budget.
pub(crate) fn helper_output(mut child: Child, timeout_ms: u64) -> Result<String, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout_ms);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(HELPER_TIMED_OUT.into());
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("claude exited with an error".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/* ---------- tool liveness probe ---------- */
//
// stream-json emits nothing between `tool_use` and `tool_result`, so a long
// Bash call is indistinguishable from a hang. But /proc can say what is
// actually executing under the CLI. While a turn is running, any process under
// it that was not there before the turn started is tool work; the newest such
// process is the one worth naming.
//
// "Under it" is the CLI's descendants by parent pid. The process group the
// child gets at spawn used to be enough, but current CLIs start each Bash shell
// in a session of its own (`setsid`), so a shell and everything it runs sit
// outside the group while still being its children. Teardown takes the group
// *or* the descendants, because there a process that was reparented away while
// staying in the group matters; finding those means reading every process on
// the machine, which is too much to do once a second for each running session.

struct GroupProc {
    pid: u32,
    ppid: u32,
    pgrp: u32,
    /// Ordering key only: higher means more recently started. On Linux this is
    /// the kernel start time in ticks since boot; elsewhere it is derived from
    /// elapsed time, so the values are comparable within a scan but not across
    /// platforms and not meaningful on their own.
    rank: u64,
    /// Wall-clock start, epoch milliseconds, for "running for 6m" in the UI.
    /// Whole-second precision: Linux's boot time and `ps`'s etime are both.
    started_ms: u64,
    zombie: bool,
}

/// One row of the process table, as much of it as the probe needs.
struct ProcRow {
    pid: u32,
    ppid: u32,
    pgrp: u32,
    rank: u64,
    started_ms: u64,
    zombie: bool,
}

/// Every process below `root`, for the liveness probe and its baselines.
///
/// Both have to come through here. A process only one way of looking finds
/// would be missing from the baseline and then reported as new work.
#[cfg(target_os = "linux")]
fn child_processes(root: u32) -> Vec<GroupProc> {
    if children_listed() {
        under_root(root, &descendant_rows(root))
    } else {
        under_root(root, &process_table())
    }
}

/// `ps` cannot select a subtree, so off Linux this is the whole table.
#[cfg(not(target_os = "linux"))]
fn child_processes(root: u32) -> Vec<GroupProc> {
    under_root(root, &process_table())
}

/// Whether this kernel lists a task's children in `/proc`, which is a build
/// option. Asked once, so every scan answers the same way.
#[cfg(target_os = "linux")]
fn children_listed() -> bool {
    static LISTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *LISTED.get_or_init(|| {
        let pid = std::process::id();
        Path::new(&format!("/proc/{pid}/task/{pid}/children")).exists()
    })
}

/// The rows below `root`, found by walking down from it.
///
/// A few dozen reads where the whole table is thousands. Each thread lists the
/// children it forked itself, so every task of a process is asked.
#[cfg(target_os = "linux")]
fn descendant_rows(root: u32) -> Vec<ProcRow> {
    let clock = Clock::read();
    let mut seen = HashSet::from([root]);
    let mut rows = Vec::new();
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        let Ok(tasks) = std::fs::read_dir(format!("/proc/{pid}/task")) else {
            continue;
        };
        for task in tasks.flatten() {
            let children = std::fs::read_to_string(task.path().join("children"));
            for child in children
                .unwrap_or_default()
                .split_whitespace()
                .filter_map(|pid| pid.parse::<u32>().ok())
            {
                if seen.insert(child) {
                    rows.extend(proc_row(child, &clock));
                    stack.push(child);
                }
            }
        }
    }
    rows
}

/// Signal `root`'s group and every process group started under it. `table` is
/// the whole process table, read before anything was signalled.
///
/// Its own group is no longer the whole tree: the CLI `setsid`s each Bash
/// shell, so a `kubectl` or `ansible-playbook` mid-run sits in a group of its
/// own and would outlive the chat, reparented to init. The tree is read before
/// anything is signalled, because once the CLI dies its children lose the
/// parent link that finds them. A foreign group is never signalled: only
/// groups whose leader is itself under `root`, plus stray members one by one.
fn signal_tree(root: u32, signal: libc::c_int, table: &[ProcRow]) {
    let procs = under_root(root, table);
    unsafe { libc::killpg(root as i32, signal) };
    for target in tree_signals(root, &procs) {
        match target {
            Signal::Group(pgid) => unsafe { libc::killpg(pgid as i32, signal) },
            Signal::Process(pid) => unsafe { libc::kill(pid as i32, signal) },
        };
    }
}

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Signal {
    Group(u32),
    Process(u32),
}

/// What `signal_tree` signals beyond `root`'s own group.
fn tree_signals(root: u32, procs: &[GroupProc]) -> Vec<Signal> {
    let pids: HashSet<u32> = procs.iter().map(|p| p.pid).collect();
    let mut signals: Vec<Signal> = procs
        .iter()
        .filter(|p| p.pgrp != root)
        .map(|p| {
            if pids.contains(&p.pgrp) {
                Signal::Group(p.pgrp)
            } else {
                Signal::Process(p.pid)
            }
        })
        .collect();
    signals.sort_unstable();
    signals.dedup();
    signals
}

/// The rows in `root`'s process group or descended from it by parent pid.
fn under_root(root: u32, rows: &[ProcRow]) -> Vec<GroupProc> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for row in rows {
        children.entry(row.ppid).or_default().push(row.pid);
    }
    let mut below = HashSet::new();
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        for &child in children.get(&pid).into_iter().flatten() {
            if below.insert(child) {
                stack.push(child);
            }
        }
    }
    rows.iter()
        .filter(|row| row.pid != root && (row.pgrp == root || below.contains(&row.pid)))
        .map(|row| GroupProc {
            pid: row.pid,
            ppid: row.ppid,
            pgrp: row.pgrp,
            rank: row.rank,
            started_ms: row.started_ms,
            zombie: row.zombie,
        })
        .collect()
}

/// What turns a kernel start time into a wall-clock one.
#[cfg(target_os = "linux")]
struct Clock {
    boot_secs: u64,
    ticks: u64,
}

#[cfg(target_os = "linux")]
impl Clock {
    fn read() -> Self {
        // starttime is in clock ticks since boot; `btime` anchors boot to the epoch.
        let boot_secs = std::fs::read_to_string("/proc/stat")
            .ok()
            .and_then(|stat| {
                stat.lines()
                    .find_map(|line| line.strip_prefix("btime "))
                    .and_then(|value| value.trim().parse::<u64>().ok())
            })
            .unwrap_or(0);
        let ticks = match unsafe { libc::sysconf(libc::_SC_CLK_TCK) } {
            n if n > 0 => n as u64,
            _ => 100,
        };
        Clock { boot_secs, ticks }
    }
}

/// One process's row. None for anything already gone.
#[cfg(target_os = "linux")]
fn proc_row(pid: u32, clock: &Clock) -> Option<ProcRow> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // comm may contain spaces or parens; fields resume after the last ')'.
    let rest = stat.rfind(')').map(|i| &stat[i + 1..])?;
    let fields: Vec<&str> = rest.split_whitespace().collect();
    // After comm: [0] state, [1] ppid, [2] pgrp, ..., [19] starttime.
    if fields.len() < 20 {
        return None;
    }
    let start_ticks: u64 = fields[19].parse().unwrap_or(0);
    Some(ProcRow {
        pid,
        ppid: fields[1].parse().unwrap_or(0),
        pgrp: fields[2].parse().unwrap_or(0),
        rank: start_ticks,
        started_ms: clock.boot_secs * 1000 + start_ticks * 1000 / clock.ticks,
        zombie: fields[0] == "Z",
    })
}

#[cfg(target_os = "linux")]
fn process_table() -> Vec<ProcRow> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let clock = Clock::read();
    entries
        .flatten()
        .filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| proc_row(pid, &clock))
        .collect()
}

/// `ps` stands in for `/proc`, which only Linux has. One sweep of the whole
/// table: the tree is small but unknown, and `ps` cannot select a subtree.
#[cfg(not(target_os = "linux"))]
fn process_table() -> Vec<ProcRow> {
    let mut rows = Vec::new();
    let Ok(output) = Command::new("ps")
        .args(["-Ao", "pid=,ppid=,pgid=,state=,etime="])
        .output()
    else {
        return rows;
    };
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 5 {
            continue;
        }
        let Ok(pid) = fields[0].parse::<u32>() else {
            continue;
        };
        let elapsed = parse_etime(fields[4]);
        rows.push(ProcRow {
            pid,
            ppid: fields[1].parse().unwrap_or(0),
            pgrp: fields[2].parse().unwrap_or(0),
            // `ps` offers elapsed time, not a boot-relative start, so invert it
            // to keep the Linux ordering: larger rank means started later.
            rank: u64::MAX - elapsed,
            started_ms: now_secs.saturating_sub(elapsed) * 1000,
            // macOS decorates state with flags like `Z+`, so match the prefix.
            zombie: fields[3].starts_with('Z'),
        });
    }
    rows
}

/// Parse a `ps -o etime` value (`[[dd-]hh:]mm:ss`) into seconds.
///
/// Only `process_table` off Linux calls this, but it stays compiled
/// everywhere so its tests run on any host.
#[cfg_attr(target_os = "linux", allow(dead_code))]
fn parse_etime(raw: &str) -> u64 {
    let (days, rest) = match raw.split_once('-') {
        Some((days, rest)) => (days.parse::<u64>().unwrap_or(0), rest),
        None => (0, raw),
    };
    let seconds = rest.split(':').fold(0u64, |acc, part| {
        acc * 60 + part.parse::<u64>().unwrap_or(0)
    });
    days * 86_400 + seconds
}

/// The processes the running turn started: whatever is alive that was not when
/// it opened, newest first.
fn fresh_work<'a>(procs: &'a [GroupProc], baseline: &HashSet<u32>) -> Vec<&'a GroupProc> {
    let mut fresh: Vec<&GroupProc> = procs
        .iter()
        .filter(|p| !p.zombie && !baseline.contains(&p.pid))
        .collect();
    fresh.sort_by_key(|p| std::cmp::Reverse(p.rank));
    fresh
}

/// `baseline` with everything now running added to it.
///
/// For the CLI's `init` frame. A prompt sent straight after the spawn has its
/// baseline taken before the CLI has started its MCP servers, which then read
/// as the turn's own work until the next one. No tool can have run before
/// `init`, so whatever is up by then is a helper. Added rather than replaced: a
/// helper seen at the send and missed now would come back as work.
fn with_helpers(baseline: &HashSet<u32>, procs: &[GroupProc]) -> HashSet<u32> {
    baseline
        .iter()
        .copied()
        .chain(procs.iter().map(|p| p.pid))
        .collect()
}

/// Whether a frame is the CLI announcing the session, as it does when a turn
/// opens and before the model is asked anything.
fn is_init(frame: &Value) -> bool {
    let field = |name| frame.get(name).and_then(Value::as_str);
    field("type") == Some("system") && field("subtype") == Some("init")
}

/// Process lines the probe sends per tick. Generous, because the pane folds
/// identical siblings: an ansible run with 16 forks and their `ssh` children
/// is 33 processes but a handful of lines.
const MAX_ACTIVITY_PROCESSES: usize = 64;

/// One running process, as the activity pane draws it into a tree.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActivityProcess {
    pid: u32,
    ppid: u32,
    started_ms: u64,
    /// Shaped for a glance: see `shape_argv`.
    command: String,
    /// The whole command line, for the hover title.
    full: String,
}

fn activity_process(proc: &GroupProc) -> Option<ActivityProcess> {
    let argv = argv_of(proc.pid)?;
    let command = shape_argv(&argv)?;
    Some(ActivityProcess {
        pid: proc.pid,
        ppid: proc.ppid,
        started_ms: proc.started_ms,
        command,
        full: cap_end(&flatten(&argv.join(" ")), MAX_FULL_CHARS),
    })
}

/// A pid's argv. None for anything already gone.
#[cfg(target_os = "linux")]
fn argv_of(pid: u32) -> Option<Vec<String>> {
    let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    Some(
        raw.split(|b| *b == 0)
            .filter(|part| !part.is_empty())
            .map(|part| String::from_utf8_lossy(part).into_owned())
            .collect(),
    )
}

/// Same from `ps`, which has already joined argv with spaces: splitting on
/// whitespace again is approximate, but only quoting is lost.
#[cfg(not(target_os = "linux"))]
fn argv_of(pid: u32) -> Option<Vec<String>> {
    // `-ww`: BSD `ps` truncates each line to the terminal width, and with no
    // terminal it truncates to 80 columns — which is well inside the length of
    // the `node .../claude ...` lines this exists to show.
    let output = Command::new("ps")
        .args(["-ww", "-o", "args=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    Some(
        String::from_utf8_lossy(&output.stdout)
            .split_whitespace()
            .map(str::to_string)
            .collect(),
    )
}

/// Only `/proc` keeps argv's word boundaries. Re-split from `ps`, a quoted
/// `-o "ProxyCommand=ssh -W %h:%p bastion"` is several words, and dropping
/// options by word would eat the wrong ones.
const ARGV_IS_EXACT: bool = cfg!(target_os = "linux");

const MAX_COMMAND_CHARS: usize = 200;
const MAX_FULL_CHARS: usize = 2000;

/// Interpreters whose script is the interesting name: `python3
/// /usr/bin/ansible-playbook -i ...` reads as `ansible-playbook -i ...`.
fn is_interpreter(name: &str) -> bool {
    let bare = name.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.');
    matches!(
        bare,
        "python" | "node" | "perl" | "ruby" | "bash" | "sh" | "zsh" | "dash"
    )
}

/// The options of the ssh family that consume the next word, per tool.
fn ssh_options_with_value(tool: &str) -> Option<&'static str> {
    match tool {
        "ssh" => Some("BbcDEeFIiJLlmOoPpQRSWw"),
        "scp" => Some("cDFiJloPSX"),
        "sftp" => Some("BbcDFiJloPRSsX"),
        _ => None,
    }
}

/// `ssh -C -o A=1 -o B=2 ... host cmd` as `ssh host cmd`: ansible's option
/// soup fills the line before the host it is talking to ever shows.
fn drop_ssh_options(args: &[String], with_value: &str) -> Vec<String> {
    let mut kept = Vec::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if !kept.is_empty() || !arg.starts_with('-') || arg.len() < 2 {
            kept.push(arg.clone());
            continue;
        }
        if arg == "--" {
            kept.extend(iter.by_ref().cloned());
            break;
        }
        // Flags cluster (`-tt`, `-Ci`); the first that takes a value ends the
        // cluster, with the value attached (`-oX=1`) or as the next word.
        for (index, flag) in arg.char_indices().skip(1) {
            if with_value.contains(flag) {
                if index + flag.len_utf8() == arg.len() {
                    iter.next();
                }
                break;
            }
        }
    }
    kept
}

fn base_name(word: &str) -> &str {
    // `ssh: /home/u/.ansible/cp/abc [mux]` is a retitled argv, not a path.
    if word.contains(char::is_whitespace) {
        return word;
    }
    word.rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(word)
}

/// Shape argv for one line in the activity pane: program names without their
/// directory, an interpreter folded into its script, ssh-family options
/// dropped, whitespace collapsed, and the middle cut if it is still long, so
/// both the program and its last arguments show. None for empty argv and for
/// our own permission-prompt server, which is a group member for the whole
/// session but never what the user is waiting on.
fn shape_argv(argv: &[String]) -> Option<String> {
    let (first, rest) = argv.split_first()?;
    if argv.iter().any(|arg| arg.contains("--permission-server")) {
        return None;
    }
    let (program, args) = match rest.split_first() {
        Some((script, args)) if is_interpreter(base_name(first)) && !script.starts_with('-') => {
            (base_name(script), args)
        }
        _ => (base_name(first), rest),
    };
    let args = match ssh_options_with_value(program) {
        Some(with_value) if ARGV_IS_EXACT => drop_ssh_options(args, with_value),
        _ => args.to_vec(),
    };
    let line = flatten(
        &std::iter::once(program.to_string())
            .chain(args)
            .collect::<Vec<_>>()
            .join(" "),
    );
    if line.is_empty() {
        return None;
    }
    Some(cap_middle(&line, MAX_COMMAND_CHARS))
}

fn flatten(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn cap_end(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let cut: String = text.chars().take(max).collect();
    format!("{cut}…")
}

/// Keep the head and the tail: a host or a path at the end is often the part
/// that tells two otherwise identical lines apart.
fn cap_middle(text: &str, max: usize) -> String {
    let count = text.chars().count();
    if count <= max {
        return text.to_string();
    }
    let tail_len = max / 3;
    let head_len = max - tail_len - 1;
    let head: String = text.chars().take(head_len).collect();
    let tail: String = text.chars().skip(count - tail_len).collect();
    format!("{head}…{tail}")
}

/// Client tags handed to the CLI as `CLAUDE_CODE_ENTRYPOINT`.
///
/// Left unset the CLI infers `sdk-cli` from `--print`, so every human-driven
/// mangouste turn lands in the automation bucket of usage dashboards, sat next
/// to cron jobs — the VS Code extension avoids that by identifying itself the
/// same way. The helper tag stays distinct on purpose: nobody is watching those
/// calls, and folding them into the interactive figure would only move the
/// distortion somewhere less visible. (Session naming carries no tag of its
/// own any more: it is a request on the chat's own process, billed with it,
/// as the extension's is.)
const ENTRYPOINT_CHAT: &str = "mangouste";

/// The chat tag, overridable for dashboards that only bucket the values the CLI
/// emits on its own and would file an unknown tag as automation regardless.
fn chat_entrypoint() -> String {
    match std::env::var("MANGOUSTE_ENTRYPOINT") {
        Ok(explicit) if !explicit.is_empty() => explicit,
        _ => ENTRYPOINT_CHAT.to_string(),
    }
}

/// The `claude` to run.
///
/// An absolute path rather than a bare name wherever one can be found: the last
/// resort leans on the child's PATH, and on a windowed macOS launch that PATH is
/// `/usr/bin:/bin:/usr/sbin:/sbin` — see `crate::env`.
///
/// `child_path_dirs` leads because it is what the word `claude` means in the
/// user's own terminal, which is the CLI they authenticated. It is empty off
/// macOS, so the order below is unchanged there.
pub(crate) fn claude_binary() -> String {
    if let Ok(explicit) = std::env::var("MANGOUSTE_CLAUDE_BIN") {
        if !explicit.is_empty() {
            return explicit;
        }
    }
    for dir in crate::env::child_path_dirs() {
        let candidate = dir.join("claude");
        if candidate.is_file() {
            return candidate.to_string_lossy().into_owned();
        }
    }
    if let Some(home) = dirs::home_dir() {
        for candidate in [
            home.join(".local/bin/claude"),
            home.join(".claude/local/claude"),
            home.join(".bun/bin/claude"),
            home.join(".volta/bin/claude"),
        ] {
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    // `/opt/homebrew` is Apple Silicon's Homebrew prefix and is on no default
    // PATH; `/usr/local` is Intel's, and also where a plain `npm -g` lands.
    for candidate in [
        "/opt/homebrew/bin/claude",
        "/usr/local/bin/claude",
        "/usr/bin/claude",
    ] {
        if std::path::Path::new(candidate).is_file() {
            return candidate.to_string();
        }
    }
    "claude".to_string()
}

/// Point the CLI at our own binary as its permission prompt tool.
///
/// Deliberately NOT combined with `--strict-mcp-config`: that would drop the
/// user's own configured servers, and those are exactly the tools the prompt
/// exists to approve.
fn write_permission_mcp_config(socket: &str, chat_id: &str) -> Option<PathBuf> {
    let exe = own_exe()?;
    let config = json!({
        "mcpServers": {
            "mangouste": {
                "command": exe.to_string_lossy(),
                "args": ["--permission-server", socket, "--permission-chat", chat_id],
            }
        }
    });
    let path = mcp_config_path(chat_id);
    std::fs::create_dir_all(path.parent()?).ok()?;
    std::fs::write(&path, config.to_string()).ok()?;
    Some(path)
}

/// Our own binary, as a path the CLI can actually spawn.
///
/// `current_exe` reads `/proc/self/exe`, which Linux renders as
/// `<path> (deleted)` once the running binary has been replaced — i.e. after any
/// reinstall or `cargo build` while the app is open. Spawning that literal path
/// fails with ENOENT, the permission server never connects, and because the CLI
/// was still told `--permission-prompt-tool mcp__mangouste__approve` every gated
/// tool call came back as "MCP tool ... not found" instead of a prompt. So the
/// marker is stripped and the result checked: no usable path means no prompt
/// tool flag at all, which is degraded but not broken.
fn own_exe() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    if exe.is_file() {
        return Some(exe);
    }
    // Replaced under us: the same path on disk is the new build.
    let raw = exe.to_string_lossy();
    let live = PathBuf::from(raw.strip_suffix(" (deleted)")?);
    if live.is_file() {
        return Some(live);
    }
    eprintln!(
        "mangouste: own binary is gone ({raw}); tool permission prompts are disabled until restart"
    );
    None
}

/// `resume_written` says whether the session being resumed has a transcript on
/// disk. A chat learns its session id from the CLI's first frames, before any
/// turn is written, so a tab closed or reloaded before its first prompt carries
/// an id `claude` never saved. `--resume` on that dies with "No conversation
/// found" and an `error_during_execution` result; `--session-id` starts it
/// fresh under the same id, so the tab and the rail still agree on it.
fn build_args(
    options: &StartOptions,
    permission_config: Option<&std::path::Path>,
    resume_written: bool,
) -> Vec<String> {
    let mut args = vec![
        "--print".into(),
        "--verbose".into(),
        "--input-format".into(),
        "stream-json".into(),
        "--output-format".into(),
        "stream-json".into(),
        // Without this the UI gets nothing until a whole assistant message
        // settles — long thinking reads as a hang.
        "--include-partial-messages".into(),
    ];
    if let Some(resume) = &options.resume {
        args.push(
            if resume_written {
                "--resume"
            } else {
                "--session-id"
            }
            .into(),
        );
        args.push(resume.clone());
    }
    if let Some(model) = &options.model {
        args.push("--model".into());
        args.push(model.clone());
    }
    if let Some(mode) = &options.permission_mode {
        args.push("--permission-mode".into());
        args.push(mode.clone());
    }
    // Without a prompt tool the CLI cannot ask, so anything with no matching
    // rule is silently denied — the model just sees "you haven't granted it yet".
    if let Some(config) = permission_config {
        args.push("--mcp-config".into());
        args.push(config.to_string_lossy().into_owned());
        args.push("--permission-prompt-tool".into());
        args.push("mcp__mangouste__approve".into());
    }
    if options.debug {
        args.push("--debug-file".into());
        args.push(
            debug_log_path(&options.chat_id)
                .to_string_lossy()
                .into_owned(),
        );
    }
    if let Some(extra) = &options.extra_args {
        args.extend(extra.iter().cloned());
    }
    args
}

/// A start's place in `ChatManager::starting`, given up on every exit path.
struct Turn<'a> {
    manager: &'a ChatManager,
    ticket: u64,
    cancelled: Arc<AtomicBool>,
}

impl<'a> Turn<'a> {
    /// Queue up, and wait until no earlier start is on the same chat or session.
    ///
    /// Waiting rather than refusing: the caller that arrives second is the one
    /// whose pane is on screen, and it attaches to what the first one spawned.
    fn wait(
        manager: &'a ChatManager,
        chat_id: &str,
        session: Option<&str>,
        owner: &str,
    ) -> Result<Self, String> {
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut starting = manager.starting.lock();
        let ticket = manager.next_ticket.fetch_add(1, Ordering::SeqCst);
        starting.push(Starting {
            ticket,
            chat_id: chat_id.to_string(),
            session: session.map(str::to_string),
            owner: owner.to_string(),
            cancelled: Arc::clone(&cancelled),
        });
        drop(starting);
        let turn = Turn {
            manager,
            ticket,
            cancelled,
        };
        loop {
            turn.still_wanted()?;
            let ahead = manager
                .starting
                .lock()
                .iter()
                .any(|start| start.ticket < ticket && start.collides(chat_id, session));
            if !ahead {
                return Ok(turn);
            }
            std::thread::sleep(END_POLL);
        }
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn still_wanted(&self) -> Result<(), String> {
        if self.cancelled() {
            return Err(CLOSED_WHILE_STARTING.into());
        }
        Ok(())
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.manager
            .starting
            .lock()
            .retain(|start| start.ticket != self.ticket);
    }
}

/// Start a chat, or attach to the one already running that id.
///
/// Not for the main thread, and nor is `restart`: a process still leaving the
/// same session is waited out first.
pub fn start(
    manager: &Arc<ChatManager>,
    owner: &str,
    options: StartOptions,
) -> Result<ChatStatus, String> {
    launch(manager, owner, options, false, &claude_binary())
}

/// End whatever runs under this id, and start it afresh once that is gone.
pub fn restart(
    manager: &Arc<ChatManager>,
    owner: &str,
    options: StartOptions,
) -> Result<ChatStatus, String> {
    launch(manager, owner, options, true, &claude_binary())
}

/// The body of both. `program` is the CLI to run, so a test can name another.
fn launch(
    manager: &Arc<ChatManager>,
    owner: &str,
    options: StartOptions,
    fresh: bool,
    program: &str,
) -> Result<ChatStatus, String> {
    // In line before the liveness check: two concurrent starts would otherwise
    // both find nothing live and both spawn, and the loser's insert would drop
    // the winner's Chat, orphaning its process.
    let turn = Turn::wait(manager, &options.chat_id, resumed_session(&options), owner)?;
    if fresh {
        // Restarting someone else's chat would kill a turn in a window the user
        // is not looking at, which is the one thing ownership exists to
        // prevent. The test is inside the take, so nothing can spawn under this
        // id between them.
        if let Some(ending) = manager.take(&options.chat_id, None, Some(owner))? {
            manager.end(&[ending], KILL_GRACE);
        }
    }
    {
        let chats = manager.chats.lock();
        if let Some(chat) = chats.get(&options.chat_id) {
            if chat.alive.load(Ordering::SeqCst) && chat.owner != owner {
                // A session belongs to one window. Attaching from another puts
                // two composers on one stdin and leaves the chat dying with a
                // window the user is not looking at — which is how a session
                // "went unresponsive" while its other pane was mid-turn. The
                // rail raises the owning window instead; this refuses the cases
                // that do not go through it, chiefly a restored tab strip that
                // still lists a session the other window has since opened.
                return Err(format!(
                    "this session is open in {}",
                    crate::windows::window_name(&chat.owner)
                ));
            }
            if chat.alive.load(Ordering::SeqCst) {
                let pending = manager
                    .permission
                    .lock()
                    .as_ref()
                    .map(|p| p.pending_for(&options.chat_id))
                    .unwrap_or_default();
                return Ok(chat.status(&options.chat_id, true, pending));
            }
        }
    }
    // The same session live under another id: a tab opened as "New session"
    // keeps its `new-N` chat id, and a reloaded window restores that tab under
    // the uuid instead. Another window's chat is refused, as above. This
    // window's is the orphan its reload left behind — a window never holds two
    // tabs for one session, `openSessionTab` dedupes by uuid — so it is ended
    // before the resume, rather than left appending to the same transcript.
    //
    // Not for a fork: the session it names is its parent, and ending that one
    // killed the turn that had just asked for the fork.
    let orphan = resumed_session(&options).and_then(|session| {
        manager
            .chats
            .lock()
            .iter()
            .find(|(chat_id, chat)| {
                **chat_id != options.chat_id
                    && chat.alive.load(Ordering::SeqCst)
                    && holds_session(chat_id, chat.session_id.lock().as_deref(), session)
            })
            .map(|(chat_id, chat)| (chat_id.clone(), chat.owner.clone()))
    });
    if let Some((orphan_id, orphan_owner)) = orphan {
        if orphan_owner != owner {
            return Err(format!(
                "this session is open in {}",
                crate::windows::window_name(&orphan_owner)
            ));
        }
        manager.kill(&orphan_id);
    }
    // Not live: clear any dead entry before spawning over it. A dead chat is
    // nobody's — its window may even be gone — so whichever window asks next
    // gets it, and becomes its owner by spawning the process it refers to.
    manager.kill(&options.chat_id);
    // A tab closed a moment ago leaves its CLI shutting down, and resuming over
    // it would put two of them on one transcript.
    manager.wait_gone(|ending| {
        !turn.cancelled()
            && (ending.chat_id == options.chat_id
                || resumed_session(&options).is_some_and(|session| ending.holds(session)))
    });
    turn.still_wanted()?;

    let instance = manager.next_instance.fetch_add(1, Ordering::SeqCst) + 1;
    let permission_config = manager
        .permission
        .lock()
        .as_ref()
        .and_then(|p| p.socket_path())
        .and_then(|socket| write_permission_mcp_config(&socket, &options.chat_id));

    // Truncate any previous run's debug log so the tail never replays it.
    if options.debug {
        let _ = std::fs::write(debug_log_path(&options.chat_id), "");
    }

    // Read once: the name recorded on the chat must be the one in its
    // environment, even if a switch lands between the two.
    let account = crate::account::current_name();
    // A session resumed on an account other than the one it was written on
    // needs its transcript where this account's CLI looks for it; without
    // that the check below finds nothing and the resume starts it fresh.
    if let Some(session) = options.resume.as_deref() {
        crate::account::carry_transcript(session, &account);
    }
    let mut command = Command::new(program);
    crate::env::with_child_path(&mut command);
    crate::account::apply_as(&mut command, &account);
    crate::priority::behind_the_window(&mut command);
    command
        .args(build_args(
            &options,
            permission_config.as_deref(),
            options
                .resume
                .as_deref()
                .and_then(transcript_path)
                .is_some(),
        ))
        .env("CLAUDE_CODE_ENTRYPOINT", chat_entrypoint())
        .current_dir(&options.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }

    let mut child = command
        .spawn()
        .map_err(|e| format!("failed to spawn claude: {e}"))?;

    let pid = child.id();
    let stdout = child.stdout.take().ok_or("no stdout on claude process")?;
    let stderr = child.stderr.take().ok_or("no stderr on claude process")?;
    let stdin = child.stdin.take().ok_or("no stdin on claude process")?;

    let child = Arc::new(Mutex::new(child));
    let session_id = Arc::new(Mutex::new(None::<String>));
    let alive = Arc::new(AtomicBool::new(true));
    let reaped = Arc::new(AtomicBool::new(false));
    let running = Arc::new(AtomicBool::new(false));
    let exit_code = Arc::new(Mutex::new(None));
    let title_candidate = Arc::new(Mutex::new(None::<String>));
    let titled = Arc::new(AtomicBool::new(false));
    let stdin = Arc::new(Mutex::new(stdin));
    // Unique on this process's stream, which is all a control request id has
    // to be; the frontend's own ids are `mangouste-<n>-<ms>`.
    let title_request_id = format!("mangouste-title-{instance}");
    // What was already running under the CLI when the turn opened. Made here
    // because two threads below write and read it. See "Tool liveness".
    let baseline = Arc::new(Mutex::new(HashSet::<u32>::new()));

    // stdout: one JSON object per line, forwarded verbatim.
    {
        let manager = Arc::clone(manager);
        let chat_id = options.chat_id.clone();
        let child = Arc::clone(&child);
        let session_id = Arc::clone(&session_id);
        let alive = Arc::clone(&alive);
        let reaped = Arc::clone(&reaped);
        let running = Arc::clone(&running);
        let exit_code = Arc::clone(&exit_code);
        let title_candidate = Arc::clone(&title_candidate);
        let titled = Arc::clone(&titled);
        let stdin = Arc::clone(&stdin);
        let title_request_id = title_request_id.clone();
        let baseline = Arc::clone(&baseline);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            // Bytes, not `lines()`: that iterator ends on the first non-UTF-8
            // byte, and this thread is the pipe's only reader — the child would
            // then block on its next write while `alive` still reports the chat
            // as accepting input.
            let mut buf = Vec::new();
            loop {
                match reader.read_until(b'\n', &mut buf) {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(_) => {
                        // A pipe error rather than EOF: nothing will drain
                        // stdout again, so signal the child instead of falling
                        // into a reap poll that a blocked write would never
                        // let finish. `reaped` is only set after this loop, so
                        // the pid is still ours to signal.
                        signal_tree(pid, libc::SIGTERM, &process_table());
                        let mut guard = child.lock();
                        let _ = guard.kill();
                        break;
                    }
                }
                let line = String::from_utf8_lossy(&buf).trim_end().to_string();
                buf.clear();
                if line.is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(&line) {
                    Ok(value) => {
                        if let Some(id) = value.get("session_id").and_then(|v| v.as_str()) {
                            let mut slot = session_id.lock();
                            if slot.as_deref() != Some(id) {
                                *slot = Some(id.to_string());
                            }
                        }
                        // Start naming the session the moment it can be
                        // named: the transcript appears just after the first
                        // user frame, and waiting for the turn to end left
                        // long first turns showing a bare uuid the whole time.
                        if !titled.load(Ordering::SeqCst) {
                            let candidate = title_candidate.lock().clone();
                            let session = session_id.lock().clone();
                            if let (Some(prompt), Some(sid)) = (candidate, session) {
                                match title_state(&sid) {
                                    TitleState::Untitled => {
                                        titled.store(true, Ordering::SeqCst);
                                        request_session_title(
                                            &stdin,
                                            &title_request_id,
                                            sid,
                                            prompt,
                                        );
                                    }
                                    TitleState::Named => titled.store(true, Ordering::SeqCst),
                                    TitleState::Missing => {}
                                }
                            }
                        } else if title_reply(&value, &title_request_id) == TitleReply::Empty {
                            // The CLI declined to name it, so the derived title
                            // goes in now rather than when the budget runs out.
                            // The frame still goes to the frontend below: the
                            // control channel there swallows ids it did not
                            // issue, so nothing renders.
                            let candidate = title_candidate.lock().clone();
                            let session = session_id.lock().clone();
                            if let (Some(prompt), Some(sid)) = (candidate, session) {
                                settle_title(&sid, &prompt);
                            }
                        }
                        if is_init(&value) {
                            let helpers = child_processes(pid);
                            let mut baseline = baseline.lock();
                            *baseline = with_helpers(&baseline, &helpers);
                        }
                        match turn_edge(&value) {
                            Some(false) => running.store(false, Ordering::SeqCst),
                            // A turn that opened without `send_frame` seeing
                            // it open. Left at "not running", a kill in the
                            // middle of it wrote no interrupt marker, the tool
                            // probe sat idle through it, and a pane attaching
                            // was told the session was at rest. The baseline
                            // is taken first, as `send_frame` takes it.
                            Some(true) if !running.load(Ordering::SeqCst) => {
                                *baseline.lock() =
                                    child_processes(pid).iter().map(|p| p.pid).collect();
                                running.store(true, Ordering::SeqCst);
                            }
                            _ => {}
                        }
                        // Before the frame is forwarded, so the pane hears the
                        // card withdrawn no later than it hears why.
                        manager.withdraw_resolved_asks(&chat_id, &value);
                        manager.emit(
                            &chat_id,
                            EVENT_MESSAGE,
                            json!({ "chatId": chat_id, "instance": instance, "payload": value }),
                        );
                    }
                    Err(_) => {
                        // Non-JSON on stdout is a CLI-level message, not a frame.
                        manager.emit(
                            &chat_id,
                            EVENT_STDERR,
                            json!({ "chatId": chat_id, "instance": instance, "line": line }),
                        );
                    }
                }
            }
            // Reap without holding the mutex across a blocking wait():
            // `signal_all` needs this lock, and wait() can take arbitrarily
            // long. try_wait is instant, so a poll loop keeps the lock
            // uncontended; `reaped` flips under the same lock so a recycled
            // pid is never signalled.
            let code = loop {
                let mut guard = child.lock();
                match guard.try_wait() {
                    Ok(Some(status)) => {
                        reaped.store(true, Ordering::SeqCst);
                        break status.code();
                    }
                    Ok(None) => {}
                    Err(_) => break None,
                }
                drop(guard);
                std::thread::sleep(std::time::Duration::from_millis(50));
            };
            alive.store(false, Ordering::SeqCst);
            running.store(false, Ordering::SeqCst);
            *exit_code.lock() = Some(code);
            manager.emit(
                &chat_id,
                EVENT_EXIT,
                json!({ "chatId": chat_id, "instance": instance, "code": code }),
            );
        });
    }

    // stderr: surfaced separately so spawn failures are visible in the UI.
    {
        let manager = Arc::clone(manager);
        let chat_id = options.chat_id.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            // Bytes for the same reason as stdout, and more pressingly here:
            // hooks and MCP servers inherit this pipe and can write raw bytes
            // to it, and a stderr nobody drains wedges the child mid-write.
            let mut buf = Vec::new();
            while reader.read_until(b'\n', &mut buf).unwrap_or(0) > 0 {
                let line = String::from_utf8_lossy(&buf).trim_end().to_string();
                buf.clear();
                manager.emit(
                    &chat_id,
                    EVENT_STDERR,
                    json!({ "chatId": chat_id, "instance": instance, "line": line }),
                );
            }
        });
    }

    // Tool liveness: name what is actually executing while a turn is running.
    // The baseline is taken as each turn opens (see `send_frame`, and the
    // stdout pump for a turn the CLI opens on its own) and added to when the
    // CLI says `init`, so session-lifetime helpers (MCP servers, the permission
    // bridge) accumulate into it and only work started during the turn is ever
    // reported. Idle ticks scan nothing: with many chats open, a per-second
    // walk each — a `ps` spawn each off Linux — bought nothing between turns.
    {
        let manager = Arc::clone(manager);
        let chat_id = options.chat_id.clone();
        let alive = Arc::clone(&alive);
        let running = Arc::clone(&running);
        let baseline = Arc::clone(&baseline);
        std::thread::spawn(move || {
            let mut last: (Option<String>, Option<String>, Vec<ActivityProcess>) =
                (None, None, Vec::new());
            while alive.load(Ordering::SeqCst) {
                std::thread::sleep(std::time::Duration::from_millis(1000));
                if !running.load(Ordering::SeqCst) {
                    if last.0.is_some() {
                        last = (None, None, Vec::new());
                        manager.emit(
                            &chat_id,
                            EVENT_TOOL_ACTIVITY,
                            json!({
                                "chatId": chat_id,
                                "instance": instance,
                                "command": null,
                                "output": null,
                                "processes": [],
                            }),
                        );
                    }
                    continue;
                }
                let procs = child_processes(pid);
                let fresh = fresh_work(&procs, &baseline.lock());
                // Everything running, newest first, for the pane that shows it
                // all: a `$(...)` or `| grep` keeps the output file empty until
                // the pipeline ends, and then the processes are the only news.
                let mut processes: Vec<ActivityProcess> =
                    fresh.iter().filter_map(|p| activity_process(p)).collect();
                let command = processes.first().map(|p| p.command.clone());
                // Past the cap, keep the oldest: they are the roots the pane's
                // tree hangs from, and the newest are leaves, usually copies of
                // each other that the pane folds anyway.
                let excess = processes.len().saturating_sub(MAX_ACTIVITY_PROCESSES);
                processes.drain(..excess);
                // Newest first, like the command: in `cmd > log | ...` the
                // innermost writer is the one whose output is worth following.
                let output = command.as_ref().and_then(|_| {
                    fresh
                        .iter()
                        .find_map(|p| crate::tail::output_file_of(p.pid))
                });
                let current = (command, output, processes);
                if current != last {
                    manager.emit(
                        &chat_id,
                        EVENT_TOOL_ACTIVITY,
                        json!({
                            "chatId": chat_id,
                            "instance": instance,
                            "command": current.0,
                            "output": current.1,
                            "processes": current.2,
                        }),
                    );
                    last = current;
                }
            }
        });
    }

    // Network-level debug: tail the CLI's `--debug-file` into events. Polling
    // rather than inotify — the file may not exist yet when this thread starts,
    // and 300ms is plenty for a log meant for human eyes.
    if options.debug {
        use std::io::{Read, Seek, SeekFrom};
        let manager = Arc::clone(manager);
        let chat_id = options.chat_id.clone();
        let alive = Arc::clone(&alive);
        let path = debug_log_path(&options.chat_id);
        std::thread::spawn(move || {
            let mut offset: u64 = 0;
            // Partial trailing line, kept as bytes until its newline arrives:
            // a multi-byte char can straddle two ticks, and lossy-decoding
            // each chunk on its own would mangle it into replacement chars.
            let mut carry: Vec<u8> = Vec::new();
            while alive.load(Ordering::SeqCst) {
                std::thread::sleep(std::time::Duration::from_millis(300));
                let Ok(mut file) = std::fs::File::open(&path) else {
                    continue;
                };
                let len = file.metadata().map(|m| m.len()).unwrap_or(0);
                if len <= offset {
                    continue;
                }
                if file.seek(SeekFrom::Start(offset)).is_err() {
                    continue;
                }
                let mut chunk = Vec::new();
                if file.read_to_end(&mut chunk).is_err() {
                    continue;
                }
                // Advance by what was read, not to `len`: the CLI can append
                // between the metadata call and the read, and `read_to_end`
                // consumes past `len` — so resetting the cursor to it re-emitted
                // everything after `len` on the next tick.
                offset += chunk.len() as u64;
                carry.extend_from_slice(&chunk);
                while let Some(newline) = carry.iter().position(|b| *b == b'\n') {
                    let line = String::from_utf8_lossy(&carry[..newline])
                        .trim_end()
                        .to_string();
                    carry.drain(..=newline);
                    if !line.is_empty() {
                        manager.emit(
                            &chat_id,
                            EVENT_DEBUG,
                            json!({ "chatId": chat_id, "instance": instance, "line": line }),
                        );
                    }
                }
            }
        });
    }

    let chat = Chat {
        instance,
        owner: owner.to_string(),
        cwd: options.cwd.clone(),
        child,
        stdin,
        session_id,
        pid,
        permission_mode: options.permission_mode.clone(),
        account,
        alive,
        reaped,
        running,
        baseline,
        exit_code,
        title_candidate,
        titled,
    };
    let status = chat.status(&options.chat_id, false, Vec::new());
    let mut chats = manager.chats.lock();
    // Read under the lock a kill takes the chat out with: closed before this,
    // and the kill found nothing to end, so it is ended here.
    if turn.cancelled() {
        let ending = manager.begin_ending(&options.chat_id, chat);
        drop(chats);
        manager.forget(&options.chat_id);
        manager.end_behind(ending);
        return Err(CLOSED_WHILE_STARTING.into());
    }
    chats.insert(options.chat_id.clone(), chat);
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_in_chat_id_reads_only_a_uuid_tail() {
        let uuid = "4a403a9e-a4af-4dad-90f4-80fe6a22a0b6";
        assert_eq!(session_in_chat_id(&format!("main|repo|{uuid}")), Some(uuid));
        assert_eq!(session_in_chat_id("main|repo|new-3"), None);
        assert_eq!(session_in_chat_id(uuid), None);
        assert_eq!(
            session_in_chat_id("main|4a403a9e0a4af04dad090f4080fe6a22a0b6"),
            None
        );
    }

    fn options() -> StartOptions {
        StartOptions {
            chat_id: "c1".into(),
            cwd: "/home/user/workspace/demo".into(),
            resume: None,
            model: None,
            permission_mode: None,
            extra_args: None,
            debug: false,
        }
    }

    const SESSION: &str = "279b648d-896f-4ac8-9101-604cf933626f";

    #[test]
    fn a_resumed_chat_holds_the_session_named_in_its_id() {
        let id = format!("chat|/home/user/demo|{SESSION}");
        assert!(holds_session(&id, None, SESSION));
    }

    #[test]
    fn a_new_chat_holds_the_session_the_cli_reported() {
        // The id says `new-3` forever; the uuid only ever arrives over stdout.
        let id = "chat|/home/user/demo|window-2:new-3";
        assert!(holds_session(id, Some(SESSION), SESSION));
    }

    #[test]
    fn a_chat_on_another_session_is_not_a_match() {
        let other = "0f4c1d40-0000-4000-8000-000000000001";
        let id = format!("chat|/home/user/demo|{other}");
        assert!(!holds_session(&id, Some(other), SESSION));
        assert!(!holds_session("chat|/home/user/demo|new-1", None, SESSION));
    }

    /// The suffix is matched with its separator, so a session whose uuid ends
    /// another one's text cannot claim it.
    #[test]
    fn the_id_match_is_on_a_whole_segment() {
        let id = format!("chat|/home/user/demo|x{SESSION}");
        assert!(!holds_session(&id, None, SESSION));
    }

    #[test]
    fn a_plain_resume_is_a_second_writer_on_its_session() {
        let mut options = options();
        assert_eq!(resumed_session(&options), None);
        options.resume = Some(SESSION.into());
        assert_eq!(resumed_session(&options), Some(SESSION));
        // Other flags beside it change nothing.
        options.extra_args = Some(vec!["--effort".into(), "high".into()]);
        assert_eq!(resumed_session(&options), Some(SESSION));
    }

    /// `fork_session` starts the fork while its parent is mid-turn on the tool
    /// call that asked for it. Taken for a reload orphan of the same session,
    /// the parent was killed (or, from another window, the fork was refused).
    #[test]
    fn a_fork_leaves_the_session_it_copies_alone() {
        let mut options = options();
        options.resume = Some(SESSION.into());
        options.extra_args = Some(vec!["--effort".into(), "high".into(), FORK_FLAG.into()]);
        assert_eq!(resumed_session(&options), None);
    }

    #[test]
    fn etime_parses_every_ps_shape() {
        assert_eq!(parse_etime("05"), 5);
        assert_eq!(parse_etime("12:34"), 12 * 60 + 34);
        assert_eq!(parse_etime("01:02:03"), 3_600 + 2 * 60 + 3);
        assert_eq!(
            parse_etime("2-03:04:05"),
            2 * 86_400 + 3 * 3_600 + 4 * 60 + 5
        );
    }

    #[test]
    fn etime_shape_it_cannot_read_sorts_as_newest() {
        // Garbage yields 0 elapsed, so `u64::MAX - 0` ranks it first. Better to
        // surface an unparsed process than to hide it behind older ones.
        assert_eq!(parse_etime(""), 0);
        assert_eq!(parse_etime("what"), 0);
    }

    #[test]
    fn tree_signals_reach_setsid_shells_but_no_foreign_group() {
        let proc = |pid, pgrp| GroupProc {
            pid,
            ppid: 0,
            pgrp,
            rank: 0,
            started_ms: 0,
            zombie: false,
        };
        let procs = vec![
            proc(101, 100), // in the CLI's group: the killpg on root covers it
            proc(200, 200), // setsid'd shell, leads its group
            proc(201, 200), // its command
            proc(301, 999), // joined a group led outside the tree
        ];
        assert_eq!(
            tree_signals(100, &procs),
            vec![Signal::Group(200), Signal::Process(301)]
        );
    }

    /// Poll until `ready`, or fail saying what never happened.
    fn wait_for(what: &str, ready: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !ready() {
            assert!(Instant::now() < deadline, "never saw {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Real processes: a shell that `setsid`s a child, as the CLI does for
    /// each Bash call. Returns the shell and that child's pid.
    #[cfg(target_os = "linux")]
    fn shell_with_a_setsid_child() -> (Child, u32) {
        use std::os::unix::process::CommandExt;
        let shell = Command::new("sh")
            .args(["-c", "setsid sleep 30 & wait"])
            .process_group(0)
            .spawn()
            .expect("sh");
        let root = shell.id();
        let find = || {
            under_root(root, &process_table())
                .into_iter()
                .find(|p| p.pgrp != root)
                .map(|p| p.pid)
        };
        wait_for("the setsid child", || find().is_some());
        let sleeper = find().expect("setsid child");
        (shell, sleeper)
    }

    /// The child must not survive the shell's teardown.
    #[cfg(target_os = "linux")]
    #[test]
    fn signal_tree_reaches_a_setsid_child() {
        let (mut shell, sleeper) = shell_with_a_setsid_child();
        signal_tree(shell.id(), libc::SIGTERM, &process_table());
        let _ = shell.wait();
        // Gone, or a zombie waiting on init to reap it.
        wait_for("the setsid child gone", || {
            !std::fs::read_to_string(format!("/proc/{sleeper}/stat"))
                .is_ok_and(|stat| !stat.contains(") Z "))
        });
    }

    /// The probe walks down from the CLI instead of reading every process.
    #[cfg(target_os = "linux")]
    #[test]
    fn child_walk_matches_the_full_scan() {
        let (mut shell, sleeper) = shell_with_a_setsid_child();
        let root = shell.id();
        let rows = |procs: Vec<GroupProc>| {
            let mut rows: Vec<_> = procs
                .iter()
                .map(|p| (p.pid, p.ppid, p.pgrp, p.rank, p.started_ms))
                .collect();
            rows.sort_unstable();
            rows
        };
        let walked = rows(under_root(root, &descendant_rows(root)));
        let scanned = rows(under_root(root, &process_table()));
        signal_tree(root, libc::SIGTERM, &process_table());
        let _ = shell.wait();
        assert!(walked.iter().any(|row| row.0 == sleeper), "{walked:?}");
        assert_eq!(walked, scanned);
    }

    fn proc_started(pid: u32, rank: u64) -> GroupProc {
        GroupProc {
            pid,
            ppid: 100,
            pgrp: 100,
            rank,
            started_ms: 0,
            zombie: false,
        }
    }

    /// A prompt sent right behind the spawn: the baseline is empty, and the MCP
    /// server that comes up before `init` is not the turn's work.
    #[test]
    fn init_adds_helpers_started_after_the_send_to_the_baseline() {
        assert!(is_init(&json!({ "type": "system", "subtype": "init" })));
        assert!(!is_init(&json!({ "type": "system", "subtype": "status" })));
        let at_send = HashSet::from([90]);
        let server = proc_started(101, 1);
        let baseline = with_helpers(&at_send, &[server]);
        // Added to what the send saw, not in place of it.
        assert_eq!(baseline, HashSet::from([90, 101]));
        let running = [proc_started(90, 0), proc_started(101, 1)];
        assert!(fresh_work(&running, &baseline).is_empty());
    }

    #[test]
    fn work_started_after_init_is_still_reported() {
        let baseline = with_helpers(&HashSet::new(), &[proc_started(101, 1)]);
        let running = [
            proc_started(101, 1),
            proc_started(200, 2),
            proc_started(201, 3),
        ];
        let fresh: Vec<u32> = fresh_work(&running, &baseline)
            .iter()
            .map(|p| p.pid)
            .collect();
        assert_eq!(fresh, [201, 200]);
    }

    /* ---------- teardown, on real processes ---------- */

    /// A script standing in for the CLI, in a directory of its own.
    ///
    /// It says it is up by writing `up`, and the tests read what else it wrote.
    /// Every script loops only while its own file is there, so a test that
    /// fails leaves nothing running once the directory is dropped.
    struct FakeCli {
        dir: PathBuf,
        program: String,
    }

    impl FakeCli {
        fn new(name: &str, body: &str) -> Self {
            let dir =
                std::env::temp_dir().join(format!("mangouste-chats-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("temp dir");
            let program = dir.join("cli").to_string_lossy().into_owned();
            let script = format!("#!/bin/sh\n{body}\n");
            // Written by a child, not here: another test forking while this
            // process had the file open would make running it "text file busy".
            let written = Command::new("sh")
                .args(["-c", "printf %s \"$1\" > \"$2\" && chmod +x \"$2\"", "sh"])
                .args([&script, &program])
                .status()
                .expect("sh");
            assert!(written.success());
            FakeCli { dir, program }
        }

        fn launch(
            &self,
            manager: &Arc<ChatManager>,
            chat_id: &str,
            fresh: bool,
        ) -> Result<ChatStatus, String> {
            let options = StartOptions {
                chat_id: chat_id.into(),
                cwd: self.dir.to_string_lossy().into_owned(),
                ..options()
            };
            launch(manager, "main", options, fresh, &self.program)
        }

        /// Launch, and wait until the script has its traps in place.
        fn up(&self, manager: &Arc<ChatManager>, chat_id: &str) -> ChatStatus {
            let _ = std::fs::remove_file(self.dir.join("up"));
            let status = self.launch(manager, chat_id, false).expect("launch");
            wait_for("the script up", || self.dir.join("up").exists());
            status
        }

        fn log(&self) -> String {
            std::fs::read_to_string(self.dir.join("log")).unwrap_or_default()
        }
    }

    impl Drop for FakeCli {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Takes a moment over its shutdown, as the CLI does.
    const SLOW_TO_LEAVE: &str = "echo start >> log
trap 'sleep 0.3; echo end >> log; exit 0' TERM
touch up
while [ -e cli ]; do sleep 0.02; done";

    /// Does not listen when asked to leave.
    const DEAF: &str = "trap '' TERM
touch up
while [ -e cli ]; do sleep 0.02; done";

    fn gone(pid: u32) -> bool {
        unsafe { libc::kill(pid as i32, 0) != 0 }
    }

    #[test]
    fn kill_lets_a_child_finish_its_term_handler() {
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("term-handler", SLOW_TO_LEAVE);
        let status = cli.up(&manager, "c1");
        manager.kill("c1");
        assert_eq!(cli.log(), "start\nend\n");
        assert!(gone(status.pid.expect("pid")));
        assert!(manager.ending.lock().is_empty());
    }

    #[test]
    fn kill_escalates_on_a_child_that_ignores_term() {
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("ignores-term", DEAF);
        let status = cli.up(&manager, "c1");
        let ending = manager.take("c1", None, None).unwrap().expect("a chat");
        let started = Instant::now();
        manager.end(&[ending], Duration::from_millis(200));
        assert!(started.elapsed() >= Duration::from_millis(200));
        assert!(gone(status.pid.expect("pid")));
        assert!(manager.ending.lock().is_empty());
    }

    /// Two CLIs on one transcript is what the wait is for: the first one's last
    /// line has to land before the second one starts.
    #[test]
    fn restart_waits_for_the_old_process() {
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("restart", SLOW_TO_LEAVE);
        let first = cli.up(&manager, "c1");
        let second = cli.launch(&manager, "c1", true).expect("restart");
        assert_ne!(first.instance, second.instance);
        wait_for("the second start", || {
            cli.log().matches("start").count() == 2
        });
        assert_eq!(cli.log(), "start\nend\nstart\n");
        manager.kill("c1");
    }

    /// Another window asking in those seconds must not be told it is free.
    #[test]
    fn a_restarting_session_keeps_its_owner() {
        const SESSION: &str = "2f8c1d40-0000-4000-8000-0000000000a1";
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("restart-owner", SLOW_TO_LEAVE);
        let chat_id = format!("chat|/r|{SESSION}");
        cli.up(&manager, &chat_id);
        assert_eq!(manager.owner_of_session(SESSION).as_deref(), Some("main"));
        std::thread::scope(|scope| {
            let restart = scope.spawn(|| {
                let options = StartOptions {
                    chat_id: chat_id.clone(),
                    cwd: cli.dir.to_string_lossy().into_owned(),
                    resume: Some(SESSION.into()),
                    ..options()
                };
                launch(&manager, "main", options, true, &cli.program)
            });
            wait_for("the old process on its way out", || {
                !manager.ending.lock().is_empty()
            });
            assert!(manager.chats.lock().is_empty());
            assert_eq!(manager.owner_of_session(SESSION).as_deref(), Some("main"));
            restart.join().expect("restart thread").expect("restart");
        });
        manager.kill(&chat_id);
        assert_eq!(manager.owner_of_session(SESSION), None);
    }

    /// Two accounts with a copy of one session each: the last word belongs to
    /// the copy the process was writing.
    #[test]
    fn a_transcript_is_looked_up_under_the_root_it_is_asked_of() {
        let base = std::env::temp_dir().join(format!("mangouste-two-roots-{}", std::process::id()));
        let path_in = |account: &str| base.join(account).join("-r").join("s.jsonl");
        for account in ["a", "b"] {
            let path = path_in(account);
            std::fs::create_dir_all(path.parent().expect("dir")).expect("mkdir");
            std::fs::write(&path, "{}\n").expect("write");
        }
        assert_eq!(transcript_in(&base.join("a"), "s"), Some(path_in("a")));
        assert_eq!(transcript_in(&base.join("b"), "s"), Some(path_in("b")));
        assert_eq!(transcript_in(&base.join("none"), "s"), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// The tab was closed and opened again: the kill has returned, the process
    /// has not left.
    #[test]
    fn a_start_waits_for_a_closed_tabs_process() {
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("reopen", SLOW_TO_LEAVE);
        cli.up(&manager, "c1");
        manager.kill_for("c1", None, "main").expect("kill");
        assert_eq!(cli.log(), "start\n");
        cli.launch(&manager, "c1", false).expect("start");
        wait_for("the second start", || {
            cli.log().matches("start").count() == 2
        });
        assert_eq!(cli.log(), "start\nend\nstart\n");
        manager.kill("c1");
    }

    #[test]
    fn a_tab_closed_while_it_starts_leaves_nothing_running() {
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("closed-early", SLOW_TO_LEAVE);
        cli.up(&manager, "c1");
        manager.kill_for("c1", None, "main").expect("kill");
        // Waits on the one above, and its tab goes before that is over.
        let refused = std::thread::scope(|scope| {
            let start = scope.spawn(|| cli.launch(&manager, "c1", false));
            wait_for("the start in line", || !manager.starting.lock().is_empty());
            manager.kill_for("c1", None, "main").expect("kill");
            start.join().expect("start thread")
        });
        assert_eq!(refused.unwrap_err(), CLOSED_WHILE_STARTING);
        assert!(manager.chats.lock().is_empty());
        assert!(manager.starting.lock().is_empty());
        manager.wait_gone(|_| true);
        assert_eq!(cli.log(), "start\nend\n");
    }

    #[test]
    fn a_second_start_attaches_to_the_first() {
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("two-starts", SLOW_TO_LEAVE);
        let statuses: Vec<ChatStatus> = std::thread::scope(|scope| {
            let starts = [(); 2].map(|()| scope.spawn(|| cli.launch(&manager, "c1", false)));
            starts
                .into_iter()
                .map(|start| start.join().expect("start thread").expect("start"))
                .collect()
        });
        assert_eq!(statuses[0].pid, statuses[1].pid);
        assert_eq!(statuses.iter().filter(|s| s.attached).count(), 1);
        manager.kill_all(Instant::now());
    }

    /// Closing the last window: its own sweep has the chat out of the map and
    /// is still reading the process table when the exit handler runs.
    #[test]
    fn kill_all_waits_for_a_chat_another_thread_is_ending() {
        let manager = Arc::new(ChatManager::default());
        let cli = FakeCli::new("exit-race", SLOW_TO_LEAVE);
        let status = cli.up(&manager, "c1");
        let ending = manager.take("c1", None, None).unwrap().expect("a chat");
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(150));
                manager.end(&[ending], KILL_GRACE);
            });
            manager.kill_all(Instant::now() + Duration::from_secs(10));
            assert_eq!(cli.log(), "start\nend\n");
            assert!(gone(status.pid.expect("pid")));
        });
    }

    /// Side by side, not one grace period after another.
    #[test]
    fn kill_all_ends_every_chat_against_one_deadline() {
        let manager = Arc::new(ChatManager::default());
        let clis: Vec<FakeCli> = (0..4)
            .map(|n| FakeCli::new(&format!("deadline-{n}"), DEAF))
            .collect();
        let pids: Vec<u32> = clis
            .iter()
            .enumerate()
            .map(|(n, cli)| cli.up(&manager, &format!("c{n}")).pid.expect("pid"))
            .collect();
        let started = Instant::now();
        manager.kill_all(started + Duration::from_millis(400));
        let took = started.elapsed();
        assert!(took >= Duration::from_millis(400), "{took:?}");
        assert!(took < Duration::from_millis(1200), "{took:?}");
        assert!(pids.into_iter().all(gone));
    }

    #[test]
    fn under_root_follows_setsid_shells_by_parent() {
        let row = |pid, ppid, pgrp| ProcRow {
            pid,
            ppid,
            pgrp,
            rank: pid as u64,
            started_ms: 0,
            zombie: false,
        };
        let rows = vec![
            row(100, 1, 100),   // the CLI
            row(101, 100, 100), // an MCP server in its group
            row(200, 100, 200), // a Bash shell in a session of its own
            row(201, 200, 200), // what that shell runs
            row(300, 1, 300),   // unrelated
            row(400, 1, 100),   // reparented, still in the group
        ];
        let mut pids: Vec<u32> = under_root(100, &rows).iter().map(|p| p.pid).collect();
        pids.sort_unstable();
        assert_eq!(pids, vec![101, 200, 201, 400]);
    }

    fn argv(line: &str) -> Vec<String> {
        line.split(' ').map(str::to_string).collect()
    }

    #[test]
    fn shape_argv_collapses_and_caps_in_the_middle() {
        assert_eq!(
            shape_argv(&argv("/usr/bin/git  status")).as_deref(),
            Some("git status")
        );
        assert_eq!(shape_argv(&[]), None);
        assert_eq!(shape_argv(&argv("claude --permission-server /tmp/s")), None);
        let long = format!("{} tail-host", "x".repeat(300));
        let shaped = shape_argv(&argv(&long)).expect("shaped");
        assert_eq!(shaped.chars().count(), MAX_COMMAND_CHARS);
        assert!(shaped.starts_with("xxx"));
        assert!(shaped.ends_with(" tail-host"));
        assert!(shaped.contains('…'));
    }

    #[test]
    fn shape_argv_folds_an_interpreter_into_its_script() {
        assert_eq!(
            shape_argv(&argv(
                "/usr/bin/python3 /usr/bin/ansible-playbook -i inv.yaml"
            ))
            .as_deref(),
            Some("ansible-playbook -i inv.yaml")
        );
        assert_eq!(
            shape_argv(&argv("bash /tmp/s/rollout.sh rs-prod")).as_deref(),
            Some("rollout.sh rs-prod")
        );
        assert_eq!(
            shape_argv(&argv("/bin/bash -c true")).as_deref(),
            Some("bash -c true")
        );
        assert_eq!(
            shape_argv(&argv("python3.11 -m http.server")).as_deref(),
            Some("python3.11 -m http.server")
        );
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn shape_argv_drops_ssh_options_so_the_host_shows() {
        assert_eq!(
            shape_argv(&argv(
                "ssh -C -o ControlMaster=auto -o ControlPersist=60s -i key -oUser=ubuntu -tt 10.0.0.1 /bin/sh -c 'x -o y'"
            ))
            .as_deref(),
            Some("ssh 10.0.0.1 /bin/sh -c 'x -o y'")
        );
        assert_eq!(
            shape_argv(&argv("sftp -b - -C -o A=1 [10.0.0.2]")).as_deref(),
            Some("sftp [10.0.0.2]")
        );
        // A retitled ControlMaster keeps its title whole.
        let mux = vec!["ssh: /home/u/.ansible/cp/abc [mux]".to_string()];
        assert_eq!(
            shape_argv(&mux).as_deref(),
            Some("ssh: /home/u/.ansible/cp/abc [mux]")
        );
    }

    #[test]
    fn user_extra_args_still_land_last() {
        let mut options = options();
        options.extra_args = Some(vec!["--fallback-model".into(), "haiku".into()]);
        let args = build_args(&options, None, false);
        assert_eq!(args.last().map(String::as_str), Some("haiku"));
    }

    #[test]
    fn resume_without_transcript_starts_fresh_under_the_same_id() {
        let mut options = options();
        options.resume = Some("debe6876-0000-4000-8000-000000000000".into());
        let flag_for = |written| {
            let args = build_args(&options, None, written);
            let at = args
                .iter()
                .position(|a| a == "debe6876-0000-4000-8000-000000000000")
                .expect("id passed");
            args[at - 1].clone()
        };
        assert_eq!(flag_for(true), "--resume");
        assert_eq!(flag_for(false), "--session-id");
    }

    #[test]
    fn title_request_is_the_extensions() {
        let frame = title_request_frame("mangouste-title-7", "fix the sidebar");
        assert_eq!(frame["type"], "control_request");
        assert_eq!(frame["request_id"], "mangouste-title-7");
        assert_eq!(frame["request"]["subtype"], "generate_session_title");
        assert_eq!(frame["request"]["description"], "fix the sidebar");
        assert_eq!(frame["request"]["persist"], true);
    }

    #[test]
    fn title_reply_reads_only_its_own_response() {
        let ours = |inner: Value| {
            json!({
                "type": "control_response",
                "response": { "subtype": "success", "request_id": "t1", "response": inner }
            })
        };
        assert_eq!(
            title_reply(&ours(json!({ "title": "Sidebar reorder" })), "t1"),
            TitleReply::Named
        );
        // Under ten characters the CLI's generator answers with no title.
        assert_eq!(
            title_reply(&ours(json!({ "title": null })), "t1"),
            TitleReply::Empty
        );
        assert_eq!(
            title_reply(&ours(json!({ "title": "  " })), "t1"),
            TitleReply::Empty
        );
        assert_eq!(
            title_reply(&ours(json!({ "title": "x" })), "t2"),
            TitleReply::Other
        );
        let error = json!({
            "type": "control_response",
            "response": { "subtype": "error", "request_id": "t1", "error": "unknown subtype" }
        });
        assert_eq!(title_reply(&error, "t1"), TitleReply::Empty);
        assert_eq!(
            title_reply(&json!({ "type": "assistant" }), "t1"),
            TitleReply::Other
        );
    }

    #[test]
    fn user_text_keeps_the_prompt_as_typed() {
        let frame = json!({ "type": "user", "message": { "role": "user", "content": [
            { "type": "image", "source": {} },
            { "type": "text", "text": "  why does   this\nfail?  " }
        ] } });
        assert_eq!(
            user_text_of(&frame).as_deref(),
            Some("why does   this\nfail?")
        );
        let image_only = json!({ "type": "user", "message": { "role": "user", "content": [
            { "type": "image", "source": {} }
        ] } });
        assert_eq!(user_text_of(&image_only), None);
        let plain = json!({ "type": "user", "message": { "role": "user", "content": "hello" } });
        assert_eq!(user_text_of(&plain).as_deref(), Some("hello"));
    }

    #[test]
    fn a_result_closes_the_turn_and_a_main_thread_answer_opens_one() {
        assert_eq!(
            turn_edge(&json!({ "type": "result", "subtype": "success" })),
            Some(false)
        );
        // A queued message's own turn, or one the CLI started: no user frame
        // came first, so this is the first thing that says a turn is running.
        let started = json!({
            "type": "stream_event",
            "parent_tool_use_id": null,
            "event": { "type": "message_start" }
        });
        assert_eq!(turn_edge(&started), Some(true));
        // Older frames carry no parent field at all.
        let bare = json!({ "type": "stream_event", "event": { "type": "message_start" } });
        assert_eq!(turn_edge(&bare), Some(true));
    }

    #[test]
    fn frames_that_are_not_a_turn_edge_change_nothing() {
        // A subagent answering is its parent's tool call, not this turn.
        let nested = json!({
            "type": "stream_event",
            "parent_tool_use_id": "toolu_1",
            "event": { "type": "message_start" }
        });
        assert_eq!(turn_edge(&nested), None);
        let delta = json!({
            "type": "stream_event",
            "event": { "type": "content_block_delta", "delta": { "type": "text_delta" } }
        });
        assert_eq!(turn_edge(&delta), None);
        assert_eq!(
            turn_edge(&json!({ "type": "assistant", "message": {} })),
            None
        );
        assert_eq!(
            turn_edge(&json!({ "type": "system", "subtype": "init" })),
            None
        );
        assert_eq!(turn_edge(&json!({ "no": "type" })), None);
    }

    #[test]
    fn tool_result_ids_reads_every_result_a_user_frame_carries() {
        let frame = json!({ "type": "user", "message": { "role": "user", "content": [
            { "type": "tool_result", "tool_use_id": "toolu_1", "is_error": true, "content": "x" },
            { "type": "text", "text": "note" },
            { "type": "tool_result", "tool_use_id": "toolu_2", "content": [] },
            { "type": "tool_result" }
        ] } });
        assert_eq!(tool_result_ids(&frame), ["toolu_1", "toolu_2"]);

        // A typed prompt, and a frame with no message at all, answer no call.
        let plain = json!({ "type": "user", "message": { "role": "user", "content": "hello" } });
        assert!(tool_result_ids(&plain).is_empty());
        assert!(tool_result_ids(&json!({ "type": "result" })).is_empty());
    }

    #[test]
    fn derived_title_collapses_and_cuts_at_a_word() {
        assert_eq!(
            derive_title("  fix   the\nsidebar ").as_deref(),
            Some("fix the sidebar")
        );
        let long = "word ".repeat(30);
        let title = derive_title(&long).expect("a title");
        assert!(title.chars().count() <= 61, "{title}");
        assert!(title.ends_with('…'));
        assert_eq!(derive_title("   "), None);
    }
}
