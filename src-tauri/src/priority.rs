//! Where the agents' work stands in line for the CPU.
//!
//! Everything a CLI starts shares one control group with this app, so a fan-out
//! of subagents competes with the window itself. Nineteen of them running
//! `aws`, `kubectl` and `python` kept 26 processes ready to run on 12 cores,
//! and at equal priority the webview spent 81% of its time ready but waiting
//! for a CPU: every keystroke and frame queued behind the agents' tools.
//!
//! So the CLI starts at a lower priority and what it runs inherits it. Against
//! the window alone that costs the agents little, since it needs a fraction of
//! one core, and an idle CPU still goes to them in full. A build the user runs
//! in one of our terminals does go ahead of them.
//!
//! On Linux this counts on the app having a CPU control group of its own, which
//! a systemd desktop gives it. Between groups the kernel does not look at nice,
//! so other applications are unaffected; and without one, autogroup would put
//! each of the CLI's `setsid`ed shells in a group beside ours, out of its reach.

use std::os::unix::process::CommandExt;
use std::process::Command;

/// Enough for the window to run as if the agents were not there: against three
/// busy loops on one core, a 16 ms frame came 16.5 ms late (median) with the
/// loops at 0, 7 ms at 5, and 3 ms at 10, which is what it was with no loops at
/// all. Going on to 19 bought nothing more.
const AGENT_NICE: libc::c_int = 10;

/// Start `command`, and so everything it goes on to run, behind the window.
pub fn behind_the_window(command: &mut Command) -> &mut Command {
    // SAFETY: `setpriority` is a bare system call that touches no memory of
    // ours, and is the only thing run between fork and exec.
    unsafe {
        command.pre_exec(|| {
            // The result is dropped on purpose. The one way this fails is an
            // app already running at a higher nice than ours, whose child may
            // not climb back up; the child is then where it should be.
            libc::setpriority(libc::PRIO_PROCESS, 0, AGENT_NICE);
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The nice level a shell started by `command` reports for a child of its
    /// own, which is where an agent's tools sit.
    fn nice_of_grandchild(command: &mut Command) -> i32 {
        let out = command
            .args(["-c", "sh -c 'ps -o ni= -p $$'; true"])
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
    }

    #[test]
    fn what_an_agent_runs_stands_behind_the_window() {
        let ours = nice_of_grandchild(&mut Command::new("sh"));
        let agents = nice_of_grandchild(behind_the_window(&mut Command::new("sh")));
        assert_eq!(agents, ours.max(AGENT_NICE));
    }

    #[test]
    fn a_program_that_does_not_exist_still_fails_to_start() {
        let missing = behind_the_window(&mut Command::new("/nonexistent/claude")).spawn();
        assert_eq!(missing.unwrap_err().kind(), std::io::ErrorKind::NotFound);
    }
}
