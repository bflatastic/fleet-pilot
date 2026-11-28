//! Claude Code `--output-format stream-json` / `--input-format stream-json` protocol.
//!
//! Parsing goes through `serde_json::Value` on purpose: the CLI adds message types and fields
//! regularly, and we only depend on the handful of fields documented for SDK hosts.

use serde_json::{Value, json};

#[derive(Debug, Clone, PartialEq)]
pub enum Incoming {
    /// `system/init`: the session is ready.
    Init {
        session_id: String,
        model: String,
        cwd: String,
    },
    /// An assistant message (text, thinking, tool calls).
    Assistant { blocks: Vec<Block>, subagent: bool },
    /// Tool results reported back to the model (carried in `user` messages).
    ToolResults(Vec<ToolResult>),
    /// End of a turn, with cost and usage.
    Result(TurnResult),
    /// The CLI asks the host to approve a tool call (permission prompt, AskUserQuestion, plan approval).
    Permission(PermissionRequest),
    /// Any other control request; the host must still answer it.
    OtherControlRequest { request_id: String, subtype: String },
    /// Short status lines the CLI emits (`system/*` subtypes like `post_turn_summary`).
    Status { subtype: String, detail: Option<String> },
    /// Everything else (rate limit events, stream events, control responses, hooks).
    Other { kind: String },
}

