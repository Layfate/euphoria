//! Plugins: choose one once and every Claude, OpenRouter and Codex account gets its own copy.
//!
//! The installing is done by each agent's own CLI (`claude plugin install`, `codex plugin add`), so
//! versions, caches and settings stay the way the agent expects them. Both read the same
//! marketplaces: Codex also takes the skills, commands and MCP servers of a plugin made for Claude.
//! Only plugins the user picked are ever installed, because a plugin can run code.

use crate::accounts::{agent_def, build_env, command_for, config_dir, is_claude_like};
use crate::fsx;
use crate::store::{self, backup_file, home_dir, label_name, read_obj, read_text, s, write_json_atomic, write_text_atomic, P};
use crate::toml::{read_tables, set_enabled as toml_set_enabled};
use crate::types::*;
use indexmap::IndexMap;
use regex::Regex;
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// A marketplace is a git clone, which can be big on a slow line.
const CLI_TIMEOUT: Duration = Duration::from_secs(240);
/// Accounts worked on at the same time.
const PARALLEL: usize = 3;

fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Held while an agent's CLI (or Euphoria) is changing one account's config files.
pub fn account_lock(id: &str) -> Arc<Mutex<()>> {
    static LOCKS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = LazyLock::new(Default::default);
    Arc::clone(held(&LOCKS).entry(id.to_string()).or_default())
}

fn plugin_accounts(st: &EuphoriaState) -> Vec<Account> {
    st.accounts.iter().filter(|a| (is_claude_like(a) || a.agent == "codex") && config_dir(a).is_some()).cloned().collect()
}

fn text<'a>(v: &'a Json, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Json::as_str).filter(|x| !x.is_empty())
}

fn obj_at(m: &JsonMap, k: &str) -> JsonMap {
    match m.get(k) {
        Some(Json::Object(o)) => o.clone(),
        _ => JsonMap::new(),
    }
}

/* ---------- names and sources ---------- */

/// `name@marketplace`, both plain names: they end up on a command line and in folder names.
fn split_key(key: &str) -> Option<(&str, &str)> {
    static KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_][\w.-]*@[A-Za-z0-9_][\w.-]*$").unwrap());
    KEY.is_match(key).then(|| key.split_once('@')).flatten()
}

/// Where a marketplace comes from: `owner/repo`, a git or https URL, or a folder.
#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub source: String,
    pub git_ref: Option<String>,
}

fn is_repo(t: &str) -> bool {
    static REPO: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9][\w.-]*/[A-Za-z0-9_.][\w.-]*$").unwrap());
    REPO.is_match(t)
}

/// `owner/repo` for any way of writing a GitHub repository.
fn github_repo(t: &str) -> Option<String> {
    static GH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(?:https?://(?:www\.)?github\.com/|git@github\.com:|ssh://git@github\.com/)([^/\s]+/[^/\s#?]+?)(?:\.git)?/?$").unwrap());
    GH.captures(t).map(|c| c[1].to_string()).or_else(|| is_repo(t).then(|| t.to_string())).filter(|r| is_repo(r))
}

impl Source {
    /// What someone typed or pasted.
    pub fn parse(input: &str) -> Result<Source, String> {
        let t = input.trim().trim_matches(['"', '\'']).trim();
        if t.is_empty() {
            return Err("Enter a GitHub repository, a git URL or a folder.".into());
        }
        if t.starts_with('-') || t.chars().any(char::is_control) {
            return Err("That isn't a repository, URL or folder.".into());
        }
        let home = t.strip_prefix("~/").or_else(|| t.strip_prefix("~\\")).map(|r| P.home.join(r));
        let path = home.unwrap_or_else(|| PathBuf::from(t));
        if path.is_absolute() {
            return if path.exists() { Ok(Source { source: s(&path), git_ref: None }) } else { Err(format!("{} doesn't exist.", path.display())) };
        }
        let url = t.contains("://") || t.starts_with("git@");
        let (base, git_ref) = match t.split_once('#') {
            Some((b, r)) if url => (b, Some(r)),
            _ => match t.split_once('@') {
                Some((b, r)) if !url => (b, Some(r)),
                _ => (t, None),
            },
        };
        static REF: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_][\w./-]*$").unwrap());
        let git_ref = match git_ref {
            Some(r) if REF.is_match(r) => Some(r.to_string()),
            Some(_) => return Err("The branch or tag after the address isn't a valid name.".into()),
            None => None,
        };
        // a password in the address would be saved in Euphoria's own file
        static LOGIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^https?://[^/]*@").unwrap());
        if LOGIN.is_match(base) {
            return Err("Leave the user name and password out of the address. Git uses the sign-in you already have.".into());
        }
        if let Some(repo) = github_repo(base) {
            return Ok(Source { source: repo, git_ref });
        }
        if url && !base.chars().any(char::is_whitespace) && !base.to_lowercase().starts_with("file:") {
            return Ok(Source { source: base.into(), git_ref });
        }
        Err("That isn't a GitHub repository (owner/repo), a git URL or a full folder path.".into())
    }

    /// The same place written in different ways compares equal.
    fn id(&self) -> String {
        if let Some(r) = github_repo(&self.source) {
            return format!("github:{}", r.to_lowercase());
        }
        let p = Path::new(&self.source);
        if p.is_absolute() {
            return format!("path:{}", fsx::norm(p));
        }
        self.source.trim_end_matches('/').trim_end_matches(".git").to_lowercase()
    }

    fn is_path(&self) -> bool {
        Path::new(&self.source).is_absolute()
    }
}

