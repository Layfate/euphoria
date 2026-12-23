//! Agent kinds, account detection, the environment each CLI gets, and the
//! ~/.euphoria/accounts/<agent>/<name> layout (Organize: move + junction).

use crate::env as envs;
use crate::fsx;
use crate::store::{self, backup_file, get_secret, label_name, read_hub_env, read_obj, s, P};
use crate::types::*;
use regex::Regex;
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

pub struct AgentDef {
    pub label: &'static str,
    pub command: &'static str,
    pub color: &'static str,
    pub uses_dir: bool,
    pub uses_key: bool,
}

pub const AGENT_IDS: [&str; 4] = ["claude", "codex", "grok", "openrouter"];

pub fn agent_def(kind: &str) -> AgentDef {
    match kind {
        "codex" => AgentDef { label: "Codex", command: "codex", color: "#10a37f", uses_dir: true, uses_key: false },
        "grok" => AgentDef { label: "Grok (xAI)", command: "grok", color: "#9aa4b2", uses_dir: false, uses_key: true },
        "openrouter" => AgentDef { label: "OpenRouter", command: "claude", color: "#6467f2", uses_dir: true, uses_key: true },
        _ => AgentDef { label: "Claude", command: "claude", color: "#d97757", uses_dir: true, uses_key: false },
    }
}

pub fn agents_json() -> Json {
    let mut m = JsonMap::new();
    for id in AGENT_IDS {
        let d = agent_def(id);
        m.insert(id.into(), json!({ "label": d.label, "command": d.command, "color": d.color, "usesDir": d.uses_dir, "usesKey": d.uses_key }));
    }
    Json::Object(m)
}

pub const PALETTE: [&str; 10] = ["#d97757", "#10a37f", "#6467f2", "#e0a526", "#d33682", "#2aa198", "#859900", "#b58900", "#268bd2", "#cb4b16"];

pub fn slugify(t: &str) -> String {
    static NON: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9]+").unwrap());
    let lower = t.to_lowercase();
    let slug = NON.replace_all(&lower, "-");
    let slug: String = slug.trim_matches('-').chars().take(40).collect();
    if slug.is_empty() { "account".into() } else { slug }
}

fn base36(mut n: u64) -> String {
    const D: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = vec![];
    loop {
        out.push(D[(n % 36) as usize]);
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

pub fn new_id() -> String {
    let rnd: String = (0..8).map(|_| base36(fastrand::u64(0..36))).collect();
    let t = base36(now_ms() as u64);
    format!("{rnd}{}", &t[t.len().saturating_sub(4)..])
}

/* ---------- per-account paths ---------- */

pub fn is_claude_like(a: &Account) -> bool {
    a.agent == "claude" || a.agent == "openrouter"
}

pub fn config_dir(a: &Account) -> Option<PathBuf> {
    a.config_dir.as_ref().filter(|d| !d.is_empty()).map(PathBuf::from)
}

/// The stock ~/.claude keeps its settings next to the folder (~/.claude.json). Derived from the
/// account's own folder, never from the process home, so a sandboxed state can't touch real files.
pub fn claude_json_path(a: &Account) -> PathBuf {
    let dir = config_dir(a).unwrap_or_default();
    if a.is_default() {
        dir.parent().map(Path::to_path_buf).unwrap_or_default().join(".claude.json")
    } else {
        dir.join(".claude.json")
    }
}

pub fn skills_dir(a: &Account) -> Option<PathBuf> {
    let d = config_dir(a)?;
    (is_claude_like(a) || a.agent == "codex").then(|| d.join("skills"))
}

pub fn logs_dir(a: &Account) -> Option<PathBuf> {
    let d = config_dir(a)?;
    if is_claude_like(a) {
        Some(d.join("projects"))
    } else if a.agent == "codex" {
        Some(d.join("sessions"))
    } else {
        None
    }
}

pub fn codex_config_path(a: &Account) -> PathBuf {
    config_dir(a).unwrap_or_default().join("config.toml")
}

/* ---------- detection of existing accounts ---------- */

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Detected {
    pub agent: String,
    pub config_dir: String,
    pub is_default: bool,
    pub suggested_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

fn real_lower(p: &Path) -> String {
    match dunce::canonicalize(p) {
        Ok(r) => s(&r).to_lowercase(),
        Err(_) => s(&std::path::absolute(p).unwrap_or(p.to_path_buf())).to_lowercase(),
    }
}

fn looks_like_account(codex: bool, dir: &Path) -> bool {
    let has = |f: &str| dir.join(f).exists();
    if codex {
        has("config.toml") || has("auth.json") || has("sessions")
    } else {
        has("settings.json") || has(".credentials.json") || has("projects") || has(".claude.json")
    }
}

fn email_of(claude_json: &Path) -> Option<String> {
    read_obj(claude_json).get("oauthAccount")?.get("emailAddress")?.as_str().map(str::to_string)
}

/// Natural (numeric-aware) compare, like localeCompare(..., { numeric: true }).
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, _) => return std::cmp::Ordering::Less,
            (_, None) => return std::cmp::Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let mut n1 = String::new();
                while let Some(c) = x.peek().copied().filter(char::is_ascii_digit) {
                    n1.push(c);
                    x.next();
                }
                let mut n2 = String::new();
                while let Some(d) = y.peek().copied().filter(char::is_ascii_digit) {
                    n2.push(d);
                    y.next();
                }
                let (t1, t2) = (n1.trim_start_matches('0'), n2.trim_start_matches('0'));
                let o = t1.len().cmp(&t2.len()).then_with(|| t1.cmp(t2));
                if o != std::cmp::Ordering::Equal {
                    return o;
                }
            }
            (Some(c), Some(d)) => {
                if c != d {
                    return c.cmp(&d);
                }
                x.next();
                y.next();
            }
        }
    }
}