#[derive(Debug, Clone, PartialEq)]
pub enum Block {
    Text(String),
    Thinking(String),
    ToolUse { id: String, name: String, input: Value },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolResult {
    pub tool_use_id: String,
    pub content: String,
    pub is_error: bool,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TurnResult {
    pub subtype: String,
    pub is_error: bool,
    pub result: Option<String>,
    /// Cumulative for the running CLI process.
    pub total_cost_usd: f64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub num_turns: i64,
    pub duration_ms: i64,
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PermissionRequest {
    pub request_id: String,
    pub tool_name: String,
    pub input: Value,
    pub tool_use_id: Option<String>,
    pub description: Option<String>,
}

fn s(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn i(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(Value::as_i64).unwrap_or(0)
}

/// Flattens tool_result content, which is either a string or a list of content blocks.
fn content_text(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(t)) => t.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|b| match b.get("type").and_then(Value::as_str) {
                Some("text") => b.get("text").and_then(Value::as_str).map(str::to_string),
                Some(other) => Some(format!("[{other}]")),
                None => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

pub fn parse_line(line: &str) -> Result<Incoming, serde_json::Error> {
    let v: Value = serde_json::from_str(line)?;
    Ok(classify(&v))
}

fn classify(v: &Value) -> Incoming {
    let kind = s(v, "type");
    match kind.as_str() {
        "system" => {
            let subtype = s(v, "subtype");
            if subtype == "init" {
                Incoming::Init {
                    session_id: s(v, "session_id"),
                    model: s(v, "model"),
                    cwd: s(v, "cwd"),
                }
            } else {
                let detail = ["status_detail", "detail", "message"]
                    .iter()
                    .find_map(|k| v.get(*k).and_then(Value::as_str))
                    .map(str::to_string);
                Incoming::Status { subtype, detail }
            }
        }
        "assistant" => {
            let blocks = v
                .pointer("/message/content")
                .and_then(Value::as_array)
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(|b| match b.get("type").and_then(Value::as_str)? {
                            "text" => Some(Block::Text(s(b, "text"))),
                            "thinking" => Some(Block::Thinking(s(b, "thinking"))),
                            "tool_use" => Some(Block::ToolUse {
                                id: s(b, "id"),
                                name: s(b, "name"),
                                input: b.get("input").cloned().unwrap_or(Value::Null),
                            }),
                            _ => None,
                        })
                        .collect()
                })
                .unwrap_or_default();
            let subagent = v.get("parent_tool_use_id").is_some_and(|p| !p.is_null());
            Incoming::Assistant { blocks, subagent }
        }
        "user" => {
            let results: Vec<ToolResult> = v
                .pointer("/message/content")
                .and_then(Value::as_array)
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
                        .map(|b| ToolResult {
                            tool_use_id: s(b, "tool_use_id"),
                            content: content_text(b.get("content")),
                            is_error: b.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                        })
                        .collect()
                })
                .unwrap_or_default();
            if results.is_empty() {
                Incoming::Other { kind }
            } else {
                Incoming::ToolResults(results)
            }
        }
        "result" => {
            let usage = v.get("usage").cloned().unwrap_or(Value::Null);
            Incoming::Result(TurnResult {
                subtype: s(v, "subtype"),
                is_error: v.get("is_error").and_then(Value::as_bool).unwrap_or(false),
                result: v.get("result").and_then(Value::as_str).map(str::to_string),
                total_cost_usd: v.get("total_cost_usd").and_then(Value::as_f64).unwrap_or(0.0),
                input_tokens: i(&usage, "input_tokens")
                    + i(&usage, "cache_creation_input_tokens")
                    + i(&usage, "cache_read_input_tokens"),
                output_tokens: i(&usage, "output_tokens"),
                num_turns: i(v, "num_turns"),
                duration_ms: i(v, "duration_ms"),
                session_id: s(v, "session_id"),
            })
        }
        "control_request" => {
            let request_id = s(v, "request_id");
            let req = v.get("request").cloned().unwrap_or(Value::Null);
            let subtype = s(&req, "subtype");
            if subtype == "can_use_tool" {
                Incoming::Permission(PermissionRequest {
                    request_id,
                    tool_name: s(&req, "tool_name"),
                    input: req.get("input").cloned().unwrap_or(Value::Null),
                    tool_use_id: req.get("tool_use_id").and_then(Value::as_str).map(str::to_string),
                    description: req.get("description").and_then(Value::as_str).map(str::to_string),
                })
            } else {
                Incoming::OtherControlRequest { request_id, subtype }
            }
        }
        _ => Incoming::Other { kind },
    }
}

// ----- outgoing -------------------------------------------------------------------------

pub fn user_message(text: &str) -> String {
    json!({"type": "user", "message": {"role": "user", "content": text}}).to_string()
}

pub fn initialize(request_id: &str) -> String {
    json!({"type": "control_request", "request_id": request_id, "request": {"subtype": "initialize"}}).to_string()
}

pub fn interrupt(request_id: &str) -> String {
    json!({"type": "control_request", "request_id": request_id, "request": {"subtype": "interrupt"}}).to_string()
}

/// Approve a tool call. `updated_input` is the (possibly amended) tool input, e.g. with
/// `answers` filled in for AskUserQuestion.
pub fn allow(request_id: &str, updated_input: Value) -> String {
    json!({"type": "control_response", "response": {"subtype": "success", "request_id": request_id,
        "response": {"behavior": "allow", "updatedInput": updated_input}}})
    .to_string()
}

/// Reject a tool call; `message` is shown to Claude as the reason / your guidance.
pub fn deny(request_id: &str, message: &str) -> String {
    json!({"type": "control_response", "response": {"subtype": "success", "request_id": request_id,
        "response": {"behavior": "deny", "message": message}}})
    .to_string()
}

pub fn control_error(request_id: &str, error: &str) -> String {
    json!({"type": "control_response", "response": {"subtype": "error", "request_id": request_id, "error": error}})
        .to_string()
}

/// AskUserQuestion input with the user's `answers` merged in (question text -> answer).
pub fn with_answers(input: &Value, answers: &[(String, String)]) -> Value {
    let mut out = input.clone();
    if let Value::Object(map) = &mut out {
        let answers: serde_json::Map<String, Value> = answers
            .iter()
            .map(|(q, a)| (q.clone(), Value::String(a.clone())))
            .collect();
        map.insert("answers".into(), Value::Object(answers));
    }
    out
}

/// One-line human summary of a tool call for transcripts and timeline labels.
pub fn summarize_tool(name: &str, input: &Value) -> String {
    let field = |k: &str| input.get(k).and_then(Value::as_str).map(str::to_string);
    let detail = match name {
        "Bash" | "PowerShell" => field("command"),
        "Read" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" => {
            field("file_path").or_else(|| field("notebook_path"))
        }
        "Grep" | "Glob" => field("pattern"),
        "WebFetch" => field("url"),
        "WebSearch" => field("query"),
        "Task" | "Agent" => field("description"),
        "TodoWrite" => Some("update todo list".into()),
        _ => None,
    };
    match detail {
        Some(d) => format!("{name}: {}", d.lines().next().unwrap_or_default()),
        None => name.to_string(),
    }
}