/* ---------- what an account has now ---------- */

#[derive(Clone, Debug, Default)]
struct Installed {
    enabled: bool,
    version: Option<String>,
    path: Option<PathBuf>,
    /// The files sit in another account's folder (how Euphoria 0.2 shared plugins).
    borrowed: bool,
}

fn claude_file(a: &Account, f: &str) -> PathBuf {
    config_dir(a).unwrap_or_default().join("plugins").join(f)
}

fn claude_settings(a: &Account) -> PathBuf {
    config_dir(a).unwrap_or_default().join("settings.json")
}

fn real(p: &Path) -> PathBuf {
    dunce::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

/// Is this path outside the account's own folder (also under its old name, before Organize)?
fn elsewhere(a: &Account, p: &Path) -> bool {
    let Some(dir) = config_dir(a) else { return false };
    let old = a.legacy_dir.as_ref().is_some_and(|l| fsx::inside(p, Path::new(l)));
    !(old || fsx::inside(p, &dir) || fsx::inside(&real(p), &real(&dir)))
}

fn installed(a: &Account) -> IndexMap<String, Installed> {
    let mut out = IndexMap::new();
    if is_claude_like(a) {
        let on = obj_at(&read_obj(&claude_settings(a)), "enabledPlugins");
        for (key, list) in obj_at(&read_obj(&claude_file(a, "installed_plugins.json")), "plugins") {
            // project and local installs belong to one folder, not to the account
            let Some(e) = list.as_array().and_then(|l| l.iter().find(|e| matches!(text(e, "scope"), None | Some("user")))) else { continue };
            let path = text(e, "installPath").map(PathBuf::from);
            out.insert(key.clone(), Installed {
                enabled: on.get(&key).is_some_and(|v| v != &Json::Bool(false) && !v.is_null()),
                version: text(e, "version").map(str::to_string),
                borrowed: path.as_ref().is_some_and(|p| elsewhere(a, p)),
                path,
            });
        }
    } else if a.agent == "codex" {
        let dir = config_dir(a).unwrap_or_default();
        for (key, t) in read_tables(&read_text(&dir.join("config.toml")).unwrap_or_default(), "plugins", false) {
            let Some((name, mk)) = split_key(&key) else { continue };
            // the table without the files is a leftover: Codex has nothing to load
            let newest = fs::read_dir(dir.join("plugins").join("cache").join(mk).join(name))
                .into_iter()
                .flatten()
                .flatten()
                .filter(|e| e.path().is_dir())
                .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
            let Some(newest) = newest else { continue };
            out.insert(key.clone(), Installed {
                enabled: t.get("enabled") != Some(&Json::Bool(false)),
                version: Some(newest.file_name().to_string_lossy().into_owned()),
                path: Some(newest.path()),
                borrowed: false,
            });
        }
    }
    out
}

/// The marketplaces an account knows, by name.
fn markets(a: &Account) -> HashMap<String, Source> {
    let mut out = HashMap::new();
    if is_claude_like(a) {
        for (name, m) in read_obj(&claude_file(a, "known_marketplaces.json")) {
            let Some(src) = m.get("source") else { continue };
            let from = match text(src, "source") {
                Some("github") => text(src, "repo"),
                Some("git" | "url") => text(src, "url"),
                Some("directory" | "file") => text(src, "path"),
                _ => None,
            };
            if let Some(f) = from {
                out.insert(name, Source { source: f.into(), git_ref: text(src, "ref").map(str::to_string) });
            }
        }
    } else if a.agent == "codex" {
        let file = config_dir(a).unwrap_or_default().join("config.toml");
        for (name, m) in read_tables(&read_text(&file).unwrap_or_default(), "marketplaces", false) {
            // the ones Codex ships with exist in every Codex account already
            if name.starts_with("openai-") {
                continue;
            }
            if let Some(f) = text(&m, "source") {
                let f = f.strip_prefix(r"\\?\").unwrap_or(f);
                out.insert(name, Source { source: github_repo(f).unwrap_or_else(|| f.into()), git_ref: text(&m, "ref").map(str::to_string) });
            }
        }
    }
    out
}

/// Parts of a plugin made for Claude that Codex has no equivalent for.
fn left_out_in_codex(dir: &Path) -> Vec<&'static str> {
    if dir.join(".codex-plugin").join("plugin.json").exists() {
        return vec![];
    }
    [("agents", "agents"), ("hooks", "hooks"), ("output-styles", "output styles"), (".lsp.json", "language servers")]
        .into_iter()
        .filter(|(f, _)| dir.join(f).exists())
        .map(|(_, label)| label)
        .collect()
}

/* ---------- running an agent's CLI ---------- */

pub struct Out {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

impl Out {
    fn json(&self) -> Option<Json> {
        let t = self.stdout.trim();
        serde_json::from_str(t).ok().or_else(|| t.lines().rev().find_map(|l| serde_json::from_str::<Json>(l.trim()).ok().filter(Json::is_object)))
    }

    /// The CLI's own explanation, in one line.
    fn why(&self) -> String {
        static ANSI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\x1b\[[0-9;]*[A-Za-z]").unwrap());
        let said = self.json().and_then(|j| text(&j, "message").map(str::to_string));
        let msg = said.unwrap_or_else(|| {
            let all = if self.stderr.trim().is_empty() { &self.stdout } else { &self.stderr };
            let clean = ANSI.replace_all(all, "").into_owned();
            let lines: Vec<&str> = clean.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("WARNING:")).collect();
            let at = lines.iter().position(|l| l.to_lowercase().starts_with("error")).unwrap_or(lines.len().saturating_sub(1));
            lines.get(at..).unwrap_or_default().join(" ")
        });
        let msg = msg.trim().trim_start_matches("Error: ").trim_start_matches("error: ");
        let msg = crate::watcher::clip(msg, 320);
        crate::env::redact(if msg.is_empty() { "The installer stopped without saying why." } else { &msg })
    }
}

fn kill_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]).creation_flags(0x0800_0000).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    #[cfg(unix)]
    {
        let _ = Command::new("kill").args(["-KILL", "--", &format!("-{}", child.id())]).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

/// Run `claude ...` or `codex ...` as this account, without a window and without questions.
fn run_cli(a: &Account, args: &[&str]) -> Result<Out, String> {
    #[cfg(test)]
    if let Some(fake) = *held(&FAKE_CLI) {
        return fake(a, args);
    }
    let own = agent_def(&a.agent).command;
    // a custom command may be a full path to the same CLI, or a wrapper that takes no arguments
    let custom = command_for(Some(a));
    let first = custom.split_whitespace().next().unwrap_or(own);
    let same = Path::new(first).file_stem().is_some_and(|f| f.eq_ignore_ascii_case(own));
    let name = if same { first } else { own };

    let mut env = build_env(Some(a));
    for (k, v) in [("NO_COLOR", "1"), ("FORCE_COLOR", "0"), ("TERM", "dumb"), ("GIT_TERMINAL_PROMPT", "0"), ("GCM_INTERACTIVE", "never")] {
        env.set(k, v);
    }
    if P.home != home_dir() {
        // a sandboxed Euphoria must not reach the real ~/.claude
        env.set(if cfg!(windows) { "USERPROFILE" } else { "HOME" }, s(&P.home));
    }
    let exe = which::which_in(name, env.get("PATH"), &P.root).map_err(|_| format!("“{name}” isn't on PATH, so nothing can be installed for this account."))?;

    let mut cmd = Command::new(exe);
    cmd.args(args).env_clear().envs(env.iter()).current_dir(&P.root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| format!("Couldn't start {name}: {e}"))?;
    let drain = |r: Option<Box<dyn Read + Send>>| {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut b = vec![];
            if let Some(mut r) = r {
                let _ = r.read_to_end(&mut b);
            }
            let _ = tx.send(String::from_utf8_lossy(&b).into_owned());
        });
        rx
    };
    let stdout = drain(child.stdout.take().map(|x| Box::new(x) as _));
    let stderr = drain(child.stderr.take().map(|x| Box::new(x) as _));
    let start = Instant::now();
    let status = loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(st) => break st,
            None if start.elapsed() > CLI_TIMEOUT => {
                kill_tree(&mut child);
                return Err(format!("{name} took longer than {} minutes, so it was stopped.", CLI_TIMEOUT.as_secs() / 60));
            }
            None => std::thread::sleep(Duration::from_millis(40)),
        }
    };
    // a helper left running can keep the pipes open; what arrived so far is enough
    let got = |rx: mpsc::Receiver<String>| rx.recv_timeout(Duration::from_secs(3)).unwrap_or_default();
    Ok(Out { ok: status.success(), stdout: got(stdout), stderr: got(stderr) })
}

