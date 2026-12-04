//! End-to-end checks of the Hub, Organize and Env & Secrets against a throwaway home folder.
//! One test, because the paths are process-wide: EUPHORIA_USER_HOME must be set before first use.

use crate::accounts::{self, build_env, detect_existing, identity, move_account, organize_plan, NewAccount};
use crate::env;
use crate::fsx::is_link;
use crate::hub::{self, Pick};
use crate::store::{self, P};
use crate::toml::read_mcp_servers;
use crate::types::*;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};

fn w(h: &Path, p: &str, s: &str) {
    let f = h.join(p);
    fs::create_dir_all(f.parent().unwrap()).unwrap();
    fs::write(f, s).unwrap();
}

fn skill(n: &str) -> String {
    format!("---\nname: {n}\ndescription: desc\n---\nbody {n}\n")
}

fn read(p: impl AsRef<Path>) -> String {
    fs::read_to_string(p).unwrap()
}

fn obj(p: impl AsRef<Path>) -> Json {
    serde_json::from_str(&read(p)).unwrap()
}

fn add(d: &accounts::Detected) -> Account {
    accounts::add_account(&NewAccount { name: d.suggested_name.clone(), agent: d.agent.clone(), config_dir: Some(d.config_dir.clone()), is_default: Some(d.is_default), ..Default::default() }).unwrap()
}

