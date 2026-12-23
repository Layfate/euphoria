//! Terminals: the CLI runs inside the user's shell in a ConPTY. Output goes to the page over a
//! Tauri channel as raw bytes; the exit code follows on the same channel, so it always comes last.

use crate::accounts::{build_env, command_for};
use crate::store::{self, P};
use crate::types::*;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PtyInfo {
    pub tab_id: String,
    pub account_id: Option<String>,
    pub cwd: String,
    pub started_at: i64,
    pub pid: u32,
}

struct Proc {
    gen: u64,
    info: PtyInfo,
    /// Keystrokes, in order, to the thread that owns the pty's input.
    input: mpsc::Sender<Vec<u8>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

static PROCS: LazyLock<Mutex<HashMap<String, Arc<Proc>>>> = LazyLock::new(Default::default);
static GEN: AtomicU64 = AtomicU64::new(1);

/// Output closer together than this goes to the page as one message.
const BURST: Duration = Duration::from_millis(4);

fn shell_args(shell: &str, cmd: &str) -> Vec<String> {
    let base = Path::new(shell).file_name().map(|f| f.to_string_lossy().to_lowercase()).unwrap_or_default();
    let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    if base.starts_with("cmd") {
        return if cmd.is_empty() { vec![] } else { v(&["/k", cmd]) };
    }
    if base.starts_with("powershell") || base.starts_with("pwsh") {
        return if cmd.is_empty() { v(&["-NoLogo"]) } else { v(&["-NoLogo", "-NoExit", "-Command", cmd]) };
    }
    if cmd.is_empty() { v(&["-l"]) } else { vec!["-l".into(), "-c".into(), format!("{cmd}; exec \"{shell}\" -l")] }
}

/// The shell from Settings, or the platform's: PowerShell on Windows, the login shell elsewhere.
/// A Windows-only choice synced onto a Mac or Linux box falls back too.
pub fn pick_shell(setting: &str) -> String {
    let s = setting.trim();
    if cfg!(windows) {
        return if s.is_empty() { "powershell.exe".into() } else { s.into() };
    }
    if !s.is_empty() && !s.to_lowercase().ends_with(".exe") && Path::new(s).exists() {
        return s.into();
    }
    std::env::var("SHELL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| if cfg!(target_os = "macos") { "/bin/zsh".into() } else { "/bin/bash".into() })
}

/// What to add to the CLI's command line to go on with the last session, or with session `id`.
fn resume_args(agent: &str, id: Option<&str>) -> Result<String, String> {
    // it goes into a shell command
    if id.is_some_and(|i| i.len() < 8 || i.len() > 80 || !i.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') || i.starts_with('-')) {
        return Err("This session can't be resumed.".into());
    }
    Ok(match (agent, id) {
        ("claude" | "openrouter", None) => " --continue".into(),
        ("claude" | "openrouter", Some(i)) => format!(" --resume {i}"),
        ("codex", None) => " resume --last".into(),
        ("codex", Some(i)) => format!(" resume {i}"),
        _ => String::new(),
    })
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnOpts {
    pub tab_id: String,
    pub account_id: Option<String>,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub cols: f64,
    #[serde(default)]
    pub rows: f64,
    #[serde(default)]
    pub resume: bool,
    /// Resume this session instead of the last one.
    #[serde(default)]
    pub session: Option<String>,
}

pub fn spawn_tab(opts: SpawnOpts, out: Channel<InvokeResponseBody>) -> Result<PtyInfo, String> {
    kill_tab(&opts.tab_id);
    let st = store::state();
    let acc = opts.account_id.as_ref().and_then(|id| st.accounts.iter().find(|a| &a.id == id)).cloned();
    if opts.session.is_some() && !Path::new(&opts.cwd).is_dir() {
        // the CLIs only find a session from the folder it was started in
        return Err(format!("This session's folder is gone: {}", opts.cwd));
    }
    let cwd = if !opts.cwd.is_empty() && Path::new(&opts.cwd).is_dir() { opts.cwd.clone() } else { store::s(&P.home) };
    let mut cmd = command_for(acc.as_ref());
    if let (Some(a), false, true) = (&acc, cmd.is_empty(), opts.resume || opts.session.is_some()) {
        cmd += &resume_args(&a.agent, opts.session.as_deref())?;
    }
    let shell = pick_shell(&st.settings.shell);
    let size = PtySize { rows: (opts.rows as u16).max(5), cols: (opts.cols as u16).max(20), pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).map_err(|e| e.to_string())?;

    let mut c = CommandBuilder::new(&shell);
    c.args(shell_args(&shell, &cmd));
    c.cwd(&cwd);
    c.env_clear();
    for (k, v) in build_env(acc.as_ref()).iter() {
        c.env(k, v);
    }
    let mut child = pair.slave.spawn_command(c).map_err(|e| format!("Could not start {shell}: {e}"))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    // Writes block while the program isn't reading, so they get their own thread: `pty_write` runs
    // on the main thread, and a big paste there would freeze the window.
    let (input, input_rx) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        while let Ok(data) = input_rx.recv() {
            if writer.write_all(&data).and_then(|_| writer.flush()).is_err() {
                break;
            }
        }
    });

    let gen = GEN.fetch_add(1, Ordering::Relaxed);
    let info = PtyInfo { tab_id: opts.tab_id.clone(), account_id: opts.account_id.clone(), cwd, started_at: now_ms(), pid: child.process_id().unwrap_or(0) };
    let proc = Arc::new(Proc { gen, info: info.clone(), input, master: Mutex::new(pair.master), killer: Mutex::new(child.clone_killer()) });
    PROCS.lock().unwrap().insert(opts.tab_id.clone(), proc);

    // Reader → chunks; a second thread coalesces whatever has piled up into one message, so heavy
    // output isn't one IPC call per read. The first chunk after a pause goes out at once: that is
    // the echo of a keystroke, and holding it back is felt as typing lag.
    let (chunk_tx, chunk_rx) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if chunk_tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let (exit_tx, exit_rx) = mpsc::channel::<Option<i64>>();
    std::thread::spawn(move || {
        let mut last: Option<Instant> = None;
        while let Ok(mut data) = chunk_rx.recv() {
            if let Some(wait) = last.and_then(|t| BURST.checked_sub(t.elapsed())) {
                std::thread::sleep(wait);
            }
            while data.len() < 1 << 20 {
                match chunk_rx.try_recv() {
                    Ok(more) => data.extend_from_slice(&more),
                    Err(_) => break,
                }
            }
            if out.send(InvokeResponseBody::Raw(data)).is_err() {
                break;
            }
            last = Some(Instant::now());
        }
        // None: the tab was closed or restarted on purpose, so no exit notice
        if let Ok(Some(code)) = exit_rx.recv() {
            let _ = out.send(InvokeResponseBody::Json(format!("{{\"exit\":{code}}}")));
        }
    });
    // Waiter: when the process ends, drop the pty (closing the pseudo console flushes
    // the last output and ends the reader).
    let tab = opts.tab_id.clone();
    std::thread::spawn(move || {
        let code = child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1);
        let mut map = PROCS.lock().unwrap();
        let mine = map.get(&tab).is_some_and(|p| p.gen == gen);
        let p = if mine { map.remove(&tab) } else { None };
        drop(map);
        drop(p);
        let _ = exit_tx.send(mine.then_some(code));
    });
    Ok(info)
}

