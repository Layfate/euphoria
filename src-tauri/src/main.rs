// Euphoria: one home for all your AI agent accounts. Tauri 2 back end.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod accounts;
mod env;
mod fsx;
mod history;
mod hub;
mod library;
mod plugins;
mod pty;
mod secrets;
mod store;
mod toml;
mod types;
mod watcher;

#[cfg(test)]
mod sandbox_tests;

use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::http::{Response, StatusCode};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::window::Color;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use types::*;
use watcher::Watcher;

static APP: OnceLock<AppHandle> = OnceLock::new();
static WATCHER: OnceLock<Arc<Watcher>> = OnceLock::new();

fn send(channel: &str, payload: Value) {
    if let Some(app) = APP.get() {
        let _ = app.emit(channel, payload);
    }
}

fn watcher() -> &'static Arc<Watcher> {
    WATCHER.get().expect("watcher not started")
}

fn redact_summaries(list: Vec<watcher::WfSessionSummary>) -> Vec<watcher::WfSessionSummary> {
    if !store::read(|st| st.settings.env_redact) {
        return list;
    }
    list.into_iter().map(|mut x| {
        x.title = env::redact(&x.title);
        x.last_prompt = env::redact(&x.last_prompt);
        x
    }).collect()
}

fn redact_activity(list: Vec<watcher::ActivityEvent>) -> Vec<watcher::ActivityEvent> {
    list.into_iter().map(|mut x| {
        x.label = env::redact(&x.label);
        x
    }).collect()
}

/// Agent terminals that closing would interrupt: all of them, or just `only`.
/// `known` is false for agents without a session log, which might be busy or not.
fn busy_tabs(only: Option<&str>) -> Vec<Value> {
    let tabs = pty::live_tabs();
    let sums = watcher().summaries();
    tabs.into_iter()
        .filter(|t| only.is_none_or(|id| id == t.tab_id))
        .filter_map(|t| {
            let a = store::account(t.account_id.as_deref()?)?;
            let known = accounts::logs_dir(&a).is_some();
            let busy = !known || watcher::working(&sums, &a.id, &t.cwd, t.started_at, now_ms());
            busy.then(|| json!({ "tabId": t.tab_id, "known": known }))
        })
        .collect()
}

/// Tabs that were busy at the last look and whose turn has ended since.
fn newly_finished(busy: &mut HashSet<String>, tabs: &[pty::PtyInfo], sums: &[watcher::WfSessionSummary], now: i64) -> Vec<pty::PtyInfo> {
    busy.retain(|id| tabs.iter().any(|t| t.tab_id == *id));
    let mut done = vec![];
    for t in tabs {
        let Some(acc) = t.account_id.as_deref() else { continue };
        if watcher::working(sums, acc, &t.cwd, t.started_at, now) {
            busy.insert(t.tab_id.clone());
        } else if busy.remove(&t.tab_id) && watcher::finished(sums, acc, &t.cwd, t.started_at, now).is_some() {
            done.push(t.clone());
        }
    }
    done
}

/// After every log update: tell the page, and the desktop, about agents that have just finished.
fn watch_for_finished(sums: &[watcher::WfSessionSummary]) {
    static BUSY: Mutex<Option<HashSet<String>>> = Mutex::new(None);
    let done = newly_finished(BUSY.lock().unwrap().get_or_insert_default(), &pty::live_tabs(), sums, now_ms());
    if done.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        // an agent can go straight on, for instance when a background task reports back
        std::thread::sleep(Duration::from_millis(1500));
        let sums = watcher().summaries();
        let mut told = HashSet::new();
        for t in done {
            let Some(a) = t.account_id.as_deref().and_then(store::account) else { continue };
            if watcher::working(&sums, &a.id, &t.cwd, t.started_at, now_ms()) {
                continue;
            }
            let Some(s) = watcher::finished(&sums, &a.id, &t.cwd, t.started_at, now_ms()) else { continue };
            send("agent:done", json!([t.tab_id]));
            // tabs on the same account and folder can't be told apart: one notification for all of them
            if told.insert(s.key.clone()) {
                notify_finished(&a.name, &s.title);
            }
        }
    });
}

