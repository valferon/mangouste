//! Tauri commands over the in-process chat manager.
//!
//! Children are owned by `chats.rs` inside this process, so closing the window
//! ends them. Nothing here outlives the GUI.
//!
//! `start` and `restart` take the calling `Window` for that reason and no other:
//! with a second window open, "closing the window" has to name one, and the one
//! it names is whichever asked for the chat.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{Emitter, Manager, State, Window};

use crate::chats::{self, ChatManager, ChatStatus, StartOptions};
use crate::control::{ControlReply, ControlState};
use crate::permission::{PermissionDecision, PermissionState};
use crate::pty::{self, PtyState};

/// Spawn a chat, or attach to the live process already running that id.
///
/// On a blocking thread, like `claude_restart`: a start waits for a process
/// still leaving the same session, and may have to end one first.
#[tauri::command]
pub async fn claude_start(
    manager: State<'_, Arc<ChatManager>>,
    window: Window,
    options: StartOptions,
) -> Result<ChatStatus, String> {
    let manager = Arc::clone(&manager);
    tauri::async_runtime::spawn_blocking(move || {
        // A session running in another window's terminal is invisible to the
        // chat manager, so it is checked here: resuming it in a pane would be a
        // second `claude` on one transcript.
        let terminals: State<'_, PtyState> = window.state();
        if let Some(owner) = options
            .resume
            .as_deref()
            .and_then(|session| pty::owner_of_session(&terminals, session))
            .filter(|owner| owner != window.label())
        {
            return Err(format!(
                "this session is open in {}",
                crate::windows::window_name(&owner)
            ));
        }
        chats::start(&manager, window.label(), options)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Write one frame on a blocking thread.
///
/// Not `command(async)`: that runs a sync body on a runtime worker, and a pasted
/// image is base64 well past the pipe buffer, so the write parks until the CLI
/// drains. A few of those and every other async command waits with them — the
/// same reason `pty_write` hands its write off.
async fn send_blocking(
    manager: &Arc<ChatManager>,
    chat_id: String,
    frame: Value,
) -> Result<(), String> {
    let manager = Arc::clone(manager);
    tauri::async_runtime::spawn_blocking(move || manager.send_frame(&chat_id, &frame))
        .await
        .map_err(|e| e.to_string())?
}

/// Send a user turn. `text` goes through as a single text block.
#[tauri::command]
pub async fn claude_send(
    manager: State<'_, Arc<ChatManager>>,
    chat_id: String,
    text: String,
) -> Result<(), String> {
    let frame = json!({
        "type": "user",
        "message": { "role": "user", "content": [{ "type": "text", "text": text }] }
    });
    send_blocking(&manager, chat_id, frame).await
}

/// Send an already-formed frame, for shapes the UI builds itself (images).
#[tauri::command]
pub async fn claude_send_raw(
    manager: State<'_, Arc<ChatManager>>,
    chat_id: String,
    frame: Value,
) -> Result<(), String> {
    send_blocking(&manager, chat_id, frame).await
}

/// Interrupt the current turn without killing the process.
///
/// Off the main thread like the sends: an interrupt is most wanted exactly when
/// a big write is stuck on this chat's stdin, and it would wait on that lock.
#[tauri::command]
pub async fn claude_interrupt(
    manager: State<'_, Arc<ChatManager>>,
    chat_id: String,
    request_id: String,
) -> Result<(), String> {
    let frame = json!({
        "type": "control_request",
        "request_id": request_id,
        "request": { "subtype": "interrupt" }
    });
    send_blocking(&manager, chat_id, frame).await
}

/// Kill whatever is under this id and spawn fresh.
///
/// `start` attaches to a live process, so an explicit restart is the only way to
/// apply a changed permission mode or recover a wedged session.
#[tauri::command]
pub async fn claude_restart(
    manager: State<'_, Arc<ChatManager>>,
    window: Window,
    options: StartOptions,
) -> Result<ChatStatus, String> {
    let manager = Arc::clone(&manager);
    tauri::async_runtime::spawn_blocking(move || chats::restart(&manager, window.label(), options))
        .await
        .map_err(|e| e.to_string())?
}

/// Stop watching a chat.
///
/// A no-op now that children die with the window: there is no detached state to
/// bookkeep. Kept so the pane's unmount path does not have to special-case it,
/// and so switching repos does not kill a turn that is still streaming.
#[tauri::command]
pub fn claude_detach(_chat_id: String) -> Result<(), String> {
    Ok(())
}

/// Kill one chat. `instance` makes a late call from a torn-down pane a no-op.
///
/// Sync, so it lands in the order the frontend made its calls. Only the chat's
/// removal happens here; its process is seen out on another thread.
#[tauri::command]
pub fn claude_kill(
    manager: State<'_, Arc<ChatManager>>,
    window: Window,
    chat_id: String,
    instance: Option<u64>,
) -> Result<(), String> {
    // Owned by the asking window, for the same reason as `claude_restart`: a
    // pane can only end the session its own window is running.
    manager.kill_for(&chat_id, instance, window.label())
}

/// Answer a pending tool-permission prompt.
///
/// Only from the window running the chat: a cold tab in another window that
/// happens to carry the same chat id must not approve a tool for a session it
/// is not showing.
#[tauri::command]
pub fn permission_respond(
    manager: State<'_, Arc<ChatManager>>,
    permission: State<'_, Arc<PermissionState>>,
    window: Window,
    decision: PermissionDecision,
) -> Result<(), String> {
    let owner = permission
        .chat_of(&decision.id)
        .and_then(|chat_id| manager.owner_of_chat(&chat_id));
    if let Some(owner) = owner.filter(|owner| owner != window.label()) {
        return Err(format!(
            "this session is open in {}",
            crate::windows::window_name(&owner)
        ));
    }
    permission.respond(decision)?;
    // The rail holds the row at `awaiting` while the ask is open; tell it the
    // ask is gone rather than leave the row stale until the next poll.
    let _ = window.emit(crate::EVENT_SESSIONS_CHANGED, ());
    Ok(())
}

/// Answer a control call a session made through the MCP server.
#[tauri::command]
pub fn control_respond(
    control: State<'_, Arc<ControlState>>,
    reply: ControlReply,
) -> Result<(), String> {
    control.respond(reply)
}

#[tauri::command]
pub fn claude_status(manager: State<'_, Arc<ChatManager>>) -> Vec<ChatStatus> {
    manager.statuses()
}

/// Which window owns the live chat for this session, if one does.
///
/// The rail lists every session on disk, not this window's, so a click can land
/// on work another window is running. Opening it here would attach a second
/// pane to one process — two composers on one stdin, and a kill when the other
/// window closes. The window that owns it is raised instead, and this is what
/// says which one that is. `None` means nothing live holds the session, so this
/// window is free to resume it.
#[tauri::command]
pub fn session_owner(
    manager: State<'_, Arc<ChatManager>>,
    terminals: State<'_, PtyState>,
    session_id: String,
) -> Option<String> {
    manager
        .owner_of_session(&session_id)
        .or_else(|| pty::owner_of_session(&terminals, &session_id))
}
