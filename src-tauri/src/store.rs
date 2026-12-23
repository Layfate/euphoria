//! Where Euphoria keeps its own files, the state file (euphoria.json), backups,
//! encrypted secrets (secrets.bin) and .env parsing.

use crate::secrets;
use crate::types::*;
use indexmap::IndexMap;
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

pub struct Paths {
    pub home: PathBuf,
    pub root: PathBuf,
    pub hub: PathBuf,
    pub accounts: PathBuf,
    pub hub_skills: PathBuf,
    pub hub_mcp: PathBuf,
    pub hub_env: PathBuf,
    pub library: PathBuf,
    pub library_assets: PathBuf,
    pub backups: PathBuf,
    state_file: PathBuf,
    secrets_file: PathBuf,
}

pub fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn absolute(p: PathBuf) -> PathBuf {
    std::path::absolute(&p).unwrap_or(p)
}

/// EUPHORIA_USER_HOME / EUPHORIA_HOME point everything at a sandbox (tests, screenshots).
pub static P: LazyLock<Paths> = LazyLock::new(|| {
    let home = absolute(std::env::var_os("EUPHORIA_USER_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(home_dir));
    let root = absolute(std::env::var_os("EUPHORIA_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".euphoria")));
    let hub = root.join("hub");
    let library = root.join("library");
    Paths {
        accounts: root.join("accounts"),
        hub_skills: hub.join("skills"),
        hub_mcp: hub.join("mcp.json"),
        hub_env: hub.join(".env"),
        library_assets: library.join("assets"),
        backups: root.join("backups"),
        state_file: root.join("euphoria.json"),
        secrets_file: root.join("secrets.bin"),
        library,
        hub,
        root,
        home,
    }
});

pub fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn ensure_dirs() {
    for d in [&P.root, &P.hub, &P.hub_skills, &P.library, &P.library_assets, &P.backups] {
        let _ = fs::create_dir_all(d);
    }
    if !P.hub_mcp.exists() {
        let _ = fs::write(&P.hub_mcp, "{\n  \"mcpServers\": {}\n}");
    }
    if !P.hub_env.exists() {
        let _ = fs::write(&P.hub_env, "# Shared by every terminal Euphoria opens (all accounts).\n# KEY=value, one per line.\n");
    }
}

/* ---------- files ---------- */

pub fn read_text(file: &Path) -> Option<String> {
    let raw = fs::read(file).ok()?;
    let t = String::from_utf8_lossy(&raw).into_owned();
    Some(t.strip_prefix('\u{feff}').map(str::to_string).unwrap_or(t))
}

pub fn read_json(file: &Path) -> Option<Json> {
    serde_json::from_str(&read_text(file)?).ok()
}

/// A JSON file as an object, or an empty object when missing or not an object.
pub fn read_obj(file: &Path) -> JsonMap {
    match read_json(file) {
        Some(Json::Object(m)) => m,
        _ => JsonMap::new(),
    }
}

/// Write via temp file + rename so a crash never leaves half a file.
pub fn write_text_atomic(file: &Path, text: &str) -> Result<(), String> {
    let tmp = PathBuf::from(format!("{}.euphoria-tmp", file.display()));
    fs::write(&tmp, text).map_err(|e| format!("{}: {e}", file.display()))?;
    fs::rename(&tmp, file).map_err(|e| format!("{}: {e}", file.display()))
}

pub fn write_json_atomic<T: serde::Serialize + ?Sized>(file: &Path, data: &T) -> Result<(), String> {
    let text = serde_json::to_string_pretty(data).map_err(|e| e.to_string())?;
    write_text_atomic(file, &text)
}

static STAMP: LazyLock<String> = LazyLock::new(|| chrono::Utc::now().format("%Y-%m-%dT%H-%M-%S-%3fZ").to_string());

pub fn backup_dir(label: &str) -> PathBuf {
    let dir = P.backups.join(&*STAMP).join(label);
    let _ = fs::create_dir_all(&dir);
    dir
}

/// Copy a file into backups/<session stamp>/<label>/ before Euphoria changes it.
pub fn backup_file(file: &Path, label: &str) {
    if !file.exists() {
        return;
    }
    let dest = backup_dir(label).join(file.file_name().unwrap_or_default());
    if !dest.exists() {
        let _ = fs::copy(file, dest);
    }
}

/// Folder-safe form of an account name for backup labels.
pub fn label_name(name: &str) -> String {
    static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\w.-]+").unwrap());
    RE.replace_all(name, "_").into_owned()
}

/* ---------- state ---------- */

static STATE: Mutex<Option<EuphoriaState>> = Mutex::new(None);

fn migrate_settings(mut s: Settings) -> Settings {
    s.theme = match s.theme.as_str() {
        "solarized-dark" => "dark".into(),
        "solarized-light" => "solarized".into(),
        "dark" | "light" | "solarized" => s.theme,
        _ => "dark".into(),
    };
    s
}

fn field<T: serde::de::DeserializeOwned + Default>(m: &JsonMap, k: &str) -> T {
    m.get(k).and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default()
}

pub fn load_state() {
    ensure_dirs();
    let m = read_obj(&P.state_file);
    // settings: defaults first, then whatever is stored
    let mut settings = serde_json::to_value(Settings::default()).unwrap();
    if let (Some(dst), Some(Json::Object(src))) = (settings.as_object_mut(), m.get("settings")) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    let settings = serde_json::from_value(settings).unwrap_or_default();
    let st = EuphoriaState {
        version: 1,
        accounts: field(&m, "accounts"),
        settings: migrate_settings(settings),
        tabs: field(&m, "tabs"),
        active_tab: field(&m, "activeTab"),
        recent_dirs: field(&m, "recentDirs"),
        skill_meta: field(&m, "skillMeta"),
        mcp_meta: field(&m, "mcpMeta"),
        managed_mcp: field(&m, "managedMcp"),
        plugin_meta: field(&m, "pluginMeta"),
        managed_plugins: field(&m, "managedPlugins"),
        imported_once: field(&m, "importedOnce"),
        secret_vars: field(&m, "secretVars"),
    };
    *STATE.lock().unwrap() = Some(st);
}

/// A copy of the current state.
pub fn state() -> EuphoriaState {
    STATE.lock().unwrap().clone().expect("state not loaded")
}

/// Read the state without copying it. `f` must not call back into the store.
pub fn read<R>(f: impl FnOnce(&EuphoriaState) -> R) -> R {
    f(STATE.lock().unwrap().as_ref().expect("state not loaded"))
}

/// Change the state and save it. `f` must not call back into the store.
pub fn update<R>(f: impl FnOnce(&mut EuphoriaState) -> R) -> R {
    let mut g = STATE.lock().unwrap();
    let st = g.as_mut().expect("state not loaded");
    let r = f(st);
    let _ = write_json_atomic(&P.state_file, st);
    r
}

pub fn save_state() {
    let g = STATE.lock().unwrap();
    if let Some(st) = g.as_ref() {
        let _ = write_json_atomic(&P.state_file, st);
    }
}

pub fn account(id: &str) -> Option<Account> {
    read(|st| st.accounts.iter().find(|a| a.id == id).cloned())
}

/* ---------- secrets (Windows DPAPI, current user) ---------- */

static SECRETS: Mutex<Option<IndexMap<String, String>>> = Mutex::new(None);

fn load_secrets() -> IndexMap<String, String> {
    let Ok(bytes) = fs::read(&P.secrets_file) else { return IndexMap::new() };
    secrets::decrypt(&bytes).and_then(|t| serde_json::from_slice(&t).ok()).unwrap_or_default()
}

fn with_secrets<R>(f: impl FnOnce(&mut IndexMap<String, String>) -> R) -> R {
    let mut g = SECRETS.lock().unwrap();
    f(g.get_or_insert_with(load_secrets))
}

pub fn get_secret(key: &str) -> Option<String> {
    with_secrets(|m| m.get(key).cloned())
}

pub fn has_secret(key: &str) -> bool {
    get_secret(key).is_some_and(|v| !v.is_empty())
}

pub fn secure_storage() -> bool {
    secrets::available()
}

pub fn set_secret(key: &str, value: Option<&str>) -> Result<(), String> {
    if !secrets::available() {
        return Err("Secure storage is not available on this system.".into());
    }
    // A file this build can't read (corrupt, or another user's) is kept aside, never overwritten.
    if P.secrets_file.exists() {
        if let Ok(bytes) = fs::read(&P.secrets_file) {
            if secrets::decrypt(&bytes).is_none() {
                let aside = P.root.join(format!("secrets.unreadable-{}.bin", now_ms()));
                let _ = fs::rename(&P.secrets_file, aside);
            }
        }
    }
    with_secrets(|m| {
        match value {
            Some(v) if !v.is_empty() => {
                m.insert(key.to_string(), v.to_string());
            }
            _ => {
                m.shift_remove(key);
            }
        }
        let text = serde_json::to_vec(m).map_err(|e| e.to_string())?;
        let enc = secrets::encrypt(&text).ok_or("Could not encrypt the secrets.")?;
        let tmp = P.root.join("secrets.bin.euphoria-tmp");
        fs::write(&tmp, enc).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &P.secrets_file).map_err(|e| e.to_string())
    })
}

/* ---------- .env parsing ---------- */

pub fn parse_env(text: &str) -> IndexMap<String, String> {
    static LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$").unwrap());
    static HASH: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s#").unwrap());
    let mut out = IndexMap::new();
    for raw in text.split('\n') {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(m) = LINE.captures(line) else { continue };
        let mut v = m[2].to_string();
        let quoted = v.len() >= 2 && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\'')));
        if quoted {
            let q = v.starts_with('"');
            v = v[1..v.len() - 1].to_string();
            if q {
                v = v.replace("\\n", "\n").replace("\\\"", "\"");
            }
        } else if let Some(h) = HASH.find(&v) {
            v = v[..h.start()].trim().to_string();
        }
        out.insert(m[1].to_string(), v);
    }
    out
}

pub fn read_hub_env() -> IndexMap<String, String> {
    read_text(&P.hub_env).map(|t| parse_env(&t)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_parsing() {
        let e = parse_env("# c\nA=1\nexport B=\"two words\"\nC=x # trailing\nD='lit#eral'\nbad line\n");
        let want: Vec<(&str, &str)> = vec![("A", "1"), ("B", "two words"), ("C", "x"), ("D", "lit#eral")];
        assert_eq!(e.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>(), want);
    }
}
