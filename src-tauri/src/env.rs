//! Env & Secrets.
//!
//!   plain + Global   -> ~/.euphoria/hub/.env          (the Raw editor edits this file)
//!   plain + account  -> account.env in euphoria.json
//!   secret (any)     -> secrets.bin (Windows DPAPI), key "env:<scope>:<NAME>"; only the names are in euphoria.json
//!
//! Secret values never go to the page unless one is revealed on purpose.

use crate::store::{self, get_secret, parse_env, read_text, set_secret, write_text_atomic, P};
use crate::types::*;
use indexmap::IndexMap;
use regex::Regex;
use std::sync::{LazyLock, Mutex};

pub const GLOBAL: &str = "global";

static KEY_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_.]*$").unwrap());
static SECRETISH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(KEY|TOKEN|SECRET|PASSW|PWD|CREDENTIAL|AUTH|COOKIE|SESSION|PRIVATE|_PAT$|^PAT_)").unwrap());

pub fn looks_secret(key: &str) -> bool {
    SECRETISH.is_match(key)
}

fn secret_id(scope: &str, key: &str) -> String {
    format!("env:{scope}:{key}")
}

fn hub_text() -> String {
    read_text(&P.hub_env).unwrap_or_default()
}

pub fn quote(v: &str) -> String {
    static PLAIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^[^\s#"'\\]+$"#).unwrap());
    if v.is_empty() || PLAIN.is_match(v) {
        return v.to_string();
    }
    let esc = v.replace('\\', "\\\\").replace('"', "\\\"").replace("\r\n", "\\n").replace('\n', "\\n");
    format!("\"{esc}\"")
}

/// Set (or with None, remove) one KEY in .env text, keeping comments, order and other lines.
pub fn set_env_line(text: &str, key: &str, value: Option<&str>) -> String {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let re = Regex::new(&format!(r"^\s*(?:export\s+)?{}\s*=", regex::escape(key))).unwrap();
    let mut out: Vec<String> = vec![];
    let mut done = false;
    for l in text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)) {
        if re.is_match(l) {
            if let (Some(v), false) = (value, done) {
                out.push(format!("{key}={}", quote(v)));
            }
            done = true;
            continue;
        }
        out.push(l.to_string());
    }
    if let (false, Some(v)) = (done, value) {
        while out.last().is_some_and(|l| l.is_empty()) {
            out.pop();
        }
        out.push(format!("{key}={}", quote(v)));
        out.push(String::new());
    }
    out.join(eol)
}

fn write_global_plain(key: &str, value: Option<&str>) -> Result<(), String> {
    write_text_atomic(&P.hub_env, &set_env_line(&hub_text(), key, value))
}

fn scope_exists(st: &EuphoriaState, scope: &str) -> bool {
    scope == GLOBAL || st.accounts.iter().any(|a| a.id == scope)
}

/* ---------- read ---------- */

pub fn list_vars() -> Vec<EnvVar> {
    let st = store::state();
    let mut out = vec![];
    for (key, value) in parse_env(&hub_text()) {
        out.push(EnvVar { length: value.chars().count(), key, scope: GLOBAL.into(), secret: false, value: Some(value), ..Default::default() });
    }
    for a in &st.accounts {
        for (key, value) in a.env.iter().flatten() {
            out.push(EnvVar { key: key.clone(), scope: a.id.clone(), secret: false, value: Some(value.clone()), length: value.chars().count(), ..Default::default() });
        }
    }
    for s in &st.secret_vars {
        if !scope_exists(&st, &s.scope) {
            continue;
        }
        let v = get_secret(&secret_id(&s.scope, &s.key));
        out.push(EnvVar {
            key: s.key.clone(),
            scope: s.scope.clone(),
            secret: true,
            value: None,
            length: v.as_ref().map(|v| v.chars().count()).unwrap_or(0),
            updated_at: Some(s.updated_at),
            missing: Some(v.is_none()),
        });
    }
    out
}

