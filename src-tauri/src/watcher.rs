//! Live workflow from LOCAL session logs only. Nothing here calls an API, so watching costs 0 tokens.
//!   Claude: <config>/projects/<project>/<session>.jsonl
//!   Codex : <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl
//!
//! One worker thread reads the logs (in order, per file); file-system events and a 2 s poll feed it.

use crate::accounts::{is_claude_like, logs_dir};
use crate::types::*;
use crate::history::day_of;
use indexmap::IndexMap;
use notify::{RecursiveMode, Watcher as _};
use regex::Regex;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

const MAX_TURNS: usize = 80;
const WINDOW_MS: i64 = 36 * 3_600_000;
/// Logs are read in pieces of this size, so opening a huge one doesn't fill the memory.
const PIECE: u64 = 8 << 20;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WfNode {
    pub id: String,
    pub kind: &'static str,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    pub status: &'static str,
    pub start: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<i64>,
    pub step: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sidechain: Option<bool>,
}

#[derive(Serialize, Clone, Debug)]
pub struct WfTurn {
    pub id: String,
    pub prompt: String,
    pub start: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<i64>,
    pub nodes: Vec<WfNode>,
    pub done: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WfSession {
    pub key: String,
    pub session_id: String,
    pub account_id: String,
    pub agent: String,
    pub cwd: String,
    pub title: String,
    pub start: i64,
    pub updated: i64,
    pub turns: Vec<WfTurn>,
    pub tokens: i64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Recent {
    pub label: String,
    pub status: &'static str,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WfSessionSummary {
    pub key: String,
    pub session_id: String,
    pub account_id: String,
    pub agent: String,
    pub cwd: String,
    pub title: String,
    pub start: i64,
    pub updated: i64,
    pub ok: u32,
    pub fail: u32,
    pub running: u32,
    pub tokens: i64,
    pub recent: Vec<Recent>,
    pub last_prompt: String,
    pub turn_done: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    pub key: String,
    pub account_id: String,
    pub ts: i64,
    pub label: String,
    pub status: &'static str,
}

struct OpenCall {
    node_id: String,
    items_since: u64,
    step: i64,
}

struct FileState {
    account_id: String,
    claude: bool,
    offset: u64,
    partial: Vec<u8>,
    session: WfSession,
    pending: HashSet<String>,
    step_key: String,
    step: i64,
    seen_usage: HashSet<String>,
    /// Local day → tokens. By day, because Euphoria can stay open past midnight.
    tokens_by_day: HashMap<String, i64>,
    open_calls: IndexMap<String, OpenCall>,
    item_counter: u64,
}

/* ---------- helpers ---------- */

fn text_of(v: &Json) -> String {
    match v {
        Json::String(s) => s.clone(),
        Json::Null => String::new(),
        other => other.to_string(),
    }
}

pub fn clip(t: &str, n: usize) -> String {
    let one = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() > n {
        one.chars().take(n - 1).collect::<String>() + "…"
    } else {
        one
    }
}

fn clipv(v: &Json, n: usize) -> String {
    clip(&text_of(v), n)
}

fn first_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// The start of a long text, line breaks kept. The … tells the reader (and `env::redact`) it was cut.
fn head(s: &str, n: usize) -> String {
    let mut out = first_chars(s, n);
    if out.len() < s.len() {
        out.push('…');
    }
    out
}

fn parse_ts(v: Option<&Json>) -> i64 {
    v.and_then(Json::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|d| d.timestamp_millis())
        .unwrap_or_else(now_ms)
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) => false,
        Some(Json::Bool(b)) => *b,
        Some(Json::String(s)) => !s.is_empty(),
        Some(Json::Number(n)) => n.as_f64() != Some(0.0),
        _ => true,
    }
}

fn get<'a>(v: &'a Json, k: &str) -> Option<&'a Json> {
    v.get(k).filter(|x| !x.is_null())
}

fn str_of<'a>(v: &'a Json, k: &str) -> Option<&'a str> {
    v.get(k).and_then(Json::as_str)
}

pub fn summarize_tool_input(input: &Json) -> String {
    if !input.is_object() {
        return clipv(input, 160);
    }
    let keys = ["file_path", "path", "notebook_path", "command", "pattern", "query", "url", "description", "prompt", "skill"];
    if let Some(pick) = keys.iter().find_map(|k| get(input, k)).filter(|p| truthy(Some(p))) {
        if let Json::String(s) = pick {
            let long_path = (s.contains('/') || s.contains('\\')) && !s.chars().any(char::is_whitespace) && s.chars().count() > 60;
            if long_path {
                let tail: String = s.chars().rev().take(58).collect::<Vec<_>>().into_iter().rev().collect();
                return clip(&format!("…{tail}"), 160);
            }
            return clip(s, 160);
        }
        return clipv(pick, 160);
    }
    clipv(input, 160)
}

