//! Just enough TOML for Codex `[mcp_servers.*]` tables: read them, and write a
//! managed block without ever duplicating a table the user already has.

use crate::types::{Json, JsonMap};
use regex::Regex;
use std::collections::HashSet;
use std::sync::LazyLock;

pub const BLOCK_START: &str = "# >>> euphoria managed mcp (edit in Euphoria, not here) >>>";
pub const BLOCK_END: &str = "# <<< euphoria managed mcp <<<";

struct Parser {
    c: Vec<char>,
    i: usize,
}

impl Parser {
    fn at(&self, k: usize) -> Option<char> {
        self.c.get(k).copied()
    }
    fn starts(&self, s: &str) -> bool {
        s.chars().enumerate().all(|(k, ch)| self.at(self.i + k) == Some(ch))
    }
    fn find(&self, s: &str, from: usize) -> Option<usize> {
        let pat: Vec<char> = s.chars().collect();
        (from..self.c.len()).find(|&k| self.c[k..].starts_with(&pat))
    }
    fn slice(&self, a: usize, b: usize) -> String {
        self.c[a.min(self.c.len())..b.min(self.c.len())].iter().collect()
    }
    fn ws(&mut self) {
        while self.at(self.i).is_some_and(char::is_whitespace) {
            self.i += 1;
        }
        // skip comments inside multi-line arrays
        if self.at(self.i) == Some('#') {
            while self.at(self.i).is_some_and(|c| c != '\n') {
                self.i += 1;
            }
            self.ws();
        }
    }
    fn multiline(&mut self, q: &str) -> Json {
        let end = self.find(q, self.i + 3).unwrap_or(self.c.len());
        let s = self.slice(self.i + 3, end);
        self.i = end + 3;
        let s = s.strip_prefix("\r\n").or_else(|| s.strip_prefix('\n')).unwrap_or(&s).to_string();
        Json::String(s)
    }
    fn val(&mut self) -> Json {
        self.ws();
        match self.at(self.i) {
            Some('"') => {
                if self.starts("\"\"\"") {
                    return self.multiline("\"\"\"");
                }
                self.i += 1;
                let mut out = String::new();
                while let Some(ch) = self.at(self.i).filter(|&c| c != '"') {
                    if ch == '\\' {
                        let n = self.at(self.i + 1).unwrap_or('\\');
                        if n == 'u' || n == 'U' {
                            let len = if n == 'u' { 4 } else { 8 };
                            let hex = self.slice(self.i + 2, self.i + 2 + len);
                            if let Some(c) = u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                                out.push(c);
                            }
                            self.i += 2 + len;
                            continue;
                        }
                        out.push(match n {
                            'n' => '\n',
                            't' => '\t',
                            'r' => '\r',
                            'b' => '\u{8}',
                            'f' => '\u{c}',
                            other => other,
                        });
                        self.i += 2;
                        continue;
                    }
                    out.push(ch);
                    self.i += 1;
                }
                self.i += 1;
                Json::String(out)
            }
            Some('\'') => {
                if self.starts("'''") {
                    return self.multiline("'''");
                }
                let end = self.find("'", self.i + 1).unwrap_or(self.c.len());
                let s = self.slice(self.i + 1, end);
                self.i = end + 1;
                Json::String(s)
            }
            Some('[') => {
                self.i += 1;
                let mut arr = vec![];
                self.ws();
                while self.i < self.c.len() && self.at(self.i) != Some(']') {
                    arr.push(self.val());
                    self.ws();
                    if self.at(self.i) == Some(',') {
                        self.i += 1;
                    }
                    self.ws();
                }
                self.i += 1;
                Json::Array(arr)
            }
            Some('{') => {
                self.i += 1;
                let mut obj = JsonMap::new();
                self.ws();
                while self.i < self.c.len() && self.at(self.i) != Some('}') {
                    let k = self.key();
                    self.ws();
                    self.i += 1; // =
                    let v = self.val();
                    obj.insert(k, v);
                    self.ws();
                    if self.at(self.i) == Some(',') {
                        self.i += 1;
                    }
                    self.ws();
                }
                self.i += 1;
                Json::Object(obj)
            }
            _ => {
                let start = self.i;
                while self.at(self.i).is_some_and(|c| !(c == ',' || c == ']' || c == '}' || c == '#' || c.is_whitespace())) {
                    self.i += 1;
                }
                let tok = self.slice(start, self.i);
                match tok.as_str() {
                    "true" => Json::Bool(true),
                    "false" => Json::Bool(false),
                    _ => number(&tok.replace('_', "")).unwrap_or(Json::String(tok)),
                }
            }
        }
    }
    fn key(&mut self) -> String {
        self.ws();
        if matches!(self.at(self.i), Some('"') | Some('\'')) {
            return match self.val() {
                Json::String(s) => s,
                v => v.to_string(),
            };
        }
        let start = self.i;
        while self.at(self.i).is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            self.i += 1;
        }
        self.slice(start, self.i)
    }
}