pub fn reveal_var(key: &str, scope: &str, secret: bool) -> Result<String, String> {
    if secret {
        return Ok(get_secret(&secret_id(scope, key)).unwrap_or_default());
    }
    if scope == GLOBAL {
        return Ok(parse_env(&hub_text()).get(key).cloned().unwrap_or_default());
    }
    let a = store::account(scope).ok_or("That account no longer exists.")?;
    Ok(a.env.and_then(|e| e.get(key).cloned()).unwrap_or_default())
}

/* ---------- write ---------- */

fn remove_var(key: &str, scope: &str, secret: bool) -> Result<(), String> {
    if secret {
        set_secret(&secret_id(scope, key), None)?;
        store::update(|st| st.secret_vars.retain(|s| !(s.key == key && s.scope == scope)));
    } else if scope == GLOBAL {
        write_global_plain(key, None)?;
    } else {
        store::update(|st| {
            let a = st.accounts.iter_mut().find(|a| a.id == scope).ok_or("That account no longer exists.")?;
            if let Some(env) = a.env.as_mut() {
                env.shift_remove(key);
                if env.is_empty() {
                    a.env = None;
                }
            }
            Ok::<_, String>(())
        })?;
    }
    Ok(())
}

fn write_var(key: &str, scope: &str, secret: bool, value: &str) -> Result<(), String> {
    if secret {
        let id = secret_id(scope, key);
        set_secret(&id, Some(value))?;
        if get_secret(&id).as_deref() != Some(value) {
            return Err("Secure storage did not keep the value.".into());
        }
        store::update(|st| {
            st.secret_vars.retain(|s| !(s.key == key && s.scope == scope));
            st.secret_vars.push(SecretVarMeta { key: key.into(), scope: scope.into(), updated_at: now_ms() });
        });
    } else if scope == GLOBAL {
        write_global_plain(key, Some(value))?;
    } else {
        store::update(|st| {
            let a = st.accounts.iter_mut().find(|a| a.id == scope).ok_or("That account no longer exists.")?;
            a.env.get_or_insert_with(IndexMap::new).insert(key.into(), value.into());
            Ok::<_, String>(())
        })?;
    }
    Ok(())
}

pub fn put_var(input: EnvVarInput) -> Result<(), String> {
    let key = input.key.trim().to_string();
    if !KEY_RE.is_match(&key) {
        return Err("Names use letters, digits and _ and cannot start with a digit.".into());
    }
    if !store::read(|st| scope_exists(st, &input.scope)) {
        return Err("Pick a scope.".into());
    }
    let old = input.old.clone();
    let value = match (&input.value, &old) {
        (Some(v), _) => v.clone(),
        (None, Some(o)) => reveal_var(&o.key, &o.scope, o.secret)?,
        (None, None) => return Err("Give the variable a value.".into()),
    };
    let moving = old.as_ref().is_some_and(|o| o.key != key || o.scope != input.scope || o.secret != input.secret);
    if old.is_none() || moving {
        let clash = list_vars().into_iter().any(|v| {
            v.key == key && v.scope == input.scope && !old.as_ref().is_some_and(|o| v.key == o.key && v.scope == o.scope && v.secret == o.secret)
        });
        if clash {
            return Err(format!("{key} already exists in that scope."));
        }
    }
    // write the new copy first, then drop the old one, so a failure never loses the value
    write_var(&key, &input.scope, input.secret, &value)?;
    if let (Some(o), true) = (&old, moving) {
        remove_var(&o.key, &o.scope, o.secret)?;
    }
    invalidate();
    Ok(())
}

pub fn delete_var(key: &str, scope: &str, secret: bool) -> Result<(), String> {
    remove_var(key, scope, secret)?;
    invalidate();
    Ok(())
}