fn tool_result_text(content: &Json) -> String {
    match content {
        Json::String(s) => s.clone(),
        Json::Array(a) => a
            .iter()
            .filter_map(|c| match str_of(c, "type") {
                Some("text") => str_of(c, "text").map(str::to_string),
                Some("image") => Some("[image]".into()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// New tokens in a Claude `usage` record: everything except what was read back from the cache.
pub fn claude_tokens(u: &Json) -> i64 {
    ["input_tokens", "output_tokens", "cache_creation_input_tokens"].iter().map(|k| u.get(k).and_then(Json::as_i64).unwrap_or(0)).sum()
}

/// The same for a Codex `token_count` event, whose total does include cached input.
pub fn codex_tokens(payload: &Json) -> i64 {
    let n = |k: &str| payload.pointer(&format!("/info/last_token_usage/{k}")).and_then(Json::as_i64).unwrap_or(0);
    (n("total_tokens") - n("cached_input_tokens")).max(0)
}

pub fn clean_prompt(s: &str) -> String {
    static RES: LazyLock<[(Regex, &str); 5]> = LazyLock::new(|| {
        [
            (Regex::new(r"(?s)<system-reminder>.*?</system-reminder>").unwrap(), ""),
            (Regex::new(r"(?s)<command-message>.*?</command-message>").unwrap(), ""),
            (Regex::new(r"(?s)<command-name>(.*?)</command-name>").unwrap(), "$1 "),
            (Regex::new(r"(?s)<command-args>(.*?)</command-args>").unwrap(), "$1"),
            (Regex::new(r"(?s)<local-command-std(?:out|err)>.*?</local-command-std(?:out|err)>").unwrap(), ""),
        ]
    });
    let mut out = s.to_string();
    for (re, rep) in RES.iter() {
        out = re.replace_all(&out, *rep).into_owned();
    }
    out.trim().to_string()
}

/* ---------- the parser state ---------- */

struct Wf {
    files: IndexMap<String, FileState>,
    activity: Vec<ActivityEvent>,
}

fn prompt_node(turn_id: &str, prompt: &str, ts: i64) -> WfNode {
    WfNode {
        id: format!("{turn_id}:p"),
        kind: "prompt",
        label: clip(prompt, 90),
        detail: Some(head(prompt, 2000)),
        result: None,
        status: "ok",
        start: ts,
        end: Some(ts),
        step: -1,
        sidechain: None,
    }
}

impl Wf {
    fn push(activity: &mut Vec<ActivityEvent>, f: &FileState, key: &str, label: String, status: &'static str, ts: i64) {
        activity.push(ActivityEvent { key: key.into(), account_id: f.account_id.clone(), ts, label, status });
        if activity.len() > 400 {
            activity.drain(..activity.len() - 300);
        }
    }
}

/// Everything one log line can do to a file's session. Holds the file and the shared activity log.
struct Ctx<'a> {
    key: &'a str,
    f: &'a mut FileState,
    activity: &'a mut Vec<ActivityEvent>,
}

impl Ctx<'_> {
    fn push(&mut self, label: String, status: &'static str, ts: i64) {
        Wf::push(self.activity, self.f, self.key, label, status, ts);
    }

    fn spend(&mut self, ts: i64, tokens: i64) {
        self.f.session.tokens += tokens;
        *self.f.tokens_by_day.entry(day_of(ts)).or_default() += tokens;
    }

    fn cur_turn(&mut self, ts: i64) -> usize {
        let s = &mut self.f.session;
        if s.turns.is_empty() {
            let id = format!("{}:0", s.session_id);
            let prompt = "(continued session)".to_string();
            let node = prompt_node(&id, &prompt, ts);
            s.turns.push(WfTurn { id, prompt, start: ts, end: None, nodes: vec![node], done: false });
        }
        s.turns.len() - 1
    }

    fn close_turn(&mut self, ti: usize, ts: i64) {
        let t = &mut self.f.session.turns[ti];
        t.done = true;
        t.end = Some(ts);
        for n in &mut t.nodes {
            if n.status == "running" {
                n.status = "ok";
            }
        }
        self.f.pending.clear();
    }

    fn new_turn(&mut self, ts: i64, prompt: &str) -> usize {
        let len = self.f.session.turns.len();
        if len > 0 && !self.f.session.turns[len - 1].done {
            self.close_turn(len - 1, ts);
        }
        let s = &mut self.f.session;
        let id = format!("{}:{}:{ts}", s.session_id, s.turns.len());
        let node = prompt_node(&id, prompt, ts);
        s.turns.push(WfTurn { id, prompt: prompt.into(), start: ts, end: None, nodes: vec![node], done: false });
        self.f.step = 0;
        self.f.step_key.clear();
        if !prompt.is_empty() {
            if self.f.session.title.is_empty() {
                self.f.session.title = clip(prompt, 70);
            }
            self.push(clip(prompt, 80), "prompt", ts);
        }
        self.f.session.turns.len() - 1
    }

    fn set_reply(&mut self, ti: usize, text: &str, ts: i64) {
        let t = &mut self.f.session.turns[ti];
        let mut r = match t.nodes.iter().position(|n| n.kind == "reply") {
            Some(i) => t.nodes.remove(i), // keep the reply as the last node
            None => WfNode { id: format!("{}:r", t.id), kind: "reply", label: String::new(), detail: None, result: None, status: "ok", start: ts, end: None, step: 1_000_000_000, sidechain: None },
        };
        r.label = clip(text, 90);
        r.detail = Some(head(text, 2000));
        r.end = Some(ts);
        t.nodes.push(r);
    }

    fn add_tool(&mut self, ti: usize, node: WfNode, ts: i64) {
        let label = format!("{} {}", node.label, node.detail.clone().unwrap_or_default()).trim().to_string();
        let status = node.status;
        let t = &mut self.f.session.turns[ti];
        t.nodes.push(node);
        // keep reply at the end
        if let Some(i) = t.nodes.iter().position(|n| n.kind == "reply") {
            let r = t.nodes.remove(i);
            t.nodes.push(r);
        }
        t.done = false;
        t.end = None;
        if status != "running" {
            self.push(label, status, ts);
        }
    }

    fn node_mut(&mut self, id: &str) -> Option<&mut WfNode> {
        self.f.session.turns.iter_mut().rev().find_map(|t| t.nodes.iter_mut().find(|n| n.id == id))
    }

    fn drop_placeholder(&mut self, ti: usize, node_id: &str) {
        let t = &mut self.f.session.turns[ti];
        if let Some(i) = t.nodes.iter().position(|n| n.id == node_id && n.status == "running") {
            t.nodes.remove(i);
        }
    }

    /* ---------- Claude ---------- */

    fn claude_line(&mut self, d: &Json) {
        let ts = parse_ts(d.get("timestamp"));
        let s = &mut self.f.session;
        if let Some(cwd) = str_of(d, "cwd").filter(|c| !c.is_empty()) {
            if s.cwd.is_empty() {
                s.cwd = cwd.into();
            }
        }
        if let Some(sid) = str_of(d, "sessionId").filter(|x| !x.is_empty()) {
            // `claude --resume` goes by the file's name; the id inside can be an older session's
            if s.session_id.is_empty() {
                s.session_id = sid.into();
            }
        }
        let ty = str_of(d, "type").unwrap_or_default();
        if ty == "ai-title" || ty == "summary" {
            let t = ["aiTitle", "title", "summary"].iter().find_map(|k| get(d, k));
            if let Some(Json::String(t)) = t {
                if !t.trim().is_empty() {
                    s.title = clip(t, 70);
                }
            }
            return;
        }
        if ty != "user" && ty != "assistant" {
            return;
        }
        if s.start == 0 {
            s.start = ts;
        }
        s.updated = s.updated.max(ts);
        let empty = Json::Null;
        let m = d.get("message").unwrap_or(&empty);
        let content = m.get("content").unwrap_or(&empty);
        let side = truthy(d.get("isSidechain"));

        if ty == "user" {
            if let Json::Array(items) = content {
                if items.iter().any(|c| str_of(c, "type") == Some("tool_result")) {
                    for c in items.iter().filter(|c| str_of(c, "type") == Some("tool_result")) {
                        let id = str_of(c, "tool_use_id").unwrap_or_default().to_string();
                        if !self.f.pending.remove(&id) {
                            continue;
                        }
                        let failed = truthy(c.get("is_error"));
                        let result = clip(&tool_result_text(c.get("content").unwrap_or(&empty)), 600);
                        let Some(node) = self.node_mut(&id) else { continue };
                        node.status = if failed { "fail" } else { "ok" };
                        node.end = Some(ts);
                        node.result = Some(result);
                        let label = format!("{} {}", node.label, node.detail.clone().unwrap_or_default()).trim().to_string();
                        let status = node.status;
                        self.push(label, status, ts);
                    }
                    return;
                }
            }
            if truthy(d.get("isMeta")) || side {
                return;
            }
            let raw = match content {
                Json::String(s) => s.clone(),
                Json::Array(a) => a.iter().filter(|c| str_of(c, "type") == Some("text")).map(|c| text_of(c.get("text").unwrap_or(&empty))).collect::<Vec<_>>().join("\n"),
                _ => String::new(),
            };
            let text = clean_prompt(&raw);
            if !text.is_empty() {
                self.new_turn(ts, &text);
            }
            return;
        }

        // assistant
        if let (Some(u), Some(mid)) = (get(m, "usage"), str_of(m, "id")) {
            if !self.f.seen_usage.contains(mid) {
                self.f.seen_usage.insert(mid.into());
                self.spend(ts, claude_tokens(u));
            }
        }
        let Json::Array(items) = content else { return };
        let ti = self.cur_turn(ts);
        let key = str_of(m, "id").or_else(|| str_of(d, "uuid")).unwrap_or_default().to_string();
        if key != self.f.step_key {
            self.f.step_key = key;
            self.f.step += 1;
        }
        for c in items {
            match str_of(c, "type") {
                Some("tool_use") => {
                    let id = str_of(c, "id").unwrap_or_default().to_string();
                    let name = str_of(c, "name").unwrap_or_default();
                    let label = if let Some(rest) = name.strip_prefix("mcp__") { rest.split("__").collect::<Vec<_>>().join(" · ") } else { name.to_string() };
                    let node = WfNode {
                        id: id.clone(),
                        kind: "tool",
                        label,
                        detail: Some(summarize_tool_input(c.get("input").unwrap_or(&empty))),
                        result: None,
                        status: "running",
                        start: ts,
                        end: None,
                        step: self.f.step,
                        sidechain: Some(side),
                    };
                    self.f.pending.insert(id);
                    self.add_tool(ti, node, ts);
                }
                Some("text") if !side => {
                    let text = str_of(c, "text").unwrap_or_default();
                    if !text.trim().is_empty() {
                        self.set_reply(ti, text, ts);
                    }
                }
                _ => {}
            }
        }
        if str_of(m, "stop_reason") == Some("end_turn") && !side && self.f.pending.is_empty() {
            self.close_turn(ti, ts);
        }
    }

    /* ---------- Codex ---------- */

    fn last_or_cur(&mut self, ts: i64) -> usize {
        if self.f.session.turns.is_empty() { self.cur_turn(ts) } else { self.f.session.turns.len() - 1 }
    }

    fn codex_line(&mut self, d: &Json) {
        let empty = Json::Object(JsonMap::new());
        let p = get(d, "payload").unwrap_or(&empty);
        let ts = parse_ts(d.get("timestamp"));
        let ty = str_of(d, "type").unwrap_or_default();
        let s = &mut self.f.session;
        if ty == "session_meta" {
            if let Some(id) = str_of(p, "id").or_else(|| str_of(p, "session_id")) {
                s.session_id = id.into();
            }
            if let Some(cwd) = str_of(p, "cwd") {
                s.cwd = cwd.into();
            }
            s.start = if p.get("timestamp").is_some_and(|t| truthy(Some(t))) { parse_ts(p.get("timestamp")) } else { ts };
            s.updated = s.updated.max(s.start);
            return;
        }
        if ty == "turn_context" {
            if let Some(cwd) = str_of(p, "cwd").filter(|c| !c.is_empty()) {
                s.cwd = cwd.into();
            }
            return;
        }
        if s.start == 0 {
            s.start = ts;
        }
        s.updated = s.updated.max(ts);
        let pty = str_of(p, "type").unwrap_or_default();

        if ty == "event_msg" {
            match pty {
                "task_started" => {
                    self.new_turn(ts, "");
                }
                "task_complete" | "turn_aborted" => {
                    if self.f.session.turns.is_empty() {
                        return;
                    }
                    let ti = self.f.session.turns.len() - 1;
                    let open: Vec<String> = self.f.open_calls.values().map(|o| o.node_id.clone()).collect();
                    for id in open {
                        self.drop_placeholder(ti, &id);
                    }
                    self.f.open_calls.clear();
                    self.close_turn(ti, ts);
                    if pty == "turn_aborted" {
                        for n in &mut self.f.session.turns[ti].nodes {
                            if n.status == "running" {
                                n.status = "fail";
                            }
                        }
                    }
                }
                "token_count" => {
                    self.spend(ts, codex_tokens(p));
                }
                "item_completed" => {
                    if let Some(item) = get(p, "item") {
                        let ms = |k: &str| p.get(k).filter(|v| truthy(Some(v))).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).or_else(|| v.as_str().and_then(|s| s.parse().ok())));
                        let start = ms("started_at_ms").unwrap_or(ts);
                        let end = ms("completed_at_ms").unwrap_or(ts);
                        self.codex_item(item, start, end);
                    }
                }
                _ => {}
            }
            return;
        }

        if ty == "response_item" {
            let ti = self.last_or_cur(ts);
            if pty == "function_call" || pty == "custom_tool_call" {
                let Some(call_id) = str_of(p, "call_id").filter(|c| !c.is_empty()).map(str::to_string) else { return };
                let mut args = get(p, "arguments").or_else(|| get(p, "input")).cloned().unwrap_or(Json::Null);
                if let Json::String(a) = &args {
                    if let Ok(parsed) = serde_json::from_str::<Json>(a) {
                        args = parsed;
                    }
                }
                self.f.step += 1;
                let detail = match &args {
                    Json::String(a) => {
                        static FIRST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^//.*\n").unwrap());
                        clip(&FIRST.replace(a, ""), 160)
                    }
                    other => summarize_tool_input(other),
                };
                let node = WfNode {
                    id: format!("call:{call_id}"),
                    kind: "tool",
                    label: str_of(p, "name").unwrap_or("tool").to_string(),
                    detail: Some(detail),
                    result: None,
                    status: "running",
                    start: ts,
                    end: None,
                    step: self.f.step,
                    sidechain: None,
                };
                self.f.open_calls.insert(call_id, OpenCall { node_id: node.id.clone(), items_since: self.f.item_counter, step: self.f.step });
                self.add_tool(ti, node, ts);
                return;
            }
            if pty == "function_call_output" || pty == "custom_tool_call_output" {
                let call_id = str_of(p, "call_id").unwrap_or_default();
                let Some(oc) = self.f.open_calls.shift_remove(call_id) else { return };
                let output = p.get("output").cloned().unwrap_or(Json::Null);
                let out = match &output {
                    Json::String(s) => s.clone(),
                    o => tool_result_text(o.get("content").filter(|c| !c.is_null()).unwrap_or(o)),
                };
                if self.f.item_counter > oc.items_since {
                    // its work already shows as item nodes: drop the placeholder
                    self.drop_placeholder(ti, &oc.node_id);
                } else {
                    static FAILED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?i)exit(?:ed)? (?:with )?code:?\s*[1-9]|"success"\s*:\s*false|\berror\b:"#).unwrap());
                    let failed = FAILED.is_match(&first_chars(&out, 400));
                    let result = clip(&out, 600);
                    let Some(node) = self.node_mut(&oc.node_id) else { return };
                    node.status = if failed { "fail" } else { "ok" };
                    node.end = Some(ts);
                    node.result = Some(result);
                    let label = format!("{} {}", node.label, node.detail.clone().unwrap_or_default()).trim().to_string();
                    let status = node.status;
                    self.push(label, status, ts);
                }
            }
        }
    }

    fn codex_item(&mut self, it: &Json, start: i64, end: i64) {
        let ty = str_of(it, "type").unwrap_or_default();
        let content_text = |sep: &str| match it.get("content") {
            Some(Json::Array(a)) => a.iter().map(|c| text_of(c.get("text").unwrap_or(&Json::Null))).collect::<Vec<_>>().join(sep),
            Some(Json::String(s)) => s.clone(),
            Some(Json::Null) | None => String::new(),
            Some(other) => other.to_string(),
        };
        if ty == "Reasoning" {
            return;
        }
        if ty == "UserMessage" {
            let text = clean_prompt(&content_text("\n"));
            if text.is_empty() {
                return;
            }
            let fresh = match self.f.session.turns.last() {
                None => true,
                Some(t) => t.done || (!t.prompt.is_empty() && t.nodes.len() > 1),
            };
            let ti = if fresh { self.new_turn(start, &text) } else { self.f.session.turns.len() - 1 };
            let t = &mut self.f.session.turns[ti];
            t.prompt = text.clone();
            if let Some(pn) = t.nodes.first_mut() {
                pn.label = clip(&text, 90);
                pn.detail = Some(head(&text, 2000));
            }
            if self.f.session.title.is_empty() {
                self.f.session.title = clip(&text, 70);
            }
            self.push(clip(&text, 80), "prompt", start);
            return;
        }
        let ti = self.last_or_cur(start);
        if ty == "AgentMessage" {
            let text = content_text("\n");
            if !text.trim().is_empty() {
                self.set_reply(ti, &text, end);
            }
            return;
        }
        self.f.item_counter += 1;
        // the step of the call this item belongs to (parallel commands share a column)
        let step = self.f.open_calls.values().last().map(|o| o.step).unwrap_or(self.f.step);
        let failed_status = || str_of(it, "status") == Some("failed") || truthy(it.get("error"));
        let (label, detail, status) = match ty {
            "CommandExecution" => {
                let pc = it.get("parsed_cmd").and_then(|a| a.get(0));
                let pct = pc.and_then(|p| str_of(p, "type")).unwrap_or_default();
                let label = if !pct.is_empty() && pct != "unknown" { format!("shell · {pct}") } else { "shell".into() };
                let cmd = pc.and_then(|p| get(p, "cmd")).cloned().unwrap_or_else(|| match it.get("command") {
                    Some(Json::Array(a)) => a.last().cloned().unwrap_or(Json::Null),
                    Some(c) => c.clone(),
                    None => Json::Null,
                });
                let code = it.get("exit_code").and_then(|c| c.as_i64().or_else(|| c.as_str().and_then(|s| s.parse().ok()))).unwrap_or(0);
                let st = if code != 0 || str_of(it, "status") == Some("failed") { "fail" } else { "ok" };
                (label, clipv(&cmd, 160), st)
            }
            "Extension" => {
                let label = str_of(it, "kind").unwrap_or("extension").to_string();
                let q = get(it, "query").or_else(|| it.pointer("/action/query").filter(|x| !x.is_null())).cloned().unwrap_or(Json::String(String::new()));
                (label, clipv(&q, 160), "ok")
            }
            "FileChange" | "PatchApply" => {
                let ch = get(it, "changes").or_else(|| get(it, "files"));
                let detail = match ch {
                    Some(Json::Array(a)) => a.iter().map(|c| get(c, "path").map(text_of).unwrap_or_else(|| text_of(c))).collect::<Vec<_>>().join(", "),
                    Some(Json::Object(o)) => o.keys().cloned().collect::<Vec<_>>().join(", "),
                    _ => String::new(),
                };
                ("edit".to_string(), clip(&detail, 160), if str_of(it, "status") == Some("failed") { "fail" } else { "ok" })
            }
            "McpToolCall" => {
                let label = format!("{} · {}", str_of(it, "server").unwrap_or("mcp"), str_of(it, "tool").unwrap_or_default());
                let args = get(it, "arguments").cloned().unwrap_or(Json::String(String::new()));
                (label, clipv(&args, 160), if failed_status() { "fail" } else { "ok" })
            }
            _ => {
                let d = get(it, "query").or_else(|| get(it, "command")).or_else(|| get(it, "path")).cloned().unwrap_or(Json::String(String::new()));
                (ty.to_string(), clipv(&d, 160), if failed_status() { "fail" } else { "ok" })
            }
        };
        let result = clipv(get(it, "aggregated_output").or_else(|| get(it, "error")).unwrap_or(&Json::String(String::new())), 600);
        let node = WfNode {
            id: str_of(it, "id").map(str::to_string).unwrap_or_else(|| format!("item:{}", self.f.item_counter)),
            kind: "tool",
            label,
            detail: Some(detail),
            result: (!result.is_empty()).then_some(result),
            status,
            start,
            end: Some(end),
            step,
            sidechain: None,
        };
        self.add_tool(ti, node, end);
    }
}