pub fn write_tab(tab_id: &str, data: &str) {
    let p = PROCS.lock().unwrap().get(tab_id).cloned();
    if let Some(p) = p {
        let _ = p.input.send(data.as_bytes().to_vec());
    }
}

pub fn resize_tab(tab_id: &str, cols: f64, rows: f64) {
    let p = PROCS.lock().unwrap().get(tab_id).cloned();
    if let Some(p) = p {
        let _ = p.master.lock().unwrap().resize(PtySize { rows: (rows as u16).max(5), cols: (cols as u16).max(20), pixel_width: 0, pixel_height: 0 });
    }
}

pub fn kill_tab(tab_id: &str) {
    let p = PROCS.lock().unwrap().remove(tab_id);
    if let Some(p) = p {
        let _ = p.killer.lock().unwrap().kill();
    }
}

pub fn kill_all() {
    let all: Vec<String> = PROCS.lock().unwrap().keys().cloned().collect();
    for id in all {
        kill_tab(&id);
    }
}

pub fn live_tabs() -> Vec<PtyInfo> {
    PROCS.lock().unwrap().values().map(|p| p.info.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resuming_only_takes_plain_session_ids() {
        let id = "0199a7c2-1f2e-7000-8000-abcdefabcdef";
        assert_eq!(resume_args("claude", None).unwrap(), " --continue");
        assert_eq!(resume_args("claude", Some(id)).unwrap(), format!(" --resume {id}"));
        assert_eq!(resume_args("codex", Some(id)).unwrap(), format!(" resume {id}"));
        for bad in ["", "short", "12345678; rm -rf /", "--dangerously", "12345678 $(x)", "12345678`x`", "12345678\nx"] {
            assert!(resume_args("claude", Some(bad)).is_err(), "{bad}");
        }
    }
}