/// Global plain values whose names look like secrets: offered for a move into secure storage.
pub fn plaintext_secrets() -> Vec<String> {
    parse_env(&hub_text()).into_iter().filter(|(k, v)| !v.is_empty() && looks_secret(k)).map(|(k, _)| k).collect()
}

pub fn move_to_secure(keys: &[String]) -> Result<u32, String> {
    let plain = parse_env(&hub_text());
    let mut n = 0;
    for k in keys {
        let Some(v) = plain.get(k) else { continue };
        if store::read(|st| st.secret_vars.iter().any(|s| &s.key == k && s.scope == GLOBAL)) {
            return Err(format!("{k} is already a secret."));
        }
        write_var(k, GLOBAL, true, v)?; // verified read-back inside
        write_global_plain(k, None)?;
        n += 1;
    }
    invalidate();
    Ok(n)
}

/* ---------- import / export ---------- */

pub fn import_text(text: &str, scope: &str, secret_mode: &str) -> Result<Json, String> {
    if !store::read(|st| scope_exists(st, scope)) {
        return Err("Pick a scope.".into());
    }
    let (mut added, mut updated) = (0, 0);
    for (key, value) in parse_env(text) {
        let secret = match secret_mode {
            "all" => true,
            "none" => false,
            _ => looks_secret(&key),
        };
        let existing = list_vars().into_iter().find(|v| v.key == key && v.scope == scope);
        if let Some(e) = &existing {
            if e.secret != secret {
                remove_var(&key, scope, e.secret)?;
            }
        }
        write_var(&key, scope, secret, &value)?;
        if existing.is_some() {
            updated += 1;
        } else {
            added += 1;
        }
    }
    invalidate();
    Ok(serde_json::json!({ "added": added, "updated": updated }))
}