impl Wf {
    /// Read whatever was appended to `file` since last time. Returns true when the session changed.
    fn read(&mut self, account: &Account, file: &Path) -> bool {
        let Ok(size) = fs::metadata(file).map(|m| m.len()) else { return false };
        let mut changed = false;
        loop {
            let (more, at) = self.read_piece(account, file, size);
            changed |= more;
            if at.is_none_or(|at| at >= size) {
                return changed;
            }
        }
    }

    /// One piece of `file`: whether the session changed, and how far it got (None when nothing was read).
    fn read_piece(&mut self, account: &Account, file: &Path, size: u64) -> (bool, Option<u64>) {
        let key = file.to_string_lossy().into_owned();
        if self.files.get(&key).is_some_and(|f| size < f.offset) {
            // file was rewritten: start over
            self.files.shift_remove(&key);
        }
        let f = self.state(account, file);
        if size == f.offset {
            return (false, None);
        }
        let mut buf = vec![];
        let ok = fs::File::open(file).and_then(|mut h| {
            h.seek(SeekFrom::Start(f.offset))?;
            h.take((size - f.offset).min(PIECE)).read_to_end(&mut buf)
        });
        if ok.is_err() || buf.is_empty() {
            return (false, None);
        }
        let at = f.offset + buf.len() as u64;
        (self.feed(&key, &buf), Some(at))
    }

