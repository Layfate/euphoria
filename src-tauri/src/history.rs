//! Every session an account ever logged, and how many tokens each day used. Read from the same local
//! logs as the Workflow view (which only follows the last 36 hours).
//!
//! Logs run to gigabytes, so each file is read once and then only where it has grown: the index
//! remembers how far it got (~/.euphoria/history.json). It works on its own thread.

use crate::accounts::{is_claude_like, logs_dir};
use crate::store::{self, s, write_json_atomic, P};
use crate::types::*;
use crate::watcher::{claude_tokens, clean_prompt, clip, codex_tokens, is_packed, scan, WfSession};
use chrono::{Local, TimeZone};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const VERSION: u32 = 1;
/// Days of usage the page can ask for, and how long usage of deleted logs is remembered.
const KEEP_DAYS: i64 = 90;
/// Not more often than this, however often the page asks.
const REST: Duration = Duration::from_secs(20);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Limit {
    pub used_percent: f64,
    pub window_minutes: i64,
    /// Milliseconds since 1970.
    pub resets_at: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct Entry {
    /// Read up to here (uncompressed); always the start of a line.
    offset: u64,
    /// Size of the .zst this log was last read from. Codex compresses older logs and unpacks them on resume.
    #[serde(skip_serializing_if = "Option::is_none")]
    packed: Option<u64>,
    session_id: String,
    cwd: String,
    title: String,
    start: i64,
    updated: i64,
    prompts: u32,
    /// Local day (2026-12-23) → tokens.
    days: BTreeMap<String, i64>,
    /// Claude repeats a message's usage on each of its lines.
    last_message: String,
    limits: Vec<Limit>,
    limits_at: i64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Index {
    version: u32,
    /// account id → log file, relative to the account's logs folder (so moving the account changes nothing)
    accounts: HashMap<String, BTreeMap<String, Entry>>,
    /// Usage from logs that are gone: Claude deletes old ones by itself.
    gone: HashMap<String, BTreeMap<String, i64>>,
}

static INDEX: LazyLock<Mutex<Index>> = LazyLock::new(|| {
    let i: Index = store::read_json(&file()).and_then(|j| serde_json::from_value(j).ok()).unwrap_or_default();
    Mutex::new(if i.version == VERSION { i } else { Index { version: VERSION, ..Default::default() } })
});
static BUSY: AtomicBool = AtomicBool::new(false);
static LAST: Mutex<Option<Instant>> = Mutex::new(None);

fn file() -> PathBuf {
    P.root.join("history.json")
}

pub fn day_of(ts: i64) -> String {
    Local.timestamp_millis_opt(ts).single().map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_default()
}

/* ---------- reading one log ---------- */

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeLine {
    #[serde(rename = "type", default)]
    kind: String,
    timestamp: Option<String>,
    cwd: Option<String>,
    is_sidechain: Option<bool>,
    is_meta: Option<bool>,
    ai_title: Option<String>,
    title: Option<String>,
    summary: Option<String>,
    message: Option<ClaudeMessage>,
}

#[derive(Deserialize)]
struct ClaudeMessage {
    id: Option<String>,
    usage: Option<Json>,
}

fn millis(t: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(t).ok().map(|d| d.timestamp_millis())
}

fn has(line: &[u8], what: &str) -> bool {
    line.windows(what.len()).any(|w| w == what.as_bytes())
}

impl Entry {
    fn seen(&mut self, ts: i64) {
        if self.start == 0 {
            self.start = ts;
        }
        self.updated = self.updated.max(ts);
    }

    fn spend(&mut self, ts: i64, tokens: i64) {
        if tokens > 0 {
            *self.days.entry(day_of(ts)).or_default() += tokens;
        }
    }

    fn prompt(&mut self, text: &str) {
        let text = clean_prompt(text);
        if !text.is_empty() {
            self.prompts += 1;
            if self.title.is_empty() {
                self.title = clip(&text, 70);
            }
        }
    }

    fn claude(&mut self, line: &[u8]) {
        let Ok(d) = serde_json::from_slice::<ClaudeLine>(line) else { return };
        if d.kind == "ai-title" || d.kind == "summary" {
            if let Some(t) = d.ai_title.or(d.title).or(d.summary).filter(|t| !t.trim().is_empty()) {
                self.title = clip(&t, 70);
            }
            return;
        }
        if d.kind != "user" && d.kind != "assistant" {
            return;
        }
        let Some(ts) = d.timestamp.as_deref().and_then(millis) else { return };
        self.seen(ts);
        if self.cwd.is_empty() {
            self.cwd = d.cwd.unwrap_or_default();
        }
        if d.kind == "assistant" {
            if let Some(ClaudeMessage { id: Some(id), usage: Some(u) }) = d.message {
                if id != self.last_message {
                    self.spend(ts, claude_tokens(&u));
                    self.last_message = id;
                }
            }
        } else if d.is_meta != Some(true) && d.is_sidechain != Some(true) && !has(line, "\"tool_result\"") {
            let Ok(full) = serde_json::from_slice::<Json>(line) else { return };
            let text = match full.pointer("/message/content") {
                Some(Json::String(t)) => t.clone(),
                Some(Json::Array(a)) => a.iter().filter(|c| c["type"] == "text").filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"),
                _ => return,
            };
            self.prompt(&text);
        }
    }

    fn codex(&mut self, line: &[u8]) {
        // the kind of line is near its start; most of a Codex log is tool output nobody needs here
        let head = &line[..line.len().min(700)];
        if !["\"session_meta\"", "\"turn_context\"", "\"token_count\"", "\"UserMessage\""].iter().any(|k| has(head, k)) {
            return;
        }
        let Ok(d) = serde_json::from_slice::<Json>(line) else { return };
        let Some(ts) = d["timestamp"].as_str().and_then(millis) else { return };
        let p = &d["payload"];
        match (d["type"].as_str().unwrap_or_default(), p["type"].as_str().unwrap_or_default()) {
            ("session_meta", _) => {
                if let Some(id) = p["id"].as_str().or_else(|| p["session_id"].as_str()) {
                    self.session_id = id.into();
                }
                if let Some(c) = p["cwd"].as_str() {
                    self.cwd = c.into();
                }
                self.seen(p["timestamp"].as_str().and_then(millis).unwrap_or(ts));
            }
            ("turn_context", _) => {
                if let Some(c) = p["cwd"].as_str().filter(|c| !c.is_empty()) {
                    self.cwd = c.into();
                }
            }
            ("event_msg", "token_count") => {
                self.seen(ts);
                self.spend(ts, codex_tokens(p));
                let r = &p["rate_limits"];
                // other ids are separate allowances for single models
                if r.is_object() && matches!(r["limit_id"].as_str(), None | Some("codex")) {
                    let limits: Vec<Limit> = ["primary", "secondary"]
                        .iter()
                        .filter_map(|k| {
                            let l = &r[*k];
                            Some(Limit { used_percent: l["used_percent"].as_f64()?, window_minutes: l["window_minutes"].as_i64()?, resets_at: l["resets_at"].as_i64()? * 1000 })
                        })
                        .collect();
                    if !limits.is_empty() {
                        self.limits = limits;
                        self.limits_at = ts;
                    }
                }
            }
            ("event_msg", "item_completed") if p["item"]["type"] == "UserMessage" => {
                self.seen(ts);
                let text = match &p["item"]["content"] {
                    Json::String(t) => t.clone(),
                    Json::Array(a) => a.iter().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n"),
                    _ => return,
                };
                self.prompt(&text);
            }
            _ => {}
        }
    }

    /// Read what was added since last time. A half-written last line waits for the next round.
    fn read(&mut self, path: &Path, claude: bool) -> std::io::Result<()> {
        let mut f = fs::File::open(path)?;
        let from: Box<dyn Read> = if is_packed(path) {
            let mut z = zstd::Decoder::new(f)?;
            std::io::copy(&mut (&mut z).take(self.offset), &mut std::io::sink())?;
            Box::new(z)
        } else {
            f.seek(SeekFrom::Start(self.offset))?;
            Box::new(f)
        };
        let mut r = BufReader::with_capacity(1 << 20, from);
        let mut line = vec![];
        loop {
            line.clear();
            let n = r.read_until(b'\n', &mut line)?;
            if n == 0 || line.last() != Some(&b'\n') {
                return Ok(());
            }
            self.offset += n as u64;
            if claude { self.claude(&line) } else { self.codex(&line) }
            if line.capacity() > 32 << 20 {
                line = vec![]; // one huge line shouldn't keep its memory
            }
        }
    }
}

/* ---------- the index ---------- */

fn save() {
    let i = INDEX.lock().unwrap();
    let _ = write_json_atomic(&file(), &*i);
}

/// The same name whether or not the log is compressed, so it's never counted twice.
fn name_in(dir: &Path, p: &Path) -> Option<String> {
    let name = s(p.strip_prefix(dir).ok()?).replace('\\', "/");
    Some(name.strip_suffix(".zst").map(String::from).unwrap_or(name))
}

/// One pass over every account's logs.
pub fn update(accounts: &[Account]) {
    {
        let ids: HashSet<&str> = accounts.iter().map(|a| a.id.as_str()).collect();
        let mut i = INDEX.lock().unwrap();
        i.accounts.retain(|id, _| ids.contains(id.as_str()));
        i.gone.retain(|id, _| ids.contains(id.as_str()));
    }
    let mut saved = Instant::now();
    let mut dirty = false;
    for a in accounts {
        let Some(dir) = logs_dir(a) else { continue };
        // an unreachable folder isn't an empty one
        if fs::read_dir(&dir).is_err() {
            continue;
        }
        let mut found = vec![];
        scan(&dir, 0, i64::MIN, &mut found);
        found.sort_by_key(|p| is_packed(p));
        let mut names = HashSet::new();
        for p in &found {
            let Some(name) = name_in(&dir, p) else { continue };
            if !names.insert(name.clone()) {
                continue; // both forms are there while Codex is converting it
            }
            let Ok(size) = fs::metadata(p).map(|m| m.len()) else { continue };
            let known = INDEX.lock().unwrap().accounts.get(&a.id).and_then(|m| m.get(&name)).cloned();
            let packed = is_packed(p).then_some(size);
            // shorter than what was read: rewritten, so start over
            let mut e = known.filter(|e| packed.is_some() || e.offset <= size).unwrap_or_default();
            if if packed.is_some() { e.packed == packed } else { e.packed.is_none() && e.offset == size } {
                continue;
            }
            let was_packed = std::mem::replace(&mut e.packed, packed);
            let from = e.offset;
            if e.session_id.is_empty() {
                e.session_id = p.file_stem().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default();
            }
            let read = e.read(p, is_claude_like(a));
            // a damaged .zst is kept as far as it went, or it would be unpacked again every time
            if packed.is_none() && (read.is_err() || (e.offset == from && from > 0 && was_packed.is_none())) {
                continue;
            }
            e.title = crate::env::redact(&e.title);
            INDEX.lock().unwrap().accounts.entry(a.id.clone()).or_default().insert(name, e);
            dirty = true;
            if saved.elapsed() > Duration::from_secs(10) {
                saved = Instant::now();
                save();
                crate::send("history:changed", json!([]));
            }
        }
        // logs that were deleted: the session is gone, its usage still counts
        let mut guard = INDEX.lock().unwrap();
        let i = &mut *guard;
        let oldest = day_of(now_ms() - KEEP_DAYS * 86_400_000);
        if let Some(m) = i.accounts.get_mut(&a.id) {
            let lost: Vec<String> = m.keys().filter(|k| !names.contains(*k)).cloned().collect();
            for k in lost {
                let e = m.remove(&k).unwrap_or_default();
                let g = i.gone.entry(a.id.clone()).or_default();
                for (d, n) in e.days {
                    *g.entry(d).or_default() += n;
                }
                dirty = true;
            }
        }
        if let Some(g) = i.gone.get_mut(&a.id) {
            g.retain(|d, _| *d >= oldest);
        }
    }
    if dirty {
        save();
    }
}

/// Bring the index up to date in the background; the page hears `history:changed` when it's done.
pub fn refresh() {
    if LAST.lock().unwrap().is_some_and(|t| t.elapsed() < REST) || BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        update(&store::state().accounts);
        *LAST.lock().unwrap() = Some(Instant::now());
        BUSY.store(false, Ordering::SeqCst);
        crate::send("history:changed", json!([]));
    });
}