pub fn export_text(scope: &str, include_secrets: bool) -> Result<String, String> {
    let label = if scope == GLOBAL { "Global".to_string() } else { store::account(scope).ok_or("That account no longer exists.")?.name };
    let mut lines = vec![format!("# Exported from Euphoria ({label}) {}", chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ"))];
    for v in list_vars().into_iter().filter(|x| x.scope == scope) {
        if v.secret && !include_secrets {
            lines.push(format!("# {}=  (secret, not exported)", v.key));
        } else {
            let val = if v.secret { reveal_var(&v.key, &v.scope, true)? } else { v.value.clone().unwrap_or_default() };
            lines.push(format!("{}={}", v.key, quote(&val)));
        }
    }
    Ok(lines.join("\n") + "\n")
}

/* ---------- injection & redaction ---------- */

/// Secrets a spawned process gets. `global`: the Global ones (agents always, plain shells only
/// if allowed); otherwise the account's own, applied last so they win over everything else.
pub fn secrets_for(a: Option<&Account>, global: bool) -> Vec<(String, String)> {
    let st = store::state();
    let mut out = vec![];
    for s in &st.secret_vars {
        let take = if global { s.scope == GLOBAL && (a.is_some() || st.settings.env_shell_secrets) } else { a.is_some_and(|a| a.id == s.scope) };
        if take {
            if let Some(v) = get_secret(&secret_id(&s.scope, &s.key)) {
                out.push((s.key.clone(), v));
            }
        }
    }
    out
}

static CACHE: Mutex<Option<Vec<(String, String)>>> = Mutex::new(None);

fn invalidate() {
    *CACHE.lock().unwrap() = None;
}

fn secret_values() -> Vec<(String, String)> {
    let mut g = CACHE.lock().unwrap();
    g.get_or_insert_with(|| {
        let mut v: Vec<(String, String)> = store::read(|st| st.secret_vars.clone())
            .into_iter()
            .filter_map(|s| get_secret(&secret_id(&s.scope, &s.key)).filter(|v| v.chars().count() >= 6).map(|v| (s.key, v)))
            .collect();
        v.sort_by_key(|(_, val)| std::cmp::Reverse(val.len()));
        v
    })
    .clone()
}

/// Replace every stored secret value in text with [secret NAME].
pub fn redact(text: &str) -> String {
    if text.is_empty() || !store::read(|st| st.settings.env_redact) {
        return text.to_string();
    }
    mask(text, &secret_values())
}

/// Shortest piece of a secret worth hiding at the end of shortened text.
const MIN_CUT: usize = 4;

fn mask(text: &str, secrets: &[(String, String)]) -> String {
    let mut out = text.to_string();
    for (name, value) in secrets {
        if out.contains(value) {
            out = out.replace(value, &format!("[secret {name}]"));
        }
    }
    // Labels are shortened before they get here, so the text can end halfway through a secret.
    let Some(body) = out.strip_suffix('…') else { return out };
    let cut = secrets
        .iter()
        .filter_map(|(name, value)| {
            let ends = value.char_indices().map(|(i, _)| i).skip(MIN_CUT).collect::<Vec<_>>();
            ends.into_iter().rev().find(|&i| body.ends_with(&value[..i])).map(|i| (i, name))
        })
        .max();
    match cut {
        Some((len, name)) => format!("{}[secret {name}]…", &body[..body.len() - len]),
        None => out,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn set_env_line_replaces_appends_removes_and_keeps_comments() {
        let src = "# shared\nA=1\nexport B=two # note\n\nC=\"x y\"\n";
        assert_eq!(set_env_line(src, "A", Some("9")), "# shared\nA=9\nexport B=two # note\n\nC=\"x y\"\n");
        assert_eq!(set_env_line(src, "B", None), "# shared\nA=1\n\nC=\"x y\"\n");
        assert_eq!(set_env_line(src, "D", Some("has space")), "# shared\nA=1\nexport B=two # note\n\nC=\"x y\"\nD=\"has space\"\n");
        let crlf = set_env_line("A=1\r\nB=2\r\n", "B", Some("q\"uote"));
        assert_eq!(crlf, "A=1\r\nB=\"q\\\"uote\"\r\n");
        let p = parse_env(&crlf);
        assert_eq!((p["A"].as_str(), p["B"].as_str()), ("1", "q\"uote"));
        // a value with # or spaces survives a round trip
        assert_eq!(parse_env(&set_env_line("", "U", Some("http://x/#frag")))["U"], "http://x/#frag");
        // dots in names are literal, not regex wildcards
        assert_eq!(set_env_line("AxB=1\nA.B=2\n", "A.B", None), "AxB=1\n");
    }

    #[test]
    fn mask_hides_whole_and_cut_off_secrets() {
        let secrets = [("GH".to_string(), "ghp_supersecret".to_string()), ("PIN".to_string(), "пароль-123".to_string())];
        assert_eq!(mask("use ghp_supersecret now", &secrets), "use [secret GH] now");
        assert_eq!(mask("use ghp_super…", &secrets), "use [secret GH]…");
        assert_eq!(mask("use пароль-…", &secrets), "use [secret PIN]…");
        assert_eq!(mask("ghp_supersecret and ghp_su…", &secrets), "[secret GH] and [secret GH]…");
        // too short to tell, not shortened, or nothing secret
        for s in ["use gh…", "use ghp_super", "plain text…", "…"] {
            assert_eq!(mask(s, &secrets), s);
        }
    }

    #[test]
    fn looks_secret_flags_credential_like_names_only() {
        for k in ["GITHUB_TOKEN", "OPENROUTER_API_KEY", "DB_PASSWORD", "AWS_SECRET_ACCESS_KEY", "FIGMA_PAT", "SESSION_COOKIE"] {
            assert!(looks_secret(k), "{k}");
        }
        for k in ["DATABASE_URL", "NODE_ENV", "PORT", "EDITOR", "PATH"] {
            assert!(!looks_secret(k), "{k}");
        }
    }
}