pub fn detect_existing() -> Vec<Detected> {
    let st = store::state();
    let known: HashSet<String> = st.accounts.iter().filter_map(config_dir).map(|d| real_lower(&d)).collect();
    let mut out = vec![];

    // folders already in ~/.euphoria/accounts/<agent>/<name> that Euphoria doesn't know (e.g. after a reset)
    for agent in ["claude", "codex", "openrouter"] {
        let Ok(rd) = fs::read_dir(P.accounts.join(agent)) else { continue };
        for e in rd.flatten() {
            let full = e.path();
            if known.contains(&real_lower(&full)) || !full.is_dir() || !looks_like_account(agent == "codex", &full) {
                continue;
            }
            out.push(Detected {
                agent: if agent == "openrouter" { "claude".into() } else { agent.into() },
                config_dir: s(&full),
                is_default: false,
                suggested_name: e.file_name().to_string_lossy().into_owned(),
                email: None,
            });
        }
    }

    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\.(claude|codex)(?:[-_.](.+))?$").unwrap());
    let Ok(rd) = fs::read_dir(&P.home) else { return out };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let full = e.path();
        // a link left behind by "Organize" resolves to a known account: skip it
        if known.contains(&real_lower(&full)) || !full.is_dir() {
            continue;
        }
        let Some(m) = NAME.captures(&name) else { continue };
        let agent = m[1].to_lowercase();
        if !looks_like_account(agent == "codex", &full) {
            continue;
        }
        let suffix = m.get(2).map(|x| x.as_str().to_string());
        let is_default = agent == "claude" && suffix.is_none();
        let suggested_name = suffix.unwrap_or_else(|| if agent == "claude" { "Claude Main".into() } else { "Codex Main".into() });
        let email = (agent == "claude").then(|| email_of(&if is_default { full.parent().unwrap_or(&full).join(".claude.json") } else { full.join(".claude.json") })).flatten();
        out.push(Detected { agent, config_dir: s(&full), is_default, suggested_name, email });
    }
    out.sort_by(|a, b| b.is_default.cmp(&a.is_default).then_with(|| natural_cmp(&a.config_dir, &b.config_dir)));
    out
}

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewAccount {
    pub name: String,
    pub agent: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub config_dir: Option<String>,
    #[serde(default)]
    pub is_default: Option<bool>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
}

fn non_empty(v: &Option<String>) -> Option<String> {
    v.clone().filter(|x| !x.is_empty())
}