fn notify_finished(account: &str, title: &str) {
    let away = main_window().is_some_and(|w| !w.is_focused().unwrap_or(true));
    if !away || !store::read(|st| st.settings.notify) || std::env::var_os("EUPHORIA_SHOTS").is_some() {
        return;
    }
    if let Some(w) = main_window() {
        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
    let _ = APP.get().unwrap().notification().builder().title(format!("{account} is done")).body(env::redact(title)).show();
}

fn auto_sync() -> SyncReport {
    let rep = hub::sync_all();
    if rep.linked > 0 || rep.unlinked > 0 || rep.mcp_written > 0 || !rep.errors.is_empty() {
        send("hub:report", json!([rep]));
    }
    rep
}

fn refresh_watcher() {
    watcher().set_accounts(&store::state().accounts);
}

fn status_of(a: &Account) -> Value {
    let id = accounts::identity(a);
    let (sessions, tokens) = watcher().usage_today(&a.id);
    let mut v = json!({
        "id": a.id,
        "signedIn": id.signed_in,
        "configExists": id.config_exists,
        "sessionsToday": sessions,
        "tokensToday": tokens,
        "commandFound": accounts::command_exists(&accounts::command_for(Some(a))),
    });
    if let Some(e) = id.email {
        v["email"] = json!(e);
    }
    if let Some(k) = id.has_key {
        v["hasKey"] = json!(k);
    }
    v
}

/* ------------------------------------------------------------------ dialogs */

fn main_window() -> Option<tauri::WebviewWindow> {
    APP.get()?.get_webview_window("main")
}

fn file_dialog() -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    let mut d = APP.get().unwrap().dialog().file();
    if let Some(w) = main_window() {
        d = d.set_parent(&w);
    }
    d
}

fn path_of(p: tauri_plugin_dialog::FilePath) -> Option<String> {
    p.into_path().ok().map(|p| p.to_string_lossy().into_owned())
}

/* ---------------------------------------------------------------------- ipc */

struct Args(Vec<Value>);

impl Args {
    fn v(&self, i: usize) -> Value {
        self.0.get(i).cloned().unwrap_or(Value::Null)
    }
    fn s(&self, i: usize) -> String {
        match self.0.get(i) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => String::new(),
            Some(v) => v.to_string(),
        }
    }
    fn opt(&self, i: usize) -> Option<String> {
        self.0.get(i).and_then(Value::as_str).map(str::to_string)
    }
    fn b(&self, i: usize) -> bool {
        self.0.get(i).and_then(Value::as_bool).unwrap_or(false)
    }
    fn t<T: serde::de::DeserializeOwned>(&self, i: usize) -> Result<T, String> {
        serde_json::from_value(self.v(i)).map_err(|e| format!("bad argument {i}: {e}"))
    }
}

fn ok<T: serde::Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

