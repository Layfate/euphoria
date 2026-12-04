//! The Hub: shared skills (junctioned into every account), shared MCP servers (merged into each
//! account's .claude.json / Codex config.toml managed block) and Claude plugin sharing.

use crate::accounts::{claude_json_path, codex_config_path, config_dir, is_claude_like, skills_dir};
use crate::fsx::{self, is_link, link_target, points_into, same_path};
use crate::store::{self, backup_dir, backup_file, label_name, read_obj, read_text, write_json_atomic, write_text_atomic, P};
use crate::toml::{claude_to_codex, read_mcp_servers, render_block, replace_block, user_mcp_names};
use crate::types::*;
use regex::Regex;
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

/* ---------- skills ---------- */

fn is_skill_folder_name(n: &str) -> bool {
    !n.starts_with('.') && !matches!(n.to_lowercase().as_str(), "synced" | "node_modules")
}

fn read_skill_md(dir: &Path) -> Option<String> {
    ["SKILL.md", "skill.md", "Skill.md"].iter().find_map(|f| fs::read_to_string(dir.join(f)).ok())
}

pub fn frontmatter(md: Option<&str>) -> HashMap<String, String> {
    static FM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^---\r?\n([\s\S]*?)\r?\n---").unwrap());
    static KV: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^([A-Za-z_-]+):\s*(.*)$").unwrap());
    let mut out = HashMap::new();
    let Some(md) = md else { return out };
    let md = md.strip_prefix('\u{feff}').unwrap_or(md);
    let Some(m) = FM.captures(md) else { return out };
    let lines: Vec<&str> = m[1].split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let mut i = 0;
    while i < lines.len() {
        if let Some(kv) = KV.captures(lines[i]) {
            let mut v = kv[2].trim().to_string();
            if matches!(v.as_str(), "|" | ">" | ">-" | "|-") {
                let mut block = vec![];
                while i + 1 < lines.len() && lines[i + 1].starts_with(char::is_whitespace) && !lines[i + 1].trim().is_empty() {
                    i += 1;
                    block.push(lines[i].trim());
                }
                v = block.join(" ");
            }
            let v = v.strip_prefix(['"', '\'']).unwrap_or(&v);
            let v = v.strip_suffix(['"', '\'']).unwrap_or(v);
            out.insert(kv[1].to_string(), v.to_string());
        }
        i += 1;
    }
    out
}

fn skill_accounts(st: &EuphoriaState) -> Vec<Account> {
    st.accounts.iter().filter(|a| skills_dir(a).is_some()).cloned().collect()
}

fn hub_skill_names() -> Vec<String> {
    let Ok(rd) = fs::read_dir(&P.hub_skills) else { return vec![] };
    let mut names: Vec<String> = rd
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir() || t.is_symlink()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| is_skill_folder_name(n))
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    names
}

fn skill_wanted(st: &EuphoriaState, name: &str, a: &Account) -> bool {
    let meta = st.skill_meta.get(name).cloned().unwrap_or_default();
    a.share_skills && wanted(meta.disabled, &meta.excluded, &a.id)
}

fn linked_to(p: &Path, target: &Path) -> bool {
    is_link(p) && link_target(p).is_some_and(|t| same_path(&t, target))
}

#[derive(Serialize)]
pub struct HubSkill {
    name: String,
    title: String,
    description: String,
    path: String,
    meta: SkillMeta,
    links: IndexMap<String, &'static str>,
}
use indexmap::IndexMap;