pub fn add_account(input: &NewAccount) -> Result<Account, String> {
    let def = agent_def(&input.agent);
    let mut cfg = non_empty(&input.config_dir);
    if cfg.is_none() && def.uses_dir {
        cfg = Some(s(&planned_dir(&input.agent, &input.name, None)));
    }
    if let Some(d) = &cfg {
        fs::create_dir_all(d).map_err(|e| format!("{d}: {e}"))?;
    }
    let acc = store::update(|st| {
        let name = input.name.trim();
        let acc = Account {
            id: new_id(),
            name: if name.is_empty() { def.label.into() } else { name.into() },
            agent: input.agent.clone(),
            color: non_empty(&input.color).unwrap_or_else(|| PALETTE[st.accounts.len() % PALETTE.len()].into()),
            config_dir: cfg,
            legacy_dir: None,
            is_default: Some(input.is_default.unwrap_or(false)),
            command: non_empty(&input.command),
            env: None,
            model: non_empty(&input.model),
            share_skills: true,
            share_mcp: true,
            share_plugins: true,
            created_at: now_ms(),
        };
        st.accounts.push(acc.clone());
        acc
    });
    Ok(acc)
}

/* ---------- environment for a spawned CLI ---------- */

const STRIP: [&str; 7] = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CODEX_THREAD_ID", "ELECTRON_RUN_AS_NODE"];
const STRIP_PREFIX: [&str; 5] = ["CLAUDE_CODE_SESSION", "CODEX_SANDBOX", "ELECTRON_", "VITE_DEV", "TAURI_"];

/// An environment block. Windows names are case-insensitive, so `Path` and `PATH` are one variable.
#[derive(Default)]
pub struct EnvBlock {
    vars: indexmap::IndexMap<String, (String, String)>,
}

impl EnvBlock {
    fn norm(k: &str) -> String {
        if cfg!(windows) { k.to_uppercase() } else { k.to_string() }
    }
    pub fn set(&mut self, k: &str, v: impl Into<String>) {
        let v = v.into();
        let n = Self::norm(k);
        match self.vars.get_mut(&n) {
            Some(e) => e.1 = v,
            None => {
                self.vars.insert(n, (k.to_string(), v));
            }
        }
    }
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn get(&self, k: &str) -> Option<&str> {
        self.vars.get(&Self::norm(k)).map(|e| e.1.as_str())
    }
    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.vars.values().map(|(k, v)| (k.as_str(), v.as_str()))
    }
}

/// Injection order: process env → Hub .env → Global secrets → agent settings → account plain vars → account secrets.
pub fn build_env(a: Option<&Account>) -> EnvBlock {
    let mut env = EnvBlock::default();
    for (k, v) in std::env::vars_os() {
        let (k, v) = (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned());
        let up = k.to_uppercase();
        if STRIP.contains(&up.as_str()) || STRIP_PREFIX.iter().any(|p| up.starts_with(p)) {
            continue;
        }
        env.set(&k, v);
    }
    // foreground;background: CLIs that adapt to the terminal read this to pick dark or light output
    env.set("COLORFGBG", if store::read(|st| st.settings.theme == "dark") { "15;0" } else { "0;15" });
    for (k, v) in read_hub_env() {
        env.set(&k, v);
    }
    for (k, v) in envs::secrets_for(a, true) {
        env.set(&k, v);
    }
    env.set("TERM", "xterm-256color");
    env.set("COLORTERM", "truecolor");
    env.set("FORCE_COLOR", "3");
    let Some(a) = a else { return env };
    env.set("EUPHORIA_ACCOUNT", a.name.clone());
    let dir = a.config_dir.clone().filter(|d| !d.is_empty());
    match a.agent.as_str() {
        "claude" => {
            if let (false, Some(d)) = (a.is_default(), &dir) {
                env.set("CLAUDE_CONFIG_DIR", d.clone());
            }
        }
        "codex" => {
            if let Some(d) = &dir {
                env.set("CODEX_HOME", d.clone());
            }
        }
        "grok" => {
            if let Some(key) = get_secret(&format!("key:{}", a.id)).filter(|k| !k.is_empty()) {
                env.set("XAI_API_KEY", key.clone());
                env.set("GROK_API_KEY", key);
            }
            if let Some(m) = a.model.clone().filter(|m| !m.is_empty()) {
                env.set("GROK_MODEL", m);
            }
        }
        "openrouter" => {
            if let Some(d) = &dir {
                env.set("CLAUDE_CONFIG_DIR", d.clone());
            }
            if let Some(key) = get_secret(&format!("key:{}", a.id)).filter(|k| !k.is_empty()) {
                env.set("OPENROUTER_API_KEY", key.clone());
                env.set("ANTHROPIC_BASE_URL", "https://openrouter.ai/api");
                env.set("ANTHROPIC_AUTH_TOKEN", key);
                env.set("ANTHROPIC_API_KEY", "");
            }
            if let Some(m) = a.model.clone().filter(|m| !m.is_empty()) {
                env.set("ANTHROPIC_MODEL", m);
            }
        }
        _ => {}
    }
    for (k, v) in a.env.iter().flatten() {
        env.set(k, v.clone());
    }
    for (k, v) in envs::secrets_for(Some(a), false) {
        env.set(&k, v);
    }
    env
}