    fn state(&mut self, account: &Account, file: &Path) -> &mut FileState {
        let key = file.to_string_lossy().into_owned();
        self.files.entry(key.clone()).or_insert_with(|| FileState {
            account_id: account.id.clone(),
            claude: is_claude_like(account),
            offset: 0,
            partial: vec![],
            pending: HashSet::new(),
            step_key: String::new(),
            step: 0,
            seen_usage: HashSet::new(),
            tokens_by_day: HashMap::new(),
            open_calls: IndexMap::new(),
            item_counter: 0,
            session: WfSession {
                key: key.clone(),
                session_id: file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
                account_id: account.id.clone(),
                agent: account.agent.clone(),
                cwd: String::new(),
                title: String::new(),
                start: 0,
                updated: 0,
                turns: vec![],
                tokens: 0,
            },
        })
    }

    /// Take in the next bytes of a log that `read_piece` or `read_once` has opened.
    fn feed(&mut self, key: &str, buf: &[u8]) -> bool {
        let Some(f) = self.files.get_mut(key) else { return false };
        f.offset += buf.len() as u64;
        let mut data = std::mem::take(&mut f.partial);
        data.extend_from_slice(buf);
        let cut = data.iter().rposition(|&b| b == b'\n').map(|i| i + 1).unwrap_or(0);
        f.partial = data.split_off(cut);
        let claude = f.claude;
        let mut ctx = Ctx { key, f, activity: &mut self.activity };
        for line in data.split(|&b| b == b'\n') {
            let line = String::from_utf8_lossy(line);
            if line.trim().is_empty() {
                continue;
            }
            let Ok(d) = serde_json::from_str::<Json>(&line) else { continue };
            if claude {
                ctx.claude_line(&d);
            } else {
                ctx.codex_line(&d);
            }
        }
        let s = &mut ctx.f.session;
        if s.turns.len() > MAX_TURNS {
            s.turns.drain(..s.turns.len() - MAX_TURNS);
        }
        !(s.turns.is_empty() && s.title.is_empty())
    }