#[test]
fn hub_organize_and_secrets_in_a_sandbox() {
    let tmp = tempfile::tempdir().unwrap();
    let h = tmp.path().to_path_buf();
    std::env::set_var("EUPHORIA_USER_HOME", &h);
    std::env::set_var("EUPHORIA_HOME", h.join(".euphoria"));
    assert_eq!(P.home, std::path::absolute(&h).unwrap(), "paths were initialised before the sandbox was set");

    let old_plugin = h.join(".claude-account2").join("plugins").join("cache").join("mk").join("px");
    w(&h, ".claude/settings.json", &json!({ "enabledPlugins": { "px@mk": true } }).to_string());
    w(&h, ".claude/.credentials.json", "{}");
    w(&h, ".claude.json", &json!({ "oauthAccount": { "emailAddress": "main@example.com" }, "mcpServers": { "blender": { "type": "stdio", "command": "uvx", "args": ["blender-mcp"], "env": {} } }, "other": 1 }).to_string());
    w(&h, ".claude/skills/alpha/SKILL.md", &skill("alpha"));
    w(&h, ".claude/skills/shared/SKILL.md", &skill("shared"));
    w(&h, ".claude/skills/synced/x/SKILL.md", &skill("cloud"));
    w(&h, ".claude/plugins/installed_plugins.json", &json!({ "version": 2, "plugins": { "px@mk": [{ "scope": "user", "installPath": h.join(".claude/plugins/cache/mk/px/1.0"), "version": "1.0" }] } }).to_string());
    w(&h, ".claude/plugins/known_marketplaces.json", &json!({ "mk": { "source": { "source": "github", "repo": "a/b" } } }).to_string());
    w(&h, ".claude-account2/settings.json", "{}");
    w(&h, ".claude-account2/.claude.json", &json!({ "oauthAccount": { "emailAddress": "two@example.com" }, "mcpServers": { "mobbin": { "type": "http", "url": "https://mobbin.example/mcp" }, "blender": { "type": "stdio", "command": "uvx", "args": ["blender-mcp"] } } }).to_string());
    w(&h, ".claude-account2/plugins/installed_plugins.json", &serde_json::to_string_pretty(&json!({ "version": 2, "plugins": { "px@mk": [{ "installPath": old_plugin }] } })).unwrap());
    w(&h, ".claude-account2/skills/beta/SKILL.md", &skill("beta"));
    w(&h, ".claude-account2/skills/shared/SKILL.md", &skill("shared"));
    w(&h, ".claude-account2/skills/synced/y/SKILL.md", &skill("cloud2"));
    w(&h, ".claude-account2/projects/x/s.jsonl", "");
    w(&h, ".codex/config.toml", "model = \"x\"\n\n[mcp_servers.godot]\ncommand = \"godot-mcp\"\nargs = []\n\n[projects.'c:\\\\x']\ntrust_level = \"trusted\"\n");
    w(&h, ".codex/auth.json", "{}");
    w(&h, ".codex/skills/gamma/SKILL.md", &skill("gamma"));
    w(&h, ".codex/skills/.system/z/SKILL.md", &skill("sys"));

    store::load_state();

    /* ---- detection + env ---- */
    let det = detect_existing();
    assert_eq!(det.len(), 3, "detects .claude, .claude-account2, .codex");
    assert_eq!(det[0].email.as_deref(), Some("main@example.com"));
    for d in &det {
        add(d);
    }
    let accs = store::state().accounts;
    let (main, a2, cx) = (accs[0].clone(), accs[1].clone(), accs[2].clone());
    assert_eq!(build_env(Some(&main)).get("CLAUDE_CONFIG_DIR"), None, "default account must not set CLAUDE_CONFIG_DIR");
    assert_eq!(build_env(Some(&a2)).get("CLAUDE_CONFIG_DIR"), a2.config_dir.as_deref());
    assert_eq!(build_env(Some(&cx)).get("CODEX_HOME"), cx.config_dir.as_deref());

    /* ---- skills ---- */
    let loose = hub::loose_skills();
    let loose_json = serde_json::to_value(&loose).unwrap();
    let picks: Vec<Pick> = serde_json::from_value(loose_json.clone()).unwrap();
    assert!(!loose_json.as_array().unwrap().iter().any(|l| l["name"] == "synced" || l["name"].as_str().unwrap().starts_with('.')));
    hub::collect_skills(&picks);
    hub::sync_all();
    let hs = serde_json::to_value(hub::list_hub_skills()).unwrap();
    let names: Vec<&str> = hs.as_array().unwrap().iter().map(|x| x["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["alpha", "beta", "gamma", "shared"]);
    for x in hs.as_array().unwrap() {
        for v in x["links"].as_object().unwrap().values() {
            assert_eq!(v, "linked", "{} not linked everywhere", x["name"]);
        }
    }
    assert!(h.join(".claude/skills/synced/x/SKILL.md").exists(), "synced folder untouched");
    assert!(h.join(".codex/skills/.system/z/SKILL.md").exists(), ".system untouched");
    assert_eq!(read(h.join(".codex/skills/beta/SKILL.md")), skill("beta"), "codex reads beta through junction");
    hub::set_skill_meta("beta", &json!({ "excluded": [cx.id] })).unwrap();
    hub::set_skill_meta("alpha", &json!({ "disabled": true })).unwrap();
    hub::sync_all();
    assert!(!h.join(".codex/skills/beta").exists(), "excluded link removed");
    assert!(!h.join(".claude-account2/skills/alpha").exists(), "disabled link removed");
    assert!(P.hub_skills.join("alpha/SKILL.md").exists(), "hub copy kept");
    hub::set_skill_meta("alpha", &json!({ "disabled": false })).unwrap();
    hub::sync_all();
    assert!(h.join(".claude-account2/skills/alpha/SKILL.md").exists());

    /* ---- mcp ---- */
    let lm = serde_json::to_value(hub::loose_mcp()).unwrap();
    let mut seen = std::collections::HashSet::new();
    let picks: Vec<Pick> = lm
        .as_array()
        .unwrap()
        .iter()
        .filter(|l| seen.insert(l["name"].as_str().unwrap().to_string()))
        .map(|l| serde_json::from_value(l.clone()).unwrap())
        .collect();
    hub::collect_mcp(&picks).unwrap();
    hub::sync_all();
    let main_json = obj(h.join(".claude.json"));
    let mut keys: Vec<&String> = main_json["mcpServers"].as_object().unwrap().keys().collect();
    keys.sort();
    assert_eq!(keys, ["blender", "godot", "mobbin"]);
    assert_eq!(main_json["other"], 1, "other keys preserved");
    assert_eq!(main_json["oauthAccount"]["emailAddress"], "main@example.com");
    let toml = read(h.join(".codex/config.toml"));
    assert_eq!(toml.matches("[mcp_servers.godot]").count(), 1, "godot not duplicated");
    let mut parsed: Vec<String> = read_mcp_servers(&toml, false).keys().cloned().collect();
    parsed.sort();
    assert_eq!(parsed, ["blender", "godot", "mobbin"]);
    hub::delete_hub_mcp("godot").unwrap();
    hub::sync_all();
    assert!(obj(h.join(".claude-account2/.claude.json"))["mcpServers"].get("godot").is_none(), "godot removed from a2");
    assert!(read(h.join(".codex/config.toml")).contains("[mcp_servers.godot]"), "codex user-owned godot kept");
    let again = hub::sync_all();
    assert_eq!(again.linked + again.unlinked + again.mcp_written, 0, "second sync must be a no-op: {again:?}");

    /* ---- plugins ---- */
    let rep = hub::share_plugin("px@mk", None);
    assert!(rep.errors.is_empty(), "{rep:?}");
    assert_eq!(obj(h.join(".claude-account2/settings.json"))["enabledPlugins"]["px@mk"], true);

    /* ---- remove a hub skill: links gone, folder in backups ---- */
    hub::remove_hub_skill("gamma").unwrap();
    hub::sync_all();
    assert!(!h.join(".codex/skills/gamma").exists());
    assert!(!P.hub_skills.join("gamma").exists());

    /* ---- organize ---- */
    let fresh = accounts::add_account(&NewAccount { name: "School".into(), agent: "claude".into(), ..Default::default() }).unwrap();
    assert_eq!(PathBuf::from(fresh.config_dir.unwrap()), P.root.join("accounts").join("claude").join("school"));
    let fresh2 = accounts::add_account(&NewAccount { name: "School".into(), agent: "claude".into(), ..Default::default() }).unwrap();
    assert_eq!(PathBuf::from(fresh2.config_dir.unwrap()), P.root.join("accounts").join("claude").join("school-2"), "names never collide");

    let plan = organize_plan();
    assert_eq!(plan.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Claude Main", "account2", "Codex Main"]);
    assert!(plan[0].blocked.is_some(), "default ~/.claude is not moved");
    assert_eq!(PathBuf::from(&plan[1].to), P.accounts.join("claude").join("account2"));
    assert_eq!(PathBuf::from(&plan[2].to), P.accounts.join("codex").join("main"));
    assert!(move_account(&main.id, |_| false).unwrap_err().contains("stays put"));
    assert!(move_account(&a2.id, |_| true).unwrap_err().contains("Close account2"));

    let old2 = PathBuf::from(a2.config_dir.clone().unwrap());
    let to2 = PathBuf::from(move_account(&a2.id, |_| false).unwrap());
    assert_eq!(to2, PathBuf::from(&plan[1].to));
    assert!(is_link(&old2), "a junction is left at the old path");
    assert_eq!(read(old2.join(".claude.json")), read(to2.join(".claude.json")), "old path still resolves");
    let a2 = store::account(&a2.id).unwrap();
    assert_eq!(a2.config_dir.as_deref(), Some(to2.to_str().unwrap()));
    assert_eq!(a2.legacy_dir.as_deref(), Some(old2.to_str().unwrap()));
    let plug = obj(to2.join("plugins").join("installed_plugins.json"));
    assert_eq!(plug["plugins"]["px@mk"][0]["installPath"], json!(to2.join("plugins").join("cache").join("mk").join("px")), "plugin paths rewritten");
    assert_eq!(identity(&a2).email.as_deref(), Some("two@example.com"), "sign-in still read from the new folder");
    assert_eq!(build_env(Some(&a2)).get("CLAUDE_CONFIG_DIR"), to2.to_str());

    move_account(&cx.id, |_| false).unwrap();
    let cx = store::account(&cx.id).unwrap();
    assert_eq!(build_env(Some(&cx)).get("CODEX_HOME"), P.accounts.join("codex").join("main").to_str());
    assert!(is_link(&h.join(".codex")));
    assert_eq!(detect_existing().len(), 0, "junctions left behind are not offered for import again");
    assert_eq!(organize_plan().iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["Claude Main"]);
    let after = hub::sync_all();
    assert!(after.errors.is_empty() && after.conflicts.is_empty(), "hub still in step after the move: {after:?}");

    /* ---- env & secrets ---- */
    let put = |key: &str, scope: &str, secret: bool, value: &str| {
        env::put_var(EnvVarInput { key: key.into(), scope: scope.into(), secret, value: Some(value.into()), old: None })
    };
    put("DATABASE_URL", "global", false, "postgres://localhost/db").unwrap();
    put("GITHUB_TOKEN", "global", true, "ghp_supersecretvalue123").unwrap();
    put("FIGMA_API_KEY", &a2.id, true, "figd_accountonly_456").unwrap();
    put("MODE", &a2.id, false, "school").unwrap();
    let env_file = read(&P.hub_env);
    let state_file = read(P.root.join("euphoria.json"));
    let secrets_file = fs::read(P.root.join("secrets.bin")).unwrap();
    assert!(env_file.contains("DATABASE_URL=postgres://localhost/db"));
    for f in [&env_file, &state_file, &String::from_utf8_lossy(&secrets_file).into_owned()] {
        assert!(!f.contains("ghp_supersecretvalue123") && !f.contains("figd_accountonly_456"), "secret values never stored in clear");
    }
    let list = env::list_vars();
    assert_eq!(list.iter().find(|v| v.key == "GITHUB_TOKEN").unwrap().value, None, "secret values not listed");
    assert_eq!(env::reveal_var("GITHUB_TOKEN", "global", true).unwrap(), "ghp_supersecretvalue123");

    let a2 = store::account(&a2.id).unwrap();
    let e2 = build_env(Some(&a2));
    assert_eq!(e2.get("GITHUB_TOKEN"), Some("ghp_supersecretvalue123"));
    assert_eq!(e2.get("FIGMA_API_KEY"), Some("figd_accountonly_456"));
    assert_eq!(e2.get("MODE"), Some("school"));
    assert_eq!(e2.get("DATABASE_URL"), Some("postgres://localhost/db"));
    let e_main = build_env(Some(&main));
    assert_eq!(e_main.get("GITHUB_TOKEN"), Some("ghp_supersecretvalue123"));
    assert_eq!(e_main.get("FIGMA_API_KEY"), None, "account secret stays in its account");
    assert_eq!(build_env(None).get("GITHUB_TOKEN"), None, "plain shells get no secrets by default");
    store::update(|st| st.settings.env_shell_secrets = true);
    assert_eq!(build_env(None).get("GITHUB_TOKEN"), Some("ghp_supersecretvalue123"));
    store::update(|st| st.settings.env_shell_secrets = false);
    assert_eq!(env::redact("curl -H \"Authorization: token ghp_supersecretvalue123\""), "curl -H \"Authorization: token [secret GITHUB_TOKEN]\"");

    // rename + flip type keeps the value; clash is refused
    env::put_var(EnvVarInput { key: "GH_TOKEN".into(), scope: "global".into(), secret: false, value: None, old: Some(EnvVarRef { key: "GITHUB_TOKEN".into(), scope: "global".into(), secret: true }) }).unwrap();
    assert_eq!(env::reveal_var("GH_TOKEN", "global", false).unwrap(), "ghp_supersecretvalue123");
    assert!(!env::list_vars().iter().any(|v| v.key == "GITHUB_TOKEN"));
    assert_eq!(env::plaintext_secrets(), ["GH_TOKEN"]);
    assert!(put("DATABASE_URL", "global", false, "x").unwrap_err().contains("already exists"));
    assert_eq!(env::move_to_secure(&["GH_TOKEN".into()]).unwrap(), 1);
    assert!(!read(&P.hub_env).contains("ghp_"), "moved out of .env");
    assert_eq!(env::reveal_var("GH_TOKEN", "global", true).unwrap(), "ghp_supersecretvalue123");

    let r = env::import_text("OPENAI_API_KEY=sk-123456789\nPORT=3000\n# c\n", "global", "auto").unwrap();
    assert_eq!(r, json!({ "added": 2, "updated": 0 }));
    assert!(env::list_vars().iter().find(|v| v.key == "OPENAI_API_KEY").unwrap().secret);
    assert!(!env::list_vars().iter().find(|v| v.key == "PORT").unwrap().secret);
    let out = env::export_text("global", false).unwrap();
    assert!(out.contains("PORT=3000") && out.contains("# OPENAI_API_KEY=") && !out.contains("sk-123456789"));
    assert!(env::export_text("global", true).unwrap().contains("OPENAI_API_KEY=sk-123456789"));
    env::delete_var("FIGMA_API_KEY", &a2.id, true).unwrap();
    assert_eq!(build_env(Some(&store::account(&a2.id).unwrap())).get("FIGMA_API_KEY"), None);

    // a fresh process reads the same secrets back
    store::load_state();
    assert_eq!(env::reveal_var("GH_TOKEN", "global", true).unwrap(), "ghp_supersecretvalue123");
}