pub fn command_for(a: Option<&Account>) -> String {
    let Some(a) = a else { return String::new() };
    a.command.clone().filter(|c| !c.trim().is_empty()).unwrap_or_else(|| agent_def(&a.agent).command.to_string()).trim().to_string()
}

static WHERE_CACHE: LazyLock<Mutex<HashMap<String, (bool, Instant)>>> = LazyLock::new(Default::default);

pub fn command_exists(cmdline: &str) -> bool {
    let Some(exe) = cmdline.split_whitespace().next() else { return true };
    if let Some((ok, at)) = WHERE_CACHE.lock().unwrap().get(exe) {
        if at.elapsed() < Duration::from_secs(60) {
            return *ok;
        }
    }
    let p = Path::new(exe);
    let ok = if p.is_absolute() { p.exists() } else { which::which(exe).is_ok() };
    WHERE_CACHE.lock().unwrap().insert(exe.to_string(), (ok, Instant::now()));
    ok
}

/* ---------- identity ---------- */

pub struct Identity {
    pub signed_in: bool,
    pub email: Option<String>,
    pub config_exists: bool,
    pub has_key: Option<bool>,
}

pub fn identity(a: &Account) -> Identity {
    let dir = config_dir(a);
    let config_exists = dir.as_ref().map(|d| d.exists()).unwrap_or(true);
    if a.agent == "claude" {
        let email = email_of(&claude_json_path(a));
        let creds = dir.map(|d| d.join(".credentials.json").exists()).unwrap_or(false);
        return Identity { signed_in: creds || email.is_some(), email, config_exists, has_key: None };
    }
    if a.agent == "codex" {
        return Identity { signed_in: dir.map(|d| d.join("auth.json").exists()).unwrap_or(false), email: None, config_exists, has_key: None };
    }
    let has_key = store::has_secret(&format!("key:{}", a.id));
    Identity { signed_in: has_key, email: None, config_exists, has_key: Some(has_key) }
}

/* ---------- ~/.euphoria/accounts/<agent>/<name> ---------- */

fn folder_name(agent: &str, name: &str) -> String {
    let slug = slugify(name);
    let f = slug.strip_prefix(&format!("{agent}-")).unwrap_or(&slug).to_string();
    if f.is_empty() { "main".into() } else { f }
}

/// A free folder for an account: ~/.euphoria/accounts/<agent>/<name>[-2].
pub fn planned_dir(agent: &str, name: &str, except_id: Option<&str>) -> PathBuf {
    let base = P.accounts.join(agent).join(folder_name(agent, name));
    let accounts = store::read(|st| st.accounts.clone());
    let taken = |p: &Path| {
        let low = s(p).to_lowercase();
        p.exists() || accounts.iter().any(|a| Some(a.id.as_str()) != except_id && a.config_dir.as_ref().is_some_and(|d| d.to_lowercase() == low))
    };
    let mut candidate = base.clone();
    let mut i = 2;
    while taken(&candidate) {
        candidate = PathBuf::from(format!("{}-{i}", base.display()));
        i += 1;
    }
    candidate
}

pub fn is_organized(a: &Account) -> bool {
    let Some(d) = config_dir(a) else { return true };
    fsx::strictly_inside(&d, &P.accounts)
}

#[derive(Serialize, Clone, Debug)]
pub struct OrganizeItem {
    pub id: String,
    pub name: String,
    pub agent: String,
    pub from: String,
    pub to: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<String>,
}