/// The shell command a Bash/PowerShell tool call runs, if any.
pub fn shell_command(name: &str, input: &Value) -> Option<String> {
    matches!(name, "Bash" | "PowerShell")
        .then(|| input.get("command").and_then(Value::as_str).map(str::to_string))
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_init() {
        let m = parse_line(r#"{"type":"system","subtype":"init","cwd":"C:\\w","session_id":"abc","model":"claude-haiku-5-5","tools":[]}"#).unwrap();
        assert_eq!(
            m,
            Incoming::Init {
                session_id: "abc".into(),
                model: "claude-haiku-5-5".into(),
                cwd: "C:\\w".into()
            }
        );
    }

    #[test]
    fn parses_assistant_blocks() {
        let m = parse_line(r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"},{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"git status"}}]},"parent_tool_use_id":null}"#).unwrap();
        let Incoming::Assistant { blocks, subagent } = m else {
            panic!()
        };
        assert!(!subagent);
        assert_eq!(blocks[0], Block::Text("hi".into()));
        assert!(matches!(&blocks[1], Block::ToolUse { name, .. } if name == "Bash"));
    }

    #[test]
    fn parses_tool_results_string_and_blocks() {
        let m = parse_line(r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"},{"type":"tool_result","tool_use_id":"t2","is_error":true,"content":[{"type":"text","text":"bad"},{"type":"image"}]}]}}"#).unwrap();
        let Incoming::ToolResults(r) = m else { panic!() };
        assert_eq!(r[0].content, "ok");
        assert!(r[1].is_error);
        assert_eq!(r[1].content, "bad\n[image]");
    }

    #[test]
    fn parses_result() {
        let m = parse_line(r#"{"type":"result","subtype":"success","is_error":false,"duration_ms":6561,"num_turns":3,"result":"done","session_id":"abc","total_cost_usd":0.0122,"usage":{"input_tokens":6,"cache_creation_input_tokens":100,"cache_read_input_tokens":50,"output_tokens":603}}"#).unwrap();
        let Incoming::Result(r) = m else { panic!() };
        assert_eq!(r.input_tokens, 156);
        assert_eq!(r.output_tokens, 603);
        assert_eq!(r.result.as_deref(), Some("done"));
        assert!((r.total_cost_usd - 0.0122).abs() < 1e-9);
    }

    #[test]
    fn parses_permission_request() {
        let line = r#"{"type":"control_request","request_id":"f70d","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","input":{"questions":[{"question":"Which color?","options":[{"label":"Red"}]}]},"tool_use_id":"toolu_1"}}"#;
        let Incoming::Permission(p) = parse_line(line).unwrap() else {
            panic!()
        };
        assert_eq!(p.request_id, "f70d");
        assert_eq!(p.tool_name, "AskUserQuestion");
        let updated = with_answers(&p.input, &[("Which color?".into(), "Red".into())]);
        assert_eq!(updated["answers"]["Which color?"], "Red");
        assert!(updated.get("questions").is_some());
    }

    #[test]
    fn other_control_request_and_unknown() {
        let m =
            parse_line(r#"{"type":"control_request","request_id":"x","request":{"subtype":"hook_callback"}}"#).unwrap();
        assert_eq!(
            m,
            Incoming::OtherControlRequest {
                request_id: "x".into(),
                subtype: "hook_callback".into()
            }
        );
        assert_eq!(
            parse_line(r#"{"type":"rate_limit_event"}"#).unwrap(),
            Incoming::Other {
                kind: "rate_limit_event".into()
            }
        );
        assert!(parse_line("not json").is_err());
    }

    #[test]
    fn outgoing_messages_are_valid_json() {
        for line in [
            user_message("hi \"there\""),
            allow("r", json!({"a":1})),
            deny("r", "no"),
            interrupt("i"),
            initialize("i"),
            control_error("r", "x"),
        ] {
            let v: Value = serde_json::from_str(&line).unwrap();
            assert!(v.get("type").is_some());
            assert!(!line.contains('\n'));
        }
        let v: Value = serde_json::from_str(&deny("r1", "use main instead")).unwrap();
        assert_eq!(v["response"]["response"]["behavior"], "deny");
        assert_eq!(v["response"]["request_id"], "r1");
    }

    #[test]
    fn summarizes_tools() {
        assert_eq!(
            summarize_tool("Bash", &json!({"command":"cargo test\nmore"})),
            "Bash: cargo test"
        );
        assert_eq!(summarize_tool("Read", &json!({"file_path":"a.rs"})), "Read: a.rs");
        assert_eq!(summarize_tool("Mystery", &json!({})), "Mystery");
        assert_eq!(
            shell_command("Bash", &json!({"command":"git push"})).as_deref(),
            Some("git push")
        );
        assert_eq!(shell_command("Read", &json!({"command":"x"})), None);
    }
}