fn number(tok: &str) -> Option<Json> {
    if tok.is_empty() {
        return None;
    }
    if let Ok(n) = tok.parse::<i64>() {
        return Some(Json::from(n));
    }
    let f: f64 = tok.parse().ok().filter(|f: &f64| f.is_finite())?;
    serde_json::Number::from_f64(f).map(Json::Number)
}

fn parse_value(src: &str) -> Json {
    Parser { c: src.chars().collect(), i: 0 }.val()
}

fn split_header(h: &str) -> Vec<String> {
    let mut parts = vec![];
    let mut cur = String::new();
    let mut q: Option<char> = None;
    for ch in h.chars() {
        if let Some(qc) = q {
            if ch == qc {
                q = None;
            } else {
                cur.push(ch);
            }
        } else if ch == '"' || ch == '\'' {
            q = Some(ch);
        } else if ch == '.' {
            parts.push(cur.trim().to_string());
            cur.clear();
        } else {
            cur.push(ch);
        }
    }
    parts.push(cur.trim().to_string());
    parts
}

fn bracket_depth(s: &str) -> i32 {
    let c: Vec<char> = s.chars().collect();
    let (mut d, mut q, mut comment) = (0, None::<char>, false);
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if comment {
            if ch == '\n' {
                comment = false;
            }
        } else if let Some(qc) = q {
            if ch == '\\' && qc == '"' {
                i += 1;
            } else if ch == qc {
                q = None;
            }
        } else if ch == '"' || ch == '\'' {
            q = Some(ch);
        } else if ch == '#' {
            comment = true;
        } else if ch == '[' || ch == '{' {
            d += 1;
        } else if ch == ']' || ch == '}' {
            d -= 1;
        }
        i += 1;
    }
    d
}

fn split_lines(text: &str) -> Vec<&str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect()
}

/// Parse every [mcp_servers.<name>] (and its sub-tables) in a config.toml.
pub fn read_mcp_servers(text: &str, skip_managed: bool) -> JsonMap {
    static HEADER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\[([^\[\]]+)\]\s*(#.*)?$").unwrap());
    let mut out = JsonMap::new();
    let lines = split_lines(text);
    let mut table: Option<Vec<String>> = None;
    let mut in_managed = false;
    let mut li = 0;
    while li < lines.len() {
        let line = lines[li];
        let t = line.trim();
        li += 1;
        if t == BLOCK_START {
            in_managed = true;
        }
        if t == BLOCK_END {
            in_managed = false;
            continue;
        }
        if skip_managed && in_managed {
            table = None;
            continue;
        }
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if let Some(h) = HEADER.captures(t) {
            let parts = split_header(&h[1]);
            table = (parts[0] == "mcp_servers" && parts.len() >= 2).then_some(parts);
            if let Some(tb) = &table {
                out.entry(tb[1].clone()).or_insert_with(|| Json::Object(JsonMap::new()));
            }
            continue;
        }
        if t.starts_with("[[") {
            table = None;
            continue;
        }
        let Some(tb) = &table else { continue };
        let Some(eq) = line.find('=') else { continue };
        let k = line[..eq].trim();
        let k = k.trim_start_matches(['"', '\'']).trim_end_matches(['"', '\'']).to_string();
        let mut rhs = line[eq + 1..].to_string();
        while bracket_depth(&rhs) > 0 && li < lines.len() {
            rhs.push('\n');
            rhs.push_str(lines[li]);
            li += 1;
        }
        let v = parse_value(rhs.trim());
        let mut target = out.get_mut(&tb[1]).unwrap();
        for sub in &tb[2..] {
            let obj = target.as_object_mut().unwrap();
            target = obj.entry(sub.clone()).or_insert_with(|| Json::Object(JsonMap::new()));
            if !target.is_object() {
                *target = Json::Object(JsonMap::new());
            }
        }
        if let Some(obj) = target.as_object_mut() {
            obj.insert(k, v);
        }
    }
    out
}

/// Names of [mcp_servers.X] tables defined OUTSIDE the managed block.
pub fn user_mcp_names(text: &str) -> HashSet<String> {
    read_mcp_servers(text, true).keys().cloned().collect()
}

fn toml_string(s: &str) -> String {
    serde_json::to_string(s).unwrap() // JSON escapes are valid TOML basic-string escapes
}

fn toml_key(k: &str) -> String {
    if !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        k.to_string()
    } else {
        toml_string(k)
    }
}