pub fn organize_plan() -> Vec<OrganizeItem> {
    store::state()
        .accounts
        .iter()
        .filter(|a| config_dir(a).is_some() && !is_organized(a))
        .map(|a| {
            let from = a.config_dir.clone().unwrap();
            let blocked = if a.agent == "claude" && a.is_default() {
                Some("The default ~/.claude stays put: plain `claude` outside Euphoria and ~/.claude.json depend on it.".to_string())
            } else if !Path::new(&from).exists() {
                Some("Its folder is missing.".to_string())
            } else {
                None
            };
            OrganizeItem { id: a.id.clone(), name: a.name.clone(), agent: a.agent.clone(), to: s(&planned_dir(&a.agent, &a.name, Some(&a.id))), from, blocked }
        })
        .collect()
}

/// Rewrite absolute paths inside Claude's plugin registry so they point at the new folder.
fn rewrite_plugin_paths(a: &Account, from: &str, to: &str) {
    let esc = |p: &str| {
        let j = serde_json::to_string(p).unwrap();
        j[1..j.len() - 1].to_string()
    };
    let Ok(re) = Regex::new(&format!("(?i){}", regex::escape(&esc(from)))) else { return };
    for f in ["installed_plugins.json", "known_marketplaces.json"] {
        let file = Path::new(to).join("plugins").join(f);
        let Some(raw) = store::read_text(&file) else { continue };
        let next = re.replace_all(&raw, regex::NoExpand(&esc(to))).into_owned();
        if next != raw {
            backup_file(&file, &format!("organize/{}", label_name(&a.name)));
            let _ = fs::write(&file, next);
        }
    }
}

/// Move one account's folder into ~/.euphoria/accounts/<agent>/<name> and leave a junction at the old
/// path, so anything outside Euphoria that still uses the old path keeps working. Nothing is copied or
/// deleted: it's a rename on the same drive, undone if the junction can't be made.
pub fn move_account(id: &str, busy: impl Fn(&str) -> bool) -> Result<String, String> {
    let a = store::account(id).filter(|a| config_dir(a).is_some()).ok_or("Account not found.")?;
    let Some(plan) = organize_plan().into_iter().find(|p| p.id == id) else { return Ok(a.config_dir.unwrap()) };
    if let Some(b) = plan.blocked {
        return Err(b);
    }
    if busy(id) {
        return Err(format!("Close {}'s terminals first.", a.name));
    }
    let from = PathBuf::from(&plan.from);
    if fsx::is_link(&from) {
        return Err(format!("{} is already a link; Euphoria only moves real folders.", from.display()));
    }
    let to = PathBuf::from(&plan.to);
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // indexers and antivirus can hold a folder for a moment: retry a few times before giving up
    let mut tries = 0;
    loop {
        match fs::rename(&from, &to) {
            Ok(()) => break,
            Err(e) => {
                let busy_err = fsx::is_busy(&e);
                if busy_err && tries < 4 {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(250));
                    continue;
                }
                if e.kind() == std::io::ErrorKind::CrossesDevices || (cfg!(windows) && e.raw_os_error() == Some(17)) {
                    return Err("Euphoria's folder is on another drive; move it there by hand.".into());
                }
                if busy_err {
                    let base = from.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    return Err(format!("{base} is in use. Close every {} window using it (also outside Euphoria) and try again.", agent_def(&a.agent).label));
                }
                return Err(e.to_string());
            }
        }
    }
    if let Err(e) = fsx::make_junction(&to, &from) {
        let _ = fs::rename(&to, &from);
        return Err(format!("Couldn't leave a link at the old path, so nothing was moved ({e})."));
    }
    if is_claude_like(&a) {
        rewrite_plugin_paths(&a, &plan.from, &plan.to);
    }
    store::update(|st| {
        if let Some(x) = st.accounts.iter_mut().find(|x| x.id == id) {
            x.config_dir = Some(plan.to.clone());
            x.legacy_dir = Some(plan.from.clone());
        }
    });
    Ok(plan.to)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_and_ids() {
        assert_eq!(slugify("Claude Work #2!"), "claude-work-2");
        assert_eq!(slugify("***"), "account");
        assert_eq!(folder_name("claude", "Claude Work"), "work");
        assert_eq!(folder_name("codex", "Codex Main"), "main");
        assert_eq!(new_id().len(), 12);
    }

    #[test]
    fn natural_order() {
        let mut v = vec![".claude-10", ".claude-2", ".claude-1"];
        v.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(v, [".claude-1", ".claude-2", ".claude-10"]);
    }
}