    fn summaries(&self) -> Vec<WfSessionSummary> {
        let mut out = vec![];
        for f in self.files.values() {
            let s = &f.session;
            let Some(last) = s.turns.last() else { continue };
            let (mut ok, mut fail, mut running) = (0, 0, 0);
            for n in s.turns.iter().flat_map(|t| t.nodes.iter()).filter(|n| n.kind == "tool") {
                match n.status {
                    "ok" => ok += 1,
                    "fail" => fail += 1,
                    _ => running += 1,
                }
            }
            let tools: Vec<&WfNode> = last.nodes.iter().filter(|n| n.kind == "tool").collect();
            let recent = tools[tools.len().saturating_sub(10)..].iter().map(|n| Recent { label: n.label.clone(), status: n.status }).collect();
            out.push(WfSessionSummary {
                key: s.key.clone(),
                session_id: s.session_id.clone(),
                account_id: s.account_id.clone(),
                agent: s.agent.clone(),
                cwd: s.cwd.clone(),
                title: if s.title.is_empty() { "(untitled)".into() } else { s.title.clone() },
                start: s.start,
                updated: s.updated,
                ok,
                fail,
                running,
                tokens: s.tokens,
                recent,
                last_prompt: clip(&last.prompt, 120),
                turn_done: last.done,
            });
        }
        out.sort_by_key(|s| std::cmp::Reverse(s.updated));
        out
    }
}