#[cfg(test)]
pub type FakeCli = fn(&Account, &[&str]) -> Result<Out, String>;
#[cfg(test)]
pub static FAKE_CLI: Mutex<Option<FakeCli>> = Mutex::new(None);

fn add_market(a: &Account, src: &Source) -> Result<Out, String> {
    let mut args = vec!["plugin", "marketplace", "add"];
    let at;
    match (&src.git_ref, is_claude_like(a)) {
        (Some(r), true) => {
            at = format!("{}{}{r}", src.source, if is_repo(&src.source) { '@' } else { '#' });
            args.push(&at);
        }
        (Some(r), false) => args.extend([src.source.as_str(), "--ref", r]),
        (None, _) => args.push(&src.source),
    }
    args.push("--json");
    run_cli(a, &args)
}

/* ---------- installing and removing ---------- */

/// A record taken out of a file: the file, the object it was in, its name and its value.
type Taken = (PathBuf, Option<&'static str>, String, Json);

/// Take a record that points into another account's folder out of this one, so the CLI installs a real
/// copy. Uninstalling it would delete the other account's files. Returns what was taken out.
fn drop_borrowed(a: &Account, key: &str, mk: &str) -> Result<Vec<Taken>, String> {
    let mut taken = vec![];
    if !is_claude_like(a) {
        return Ok(taken);
    }
    let label = format!("plugins/{}", label_name(&a.name));
    let file = claude_file(a, "installed_plugins.json");
    if installed(a).get(key).is_some_and(|i| i.borrowed) {
        let mut m = read_obj(&file);
        if let Some(e) = m.get_mut("plugins").and_then(Json::as_object_mut).and_then(|p| p.shift_remove(key)) {
            backup_file(&file, &label);
            write_json_atomic(&file, &m)?;
            taken.push((file, Some("plugins"), key.to_string(), e));
        }
    }
    let file = claude_file(a, "known_marketplaces.json");
    let mut m = read_obj(&file);
    let kind = |e: &Json| e.pointer("/source/source").and_then(Json::as_str).unwrap_or_default().to_string();
    let borrowed = m.get(mk).is_some_and(|e| !matches!(kind(e).as_str(), "directory" | "file") && text(e, "installLocation").is_some_and(|p| elsewhere(a, Path::new(p))));
    if borrowed {
        if let Some(e) = m.shift_remove(mk) {
            backup_file(&file, &label);
            write_json_atomic(&file, &m)?;
            taken.push((file, None, mk.to_string(), e));
        }
    }
    Ok(taken)
}

fn put_back(taken: Vec<(PathBuf, Option<&'static str>, String, Json)>) {
    for (file, under, key, value) in taken {
        let mut m = read_obj(&file);
        let map = match under {
            Some(u) => m.entry(u).or_insert_with(|| json!({})).as_object_mut(),
            None => Some(&mut m),
        };
        if let Some(map) = map {
            map.entry(key).or_insert(value);
        }
        let _ = write_json_atomic(&file, &m);
    }
}

fn install(a: &Account, key: &str, src: &Source) -> Result<(), String> {
    let (_, mk) = split_key(key).ok_or("That plugin name can't be used.")?;
    let before = installed(a).get(key).cloned();
    let taken = drop_borrowed(a, key, mk)?;
    let r = (|| {
        let known = markets(a).remove(mk);
        match &known {
            Some(k) if k.id() != src.id() => {
                return Err(format!("This account already has a different marketplace called “{mk}” ({}).", k.source));
            }
            Some(_) => {}
            None => {
                let out = add_market(a, src)?;
                if !out.ok {
                    return Err(out.why());
                }
                if !markets(a).contains_key(mk) {
                    return Err(format!("{} no longer has a marketplace called “{mk}”.", src.source));
                }
            }
        }
        let args: &[&str] = if is_claude_like(a) { &["plugin", "install", key, "--json"] } else { &["plugin", "add", key, "--json"] };
        let mut out = run_cli(a, args)?;
        if !out.ok && known.is_some() {
            // the account's copy of the catalogue may be older than the plugin
            let refresh = if is_claude_like(a) { "update" } else { "upgrade" };
            if run_cli(a, &["plugin", "marketplace", refresh, mk])?.ok {
                out = run_cli(a, args)?;
            }
        }
        match installed(a).get(key) {
            Some(i) if out.ok && !i.borrowed => Ok(()),
            _ => Err(out.why()),
        }
    })();
    match &r {
        Err(_) => put_back(taken),
        // installing switches it on; someone who had it off keeps it off
        Ok(()) if before.is_some_and(|b| !b.enabled) => switch(a, key, false)?,
        Ok(()) => {}
    }
    r
}

fn uninstall(a: &Account, key: &str) -> Result<(), String> {
    if !installed(a).contains_key(key) {
        return Ok(());
    }
    let args: &[&str] = if is_claude_like(a) { &["plugin", "uninstall", key, "--keep-data", "--json"] } else { &["plugin", "remove", key, "--json"] };
    let out = run_cli(a, args)?;
    if installed(a).contains_key(key) { Err(out.why()) } else { Ok(()) }
}

/// Turn an installed plugin on or off in one account. The caller holds the account's lock.
fn switch(a: &Account, key: &str, on: bool) -> Result<(), String> {
    let label = format!("plugins/{}", label_name(&a.name));
    if is_claude_like(a) {
        let file = claude_settings(a);
        let mut m = read_obj(&file);
        if m.is_empty() && file.metadata().is_ok_and(|x| x.len() > 2) {
            return Err(format!("{} isn't valid JSON, so it was left alone.", file.display()));
        }
        let mut enabled = obj_at(&m, "enabledPlugins");
        enabled.insert(key.into(), on.into());
        m.insert("enabledPlugins".into(), Json::Object(enabled));
        backup_file(&file, &label);
        return write_json_atomic(&file, &m);
    }
    let file = config_dir(a).unwrap_or_default().join("config.toml");
    let next = toml_set_enabled(&read_text(&file).unwrap_or_default(), "plugins", key, on).ok_or("Codex doesn't have this plugin.")?;
    backup_file(&file, &label);
    write_text_atomic(&file, &next)
}

/* ---------- bringing every account in line ---------- */

type Pair = (String, String); // account id, plugin key

#[derive(Default)]
struct Work {
    running: bool,
    again: bool,
    now: HashMap<Pair, &'static str>,
    failed: HashMap<Pair, String>,
}
static WORK: LazyLock<Mutex<Work>> = LazyLock::new(Default::default);

fn plugin_wanted(st: &EuphoriaState, key: &str, a: &Account) -> bool {
    a.share_plugins && st.plugin_meta.get(key).is_some_and(|m| wanted(None, &m.excluded, &a.id))
}

enum Op {
    Install(String, Source),
    Remove(String),
}

fn plan(st: &EuphoriaState, a: &Account) -> Vec<Op> {
    if !config_dir(a).is_some_and(|d| d.exists()) {
        return vec![];
    }
    let have = installed(a);
    let failed: HashSet<String> = held(&WORK).failed.keys().filter(|(id, _)| *id == a.id).map(|(_, k)| k.clone()).collect();
    let mut ops = vec![];
    for key in st.managed_plugins.get(&a.id).into_iter().flatten() {
        if !plugin_wanted(st, key, a) && !failed.contains(key) {
            ops.push(Op::Remove(key.clone()));
        }
    }
    for (key, m) in &st.plugin_meta {
        if plugin_wanted(st, key, a) && !failed.contains(key) && have.get(key).is_none_or(|i| i.borrowed) {
            ops.push(Op::Install(key.clone(), Source { source: m.source.clone(), git_ref: m.git_ref.clone() }));
        }
    }
    ops
}

fn changed() {
    crate::send("plugins:changed", json!([]));
}

fn work_on(a: &Account, ops: Vec<Op>) {
    let lock = account_lock(&a.id);
    let _guard = held(&lock);
    for op in ops {
        let (key, doing) = match &op {
            Op::Install(k, _) => (k.clone(), "installing"),
            Op::Remove(k) => (k.clone(), "removing"),
        };
        // things may have changed while other plugins were installing
        let st = store::state();
        if st.accounts.iter().all(|x| x.id != a.id) {
            return;
        }
        if plugin_wanted(&st, &key, a) != matches!(op, Op::Install(..)) {
            continue;
        }
        let pair = (a.id.clone(), key.clone());
        held(&WORK).now.insert(pair.clone(), doing);
        changed();
        let r = match &op {
            Op::Install(k, src) => install(a, k, src),
            Op::Remove(k) => uninstall(a, k),
        };
        if r.is_ok() {
            store::update(|st| {
                let l = st.managed_plugins.entry(a.id.clone()).or_default();
                l.retain(|x| *x != key);
                if matches!(op, Op::Install(..)) {
                    l.push(key.clone());
                }
            });
        }
        {
            let mut w = held(&WORK);
            w.now.remove(&pair);
            if let Err(e) = &r {
                w.failed.insert(pair, e.clone());
            }
        }
        if let Err(e) = r {
            crate::send("plugins:failed", json!([{ "plugin": key.split('@').next(), "account": a.name, "error": e, "removing": doing == "removing" }]));
        }
        changed();
    }
}

/// Install what's missing and remove what's no longer wanted, until nothing is left to do.
pub fn reconcile_now() {
    {
        let mut w = held(&WORK);
        if w.running {
            w.again = true;
            return;
        }
        w.running = true;
    }
    let mut worked = false;
    loop {
        held(&WORK).again = false;
        let st = store::state();
        let todo: Vec<(Account, Vec<Op>)> = plugin_accounts(&st).into_iter().map(|a| { let ops = plan(&st, &a); (a, ops) }).filter(|(_, o)| !o.is_empty()).collect();
        if todo.is_empty() {
            let mut w = held(&WORK);
            if w.again {
                continue;
            }
            w.running = false;
            break;
        }
        worked = true;
        let queue = Mutex::new(todo.into_iter());
        std::thread::scope(|sc| {
            for _ in 0..PARALLEL {
                sc.spawn(|| loop {
                    let next = held(&queue).next();
                    let Some((a, ops)) = next else { break };
                    work_on(&a, ops);
                });
            }
        });
    }
    if worked {
        // these accounts were skipped by the Hub sync while their CLI was running
        crate::auto_sync();
        changed();
    }
}

pub fn reconcile() {
    std::thread::spawn(reconcile_now);
}

fn forget_failures(f: impl Fn(&Pair) -> bool) {
    held(&WORK).failed.retain(|p, _| !f(p));
}

/* ---------- what the page asks for ---------- */

#[derive(Serialize)]
pub struct PluginState {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

#[derive(Serialize)]
pub struct PluginRow {
    key: String,
    name: String,
    marketplace: String,
    source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    /// Chosen for every account, or just something one account has.
    shared: bool,
    accounts: IndexMap<String, PluginState>,
}

pub fn list() -> Vec<PluginRow> {
    let st = store::state();
    let accs = plugin_accounts(&st);
    let have: Vec<(IndexMap<String, Installed>, HashMap<String, Source>)> = accs.iter().map(|a| (installed(a), markets(a))).collect();
    let mut keys: Vec<String> = st.plugin_meta.keys().cloned().collect();
    for (key, (plugins, markets)) in have.iter().flat_map(|h| h.0.keys().map(move |k| (k, h))) {
        // built-in and claude.ai plugins have no marketplace another account could use
        let usable = split_key(key).is_some_and(|(_, mk)| markets.contains_key(mk)) && plugins.contains_key(key);
        if usable && !keys.contains(key) {
            keys.push(key.clone());
        }
    }
    let w = held(&WORK);
    let mut out: Vec<PluginRow> = keys
        .into_iter()
        .filter_map(|key| {
            let (name, mk) = split_key(&key)?;
            let meta = st.plugin_meta.get(&key);
            let source = meta.map(|m| m.source.clone()).or_else(|| have.iter().find_map(|h| h.1.get(mk).map(|x| x.source.clone()))).unwrap_or_default();
            let mut accounts = IndexMap::new();
            for (a, (plugins, _)) in accs.iter().zip(&have) {
                let pair = (a.id.clone(), key.clone());
                let mine = plugins.get(&key);
                let on = mine.is_some_and(|i| i.enabled);
                let left_out = match mine.and_then(|i| i.path.as_deref()) {
                    Some(p) if a.agent == "codex" => left_out_in_codex(p),
                    _ => vec![],
                };
                let (state, note) = if let Some(doing) = w.now.get(&pair) {
                    (*doing, None)
                } else if let Some(e) = w.failed.get(&pair) {
                    ("failed", Some(e.clone()))
                } else if meta.is_none() {
                    (if on { "installed" } else if mine.is_some() { "disabled" } else { "none" }, None)
                } else if !plugin_wanted(&st, &key, a) {
                    (if on { "own" } else { "off" }, None)
                } else if mine.is_none_or(|i| i.borrowed) {
                    ("waiting", None)
                } else if !on {
                    ("disabled", None)
                } else if !left_out.is_empty() {
                    ("partial", Some(format!("Made for Claude. Its {} may not work in Codex.", left_out.join(" and "))))
                } else {
                    ("installed", None)
                };
                accounts.insert(a.id.clone(), PluginState { state, note });
            }
            let version = have.iter().find_map(|h| h.0.get(&key).and_then(|i| i.version.clone())).filter(|v| v != "unknown");
            Some(PluginRow { name: name.into(), marketplace: mk.into(), source, version, shared: meta.is_some(), accounts, key: key.clone() })
        })
        .collect();
    out.sort_by_key(|r| (!r.shared, r.name.to_lowercase()));
    out
}

/// Give a plugin one account already has to all the others.
pub fn share(key: &str) -> Result<(), String> {
    let (_, mk) = split_key(key).ok_or("That plugin name can't be used.")?;
    let st = store::state();
    let mut found: Vec<Source> = plugin_accounts(&st).iter().filter(|a| installed(a).contains_key(key)).filter_map(|a| markets(a).remove(mk)).collect();
    // a repository works on any computer and stays up to date; a folder is the fallback
    found.sort_by_key(Source::is_path);
    let raw = found.into_iter().next().ok_or("Euphoria can't tell where this plugin came from.")?;
    let src = Source { git_ref: raw.git_ref.clone(), ..Source::parse(&raw.source)? };
    choose(&[key.to_string()], &src);
    Ok(())
}

fn choose(keys: &[String], src: &Source) {
    forget_failures(|(_, k)| keys.contains(k));
    store::update(|st| {
        for k in keys {
            st.plugin_meta.insert(k.clone(), PluginMeta { source: src.source.clone(), git_ref: src.git_ref.clone(), excluded: None });
        }
    });
}

/// Turn a plugin on or off for one account.
pub fn set_for_account(key: &str, account_id: &str, on: bool) -> Result<(), String> {
    let a = store::account(account_id).ok_or("Account not found")?;
    forget_failures(|(id, k)| id == account_id && k == key);
    let st = store::state();
    let ours = st.managed_plugins.get(account_id).is_some_and(|l| l.iter().any(|k| k == key));
    let have = installed(&a).get(key).cloned();
    // a copy the user installed is only switched off, never uninstalled
    if have.as_ref().is_some_and(|i| i.enabled != on && (on || !ours)) {
        let lock = account_lock(&a.id);
        let _guard = lock.try_lock().map_err(|_| format!("{} is still installing plugins. Try again in a moment.", a.name))?;
        switch(&a, key, on)?;
    }
    store::update(|st| {
        if let Some(m) = st.plugin_meta.get_mut(key) {
            let mut ex = m.excluded.take().unwrap_or_default();
            ex.retain(|x| x != account_id);
            if !on {
                ex.push(account_id.into());
            }
            m.excluded = (!ex.is_empty()).then_some(ex);
        }
    });
    Ok(())
}

/// Stop sharing a plugin. Euphoria's copies are uninstalled; copies the user had stay.
pub fn remove(key: &str) {
    forget_failures(|(_, k)| k == key);
    store::update(|st| {
        st.plugin_meta.shift_remove(key);
    });
}

pub fn retry(key: &str) {
    forget_failures(|(_, k)| k == key);
}

/// A throwaway config folder, deleted when it goes out of scope.
struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        // git marks its object files read-only, which stops Windows from deleting them
        fn writable(d: &Path) {
            for e in fs::read_dir(d).into_iter().flatten().flatten() {
                let Ok(m) = fs::symlink_metadata(e.path()) else { continue };
                if m.is_dir() && !m.file_type().is_symlink() {
                    writable(&e.path());
                } else if m.is_file() && m.permissions().readonly() {
                    let mut p = m.permissions();
                    #[allow(clippy::permissions_set_readonly_false)]
                    p.set_readonly(false);
                    let _ = fs::set_permissions(e.path(), p);
                }
            }
        }
        if fs::remove_dir_all(&self.0).is_err() {
            writable(&self.0);
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

/// The plugins a marketplace offers. It's fetched into a throwaway folder, so just looking changes no account.
pub fn preview(input: &str) -> Result<Json, String> {
    let src = Source::parse(input)?;
    let st = store::state();
    let accs = plugin_accounts(&st);
    let one = |codex: bool| accs.iter().find(|a| (a.agent == "codex") == codex);
    let mut first_error = None;
    for a in [one(false), one(true)].into_iter().flatten() {
        match preview_as(a, &src) {
            Ok((market, plugins)) => {
                let rows: Vec<Json> = plugins
                    .iter()
                    .filter_map(|p| {
                        let name = text(p, "name")?;
                        let key = format!("{name}@{market}");
                        split_key(&key)?;
                        let about = text(p, "description").or_else(|| p.pointer("/interface/shortDescription").and_then(Json::as_str)).unwrap_or_default();
                        Some(json!({ "key": key, "name": name, "description": crate::watcher::clip(about, 240), "shared": st.plugin_meta.contains_key(&key) }))
                    })
                    .collect();
                if rows.is_empty() {
                    return Err("That marketplace has no plugins.".into());
                }
                return Ok(json!({ "marketplace": market, "source": src.source, "gitRef": src.git_ref, "plugins": rows }));
            }
            Err(e) => {
                first_error.get_or_insert(e);
            }
        }
    }
    Err(first_error.unwrap_or_else(|| "Add a Claude or Codex account first.".into()))
}

fn preview_as(a: &Account, src: &Source) -> Result<(String, Vec<Json>), String> {
    let dir = Scratch(P.root.join("tmp").join(format!("plugins-{}", crate::accounts::new_id())));
    fs::create_dir_all(&dir.0).map_err(|e| e.to_string())?;
    let guest = Account { config_dir: Some(s(&dir.0)), is_default: Some(false), legacy_dir: None, ..a.clone() };
    let out = add_market(&guest, src)?;
    if !out.ok {
        return Err(out.why());
    }
    let (name, root) = if is_claude_like(a) {
        let known = read_obj(&claude_file(&guest, "known_marketplaces.json"));
        known.iter().find_map(|(n, m)| Some((n.clone(), text(m, "installLocation")?.to_string())))
    } else {
        out.json().and_then(|j| Some((text(&j, "marketplaceName")?.to_string(), text(&j, "installedRoot")?.to_string())))
    }
    .ok_or("There's no plugin marketplace at that address.")?;
    let root = PathBuf::from(root);
    let list = [root.join(".claude-plugin").join("marketplace.json"), root.join(".agents").join("plugins").join("marketplace.json"), root.clone()]
        .iter()
        .filter(|f| f.is_file())
        .find_map(|f| match read_obj(f).remove("plugins") {
            Some(Json::Array(l)) => Some(l),
            _ => None,
        })
        .ok_or("There's no plugin marketplace at that address.")?;
    Ok((name, list))
}

/// Add plugins picked from a preview.
pub fn add(source: &str, git_ref: Option<String>, keys: &[String]) -> Result<(), String> {
    let src = Source { git_ref, ..Source::parse(source)? };
    if keys.is_empty() || keys.iter().any(|k| split_key(k).is_none()) {
        return Err("Pick at least one plugin.".into());
    }
    choose(keys, &src);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_are_understood_however_they_are_written() {
        let p = |t: &str| Source::parse(t).map(|s| (s.source, s.git_ref));
        let repo = |r: Option<&str>| Ok(("patch-gg/pixelfx".to_string(), r.map(str::to_string)));
        for t in ["patch-gg/pixelfx", " https://github.com/patch-gg/pixelfx ", "https://github.com/patch-gg/pixelfx.git", "git@github.com:patch-gg/pixelfx.git", "\"patch-gg/pixelfx\""] {
            assert_eq!(p(t), repo(None), "{t}");
        }
        assert_eq!(p("patch-gg/pixelfx@v1.2"), repo(Some("v1.2")));
        assert_eq!(p("https://github.com/patch-gg/pixelfx#main"), repo(Some("main")));
        assert_eq!(p("https://gitlab.com/a/b.git#v1"), Ok(("https://gitlab.com/a/b.git".into(), Some("v1".into()))));
        for bad in ["", "--help", "just words", "https://me:pw@gitlab.com/a/b", "a/b@-x", "file:///etc", "../x/y/z"] {
            assert!(p(bad).is_err(), "{bad}");
        }
        let id = |t: &str| Source::parse(t).unwrap().id();
        assert_eq!(id("Patch-GG/pixelfx"), id("https://github.com/patch-gg/pixelfx.git"));
        assert_ne!(id("a/b"), id("https://gitlab.com/a/b"));
    }

    #[test]
    fn only_plain_plugin_names_are_used() {
        assert_eq!(split_key("a-b@m.x"), Some(("a-b", "m.x")));
        for bad in ["a", "a@", "@b", "../a@b", "-a@b", "a@b@c", "a b@c", "a@b/c"] {
            assert_eq!(split_key(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_installers_own_words_are_shown() {
        let o = |out: &str, err: &str| Out { ok: false, stdout: out.into(), stderr: err.into() };
        assert_eq!(o("{\"message\":\"Not found\"}\n", "junk").json().unwrap()["message"], "Not found");
        assert!(o("{\n  \"a\": 1\n}\n", "").json().is_some(), "pretty-printed");
    }
}