pub fn list_hub_skills() -> Vec<HubSkill> {
    let st = store::state();
    let accs = skill_accounts(&st);
    hub_skill_names()
        .into_iter()
        .map(|name| {
            let dir = P.hub_skills.join(&name);
            let fm = frontmatter(read_skill_md(&dir).as_deref());
            let mut links = IndexMap::new();
            for a in &accs {
                let p = skills_dir(a).unwrap().join(&name);
                let exists = fs::symlink_metadata(&p).is_ok();
                let v = if !skill_wanted(&st, &name, a) {
                    if is_link(&p) && points_into(&p, &P.hub_skills) { "linked" } else { "off" }
                } else if !exists {
                    "missing"
                } else if linked_to(&p, &dir) {
                    "linked"
                } else {
                    "own"
                };
                links.insert(a.id.clone(), v);
            }
            HubSkill {
                title: fm.get("name").filter(|x| !x.is_empty()).cloned().unwrap_or_else(|| name.clone()),
                description: fm.get("description").cloned().unwrap_or_default(),
                path: store::s(&dir),
                meta: st.skill_meta.get(&name).cloned().unwrap_or_default(),
                links,
                name,
            }
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LooseSkill {
    account_id: String,
    name: String,
    path: String,
    in_hub: bool,
    same: bool,
}

pub fn loose_skills() -> Vec<LooseSkill> {
    let hub: HashSet<String> = hub_skill_names().into_iter().collect();
    let st = store::state();
    let mut out = vec![];
    for a in skill_accounts(&st) {
        let Ok(rd) = fs::read_dir(skills_dir(&a).unwrap()) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let ft = e.file_type();
            if !ft.as_ref().map(|t| t.is_dir() && !t.is_symlink()).unwrap_or(false) || !is_skill_folder_name(&name) {
                continue;
            }
            let p = e.path();
            if is_link(&p) {
                continue;
            }
            let Some(md) = read_skill_md(&p) else { continue };
            let in_hub = hub.contains(&name);
            let same = in_hub && read_skill_md(&P.hub_skills.join(&name)).as_deref() == Some(md.as_str());
            out.push(LooseSkill { account_id: a.id.clone(), name, path: store::s(&p), in_hub, same });
        }
    }
    out
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub account_id: String,
    pub name: String,
}

/// Move real skill folders into the hub (backing them up) and leave links behind.
pub fn collect_skills(items: &[Pick]) -> SyncReport {
    let mut rep = SyncReport::default();
    let st = store::state();
    for it in items {
        let Some(a) = st.accounts.iter().find(|x| x.id == it.account_id) else { continue };
        let Some(sd) = skills_dir(a) else { continue };
        let src = sd.join(&it.name);
        let dst = P.hub_skills.join(&it.name);
        let r: Result<(), String> = (|| {
            if is_link(&src) || !src.exists() {
                return Ok(());
            }
            if dst.exists() {
                if read_skill_md(&dst) != read_skill_md(&src) {
                    rep.conflicts.push(format!("{}: a different version is already in the Hub (kept {}'s copy where it is)", it.name, a.name));
                    return Ok(());
                }
            } else {
                fsx::copy_dir(&src, &dst).map_err(|e| e.to_string())?;
            }
            let bdest = backup_dir(&format!("skills/{}", label_name(&a.name))).join(&it.name);
            if fs::rename(&src, &bdest).is_err() {
                fsx::copy_dir(&src, &bdest).map_err(|e| e.to_string())?;
                fs::remove_dir_all(&src).map_err(|e| e.to_string())?;
            }
            if skill_wanted(&st, &it.name, a) {
                fsx::make_junction(&dst, &src).map_err(|e| e.to_string())?;
                rep.linked += 1;
            }
            Ok(())
        })();
        if let Err(e) = r {
            rep.errors.push(format!("{} ({}): {e}", it.name, a.name));
        }
    }
    rep
}

pub fn sync_skills(rep: &mut SyncReport) {
    let st = store::state();
    let names = hub_skill_names();
    for a in skill_accounts(&st) {
        let dir = skills_dir(&a).unwrap();
        if let Err(e) = fs::create_dir_all(&dir) {
            rep.errors.push(format!("{}: {e}", a.name));
            continue;
        }
        // 1. drop our own links that are stale or no longer wanted
        for e in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let p = e.path();
            let n = e.file_name().to_string_lossy().into_owned();
            if !is_link(&p) || !points_into(&p, &P.hub_skills) {
                continue;
            }
            let ok = names.contains(&n) && linked_to(&p, &P.hub_skills.join(&n)) && skill_wanted(&st, &n, &a);
            if !ok {
                match fsx::remove_link(&p) {
                    Ok(()) => rep.unlinked += 1,
                    Err(e) => rep.errors.push(format!("{}/{n}: {e}", a.name)),
                }
            }
        }
        // 2. add links for wanted hub skills
        for n in &names {
            if !skill_wanted(&st, n, &a) {
                continue;
            }
            let p = dir.join(n);
            if fs::symlink_metadata(&p).is_err() {
                match fsx::make_junction(&P.hub_skills.join(n), &p) {
                    Ok(()) => rep.linked += 1,
                    Err(e) => rep.errors.push(format!("{}/{n}: {e}", a.name)),
                }
            } else if !linked_to(&p, &P.hub_skills.join(n)) {
                rep.conflicts.push(format!("{} has its own \"{n}\" skill. Collect it to merge.", a.name));
            }
        }
    }
}

pub fn set_skill_meta(name: &str, p: &Json) -> Result<(), String> {
    let cur = store::read(|st| st.skill_meta.get(name).cloned().unwrap_or_default());
    let next = patch(&cur, p, &[])?;
    store::update(|st| {
        st.skill_meta.insert(name.to_string(), next);
    });
    Ok(())
}

pub fn create_skill(name: &str, description: &str, body: &str) -> Result<String, String> {
    static NON: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9-]+").unwrap());
    let safe = NON.replace_all(&name.to_lowercase(), "-").trim_matches('-').to_string();
    if safe.is_empty() {
        return Err("Give the skill a name.".into());
    }
    let dir = P.hub_skills.join(&safe);
    if dir.exists() {
        return Err(format!("A skill named \"{safe}\" already exists."));
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let desc = description.replace("\r\n", " ").replace('\n', " ");
    let text = format!("---\nname: {safe}\ndescription: {}\n---\n\n{}\n", desc.trim(), body.trim());
    fs::write(dir.join("SKILL.md"), text).map_err(|e| e.to_string())?;
    Ok(safe)
}

/// Delete a hub skill: links first, then move the folder into backups (never hard-deleted).
pub fn remove_hub_skill(name: &str) -> Result<(), String> {
    let dir = P.hub_skills.join(name);
    if !dir.exists() {
        return Ok(());
    }
    let st = store::state();
    for a in skill_accounts(&st) {
        let p = skills_dir(&a).unwrap().join(name);
        if is_link(&p) && points_into(&p, &P.hub_skills) {
            fsx::remove_link(&p).map_err(|e| e.to_string())?;
        }
    }
    fs::rename(&dir, backup_dir("removed-skills").join(name)).map_err(|e| e.to_string())?;
    store::update(|st| {
        st.skill_meta.shift_remove(name);
    });
    Ok(())
}

/* ---------- MCP ---------- */

pub fn read_hub_mcp() -> JsonMap {
    match read_obj(&P.hub_mcp).remove("mcpServers") {
        Some(Json::Object(m)) => m,
        _ => JsonMap::new(),
    }
}

fn write_hub_mcp(servers: &JsonMap) -> Result<(), String> {
    write_json_atomic(&P.hub_mcp, &json!({ "mcpServers": servers }))
}

fn stable(v: &Json) -> String {
    match v {
        Json::Array(a) => format!("[{}]", a.iter().map(stable).collect::<Vec<_>>().join(",")),
        Json::Object(o) => {
            let mut keys: Vec<&String> = o.keys().collect();
            keys.sort();
            format!("{{{}}}", keys.iter().map(|k| format!("{}:{}", serde_json::to_string(k).unwrap(), stable(&o[*k]))).collect::<Vec<_>>().join(","))
        }
        other => other.to_string(),
    }
}

fn same_mcp(a: &Json, b: &Json) -> bool {
    let strip = |x: &Json| -> Json {
        let Json::Object(o) = x else { return x.clone() };
        let mut c = o.clone();
        if c.get("type").and_then(Json::as_str) == Some("stdio") {
            c.remove("type");
        }
        c.retain(|_, v| match v {
            Json::Null => false,
            Json::Array(a) => !a.is_empty(),
            Json::Object(o) => !o.is_empty(),
            _ => true,
        });
        Json::Object(c)
    };
    stable(&strip(a)) == stable(&strip(b))
}

fn mcp_accounts(st: &EuphoriaState) -> Vec<Account> {
    st.accounts.iter().filter(|a| (is_claude_like(a) || a.agent == "codex") && config_dir(a).is_some()).cloned().collect()
}

pub fn account_mcp(a: &Account) -> JsonMap {
    if is_claude_like(a) {
        return match read_obj(&claude_json_path(a)).remove("mcpServers") {
            Some(Json::Object(m)) => m,
            _ => JsonMap::new(),
        };
    }
    if a.agent == "codex" {
        return read_text(&codex_config_path(a)).map(|t| read_mcp_servers(&t, false)).unwrap_or_default();
    }
    JsonMap::new()
}

fn mcp_wanted(st: &EuphoriaState, name: &str, a: &Account) -> bool {
    let meta = st.mcp_meta.get(name).cloned().unwrap_or_default();
    a.share_mcp && wanted(meta.disabled, &meta.excluded, &a.id)
}

fn expected(a: &Account, cfg: &Json) -> Option<Json> {
    if a.agent == "codex" {
        claude_to_codex(cfg)
    } else {
        Some(cfg.clone())
    }
}

#[derive(Serialize)]
pub struct HubMcp {
    name: String,
    config: Json,
    meta: McpMeta,
    status: IndexMap<String, &'static str>,
}

pub fn list_hub_mcp() -> Vec<HubMcp> {
    let st = store::state();
    let hub = read_hub_mcp();
    let accs = mcp_accounts(&st);
    let per: HashMap<String, JsonMap> = accs.iter().map(|a| (a.id.clone(), account_mcp(a))).collect();
    let mut names: Vec<&String> = hub.keys().collect();
    names.sort_by_key(|n| n.to_lowercase());
    names
        .into_iter()
        .map(|name| {
            let mut status = IndexMap::new();
            for a in &accs {
                let mine = per[&a.id].get(name);
                let want = expected(a, &hub[name]);
                let v = match (mcp_wanted(&st, name, a), want, mine) {
                    (false, _, _) | (_, None, _) => "off",
                    (_, _, None) => "missing",
                    (_, Some(w), Some(m)) if same_mcp(m, &w) => {
                        if st.managed_mcp.get(&a.id).is_some_and(|l| l.contains(name)) { "synced" } else { "own" }
                    }
                    _ => "conflict",
                };
                status.insert(a.id.clone(), v);
            }
            HubMcp { name: name.clone(), config: hub[name].clone(), meta: st.mcp_meta.get(name).cloned().unwrap_or_default(), status }
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LooseMcp {
    account_id: String,
    name: String,
    config: Json,
    in_hub: bool,
    same: bool,
}

pub fn loose_mcp() -> Vec<LooseMcp> {
    let hub = read_hub_mcp();
    let st = store::state();
    let mut out = vec![];
    for a in mcp_accounts(&st) {
        let managed: HashSet<String> = st.managed_mcp.get(&a.id).cloned().unwrap_or_default().into_iter().collect();
        for (name, cfg) in account_mcp(&a) {
            if managed.contains(&name) {
                continue;
            }
            let in_hub = hub.contains_key(&name);
            let same = in_hub && expected(&a, &hub[&name]).is_some_and(|w| same_mcp(&cfg, &w));
            if same {
                continue;
            }
            out.push(LooseMcp { account_id: a.id.clone(), name, config: cfg, in_hub, same });
        }
    }
    out
}

fn codex_to_claude(cfg: &Json) -> Json {
    let mut o = JsonMap::new();
    if cfg.get("url").is_some_and(|u| !u.is_null()) {
        o.insert("type".into(), "http".into());
        o.insert("url".into(), cfg["url"].clone());
        if let Some(h) = cfg.get("http_headers") {
            o.insert("headers".into(), h.clone());
        }
        return Json::Object(o);
    }
    o.insert("type".into(), "stdio".into());
    o.insert("command".into(), cfg.get("command").cloned().unwrap_or(Json::Null));
    for k in ["args", "env"] {
        if let Some(v) = cfg.get(k) {
            o.insert(k.into(), v.clone());
        }
    }
    Json::Object(o)
}

pub fn collect_mcp(items: &[Pick]) -> Result<SyncReport, String> {
    let mut rep = SyncReport::default();
    let mut hub = read_hub_mcp();
    let st = store::state();
    let mut managed_add: Vec<(String, String)> = vec![];
    for it in items {
        let Some(a) = st.accounts.iter().find(|x| x.id == it.account_id) else { continue };
        let Some(cfg) = account_mcp(a).remove(&it.name) else { continue };
        let as_claude = if a.agent == "codex" { codex_to_claude(&cfg) } else { cfg.clone() };
        if let Some(h) = hub.get(&it.name) {
            if !same_mcp(h, &as_claude) {
                rep.conflicts.push(format!("{}: the Hub already has a different \"{}\" (kept the Hub one)", it.name, it.name));
                continue;
            }
        }
        hub.insert(it.name.clone(), as_claude.clone());
        rep.mcp_written += 1;
        // the account's own entry now matches the hub: hand it over to Euphoria
        // (Codex entries outside our block stay user-owned)
        if is_claude_like(a) && expected(a, &as_claude).is_some_and(|w| same_mcp(&w, &cfg)) {
            managed_add.push((a.id.clone(), it.name.clone()));
        }
    }
    write_hub_mcp(&hub)?;
    store::update(|st| {
        for (id, name) in managed_add {
            let l = st.managed_mcp.entry(id).or_default();
            if !l.contains(&name) {
                l.push(name);
            }
        }
    });
    Ok(rep)
}

pub fn sync_mcp(rep: &mut SyncReport) {
    let st = store::state();
    let hub = read_hub_mcp();
    let mut managed_out: Vec<(String, Vec<String>)> = vec![];
    for a in mcp_accounts(&st) {
        let desired: Vec<&String> = hub.keys().filter(|n| mcp_wanted(&st, n, &a)).collect();
        let r: Result<(), String> = (|| {
            if is_claude_like(&a) {
                let file = claude_json_path(&a);
                if !file.exists() && desired.is_empty() {
                    return Ok(());
                }
                let json = read_obj(&file);
                let mut servers = match json.get("mcpServers") {
                    Some(Json::Object(m)) => m.clone(),
                    _ => JsonMap::new(),
                };
                let mut managed: Vec<String> = st.managed_mcp.get(&a.id).cloned().unwrap_or_default();
                let mut changed = false;
                for n in managed.clone() {
                    if !desired.contains(&&n) {
                        if servers.shift_remove(&n).is_some() {
                            changed = true;
                        }
                        managed.retain(|x| x != &n);
                    }
                }
                for n in &desired {
                    let cur = servers.get(*n);
                    if let Some(c) = cur {
                        if !managed.contains(n) && !same_mcp(c, &hub[*n]) {
                            rep.conflicts.push(format!("{} has its own \"{n}\" MCP server with different settings (left as is)", a.name));
                            continue;
                        }
                    }
                    if cur.is_none_or(|c| !same_mcp(c, &hub[*n])) {
                        servers.insert((*n).clone(), hub[*n].clone());
                        changed = true;
                    }
                    if !managed.contains(n) {
                        managed.push((*n).clone());
                    }
                }
                managed_out.push((a.id.clone(), managed));
                if changed {
                    backup_file(&file, &format!("mcp/{}", label_name(&a.name)));
                    // re-read right before writing to minimise the race with a running CLI
                    let mut fresh = read_obj(&file);
                    fresh.insert("mcpServers".into(), Json::Object(servers));
                    write_json_atomic(&file, &fresh)?;
                    rep.mcp_written += 1;
                }
            } else if a.agent == "codex" {
                let file = codex_config_path(&a);
                let text = read_text(&file).unwrap_or_default();
                let user_owned = user_mcp_names(&text);
                let mut block = JsonMap::new();
                let mut managed = vec![];
                for n in &desired {
                    let Some(c) = claude_to_codex(&hub[*n]) else { continue };
                    if user_owned.contains(*n) {
                        let mine = read_mcp_servers(&text, true).remove(*n).unwrap_or(Json::Null);
                        if !same_mcp(&mine, &c) {
                            rep.conflicts.push(format!("{} (Codex) has its own \"{n}\" MCP server (left as is)", a.name));
                        }
                        continue;
                    }
                    block.insert((*n).clone(), c);
                    managed.push((*n).clone());
                }
                let next = replace_block(&text, &render_block(&block));
                managed_out.push((a.id.clone(), managed));
                if next != text {
                    backup_file(&file, &format!("mcp/{}", label_name(&a.name)));
                    write_text_atomic(&file, &next)?;
                    rep.mcp_written += 1;
                }
            }
            Ok(())
        })();
        if let Err(e) = r {
            rep.errors.push(format!("{}: {e}", a.name));
        }
    }
    store::update(|st| {
        for (id, l) in managed_out {
            st.managed_mcp.insert(id, l);
        }
    });
}

pub fn set_mcp_meta(name: &str, p: &Json) -> Result<(), String> {
    let cur = store::read(|st| st.mcp_meta.get(name).cloned().unwrap_or_default());
    let next = patch(&cur, p, &[])?;
    store::update(|st| {
        st.mcp_meta.insert(name.to_string(), next);
    });
    Ok(())
}

pub fn put_hub_mcp(name: &str, config: Json, old_name: Option<&str>) -> Result<(), String> {
    let mut hub = read_hub_mcp();
    if let Some(old) = old_name.filter(|o| *o != name) {
        hub.shift_remove(old);
    }
    hub.insert(name.to_string(), config);
    write_hub_mcp(&hub)
}

pub fn delete_hub_mcp(name: &str) -> Result<(), String> {
    let mut hub = read_hub_mcp();
    hub.shift_remove(name);
    write_hub_mcp(&hub)
}

/* ---------- plugins (Claude) ---------- */

struct PluginFiles {
    installed: PathBuf,
    markets: PathBuf,
    settings: PathBuf,
}

fn plugin_files(a: &Account) -> PluginFiles {
    let d = config_dir(a).unwrap_or_default();
    PluginFiles { installed: d.join("plugins").join("installed_plugins.json"), markets: d.join("plugins").join("known_marketplaces.json"), settings: d.join("settings.json") }
}

fn obj_at(m: &JsonMap, k: &str) -> JsonMap {
    match m.get(k) {
        Some(Json::Object(o)) => o.clone(),
        _ => JsonMap::new(),
    }
}

fn truthy(v: Option<&Json>) -> bool {
    !matches!(v, None | Some(Json::Null) | Some(Json::Bool(false))) && v != Some(&json!(0)) && v != Some(&json!(""))
}

#[derive(Serialize)]
pub struct PluginRow {
    key: String,
    name: String,
    marketplace: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    accounts: IndexMap<String, &'static str>,
}

fn claude_accounts(st: &EuphoriaState) -> Vec<Account> {
    st.accounts.iter().filter(|a| is_claude_like(a) && config_dir(a).is_some()).cloned().collect()
}

pub fn list_plugins() -> Vec<PluginRow> {
    let st = store::state();
    let accs = claude_accounts(&st);
    let mut rows: IndexMap<String, PluginRow> = IndexMap::new();
    for a in &accs {
        let f = plugin_files(a);
        let inst = obj_at(&read_obj(&f.installed), "plugins");
        let enabled = obj_at(&read_obj(&f.settings), "enabledPlugins");
        let mut keys: Vec<&String> = inst.keys().collect();
        for k in enabled.keys() {
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
        for key in keys {
            let mut parts = key.splitn(2, '@');
            let name = parts.next().unwrap_or_default().to_string();
            let marketplace = parts.next().unwrap_or_default().to_string();
            let row = rows.entry(key.clone()).or_insert_with(|| PluginRow { key: key.clone(), name, marketplace, version: None, accounts: IndexMap::new() });
            if row.version.is_none() {
                row.version = inst.get(key).and_then(|e| e.get(0)).and_then(|e| e.get("version")).and_then(Json::as_str).map(str::to_string);
            }
            let v = if truthy(inst.get(key)) {
                if truthy(enabled.get(key)) { "enabled" } else { "installed" }
            } else {
                "none"
            };
            row.accounts.insert(a.id.clone(), v);
        }
    }
    let mut out: Vec<PluginRow> = rows.into_values().collect();
    for r in &mut out {
        for a in &accs {
            r.accounts.entry(a.id.clone()).or_insert("none");
        }
    }
    out.sort_by_key(|r| r.name.to_lowercase());
    out
}

/// Install a plugin into other accounts by pointing them at the same installed copy.
pub fn share_plugin(key: &str, targets: Option<&[String]>) -> SyncReport {
    let mut rep = SyncReport::default();
    let st = store::state();
    let accs = claude_accounts(&st);
    let Some(source) = accs.iter().find(|a| truthy(obj_at(&read_obj(&plugin_files(a).installed), "plugins").get(key))) else {
        rep.errors.push(format!("No account has {key} installed."));
        return rep;
    };
    let sf = plugin_files(source);
    let entry = obj_at(&read_obj(&sf.installed), "plugins").get(key).cloned().unwrap_or(Json::Null);
    let mk_name = key.split('@').nth(1).unwrap_or_default().to_string();
    let market = read_obj(&sf.markets).get(&mk_name).cloned().filter(|m| !m.is_null());
    let source_extra = obj_at(&read_obj(&sf.settings), "extraKnownMarketplaces").get(&mk_name).cloned().filter(|m| !m.is_null());
    for a in &accs {
        if a.id == source.id || targets.is_some_and(|t| !t.contains(&a.id)) {
            continue;
        }
        let f = plugin_files(a);
        let r: Result<(), String> = (|| {
            fs::create_dir_all(f.installed.parent().unwrap()).map_err(|e| e.to_string())?;
            let label = format!("plugins/{}", label_name(&a.name));
            let mut inst = if f.installed.exists() { read_obj(&f.installed) } else { json!({ "version": 2, "plugins": {} }).as_object().unwrap().clone() };
            let mut plugins = obj_at(&inst, "plugins");
            if !truthy(plugins.get(key)) {
                backup_file(&f.installed, &label);
                plugins.insert(key.to_string(), entry.clone());
                inst.insert("plugins".into(), Json::Object(plugins));
                write_json_atomic(&f.installed, &inst)?;
            }
            if let (Some(m), false) = (&market, mk_name.is_empty()) {
                let mut mk = read_obj(&f.markets);
                if !truthy(mk.get(&mk_name)) {
                    backup_file(&f.markets, &label);
                    mk.insert(mk_name.clone(), m.clone());
                    write_json_atomic(&f.markets, &mk)?;
                }
            }
            let mut settings = read_obj(&f.settings);
            let enabled = obj_at(&settings, "enabledPlugins");
            let extra = obj_at(&settings, "extraKnownMarketplaces");
            if enabled.get(key) != Some(&Json::Bool(true)) || (source_extra.is_some() && !truthy(extra.get(&mk_name))) {
                backup_file(&f.settings, &label);
                let mut enabled = enabled;
                enabled.insert(key.to_string(), Json::Bool(true));
                settings.insert("enabledPlugins".into(), Json::Object(enabled));
                if let Some(se) = &source_extra {
                    let mut extra = extra;
                    extra.insert(mk_name.clone(), se.clone());
                    settings.insert("extraKnownMarketplaces".into(), Json::Object(extra));
                }
                write_json_atomic(&f.settings, &settings)?;
            }
            Ok(())
        })();
        match r {
            Ok(()) => rep.linked += 1,
            Err(e) => rep.errors.push(format!("{}: {e}", a.name)),
        }
    }
    rep
}

pub fn set_plugin_enabled(key: &str, account_id: &str, on: bool) -> Result<(), String> {
    let Some(a) = store::account(account_id).filter(|a| config_dir(a).is_some()) else { return Ok(()) };
    let f = plugin_files(&a);
    let mut settings = read_obj(&f.settings);
    backup_file(&f.settings, &format!("plugins/{}", label_name(&a.name)));
    let mut enabled = obj_at(&settings, "enabledPlugins");
    enabled.insert(key.to_string(), Json::Bool(on));
    settings.insert("enabledPlugins".into(), Json::Object(enabled));
    write_json_atomic(&f.settings, &settings)
}

/* ---------- env ---------- */

pub fn read_env_text() -> String {
    read_text(&P.hub_env).unwrap_or_default()
}

pub fn write_env_text(text: &str) -> Result<(), String> {
    backup_file(&P.hub_env, "env");
    write_text_atomic(&P.hub_env, text)
}

/* ---------- everything ---------- */

pub fn sync_all() -> SyncReport {
    let mut rep = SyncReport::default();
    sync_skills(&mut rep);
    sync_mcp(&mut rep);
    rep
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_frontmatter() {
        let fm = frontmatter(Some("---\nname: a\ndescription: >\n  multi\n  line\n---\nbody"));
        assert_eq!(fm["name"], "a");
        assert_eq!(fm["description"], "multi line");
        assert_eq!(fm.len(), 2);
    }

    #[test]
    fn mcp_compare_ignores_empty_and_stdio() {
        assert!(same_mcp(&json!({ "type": "stdio", "command": "x", "args": [], "env": {} }), &json!({ "command": "x" })));
        assert!(!same_mcp(&json!({ "command": "x" }), &json!({ "command": "y" })));
        assert!(same_mcp(&json!({ "b": 1, "a": 2 }), &json!({ "a": 2, "b": 1 })));
    }
}