fn toml_value(v: &Json) -> Option<String> {
    match v {
        Json::String(s) => Some(toml_string(s)),
        Json::Number(n) => Some(n.to_string()),
        Json::Bool(b) => Some(b.to_string()),
        Json::Array(a) => Some(format!("[{}]", a.iter().filter_map(toml_value).collect::<Vec<_>>().join(", "))),
        Json::Object(o) => {
            let parts: Vec<String> = o.iter().filter_map(|(k, x)| toml_value(x).map(|tv| format!("{} = {tv}", toml_key(k)))).collect();
            Some(format!("{{ {} }}", parts.join(", ")))
        }
        Json::Null => None,
    }
}

fn non_empty(v: Option<&Json>) -> bool {
    match v {
        Some(Json::Array(a)) => !a.is_empty(),
        Some(Json::Object(o)) => !o.is_empty(),
        Some(Json::Null) | None => false,
        Some(_) => true,
    }
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) => false,
        Some(Json::String(s)) => !s.is_empty(),
        Some(Json::Bool(b)) => *b,
        _ => true,
    }
}

/// Convert a Claude-style MCP config to Codex fields. None when Codex can't run it.
pub fn claude_to_codex(cfg: &Json) -> Option<Json> {
    let ty = match cfg.get("type") {
        Some(Json::String(t)) => t.clone(),
        _ => if truthy(cfg.get("url")) { "http" } else { "stdio" }.to_string(),
    };
    let mut out = JsonMap::new();
    if ty == "stdio" || truthy(cfg.get("command")) {
        if !truthy(cfg.get("command")) {
            return None;
        }
        out.insert("command".into(), cfg["command"].clone());
        if matches!(cfg.get("args"), Some(Json::Array(a)) if !a.is_empty()) {
            out.insert("args".into(), cfg["args"].clone());
        }
        if non_empty(cfg.get("env")) {
            out.insert("env".into(), cfg["env"].clone());
        }
        return Some(Json::Object(out));
    }
    if ty == "http" || ty == "streamable-http" {
        if !truthy(cfg.get("url")) {
            return None;
        }
        out.insert("url".into(), cfg["url"].clone());
        if non_empty(cfg.get("headers")) {
            out.insert("http_headers".into(), cfg["headers"].clone());
        }
        return Some(Json::Object(out));
    }
    None // sse and others: not supported by Codex
}

pub fn render_block(servers: &JsonMap) -> String {
    let mut names: Vec<&String> = servers.keys().collect();
    names.sort();
    if names.is_empty() {
        return String::new();
    }
    let mut lines = vec![BLOCK_START.to_string()];
    for n in names {
        lines.push(format!("[mcp_servers.{}]", toml_key(n)));
        if let Some(o) = servers[n].as_object() {
            for (k, v) in o {
                if let Some(tv) = toml_value(v) {
                    lines.push(format!("{} = {tv}", toml_key(k)));
                }
            }
        }
        lines.push(String::new());
    }
    lines.push(BLOCK_END.to_string());
    lines.join("\n")
}