fn dispatch(channel: &str, a: Args) -> Result<Value, String> {
    match channel {
        /* state & settings */
        "state:get" => ok(json!({
            "state": store::state(),
            "agents": accounts::agents_json(),
            "palette": accounts::PALETTE,
            "home": store::P.home,
            "root": store::P.root,
            "hub": store::P.hub,
            "accountsRoot": store::P.accounts,
            "secureStorage": store::secure_storage(),
        })),
        "app:ready" => {
            if let Some(w) = main_window() {
                let _ = w.show();
                if std::env::var_os("EUPHORIA_SHOTS").is_some() {
                    // scripted screenshots: don't take clicks meant for other windows
                    let _ = w.set_ignore_cursor_events(true);
                } else {
                    let _ = w.set_focus();
                }
            }
            Ok(Value::Null)
        }
        "settings:set" => {
            let p = a.v(0);
            let cur = store::read(|st| st.settings.clone());
            let next = patch(&cur, &p, &[])?;
            store::update(|st| st.settings = next.clone());
            ok(next)
        }
        "window:titlebar" => {
            let color = a.v(0).get("color").and_then(Value::as_str).map(str::to_string).unwrap_or_default();
            if let (Some(w), Some(c)) = (main_window(), parse_hex(&color)) {
                let _ = w.set_background_color(Some(c));
            }
            Ok(Value::Null)
        }

        /* accounts */
        "accounts:detect" => ok(accounts::detect_existing()),
        "accounts:import" => {
            let list: Vec<accounts::NewAccount> = a.t(0)?;
            for d in &list {
                accounts::add_account(d)?;
            }
            store::update(|st| st.imported_once = true);
            refresh_watcher();
            auto_sync();
            plugins::reconcile();
            ok(store::state().accounts)
        }
        "accounts:skipImport" => {
            store::update(|st| st.imported_once = true);
            Ok(Value::Null)
        }
        "accounts:add" => {
            let input: accounts::NewAccount = a.t(0)?;
            let acc = accounts::add_account(&input)?;
            if let Some(k) = input.api_key.filter(|k| !k.is_empty()) {
                store::set_secret(&format!("key:{}", acc.id), Some(&k))?;
            }
            refresh_watcher();
            auto_sync();
            plugins::reconcile();
            ok(acc)
        }
        "accounts:update" => {
            let id = a.s(0);
            let p = a.v(1);
            let cur = store::account(&id).ok_or("Account not found")?;
            let next: Account = patch(&cur, &p, &["id", "agent", "configDir", "isDefault"])?;
            let share_changed = next.share_skills != cur.share_skills || next.share_mcp != cur.share_mcp;
            store::update(|st| {
                if let Some(x) = st.accounts.iter_mut().find(|x| x.id == id) {
                    *x = next.clone();
                }
            });
            if share_changed {
                auto_sync();
            }
            if next.share_plugins != cur.share_plugins {
                plugins::reconcile();
            }
            ok(next)
        }
        "accounts:reorder" => {
            let ids: Vec<String> = a.t(0)?;
            let pos = |id: &str| ids.iter().position(|x| x == id).map(|p| p as i64).unwrap_or(-1);
            store::update(|st| st.accounts.sort_by_key(|x| pos(&x.id)));
            Ok(Value::Null)
        }
        "accounts:remove" => {
            let id = a.s(0);
            // Unlink hub skills / managed MCP from this account first, so nothing dangles. Folders stay on disk.
            if store::account(&id).is_some() {
                store::update(|st| {
                    if let Some(x) = st.accounts.iter_mut().find(|x| x.id == id) {
                        x.share_skills = false;
                        x.share_mcp = false;
                    }
                });
                auto_sync();
            }
            let scoped: Vec<String> = store::read(|st| st.secret_vars.iter().filter(|s| s.scope == id).map(|s| s.key.clone()).collect());
            for k in scoped {
                let _ = store::set_secret(&format!("env:{id}:{k}"), None);
            }
            let _ = store::set_secret(&format!("key:{id}"), None);
            store::update(|st| {
                st.secret_vars.retain(|s| s.scope != id);
                st.accounts.retain(|x| x.id != id);
                st.tabs.retain(|t| t.account_id.as_deref() != Some(id.as_str()));
                st.managed_mcp.shift_remove(&id);
                st.managed_plugins.shift_remove(&id);
            });
            refresh_watcher();
            Ok(Value::Null)
        }
        "accounts:status" => ok(store::state().accounts.iter().map(status_of).collect::<Vec<_>>()),
        "accounts:organizePlan" => ok(json!({ "root": store::P.accounts, "items": accounts::organize_plan() })),
        "accounts:organize" => {
            let ids: Vec<String> = a.t(0)?;
            // The log watcher keeps a handle open on each account's logs folder; let go of the ones being
            // moved first (Windows releases watch handles asynchronously, hence the short wait).
            let keep: Vec<Account> = store::state().accounts.into_iter().filter(|x| !ids.contains(&x.id)).collect();
            watcher().set_accounts(&keep);
            std::thread::sleep(Duration::from_millis(400));
            let busy = |id: &str| pty::live_tabs().iter().any(|t| t.account_id.as_deref() == Some(id));
            let results: Vec<Value> = ids
                .iter()
                .map(|id| {
                    let lock = plugins::account_lock(id);
                    let moved = match lock.try_lock() {
                        Ok(_guard) => accounts::move_account(id, busy),
                        Err(_) => Err("Its plugins are still installing. Try again in a moment.".into()),
                    };
                    match moved {
                        Ok(to) => json!({ "id": id, "ok": true, "to": to }),
                        Err(e) => json!({ "id": id, "ok": false, "error": e }),
                    }
                })
                .collect();
            refresh_watcher();
            auto_sync();
            ok(results)
        }
        "accounts:setKey" => {
            let key = a.s(1);
            store::set_secret(&format!("key:{}", a.s(0)), (!key.is_empty()).then_some(key.as_str()))?;
            Ok(Value::Null)
        }

        /* tabs */
        "tabs:save" => {
            let tabs: Vec<TabState> = a.t(0)?;
            let active = a.opt(1);
            store::update(|st| {
                st.tabs = tabs;
                st.active_tab = active;
            });
            Ok(Value::Null)
        }
        "recent:add" => {
            let dir = a.s(0);
            let recent = store::update(|st| {
                let low = dir.to_lowercase();
                st.recent_dirs.retain(|d| d.to_lowercase() != low);
                st.recent_dirs.insert(0, dir.clone());
                st.recent_dirs.truncate(12);
                st.recent_dirs.clone()
            });
            ok(recent)
        }
        "pty:busy" => ok(busy_tabs(a.opt(0).as_deref())),
        "app:quit" => {
            // destroy skips the close request, which would ask again
            main_window().map_or(Ok(()), |w| w.destroy()).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "pty:kill" => {
            pty::kill_tab(&a.s(0));
            Ok(Value::Null)
        }

        /* dialogs & shell */
        "dialog:pickDir" => {
            let start = a.opt(0).filter(|s| !s.is_empty()).unwrap_or_else(|| store::s(&store::P.home));
            ok(file_dialog().set_directory(start).blocking_pick_folder().and_then(path_of))
        }
        "dialog:pickImages" => {
            let picked = file_dialog().add_filter("Images", &["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp"]).blocking_pick_files();
            ok(picked.unwrap_or_default().into_iter().filter_map(path_of).collect::<Vec<_>>())
        }
        "shell:openExternal" => {
            let url = a.s(0);
            let low = url.to_ascii_lowercase();
            if low.starts_with("http://") || low.starts_with("https://") {
                let _ = APP.get().unwrap().opener().open_url(url, None::<&str>);
            }
            Ok(Value::Null)
        }
        "shell:openPath" => {
            let p = a.s(0);
            if std::path::Path::new(&p).exists() {
                let _ = APP.get().unwrap().opener().open_path(p, None::<&str>);
            }
            Ok(Value::Null)
        }

        /* hub */
        "hub:skills" => ok(json!({ "hub": hub::list_hub_skills(), "loose": hub::loose_skills() })),
        "hub:collectSkills" => {
            let items: Vec<hub::Pick> = a.t(0)?;
            let mut rep = hub::collect_skills(&items);
            let s = auto_sync();
            rep.linked += s.linked;
            rep.conflicts.extend(s.conflicts);
            rep.errors.extend(s.errors);
            ok(rep)
        }
        "hub:sync" => ok(hub::sync_all()),
        "hub:skillMeta" => {
            hub::set_skill_meta(&a.s(0), &a.v(1))?;
            ok(auto_sync())
        }
        "hub:createSkill" => {
            let n = hub::create_skill(&a.s(0), &a.s(1), &a.s(2))?;
            auto_sync();
            ok(n)
        }
        "hub:removeSkill" => {
            hub::remove_hub_skill(&a.s(0))?;
            auto_sync();
            Ok(Value::Null)
        }
        "hub:mcp" => ok(json!({ "hub": hub::list_hub_mcp(), "loose": hub::loose_mcp() })),
        "hub:collectMcp" => {
            let items: Vec<hub::Pick> = a.t(0)?;
            let mut rep = hub::collect_mcp(&items)?;
            let s = auto_sync();
            rep.conflicts.extend(s.conflicts);
            rep.errors.extend(s.errors);
            ok(rep)
        }
        "hub:putMcp" => {
            let name = a.s(0).trim().to_string();
            let cfg = a.v(1);
            if name.is_empty() {
                return Err("Give the server a name.".into());
            }
            let has = |k: &str| cfg.get(k).is_some_and(|v| !v.is_null() && v != "" && v != false);
            if !cfg.is_object() || (!has("command") && !has("url")) {
                return Err("A server needs a \"command\" (stdio) or a \"url\" (http).".into());
            }
            hub::put_hub_mcp(&name, cfg, a.opt(2).as_deref())?;
            ok(auto_sync())
        }
        "hub:deleteMcp" => {
            hub::delete_hub_mcp(&a.s(0))?;
            ok(auto_sync())
        }
        "hub:mcpMeta" => {
            hub::set_mcp_meta(&a.s(0), &a.v(1))?;
            ok(auto_sync())
        }
        "plugins:list" => ok(plugins::list()),
        "plugins:preview" => plugins::preview(&a.s(0)),
        "plugins:add" => {
            plugins::add(&a.s(0), a.opt(1), &a.t::<Vec<String>>(2)?)?;
            plugins::reconcile();
            Ok(Value::Null)
        }
        "plugins:share" => {
            plugins::share(&a.s(0))?;
            plugins::reconcile();
            Ok(Value::Null)
        }
        "plugins:set" => {
            plugins::set_for_account(&a.s(0), &a.s(1), a.b(2))?;
            plugins::reconcile();
            Ok(Value::Null)
        }
        "plugins:retry" => {
            plugins::retry(&a.s(0));
            plugins::reconcile();
            Ok(Value::Null)
        }
        "plugins:remove" => {
            plugins::remove(&a.s(0));
            plugins::reconcile();
            Ok(Value::Null)
        }
        "hub:env:get" => ok(hub::read_env_text()),
        "hub:env:set" => {
            hub::write_env_text(&a.s(0))?;
            ok(env::plaintext_secrets())
        }
        "env:list" => ok(json!({ "vars": env::list_vars(), "plaintextSecrets": env::plaintext_secrets(), "secureStorage": store::secure_storage() })),
        "env:reveal" => ok(env::reveal_var(&a.s(0), &a.s(1), a.b(2))?),
        "env:put" => {
            env::put_var(a.t(0)?)?;
            Ok(Value::Null)
        }
        "env:delete" => {
            env::delete_var(&a.s(0), &a.s(1), a.b(2))?;
            Ok(Value::Null)
        }
        "env:moveToSecure" => ok(env::move_to_secure(&a.t::<Vec<String>>(0)?)?),
        "env:looksSecret" => ok(env::looks_secret(&a.s(0))),
        "env:import" => {
            let picked = file_dialog().set_title("Import .env").add_filter(".env files", &["env", "txt", "*"]).blocking_pick_file();
            let Some(path) = picked.and_then(path_of) else { return Ok(Value::Null) };
            let text = store::read_text(std::path::Path::new(&path)).ok_or("Couldn't read that file.")?;
            env::import_text(&text, &a.s(0), &a.s(1))
        }
        "env:export" => {
            let scope = a.s(0);
            let name = if scope == env::GLOBAL { "euphoria.env" } else { "euphoria-account.env" };
            let text = env::export_text(&scope, a.b(1))?;
            let picked = file_dialog().set_title("Export .env").set_directory(store::P.home.join("Downloads")).set_file_name(name).blocking_save_file();
            let Some(path) = picked.and_then(path_of) else { return Ok(Value::Null) };
            std::fs::write(&path, text).map_err(|e| e.to_string())?;
            ok(path)
        }

        /* workflow */
        "wf:summaries" => ok(redact_summaries(watcher().summaries())),
        "wf:session" => {
            let Some(mut s) = watcher().session(&a.s(0)).or_else(|| history::open(&a.s(0))) else { return Ok(Value::Null) };
            if store::read(|st| st.settings.env_redact) {
                s.title = env::redact(&s.title);
                for t in &mut s.turns {
                    t.prompt = env::redact(&t.prompt);
                    for n in &mut t.nodes {
                        n.label = env::redact(&n.label);
                        n.detail = n.detail.as_deref().map(env::redact);
                        n.result = n.result.as_deref().map(env::redact);
                    }
                }
            }
            ok(s)
        }
        "wf:activity" => ok(redact_activity(watcher().activity_log())),

        "history:list" => {
            history::refresh();
            ok(history::list(&a.s(0), a.opt(1).as_deref(), 300))
        }
        "history:usage" => {
            history::refresh();
            ok(history::usage(14))
        }

        /* library */
        "lib:get" => ok(library::get_library()),
        "lib:addCollection" => ok(library::add_collection(&a.s(0), a.opt(1))?),
        "lib:updateCollection" => {
            library::update_collection(&a.s(0), &a.v(1))?;
            auto_sync();
            Ok(Value::Null)
        }
        "lib:deleteCollection" => {
            library::delete_collection(&a.s(0))?;
            auto_sync();
            Ok(Value::Null)
        }
        "lib:addImages" => ok(library::add_images(&a.s(0), &a.t::<Vec<String>>(1)?)?),
        "lib:addImageData" => ok(library::add_image_data(&a.s(0), &a.s(1), a.opt(2))?),
        "lib:addItem" => ok(library::add_item(&a.s(0), &a.v(1))?),
        "lib:updateItem" => {
            library::update_item(&a.s(0), &a.s(1), &a.v(2))?;
            Ok(Value::Null)
        }
        "lib:deleteItem" => {
            library::delete_item(&a.s(0), &a.s(1))?;
            Ok(Value::Null)
        }
        "lib:moveItem" => {
            library::move_item(&a.s(0), &a.s(1), &a.s(2))?;
            Ok(Value::Null)
        }
        "lib:setRef" => {
            library::set_claude_ref(&a.s(0), a.b(1))?;
            ok(auto_sync())
        }
        "lib:refPaths" => {
            let id = a.s(0);
            ok(library::get_library().collections.iter().find(|c| c.id == id).map(library::ref_paths).unwrap_or_default())
        }
        _ => Err(format!("Unknown request: {channel}")),
    }
}

/// Every page request except the terminal stream comes through here, off the main thread.
#[tauri::command]
async fn ipc(channel: String, args: Vec<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || dispatch(&channel, Args(args))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn pty_spawn(opts: pty::SpawnOpts, on_data: Channel<InvokeResponseBody>) -> Result<pty::PtyInfo, String> {
    tauri::async_runtime::spawn_blocking(move || pty::spawn_tab(opts, on_data)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn pty_write(id: String, data: String) {
    pty::write_tab(&id, &data);
}

#[tauri::command]
fn pty_resize(id: String, cols: f64, rows: f64) {
    pty::resize_tab(&id, cols, rows);
}

/* -------------------------------------------------------------- the window */

fn parse_hex(c: &str) -> Option<Color> {
    let h = c.strip_prefix('#')?;
    if h.len() != 6 {
        return None;
    }
    let n = u32::from_str_radix(h, 16).ok()?;
    Some(Color((n >> 16) as u8, (n >> 8) as u8, n as u8, 255))
}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    // the page's --bg for each theme (src/renderer/themes.ts), so nothing flashes before it paints
    let bg = store::read(|st| match st.settings.theme.as_str() {
        "light" => Color(0xf1, 0xf0, 0xec, 255),
        "solarized" => Color(0xf3, 0xec, 0xd8, 255),
        _ => Color(0x0d, 0x0d, 0x0f, 255),
    });
    let shots = std::env::var_os("EUPHORIA_SHOTS").is_some();
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Euphoria")
        .inner_size(1440.0, 900.0)
        .min_inner_size(980.0, 600.0)
        .center();
    // macOS keeps its own traffic lights over the page's 38px title bar; elsewhere the page draws them
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(14.0, 19.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    let win = builder
        .visible(false)
        .focused(!shots)
        // the page handles file drops itself (UI Library)
        .disable_drag_drop_handler()
        .background_color(bg)
        .build()?;
    // Closing the window ends every terminal, so ask first while an agent is working.
    let w = win.clone();
    win.on_window_event(move |ev| {
        if let WindowEvent::CloseRequested { api, .. } = ev {
            let busy = busy_tabs(None);
            if !busy.is_empty() {
                api.prevent_close();
                let _ = w.unminimize();
                let _ = w.set_focus();
                send("app:confirmClose", json!([busy]));
            }
        }
    });
    // Show the window even if the page never reports in, so a broken page is visible.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        if !win.is_visible().unwrap_or(true) {
            let _ = win.show();
        }
    });
    Ok(())
}

/// eu-asset://lib/<file>: images in the UI Library.
fn asset_response(path: &str) -> Response<Vec<u8>> {
    let raw = path.trim_start_matches('/');
    let raw = raw.strip_prefix("lib/").unwrap_or(raw);
    let name = percent_encoding::percent_decode_str(raw).decode_utf8_lossy().into_owned();
    let file = library::asset_path(&name);
    match std::fs::read(&file) {
        Ok(bytes) => {
            let ext = file.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            let mime = match ext.as_str() {
                "png" => "image/png",
                "jpg" | "jpeg" => "image/jpeg",
                "gif" => "image/gif",
                "webp" => "image/webp",
                "avif" => "image/avif",
                "svg" => "image/svg+xml",
                "bmp" => "image/bmp",
                _ => "application/octet-stream",
            };
            Response::builder().header("Content-Type", mime).header("Cache-Control", "max-age=31536000, immutable").body(bytes).unwrap()
        }
        Err(_) => Response::builder().status(StatusCode::NOT_FOUND).body(vec![]).unwrap(),
    }
}

/// Apps started from the Dock or a launcher get a bare PATH (/usr/bin:/bin...), so `claude`
/// in ~/.local/bin or Homebrew wouldn't be found. Take PATH from the user's login shell.
#[cfg(unix)]
fn adopt_login_path() {
    use std::process::{Command, Stdio};
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
    let Ok(mut child) = Command::new(&shell)
        .args(["-ilc", "printf '__EUPATH__%s__EUPATH__' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return;
    };
    let start = std::time::Instant::now();
    while start.elapsed() < Duration::from_secs(4) {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(_) => return,
        }
    }
    if child.try_wait().ok().flatten().is_none() {
        let _ = child.kill();
        let _ = child.wait();
        return;
    }
    let mut out = String::new();
    if let Some(mut so) = child.stdout.take() {
        use std::io::Read;
        let _ = so.read_to_string(&mut out);
    }
    if let Some(path) = out.split("__EUPATH__").nth(1).filter(|p| !p.trim().is_empty()) {
        std::env::set_var("PATH", path);
    }
}

fn main() {
    #[cfg(unix)]
    adopt_login_path();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .register_asynchronous_uri_scheme_protocol("eu-asset", |_ctx, req, responder| {
            let path = req.uri().path().to_string();
            std::thread::spawn(move || responder.respond(asset_response(&path)));
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let _ = APP.set(handle.clone());
            store::load_state();
            library::load_library();
            let w = Watcher::start(Box::new(|changed, summaries, activity| {
                watch_for_finished(&summaries);
                send("wf:update", json!([{ "changed": changed, "summaries": redact_summaries(summaries), "activity": redact_activity(activity) }]));
            }));
            let _ = WATCHER.set(w);
            create_window(&handle)?;
            refresh_watcher();
            // a running CLI can rewrite its .claude.json from memory; quietly re-apply the Hub every 10 min
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_millis(1500));
                auto_sync();
                plugins::reconcile();
                loop {
                    std::thread::sleep(Duration::from_secs(600));
                    auto_sync();
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![ipc, pty_spawn, pty_write, pty_resize])
        .build(tauri::generate_context!())
        .expect("error while building Euphoria");

    app.run(|_app, event| {
        if let RunEvent::Exit = event {
            store::save_state();
            if let Some(w) = WATCHER.get() {
                w.stop();
            }
            pty::kill_all();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tab_is_finished_once_when_its_turn_ends() {
        let now = 50_000_000;
        let tab = |id: &str, acc: &str| pty::PtyInfo { tab_id: id.into(), account_id: Some(acc.into()), cwd: "/w".into(), started_at: 1, pid: 1 };
        let sum = |acc: &str, turn_done: bool, updated: i64| watcher::WfSessionSummary {
            key: acc.into(), session_id: "s".into(), account_id: acc.into(), agent: "claude".into(), cwd: "/w".into(), title: String::new(),
            start: 1, updated, ok: 0, fail: 0, running: 0, tokens: 0, recent: vec![], last_prompt: String::new(), turn_done,
        };
        let tabs = [tab("t1", "a"), tab("t2", "b")];
        let mut busy = HashSet::new();
        let mut look = |a: bool, b: bool| newly_finished(&mut busy, &tabs, &[sum("a", a, now), sum("b", b, now)], now).iter().map(|t| t.tab_id.clone()).collect::<Vec<_>>();
        assert!(look(true, true).is_empty(), "already done when Euphoria started");
        assert!(look(false, true).is_empty(), "working");
        assert_eq!(look(true, true), ["t1"]);
        assert!(look(true, true).is_empty(), "told once");
        look(false, false);
        // went quiet without ending its turn: not finished
        assert!(newly_finished(&mut busy, &tabs, &[sum("a", false, now)], now + 20 * 60_000).is_empty());
        assert!(newly_finished(&mut busy, &[], &[], now).is_empty() && busy.is_empty(), "closed tabs are forgotten");
    }
}
