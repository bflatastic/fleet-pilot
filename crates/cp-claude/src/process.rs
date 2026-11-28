//! Owns one Claude Code child process: writes JSON lines to stdin, parses stdout, reports exit.

use std::process::Stdio;
use std::sync::Arc;

use anyhow::{Context, Result};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};

use crate::SpawnConfig;
use crate::protocol::{self, Incoming};

#[derive(Debug, Clone)]
pub enum ProcessEvent {
    Message(Incoming),
    /// A stdout line that was not valid JSON (kept for diagnostics).
    Unparsed(String),
    Stderr(String),
    /// The process ended. Always the last event.
    Exited(Option<i32>),
}

pub type EventSink = Arc<dyn Fn(ProcessEvent) + Send + Sync>;

#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

/// Every agent process joins one kill-on-close Job Object, so closing Craft Pilot (even via a
/// crash) also ends the agents and the builds they started instead of leaving orphans.
#[cfg(windows)]
mod job {
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::*;

    static JOB: OnceLock<usize> = OnceLock::new();

    fn handle() -> usize {
        *JOB.get_or_init(|| unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return 0;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            // The handle is intentionally never closed: the OS closes it when this process ends.
            job as usize
        })
    }

    /// shortcut: grandchildren started before assignment escape the job; the CLI needs far longer
    /// than this call to start tools, so in practice none do.
    pub fn assign(process: std::os::windows::io::RawHandle) {
        let job = handle();
        if job != 0 {
            unsafe { AssignProcessToJobObject(job as _, process as _) };
        }
    }
}

pub struct ClaudeProcess {
    stdin: Option<mpsc::UnboundedSender<String>>,
    kill: Option<oneshot::Sender<()>>,
    pid: Option<u32>,
}

impl ClaudeProcess {
    /// Spawns the CLI. Must be called inside a Tokio runtime. Events are delivered to `sink`
    /// from background tasks, in order, ending with [`ProcessEvent::Exited`].
    pub fn spawn(cfg: &SpawnConfig, sink: EventSink) -> Result<Self> {
        let mut cmd = Command::new(&cfg.program);
        cmd.args(cfg.args())
            .current_dir(&cfg.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        for (k, v) in &cfg.env {
            cmd.env(k, v);
        }
        #[cfg(windows)]
        {
            let mut flags = cp_core::sys::CREATE_NO_WINDOW;
            if cfg.low_priority {
                // Inherited by everything the agent runs (cargo, tests), keeping the desktop responsive.
                flags |= BELOW_NORMAL_PRIORITY_CLASS;
            }
            cmd.creation_flags(flags);
        }
        let mut child = cmd
            .spawn()
            .with_context(|| format!("starting `{}` in {}", cfg.program.display(), cfg.cwd.display()))?;
        let pid = child.id();
        #[cfg(windows)]
        if let Some(h) = child.raw_handle() {
            job::assign(h);
        }
        let mut stdin = child.stdin.take().context("stdin not piped")?;
        let stdout = child.stdout.take().context("stdout not piped")?;
        let stderr = child.stderr.take().context("stderr not piped")?;

        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(line) = stdin_rx.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err()
                    || stdin.write_all(b"\n").await.is_err()
                    || stdin.flush().await.is_err()
                {
                    break;
                }
            }
            // Dropping stdin sends EOF: the CLI finishes the current turn and exits.
        });

        let out_sink = sink.clone();
        let stdout_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                out_sink(match protocol::parse_line(&line) {
                    Ok(msg) => ProcessEvent::Message(msg),
                    Err(_) => ProcessEvent::Unparsed(line),
                });
            }
        });

        let err_sink = sink.clone();
        let stderr_task = tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    err_sink(ProcessEvent::Stderr(line));
                }
            }
        });

        let (kill_tx, kill_rx) = oneshot::channel::<()>();
        tokio::spawn(async move {
            let status = tokio::select! {
                status = child.wait() => status,
                _ = kill_rx => {
                    let _ = child.start_kill();
                    child.wait().await
                }
            };
            // Drain output first so `Exited` really is the last event.
            let _ = stdout_task.await;
            let _ = stderr_task.await;
            sink(ProcessEvent::Exited(status.ok().and_then(|s| s.code())));
        });

        Ok(Self {
            stdin: Some(stdin_tx),
            kill: Some(kill_tx),
            pid,
        })
    }

    /// Sends one JSON line. Returns false when stdin is closed.
    pub fn send(&self, line: String) -> bool {
        self.stdin.as_ref().is_some_and(|tx| tx.send(line).is_ok())
    }

    pub fn stdin_open(&self) -> bool {
        self.stdin.is_some()
    }

    /// EOF on stdin: lets the CLI finish and exit gracefully.
    pub fn close_stdin(&mut self) {
        self.stdin = None;
    }

    pub fn kill(&mut self) {
        self.stdin = None;
        if let Some(k) = self.kill.take() {
            let _ = k.send(());
        }
    }

    pub fn pid(&self) -> Option<u32> {
        self.pid
    }
}
