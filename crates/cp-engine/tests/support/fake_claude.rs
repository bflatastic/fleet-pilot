//! Minimal stand-in for `claude -p --input-format stream-json --output-format stream-json`.
//!
//! Message keywords drive behaviour: `ASK` asks an AskUserQuestion and waits for the answer,
//! `FAIL` ends the turn with an error, `HANG` produces no output until stdin closes.

use std::io::{BufRead, Write};

use serde_json::{Value, json};

fn emit(v: Value) {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{v}").unwrap();
    out.flush().unwrap();
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let session = args
        .windows(2)
        .find(|w| w[0] == "--session-id" || w[0] == "--resume")
        .map(|w| w[1].clone())
        .unwrap_or_default();
    let cwd = std::env::current_dir().unwrap().to_string_lossy().into_owned();
    let stdin = std::io::stdin();
    let mut lines = stdin.lock().lines();
    let mut cost = 0.0;
    while let Some(Ok(line)) = lines.next() {
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match msg["type"].as_str() {
            Some("control_request") => emit(
                json!({"type":"control_response","response":{"subtype":"success","request_id":msg["request_id"],"response":{}}}),
            ),
            Some("user") => {
                let text = msg["message"]["content"].as_str().unwrap_or_default().to_string();
                emit(json!({"type":"system","subtype":"init","session_id":session,"model":"fake-model","cwd":cwd}));
                if text.contains("HANG") {
                    continue;
                }
                emit(
                    json!({"type":"assistant","message":{"content":[{"type":"text","text":format!("Working on: {}", text.lines().next().unwrap_or(""))}]},"parent_tool_use_id":null}),
                );
                if text.contains("ASK") {
                    emit(
                        json!({"type":"control_request","request_id":"req-1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion",
                        "input":{"questions":[{"question":"Proceed?","header":"Go","multiSelect":false,"options":[{"label":"Yes"},{"label":"No"}]}]}}}),
                    );
                    let answer = loop {
                        let Some(Ok(l)) = lines.next() else { return };
                        let Ok(v) = serde_json::from_str::<Value>(&l) else {
                            continue;
                        };
                        if v["type"] == "control_response" {
                            break v["response"]["response"]["updatedInput"]["answers"]["Proceed?"]
                                .as_str()
                                .unwrap_or("none")
                                .to_string();
                        }
                    };
                    emit(
                        json!({"type":"assistant","message":{"content":[{"type":"text","text":format!("Answer was {answer}")}]},"parent_tool_use_id":null}),
                    );
                }
                emit(
                    json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"cargo test"}}]},"parent_tool_use_id":null}),
                );
                emit(
                    json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"test result: ok"}]}}),
                );
                cost += 0.01;
                let failed = text.contains("FAIL");
                emit(
                    json!({"type":"result","subtype": if failed {"error_during_execution"} else {"success"},"is_error":failed,
                    "result": if failed {"it broke"} else {"all done"},"total_cost_usd":cost,"num_turns":2,"duration_ms":5,
                    "session_id":session,"usage":{"input_tokens":10,"output_tokens":20}}),
                );
            }
            _ => {}
        }
    }
}