/// One log from start to end, for sessions the watcher doesn't follow.
pub fn read_once(account: &Account, file: &Path) -> Option<WfSession> {
    let mut wf = Wf { files: IndexMap::new(), activity: vec![] };
    if is_packed(file) {
        let key = file.to_string_lossy().into_owned();
        wf.state(account, file);
        let mut r = zstd::Decoder::new(fs::File::open(file).ok()?).ok()?;
        loop {
            let mut buf = vec![];
            // a damaged file still shows what could be read
            let ok = (&mut r).take(PIECE).read_to_end(&mut buf);
            wf.feed(&key, &buf);
            if ok.is_err() || buf.is_empty() {
                break;
            }
        }
    } else {
        wf.read(account, file);
    }
    wf.files.into_values().next().map(|f| f.session).filter(|s| !s.turns.is_empty())
}

/* ---------- the running watcher ---------- */

enum Msg {
    Touch(String, PathBuf),
    Scan(String),
}

pub type Emit = Box<dyn Fn(Vec<String>, Vec<WfSessionSummary>, Vec<ActivityEvent>) + Send>;

pub struct Watcher {
    wf: Arc<Mutex<Wf>>,
    accounts: Arc<Mutex<Vec<Account>>>,
    fs_watchers: Mutex<Vec<notify::RecommendedWatcher>>,
    tx: Sender<Msg>,
}

fn is_log(p: &Path) -> bool {
    p.extension().is_some_and(|e| e == "jsonl") && !p.components().any(|c| c.as_os_str().eq_ignore_ascii_case("subagents"))
}

/// Codex compresses the logs of older sessions.
pub fn is_packed(p: &Path) -> bool {
    p.to_string_lossy().ends_with(".jsonl.zst")
}

/// Logs below `dir` modified since `cutoff` (fs events can be missed).
pub fn scan(dir: &Path, depth: u32, cutoff: i64, out: &mut Vec<PathBuf>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(ft) = e.file_type() else { continue };
        let name = e.file_name();
        if ft.is_dir() {
            if depth < 4 && name != "subagents" && name != "tool-results" {
                scan(&p, depth + 1, cutoff, out);
            }
        } else if p.extension().is_some_and(|x| x == "jsonl") || is_packed(&p) {
            let mtime = e.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
            if mtime >= cutoff {
                out.push(p);
            }
        }
    }
}

