//! The data shapes shared with the page (mirrors src/shared/types.ts).

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

pub type Json = serde_json::Value;
pub type JsonMap = serde_json::Map<String, Json>;

fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    pub agent: String,
    #[serde(default)]
    pub color: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_default: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<IndexMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default = "yes")]
    pub share_skills: bool,
    #[serde(default = "yes")]
    pub share_mcp: bool,
    #[serde(default = "yes")]
    pub share_plugins: bool,
    #[serde(default)]
    pub created_at: i64,
}

impl Account {
    pub fn is_default(&self) -> bool {
        self.is_default.unwrap_or(false)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TabState {
    pub id: String,
    pub account_id: Option<String>,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub title: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String,
    pub texture: String,
    pub grain: f64,
    pub shell: String,
    pub restore_tabs: bool,
    pub layout: String,
    pub font_size: f64,
    pub env_mask: bool,
    pub env_auto_hide: bool,
    pub env_redact: bool,
    pub env_shell_secrets: bool,
    /// Tell me when an agent finishes while Euphoria is in the background.
    pub notify: bool,
    /// Ask GitHub once a day for a newer version. None: not asked yet, so nothing is sent.
    pub update_check: Option<bool>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            theme: "dark".into(),
            texture: "grain".into(),
            grain: 0.35,
            shell: if cfg!(windows) { "powershell.exe" } else { "" }.into(),
            restore_tabs: true,
            layout: "single".into(),
            font_size: 13.0,
            env_mask: true,
            env_auto_hide: true,
            env_redact: true,
            env_shell_secrets: false,
            notify: true,
            update_check: None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SecretVarMeta {
    pub key: String,
    pub scope: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnvVar {
    pub key: String,
    pub scope: String,
    pub secret: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    pub length: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<bool>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct EnvVarRef {
    pub key: String,
    pub scope: String,
    pub secret: bool,
}

#[derive(Deserialize, Clone, Debug)]
pub struct EnvVarInput {
    pub key: String,
    pub scope: String,
    pub secret: bool,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub old: Option<EnvVarRef>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SkillMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excluded: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct McpMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excluded: Option<Vec<String>>,
}

/// A plugin every account should have (keyed by `name@marketplace`), and where its marketplace is.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PluginMeta {
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excluded: Option<Vec<String>>,
}

/// Shared by skills, MCP servers and plugins: is `name` meant to reach this account?
pub fn wanted(disabled: Option<bool>, excluded: &Option<Vec<String>>, account_id: &str) -> bool {
    !disabled.unwrap_or(false) && !excluded.as_ref().is_some_and(|e| e.iter().any(|x| x == account_id))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EuphoriaState {
    pub version: u32,
    pub accounts: Vec<Account>,
    pub settings: Settings,
    pub tabs: Vec<TabState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_tab: Option<String>,
    pub recent_dirs: Vec<String>,
    pub skill_meta: IndexMap<String, SkillMeta>,
    pub mcp_meta: IndexMap<String, McpMeta>,
    pub managed_mcp: IndexMap<String, Vec<String>>,
    pub plugin_meta: IndexMap<String, PluginMeta>,
    /// Plugins Euphoria installed in each account, so it only ever uninstalls its own.
    pub managed_plugins: IndexMap<String, Vec<String>>,
    pub imported_once: bool,
    pub secret_vars: Vec<SecretVarMeta>,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub linked: u32,
    pub unlinked: u32,
    pub mcp_written: u32,
    pub conflicts: Vec<String>,
    pub errors: Vec<String>,
}

/* ---------- library ---------- */

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct LibItem {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub added_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct LibCollection {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub items: Vec<LibItem>,
    #[serde(default)]
    pub claude_ref: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Library {
    pub version: u32,
    #[serde(default)]
    pub collections: Vec<LibCollection>,
}

/// Apply a JSON patch (Object.assign semantics; null removes) to a serde value,
/// leaving the keys in `keep` untouched.
pub fn patch<T: Serialize + serde::de::DeserializeOwned>(obj: &T, patch: &Json, keep: &[&str]) -> Result<T, String> {
    let mut v = serde_json::to_value(obj).map_err(|e| e.to_string())?;
    if let (Some(map), Some(p)) = (v.as_object_mut(), patch.as_object()) {
        for (k, val) in p {
            if keep.contains(&k.as_str()) {
                continue;
            }
            if val.is_null() {
                map.remove(k);
            } else {
                map.insert(k.clone(), val.clone());
            }
        }
    }
    serde_json::from_value(v).map_err(|e| e.to_string())
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}