fn trim_end_newlines(s: &str) -> &str {
    s.trim_end_matches(['\r', '\n'])
}

/// Replace (or append / remove) the managed block, leaving everything else byte-identical.
pub fn replace_block(text: &str, block: &str) -> String {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let b = block.replace('\n', eol);
    let s = text.find(BLOCK_START);
    let e = text.find(BLOCK_END);
    if let (Some(s), Some(e)) = (s, e) {
        if e > s {
            let before = &text[..s];
            let after = &text[e + BLOCK_END.len()..];
            if b.is_empty() {
                let mut before = trim_end_newlines(before).to_string();
                if before.len() != text[..s].len() {
                    before.push_str(eol);
                }
                let after = after.trim_start_matches(['\r', '\n']);
                return before + after;
            }
            return format!("{before}{b}{after}");
        }
    }
    if b.is_empty() {
        return text.to_string();
    }
    let double = format!("{eol}{eol}");
    let sep = if text.is_empty() || text.ends_with(&double) {
        ""
    } else if text.ends_with(eol) {
        eol
    } else {
        &double
    };
    format!("{text}{sep}{b}{eol}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CFG: &str = r#"model = "x"

[mcp_servers.blender]
command = "uvx"
args = ["blender-mcp", '--flag']

[mcp_servers.blender.env]
FOO = "bar"

[mcp_servers."my server"]
url = "https://example.com/mcp"
http_headers = { Authorization = "Bearer \u0041" }

[projects.'c:\users\me']
trust_level = "trusted"

[mcp_servers.multi]
command = "node"
args = [
  "a", # comment
  "b",
]
"#;

    #[test]
    fn reads_codex_mcp_tables() {
        let m = read_mcp_servers(CFG, false);
        assert_eq!(m["blender"], json!({ "command": "uvx", "args": ["blender-mcp", "--flag"], "env": { "FOO": "bar" } }));
        assert_eq!(m["my server"]["url"], "https://example.com/mcp");
        assert_eq!(m["my server"]["http_headers"], json!({ "Authorization": "Bearer A" }));
        assert_eq!(m["multi"]["args"], json!(["a", "b"]));
        assert_eq!(m.len(), 3);
    }

    #[test]
    fn managed_block_round_trip_never_duplicates_user_tables() {
        let mut servers = JsonMap::new();
        servers.insert("supabase".into(), claude_to_codex(&json!({ "type": "http", "url": "https://mcp.supabase.com/mcp" })).unwrap());
        servers.insert("x".into(), claude_to_codex(&json!({ "command": "npx", "args": ["-y", "x"], "env": { "A": "1" } })).unwrap());
        let block = render_block(&servers);
        let once = replace_block(CFG, &block);
        assert!(once.starts_with(CFG));
        assert_eq!(replace_block(&once, &block), once);
        let all = read_mcp_servers(&once, false);
        assert_eq!(all["x"], json!({ "command": "npx", "args": ["-y", "x"], "env": { "A": "1" } }));
        let mut names: Vec<_> = user_mcp_names(&once).into_iter().collect();
        names.sort();
        assert_eq!(names, ["blender", "multi", "my server"]);
        let removed = replace_block(&once, "");
        assert!(!removed.contains(BLOCK_START));
        assert_eq!(removed.trim_end(), CFG.trim_end());
    }

    #[test]
    fn crlf_files_keep_crlf() {
        let crlf = CFG.replace('\n', "\r\n");
        let mut s = JsonMap::new();
        s.insert("a".into(), json!({ "command": "a" }));
        let out = replace_block(&crlf, &render_block(&s));
        let bytes = out.as_bytes();
        assert!(!(1..bytes.len()).any(|i| bytes[i] == b'\n' && bytes[i - 1] != b'\r'));
    }

    #[test]
    fn sse_servers_are_skipped_for_codex() {
        assert_eq!(claude_to_codex(&json!({ "type": "sse", "url": "http://x" })), None);
    }
}