impl Watcher {
    pub fn start(emit: Emit) -> Arc<Watcher> {
        let (tx, rx) = channel::<Msg>();
        let w = Arc::new(Watcher { wf: Arc::new(Mutex::new(Wf { files: IndexMap::new(), activity: vec![] })), accounts: Default::default(), fs_watchers: Mutex::new(vec![]), tx });
        let wf = Arc::clone(&w.wf);
        let accounts = Arc::clone(&w.accounts);
        std::thread::spawn(move || {
            let mut dirty: Vec<String> = vec![];
            let mut dirty_since = Instant::now();
            let mut last_poll = Instant::now();
            let mut polls = 0u32;
            let account = |id: &str| accounts.lock().unwrap().iter().find(|a| a.id == id).cloned();
            loop {
                let msg = rx.recv_timeout(Duration::from_millis(100));
                let mut touched: Vec<(Account, PathBuf)> = vec![];
                match msg {
                    Ok(Msg::Touch(id, p)) => touched.extend(account(&id).map(|a| (a, p))),
                    Ok(Msg::Scan(id)) => {
                        if let Some(a) = account(&id) {
                            let mut found = vec![];
                            if let Some(d) = logs_dir(&a) {
                                scan(&d, 0, now_ms() - WINDOW_MS, &mut found);
                            }
                            touched.extend(found.into_iter().map(|p| (a.clone(), p)));
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
                // cheap: re-stat the files we know every 2 s; full rescan every 30 s
                if last_poll.elapsed() >= Duration::from_secs(2) {
                    last_poll = Instant::now();
                    polls += 1;
                    let known: Vec<(String, String, u64)> = wf.lock().unwrap().files.iter().map(|(k, f)| (k.clone(), f.account_id.clone(), f.offset)).collect();
                    for (k, id, off) in known {
                        if fs::metadata(&k).map(|m| m.len() != off).unwrap_or(false) {
                            touched.extend(account(&id).map(|a| (a, PathBuf::from(&k))));
                        }
                    }
                    if polls.is_multiple_of(15) {
                        let accs = accounts.lock().unwrap().clone();
                        for a in accs {
                            let mut found = vec![];
                            if let Some(d) = logs_dir(&a) {
                                scan(&d, 0, now_ms() - WINDOW_MS, &mut found);
                            }
                            touched.extend(found.into_iter().map(|p| (a.clone(), p)));
                        }
                    }
                }
                if !touched.is_empty() {
                    let mut g = wf.lock().unwrap();
                    for (a, p) in touched {
                        if g.read(&a, &p) {
                            let k = p.to_string_lossy().into_owned();
                            if dirty.is_empty() {
                                dirty_since = Instant::now();
                            }
                            if !dirty.contains(&k) {
                                dirty.push(k);
                            }
                        }
                    }
                }
                if !dirty.is_empty() && dirty_since.elapsed() >= Duration::from_millis(150) {
                    let changed = std::mem::take(&mut dirty);
                    let (sums, act) = {
                        let g = wf.lock().unwrap();
                        (g.summaries(), latest(&g.activity))
                    };
                    emit(changed, sums, act);
                }
            }
        });
        w
    }

    pub fn set_accounts(&self, accs: &[Account]) {
        let mut ws = self.fs_watchers.lock().unwrap();
        ws.clear(); // drops the old watches (releases the folder handles)
        let keep: HashSet<&str> = accs.iter().map(|a| a.id.as_str()).collect();
        self.wf.lock().unwrap().files.retain(|_, f| keep.contains(f.account_id.as_str()));
        let accs: Vec<Account> = accs.iter().filter(|a| logs_dir(a).is_some()).cloned().collect();
        *self.accounts.lock().unwrap() = accs.clone();
        for a in accs {
            let dir = logs_dir(&a).unwrap();
            let _ = fs::create_dir_all(&dir);
            let tx = self.tx.clone();
            let id = a.id.clone();
            let w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
                if let Ok(ev) = res {
                    for p in ev.paths.into_iter().filter(|p| is_log(p)) {
                        let _ = tx.send(Msg::Touch(id.clone(), p));
                    }
                }
            });
            if let Ok(mut w) = w {
                if w.watch(&dir, RecursiveMode::Recursive).is_ok() {
                    ws.push(w);
                }
            }
            let _ = self.tx.send(Msg::Scan(a.id.clone()));
        }
    }

    pub fn stop(&self) {
        self.fs_watchers.lock().unwrap().clear();
    }

    pub fn summaries(&self) -> Vec<WfSessionSummary> {
        self.wf.lock().unwrap().summaries()
    }

    pub fn session(&self, key: &str) -> Option<WfSession> {
        self.wf.lock().unwrap().files.get(key).map(|f| f.session.clone())
    }

    pub fn activity_log(&self) -> Vec<ActivityEvent> {
        latest(&self.wf.lock().unwrap().activity)
    }

    pub fn usage_today(&self, account_id: &str) -> (u32, i64) {
        let g = self.wf.lock().unwrap();
        let today = day_of(now_ms());
        let (mut sessions, mut tokens) = (0, 0);
        for f in g.files.values().filter(|f| f.account_id == account_id) {
            tokens += f.tokens_by_day.get(&today).copied().unwrap_or(0);
            if f.session.updated != 0 && day_of(f.session.updated) == today && !f.session.turns.is_empty() {
                sessions += 1;
            }
        }
        (sessions, tokens)
    }
}

/// An open turn that has logged nothing for this long counts as abandoned: interrupting the CLI
/// or running one of its own commands (/model) also leaves a turn open.
const QUIET_MS: i64 = 10 * 60_000;

/// Sessions in this account and folder that were active since `started_at`.
fn in_tab<'a>(sums: &'a [WfSessionSummary], account_id: &'a str, cwd: &str, started_at: i64) -> impl Iterator<Item = &'a WfSessionSummary> {
    let norm = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    let cwd = norm(cwd);
    sums.iter().filter(move |s| s.account_id == account_id && s.updated >= started_at - 3000 && norm(&s.cwd) == cwd)
}

/// Is an agent in the middle of something in this account and folder, since `started_at`?
/// Tabs that share both can't be told apart, so work in one counts for all of them.
pub fn working(sums: &[WfSessionSummary], account_id: &str, cwd: &str, started_at: i64, now: i64) -> bool {
    in_tab(sums, account_id, cwd, started_at).any(|s| s.running > 0 || (!s.turn_done && now - s.updated < QUIET_MS))
}

/// The session that just ended its turn in this tab, if one did (and didn't merely go quiet).
pub fn finished<'a>(sums: &'a [WfSessionSummary], account_id: &'a str, cwd: &str, started_at: i64, now: i64) -> Option<&'a WfSessionSummary> {
    in_tab(sums, account_id, cwd, started_at).filter(|s| s.turn_done && s.running == 0 && now - s.updated < 60_000).max_by_key(|s| s.updated)
}

/// The newest events, oldest first. Logs are read one after another, so they don't come in order.
fn latest(all: &[ActivityEvent]) -> Vec<ActivityEvent> {
    let mut v = all.to_vec();
    v.sort_by_key(|e| e.ts);
    v.split_off(v.len().saturating_sub(150))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn acc(agent: &str) -> Account {
        Account { id: "a1".into(), name: "A".into(), agent: agent.into(), config_dir: Some("x".into()), ..Default::default() }
    }

    #[test]
    fn claude_log_becomes_turns() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("s1.jsonl");
        let lines = [
            json!({ "type": "user", "timestamp": "2026-12-04T01:00:00Z", "cwd": "C:\\p", "sessionId": "s1", "message": { "content": "<system-reminder>x</system-reminder>Fix the bug" } }),
            json!({ "type": "assistant", "timestamp": "2026-12-04T01:00:01Z", "message": { "id": "m1", "usage": { "input_tokens": 10, "output_tokens": 5 }, "content": [
                { "type": "tool_use", "id": "t1", "name": "Read", "input": { "file_path": "a.rs" } },
                { "type": "tool_use", "id": "t2", "name": "mcp__github__get_issue", "input": { "query": "q" } } ] } }),
            json!({ "type": "user", "timestamp": "2026-12-04T01:00:02Z", "message": { "content": [
                { "type": "tool_result", "tool_use_id": "t1", "content": "ok" },
                { "type": "tool_result", "tool_use_id": "t2", "is_error": true, "content": [{ "type": "text", "text": "boom" }] } ] } }),
            json!({ "type": "assistant", "timestamp": "2026-12-04T01:00:03Z", "message": { "id": "m2", "stop_reason": "end_turn", "content": [{ "type": "text", "text": "Done." }] } }),
        ];
        let text: String = lines.iter().map(|l| l.to_string() + "\n").collect();
        // the last line arrives in two writes
        let (a, b) = text.split_at(text.len() - 10);
        fs::write(&file, a).unwrap();
        let mut wf = Wf { files: IndexMap::new(), activity: vec![] };
        assert!(wf.read(&acc("claude"), &file));
        fs::write(&file, text.as_bytes()).unwrap();
        let _ = b;
        wf.read(&acc("claude"), &file);
        let s = &wf.files.values().next().unwrap().session;
        assert_eq!(s.cwd, "C:\\p");
        assert_eq!(s.title, "Fix the bug");
        assert_eq!(s.tokens, 15);
        let t = &s.turns[0];
        assert!(t.done);
        let kinds: Vec<_> = t.nodes.iter().map(|n| (n.kind, n.label.as_str(), n.status)).collect();
        assert_eq!(kinds, [("prompt", "Fix the bug", "ok"), ("tool", "Read", "ok"), ("tool", "github · get_issue", "fail"), ("reply", "Done.", "ok")]);
        assert_eq!(t.nodes[1].step, t.nodes[2].step);
        let sum = &wf.summaries()[0];
        assert_eq!((sum.ok, sum.fail, sum.running), (1, 1, 0));
    }