/* ---------- what the page asks for ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PastSession {
    key: String,
    session_id: String,
    account_id: String,
    agent: String,
    cwd: String,
    title: String,
    start: i64,
    updated: i64,
    prompts: u32,
    tokens: i64,
}

/// Sessions with at least one prompt, newest first. `query` looks in titles and folders.
pub fn list(query: &str, account: Option<&str>, limit: usize) -> Json {
    let accs = store::state().accounts;
    let q = query.trim().to_lowercase();
    let i = INDEX.lock().unwrap();
    let mut out: Vec<PastSession> = vec![];
    for a in accs.iter().filter(|a| account.is_none_or(|id| id == a.id)) {
        let Some(dir) = logs_dir(a) else { continue };
        for (name, e) in i.accounts.get(&a.id).into_iter().flatten() {
            if e.prompts == 0 || !(q.is_empty() || e.title.to_lowercase().contains(&q) || e.cwd.to_lowercase().contains(&q)) {
                continue;
            }
            out.push(PastSession {
                key: s(&name.split('/').fold(dir.clone(), |p, part| p.join(part))) + if e.packed.is_some() { ".zst" } else { "" },
                session_id: e.session_id.clone(),
                account_id: a.id.clone(),
                agent: a.agent.clone(),
                cwd: e.cwd.clone(),
                title: if e.title.is_empty() { "(untitled)".into() } else { e.title.clone() },
                start: e.start,
                updated: e.updated,
                prompts: e.prompts,
                tokens: e.days.values().sum(),
            });
        }
    }
    drop(i);
    out.sort_by_key(|x| std::cmp::Reverse(x.updated));
    let total = out.len();
    out.truncate(limit);
    for x in &mut out {
        x.title = crate::env::redact(&x.title);
    }
    json!({ "sessions": out, "total": total, "indexing": BUSY.load(Ordering::SeqCst) })
}

/// Tokens per day for the last `days` days (oldest first), and the newest plan limits Codex reported.
pub fn usage(days: i64) -> Json {
    let today = Local::now().date_naive();
    let names: Vec<String> = (0..days.clamp(1, KEEP_DAYS)).rev().map(|n| (today - chrono::Duration::days(n)).format("%Y-%m-%d").to_string()).collect();
    let i = INDEX.lock().unwrap();
    let mut out = JsonMap::new();
    for a in store::state().accounts.iter().filter(|a| logs_dir(a).is_some()) {
        let mut sum: HashMap<&str, i64> = HashMap::new();
        let files = i.accounts.get(&a.id);
        for (d, n) in files.into_iter().flatten().flat_map(|(_, e)| &e.days).chain(i.gone.get(&a.id).into_iter().flatten()) {
            *sum.entry(d).or_default() += n;
        }
        let newest = files.into_iter().flatten().map(|(_, e)| e).filter(|e| !e.limits.is_empty()).max_by_key(|e| e.limits_at);
        out.insert(a.id.clone(), json!({
            "days": names.iter().map(|d| json!({ "day": d, "tokens": sum.get(d.as_str()).copied().unwrap_or(0) })).collect::<Vec<_>>(),
            "limits": newest.map(|e| e.limits.clone()).unwrap_or_default(),
            "limitsAt": newest.map(|e| e.limits_at),
        }));
    }
    json!({ "accounts": out, "indexing": BUSY.load(Ordering::SeqCst) })
}

/// The whole workflow of an older session. Only files in an account's own logs folder are opened.
pub fn open(key: &str) -> Option<WfSession> {
    let p = Path::new(key);
    if (p.extension().is_none_or(|e| e != "jsonl") && !is_packed(p)) || p.components().any(|c| c == std::path::Component::ParentDir) {
        return None;
    }
    let a = store::state().accounts.into_iter().find(|a| logs_dir(a).is_some_and(|d| crate::fsx::strictly_inside(p, &d)))?;
    crate::watcher::read_once(&a, p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(l: &[Json]) -> String {
        l.iter().map(|x| x.to_string() + "\n").collect()
    }

    #[test]
    fn claude_log_is_counted_once_and_continued() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("s.jsonl");
        let say = |id: &str, t: &str| json!({ "type": "assistant", "timestamp": t, "message": { "id": id, "usage": { "input_tokens": 10, "output_tokens": 5, "cache_read_input_tokens": 999 } } });
        let mut text = lines(&[
            json!({ "type": "user", "timestamp": "2026-12-04T12:00:00Z", "cwd": "C:\\p", "sessionId": "abc", "message": { "content": "Fix <system-reminder>x</system-reminder>the bug" } }),
            say("m1", "2026-12-04T12:00:01Z"),
            say("m1", "2026-12-04T12:00:01Z"),
            json!({ "type": "user", "timestamp": "2026-12-04T12:00:02Z", "message": { "content": [{ "type": "tool_result", "content": "ok" }] } }),
            json!({ "type": "user", "isMeta": true, "timestamp": "2026-12-04T12:00:02Z", "message": { "content": "meta" } }),
        ]);
        let whole = text.len();
        text.push_str("{\"type\":\"assis"); // still being written
        fs::write(&f, &text).unwrap();
        let mut e = Entry::default();
        e.read(&f, true).unwrap();
        assert_eq!((e.title.as_str(), e.cwd.as_str(), e.prompts), ("Fix the bug", "C:\\p", 1));
        assert_eq!(e.offset, whole as u64);
        assert_eq!(e.days.values().sum::<i64>(), 15);
        // the next pass repeats m1 once more, then goes on
        text.truncate(whole);
        text.push_str(&lines(&[say("m1", "2026-12-04T12:00:03Z"), say("m2", "2026-12-06T12:00:00Z"), json!({ "type": "ai-title", "aiTitle": "Bug fix" })]));
        fs::write(&f, &text).unwrap();
        let mut again: Entry = serde_json::from_value(serde_json::to_value(&e).unwrap()).unwrap();
        again.read(&f, true).unwrap();
        assert_eq!(again.days, BTreeMap::from([("2026-12-04".into(), 15), ("2026-12-06".into(), 15)]));
        assert_eq!((again.title.as_str(), again.offset), ("Bug fix", text.len() as u64));
    }

    #[test]
    fn codex_log_gives_usage_and_limits() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("r.jsonl");
        let count = |t: &str, used: f64, id: &str| json!({ "timestamp": t, "type": "event_msg", "payload": { "type": "token_count",
            "info": { "last_token_usage": { "input_tokens": 100, "cached_input_tokens": 90, "output_tokens": 7, "total_tokens": 107 } },
            "rate_limits": { "limit_id": id, "primary": { "used_percent": used, "window_minutes": 300, "resets_at": 1797946926 }, "secondary": null } } });
        fs::write(&f, lines(&[
            json!({ "timestamp": "2026-12-04T12:00:00Z", "type": "session_meta", "payload": { "id": "c1", "cwd": "C:\\q" } }),
            json!({ "timestamp": "2026-12-04T12:00:01Z", "type": "event_msg", "payload": { "type": "item_completed", "item": { "type": "UserMessage", "content": [{ "type": "text", "text": "list files" }] } } }),
            json!({ "timestamp": "2026-12-04T12:00:02Z", "type": "response_item", "payload": { "type": "function_call_output", "output": "x".repeat(2000) + "\"token_count\"" } }),
            count("2026-12-04T12:00:03Z", 12.5, "codex"),
            count("2026-12-04T12:00:04Z", 99.0, "codex_other"),
        ])).unwrap();
        let mut e = Entry::default();
        e.read(&f, false).unwrap();
        assert_eq!((e.title.as_str(), e.session_id.as_str(), e.prompts), ("list files", "c1", 1));
        assert_eq!(e.days.values().sum::<i64>(), 34, "cached input isn't counted, as with Claude");
        assert_eq!(e.limits, [Limit { used_percent: 12.5, window_minutes: 300, resets_at: 1797946926000 }]);
        // Codex adds a last line and compresses the log: only the new line counts
        let text = fs::read_to_string(&f).unwrap() + &lines(&[count("2026-12-04T12:00:05Z", 20.0, "codex")]);
        let z = dir.path().join("r.jsonl.zst");
        fs::write(&z, zstd::encode_all(text.as_bytes(), 3).unwrap()).unwrap();
        e.read(&z, false).unwrap();
        assert_eq!((e.days.values().sum::<i64>(), e.prompts, e.offset), (51, 1, text.len() as u64));
        assert_eq!(e.limits[0].used_percent, 20.0);
        assert_eq!(name_in(dir.path(), &z), name_in(dir.path(), &f));
    }
}