    #[test]
    fn working_means_an_open_turn_in_that_tab() {
        let min = 60_000;
        let now = 1_000 * min;
        let sum = |running: u32, turn_done: bool, updated: i64| WfSessionSummary {
            key: "k".into(), session_id: "s".into(), account_id: "a1".into(), agent: "claude".into(), cwd: "C:\\Work\\App".into(), title: String::new(),
            start: 0, updated, ok: 0, fail: 0, running, tokens: 0, recent: vec![], last_prompt: String::new(), turn_done,
        };
        let started = now - 60 * min;
        let busy = |s: WfSessionSummary| working(&[s], "a1", "c:/work/app/", started, now);
        assert!(busy(sum(1, false, now - 40 * min)), "a long tool call logs nothing until it ends");
        assert!(busy(sum(0, false, now - min)), "thinking");
        assert!(!busy(sum(0, false, now - 11 * min)), "left open, long quiet");
        assert!(!busy(sum(0, true, now)), "turn finished");
        assert!(!busy(sum(1, false, started - min)), "from before the tab started");
        assert!(!working(&[sum(1, false, now)], "a2", "C:\\Work\\App", started, now), "other account");
        assert!(!working(&[sum(1, false, now)], "a1", "C:\\Work", started, now), "other folder");
    }

    #[test]
    fn finished_means_the_turn_ended_just_now() {
        let now = 10_000_000;
        let sum = |id: &str, turn_done: bool, updated: i64| WfSessionSummary {
            key: id.into(), session_id: id.into(), account_id: "a1".into(), agent: "claude".into(), cwd: "/w".into(), title: String::new(),
            start: 0, updated, ok: 0, fail: 0, running: 0, tokens: 0, recent: vec![], last_prompt: String::new(), turn_done,
        };
        let id = |s: &[WfSessionSummary]| finished(s, "a1", "/w/", now - 100_000, now).map(|s| s.key.clone());
        assert_eq!(id(&[sum("old", true, now - 90_000), sum("new", true, now - 1000)]).as_deref(), Some("new"));
        assert_eq!(id(&[sum("quiet", false, now - 1000)]), None);
        assert_eq!(id(&[sum("earlier", true, now - 90_000)]), None);
    }

    /// Bigger than one piece, with a line that crosses the edge.
    #[test]
    fn long_logs_are_read_in_pieces() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("big.jsonl");
        let big = "x".repeat(3 << 20);
        let text: String = (0..4)
            .map(|i| json!({ "type": "user", "timestamp": format!("2026-12-04T01:00:0{i}Z"), "message": { "content": format!("prompt {i} {big}") } }).to_string() + "\n")
            .collect();
        assert!(text.len() as u64 > PIECE);
        fs::write(&file, text).unwrap();
        let s = read_once(&acc("claude"), &file).unwrap();
        assert_eq!(s.turns.iter().map(|t| &t.prompt[..8]).collect::<Vec<_>>(), ["prompt 0", "prompt 1", "prompt 2", "prompt 3"]);
    }

    #[test]
    fn long_text_is_marked_as_cut() {
        assert_eq!(head("a\nb", 3), "a\nb");
        assert_eq!(head("a\nbé", 3), "a\nb…");
    }

    #[test]
    fn codex_log_becomes_turns() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("rollout-1.jsonl");
        let lines = [
            json!({ "type": "session_meta", "timestamp": "2026-12-04T01:00:00Z", "payload": { "id": "c1", "cwd": "C:\\q" } }),
            json!({ "type": "event_msg", "timestamp": "2026-12-04T01:00:01Z", "payload": { "type": "task_started" } }),
            json!({ "type": "event_msg", "timestamp": "2026-12-04T01:00:01Z", "payload": { "type": "item_completed", "item": { "type": "UserMessage", "content": [{ "text": "list files" }] } } }),
            json!({ "type": "response_item", "timestamp": "2026-12-04T01:00:02Z", "payload": { "type": "function_call", "call_id": "k1", "name": "shell", "arguments": "{\"command\":[\"ls\"]}" } }),
            json!({ "type": "response_item", "timestamp": "2026-12-04T01:00:03Z", "payload": { "type": "function_call_output", "call_id": "k1", "output": "Process exited with code 1" } }),
            json!({ "type": "event_msg", "timestamp": "2026-12-04T01:00:04Z", "payload": { "type": "token_count", "info": { "last_token_usage": { "total_tokens": 42 } } } }),
            json!({ "type": "event_msg", "timestamp": "2026-12-04T01:00:05Z", "payload": { "type": "task_complete" } }),
        ];
        fs::write(&file, lines.iter().map(|l| l.to_string() + "\n").collect::<String>()).unwrap();
        let mut wf = Wf { files: IndexMap::new(), activity: vec![] };
        assert!(wf.read(&acc("codex"), &file));
        let s = &wf.files.values().next().unwrap().session;
        assert_eq!((s.session_id.as_str(), s.cwd.as_str(), s.tokens), ("c1", "C:\\q", 42));
        assert_eq!(s.turns.len(), 1);
        let t = &s.turns[0];
        assert_eq!(t.prompt, "list files");
        assert!(t.done);
        assert_eq!(t.nodes[1].status, "fail");
        assert_eq!(t.nodes[1].label, "shell");
    }
}
